import { createHash, randomUUID } from 'node:crypto';
import { splitChatAttachments } from './chatAttachments.ts';
import { CodexRpcError, connectCodex, type CodexConnection, type CodexEvent, type RpcId } from './codexRpc.ts';
import { display, messageDigest } from './traceFields.ts';
import type { Task } from './types.ts';

type NativeThread = { id: string; model?: string; modelProvider?: string; canAcceptDirectInput?: boolean; status?: { type: string; activeFlags?: string[] } };
type Model = { id: string; name: string };
type Option = { value: string; label: string; description?: string };
type Question = { id: string; header?: string; text: string; options: Option[]; other: boolean; secret: boolean };
type Prompt = { id: string; questions: Question[] };
type Pending = Prompt & { wireId: RpcId; submitted?: boolean; resolve?: () => void };
type Watch = {
  connection: Promise<CodexConnection>;
  timer?: ReturnType<typeof setTimeout>;
  subscribed?: Promise<unknown>;
  pending: Map<RpcId, Pending>;
};
type ControlTask = Pick<Task, 'id' | 'tool' | 'surface' | 'status'>;

const knownThread = /^codex:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const toThread = (task: ControlTask) => task.tool === 'codex' && ['CLI', '桌面端'].includes(task.surface) ? knownThread.exec(task.id)?.[1] : undefined;
const canResume = (task: ControlTask) => task.status === 'finished' || task.status === 'failed';

export class CodexControlError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

type QueueInput = { type: string; text?: string; text_elements?: unknown[]; url?: string };
export type NativeQueuedMessage = { id: string; clientUserMessageId: string; input: QueueInput[] };
export type QueueAction = { type: 'queue-edit' | 'queue-delete'; queueId?: unknown; revision?: unknown; text?: unknown };
const queueUuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

async function readQueue(connection: CodexConnection, threadId: string) {
  const items: NativeQueuedMessage[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const result = await connection.request<{ data: NativeQueuedMessage[]; nextCursor?: string }>('thread/queue/list', { threadId, cursor, limit: 1 });
    if (!Array.isArray(result?.data)) throw new Error('Invalid Codex queue response');
    items.push(...result.data.filter(item => item && queueUuid.test(item.id) && Array.isArray(item.input)));
    if (!result.nextCursor || result.nextCursor === cursor) break;
    cursor = result.nextCursor;
  }
  return items;
}

function queueParts(item: NativeQueuedMessage) {
  const inputs = item.input.filter(input => input.type === 'text');
  const text = inputs.map(input => input.text ?? '').join('\n');
  const images = item.input.filter(input => input.type === 'image' || input.type === 'localImage');
  return { inputs, images, ...splitChatAttachments(text), fullText: text };
}

const revisionOf = (item: NativeQueuedMessage) => createHash('sha256').update(JSON.stringify(item)).digest('hex');
const editable = (item: NativeQueuedMessage) => {
  const parts = queueParts(item);
  return parts.inputs.length <= 1 && parts.inputs.every(input => !input.text_elements?.length);
};

export function describeQueuedMessage(item: NativeQueuedMessage) {
  const { text, fullText, images, files } = queueParts(item);
  return {
    id: item.id, text, files: files.map(file => file.name), images: images.length, editable: editable(item),
    revision: revisionOf(item),
    digest: messageDigest(fullText, images.flatMap(image => typeof image.url === 'string' ? [image.url] : [])),
  };
}

export async function codexQueue(task: ControlTask) {
  const id = toThread(task);
  if (!id) return;
  try { return await readQueue(await acquire(id).connection, id); }
  catch { return; }
}

export async function mutateCodexQueue(task: ControlTask, action: QueueAction) {
  const threadId = toThread(task);
  if (!threadId || typeof action.queueId !== 'string' || !queueUuid.test(action.queueId)
    || typeof action.revision !== 'string' || !/^[\da-f]{64}$/.test(action.revision)) {
    throw new CodexControlError('无法识别这条排队消息。', 400);
  }
  const queuedSubmissionId = action.queueId;
  try {
    const connection = await acquire(threadId).connection;
    const item = (await readQueue(connection, threadId)).find(message => message.id === queuedSubmissionId);
    if (!item) throw new CodexControlError('这条消息已离开队列，可能已开始执行。');
    if (revisionOf(item) !== action.revision) throw new CodexControlError('消息已被修改，请刷新后再操作。');
    if (action.type === 'queue-delete') {
      const result = await connection.request<{ deleted: boolean }>('thread/queue/delete', { threadId, queuedSubmissionId });
      if (!result?.deleted) throw new CodexControlError('这条消息已离开队列，可能已开始执行。');
      return { previous: item, updated: undefined };
    }
    if (!editable(item)) throw new CodexControlError('这条消息包含结构化文字引用，请在原客户端编辑。');
    if (typeof action.text !== 'string' || action.text.includes('\0') || action.text.length > 8000) {
      throw new CodexControlError('消息文本最多 8000 个字符。', 400);
    }
    const { text, fullText, files } = queueParts(item);
    const addition = action.text.replace(/\r\n?/g, '\n').trim();
    const attachedText = files.length ? fullText.slice(text.length).trimStart() : '';
    const body = [addition, attachedText].filter(Boolean).join('\n\n');
    if ((!body && item.input.every(part => part.type === 'text')) || body.length > 8000) {
      throw new CodexControlError('消息和文本附件合计需在 8000 个字符以内，消息不能为空。', 400);
    }
    const originalText = item.input.find(part => part.type === 'text');
    const input = originalText
      ? item.input.flatMap(part => part !== originalText ? [part] : body ? [{ ...part, text: body }] : [])
      : body ? [{ type: 'text', text: body, text_elements: [] }, ...item.input] : item.input;
    if (body === fullText) return { previous: item, updated: item };
    const result = await connection.request<{ queuedSubmission: NativeQueuedMessage }>('thread/queue/update', { threadId, queuedSubmissionId, input });
    if (result?.queuedSubmission?.id !== queuedSubmissionId) throw new CodexControlError('Codex 暂未确认保存。');
    return { previous: item, updated: result.queuedSubmission };
  } catch (error) {
    if (error instanceof CodexControlError) throw error;
    if (error instanceof CodexRpcError) throw new CodexControlError('Codex 拒绝了操作，消息可能已离开队列。');
    throw new CodexControlError('暂时无法连接 Codex 队列，请稍后重试。', 502);
  }
}

async function readThread(connection: CodexConnection, threadId: string) {
  const read = await connection.request<{ thread: NativeThread }>('thread/read', { threadId, includeTurns: false });
  if (read?.thread?.id !== threadId) throw new Error('Unexpected Codex thread');
  return read.thread;
}

const catalog = new Map<string, { until: number; promise: Promise<Model[]> }>();
function readModels(connection: CodexConnection, provider?: string) {
  const key = provider ?? '';
  const cached = catalog.get(key);
  if (cached && cached.until > Date.now()) return cached.promise;
  const promise = (async () => {
    const models = new Map<string, Model>();
    let cursor: string | undefined;
    for (let page = 0; page < 3; page++) {
      const list = await connection.request<{
        data?: { id?: string; model?: string; displayName?: string; hidden?: boolean }[]; nextCursor?: string
      }>('model/list', { modelProvider: provider, limit: 100, cursor });
      for (const row of list?.data ?? []) {
        const id = row.model || row.id;
        if (id && !row.hidden) models.set(id, { id, name: row.displayName || id });
      }
      if (!list?.nextCursor || list.nextCursor === cursor) break;
      cursor = list.nextCursor;
    }
    return [...models.values()];
  })().catch(error => { catalog.delete(key); throw error; });
  catalog.set(key, { until: Date.now() + 60_000, promise });
  return promise;
}

function userQuestions(raw: unknown): Question[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 12) return [];
  const questions: Question[] = [];
  for (const question of raw) {
    if (typeof question?.id !== 'string' || !question.id || questions.some(item => item.id === question.id)) return [];
    const text = display(question.question, 2200, true);
    if (!text) return [];
    const options: Option[] = [];
    if (Array.isArray(question.options)) for (const option of question.options) {
      if (typeof option?.label !== 'string' || !option.label.trim()) continue;
      options.push({ value: option.label, label: display(option.label, 200) || '选项', description: display(option.description, 550, true) });
    }
    questions.push({ id: question.id, header: display(question.header, 100), text, options, other: Boolean(question.isOther), secret: Boolean(question.isSecret) });
  }
  return questions;
}

function observe(threadId: string, watch: Watch, event: CodexEvent) {
  if (event.params?.threadId !== threadId) return;
  if (event.method === 'serverRequest/resolved') {
    const id: RpcId = event.params.requestId;
    watch.pending.get(id)?.resolve?.();
    watch.pending.delete(id);
  }
  if (event.method === 'item/tool/requestUserInput' && event.id !== undefined && !watch.pending.has(event.id)) {
    const questions = userQuestions(event.params.questions);
    if (questions.length) watch.pending.set(event.id, { id: randomUUID(), wireId: event.id, questions });
  }
}

const watches = new Map<string, Watch>();
function acquire(thread: string) {
  let watch = watches.get(thread);
  if (!watch) {
    const active: Watch = {
      pending: new Map(),
      connection: connectCodex(event => observe(thread, active, event), () => {
        if (watches.get(thread) === active) watches.delete(thread);
      }),
    };
    watches.set(thread, active);
    watch = active;
  }
  clearTimeout(watch.timer);
  const current = watch;
  current.timer = setTimeout(() => {
    if (watches.get(thread) === current) watches.delete(thread);
    void current.connection.then(connection => connection.close(), () => {});
  }, 42_000).unref();
  return current;
}

export async function codexControls(task: ControlTask) {
  const id = toThread(task);
  if (!id) return;
  const watch = acquire(id);
  try {
    const connection = await watch.connection;
    const thread = await readThread(connection, id);
    const status = thread.status?.type;
    const direct = thread.canAcceptDirectInput === true;
    let activeTurnId: string | undefined;
    if (status === 'active' && (direct || thread.status?.activeFlags?.includes('waitingOnUserInput'))) {
      watch.subscribed ??= connection.request('thread/resume', { threadId: id, excludeTurns: true }).catch(() => { watch.subscribed = undefined; });
      const [latest] = await Promise.all([
        connection.request<{ data: { id: string; status: string }[] }>('thread/turns/list', { threadId: id, limit: 1 }).catch(() => undefined),
        watch.subscribed,
      ]);
      const turn = latest?.data?.[0];
      if (direct && turn?.status === 'inProgress') activeTurnId = turn.id;
    }
    const models = await readModels(connection, thread.modelProvider).catch(() => []);
    return {
      model: thread.model ?? undefined,
      models,
      canChangeModel: models.length > 0 && (status === 'active' || status === 'idle' || (status === 'notLoaded' && canResume(task))),
      modelOnSend: status === 'notLoaded',
      activeTurnId,
      externalOwner: status === 'notLoaded' && !canResume(task),
      waitingOnQuestion: thread.status?.activeFlags?.includes('waitingOnUserInput') ?? false,
      prompts: [...watch.pending.values()].map(({ id: promptId, questions }) => ({
        id: promptId,
        questions: questions.map(({ options, ...question }) => ({ ...question, options: options.map(({ label, description }) => ({ label, description })) })),
      })),
    };
  } catch {
    if (watches.get(id) === watch) watches.delete(id);
    clearTimeout(watch.timer);
    await watch.connection.then(connection => connection.close(), () => {});
  }
}

export async function switchCodexModel(task: ControlTask, model: unknown) {
  const id = toThread(task);
  if (!id || typeof model !== 'string' || !model) throw new CodexControlError('请选择有效的 Codex 模型。', 400);
  try {
    const connection = await acquire(id).connection;
    const thread = await readThread(connection, id);
    if (thread.status?.type !== 'active' && thread.status?.type !== 'idle') {
      throw new CodexControlError('会话不在共享 Codex 服务中，请刷新后选择模型。');
    }
    if (!(await readModels(connection, thread.modelProvider)).some(item => item.id === model)) {
      throw new CodexControlError('该模型已不在当前 Codex 提供方的可用列表中。');
    }
    if (model !== thread.model) await connection.request('thread/settings/update', { threadId: id, model });
    return { model };
  } catch (error) {
    if (error instanceof CodexControlError) throw error;
    throw new CodexControlError('Codex 暂未确认模型切换，请刷新后重试。');
  }
}

export async function answerCodexQuestion(task: ControlTask, body: { questionId?: unknown; answers?: unknown }) {
  const thread = toThread(task);
  const watch = thread && watches.get(thread);
  const prompt = watch && [...watch.pending.values()].find(item => item.id === body.questionId);
  if (!watch || !prompt || prompt.submitted) throw new CodexControlError('这个问题已处理或会话连接已中断。');
  if (!body.answers || typeof body.answers !== 'object') throw new CodexControlError('请填写答案。', 400);
  const answers: Record<string, { answers: string[] }> = Object.create(null);
  for (const question of prompt.questions) {
    const choices = body.answers as Record<string, { option?: unknown; text?: unknown } | undefined>;
    const choice = Object.hasOwn(choices, question.id) ? choices[question.id] : undefined;
    const option = typeof choice?.option === 'number' && Number.isInteger(choice.option) ? question.options[choice.option] : undefined;
    const input = typeof choice?.text === 'string' ? choice.text.trim() : '';
    const answer = option?.value ?? ((question.other || !question.options.length) ? input : '');
    if (!answer || answer.length > 2000 || answer.includes('\0')) throw new CodexControlError('请为每个问题选择或填写有效答案。', 400);
    answers[question.id] = { answers: [answer] };
  }
  prompt.submitted = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const connection = await watch.connection;
    const confirmed = new Promise<boolean>(done => {
      prompt.resolve = () => done(true);
      timer = setTimeout(() => done(false), 3200);
    });
    await connection.answer(prompt.wireId, { answers });
    return { confirmed: await confirmed };
  } catch {
    throw new CodexControlError('未能确认答案已送达，请查看原客户端。');
  } finally {
    clearTimeout(timer);
    prompt.resolve = undefined;
    // Once sent, wait for Codex or the original client to resolve the request.
  }
}

type NativeMessage = { text: string; images: string[]; requestId: string; mode: 'queue' | 'resume' | 'steer'; turnId?: string; model?: string; mayResume: boolean };
export async function sendNativeCodexMessage(threadId: string, message: NativeMessage) {
  let connection: CodexConnection | undefined;
  let attempted = false;
  let queued = false;
  let queuedId: string | undefined;
  const resumeWarning = () => ({ state: 'queued', queueId: queuedId, detail: '消息已排队，暂时无法启动原会话。' } as const);
  try {
    connection = await connectCodex();
    const thread = await readThread(connection, threadId);
    const status = thread.status?.type;
    const input = [{ type: 'text', text: message.text, text_elements: [] }, ...message.images.map(url => ({ type: 'image', url }))];
    if (message.mode === 'steer') {
      if (status !== 'active' || thread.canAcceptDirectInput !== true || !message.turnId
        || thread.status?.activeFlags?.includes('waitingOnUserInput')) {
        return { state: 'rejected', detail: '当前运行轮次不可插队，请刷新后选择发送方式。' } as const;
      }
      attempted = true;
      const result = await connection.request<{ turnId: string }>('turn/steer', {
        threadId, expectedTurnId: message.turnId, clientUserMessageId: message.requestId, input,
      });
      if (result?.turnId !== message.turnId) throw new Error('Codex did not confirm the running turn');
      return { state: 'steered' } as const;
    }
    if (message.model && message.model !== thread.model) {
      const models = await readModels(connection, thread.modelProvider);
      if (!models.some(model => model.id === message.model)) return { state: 'rejected', detail: '该模型已不在当前 Codex 提供方的可用列表中。' } as const;
      if (status === 'notLoaded') {
        if (!message.mayResume || message.mode !== 'resume') {
          return { state: 'rejected', detail: '会话由另一客户端运行，请在原客户端切换模型。' } as const;
        }
        await connection.request('thread/resume', { threadId, excludeTurns: true, model: message.model });
      } else {
        await connection.request('thread/settings/update', { threadId, model: message.model });
      }
    }
    attempted = true;
    const reply = await connection.request<{ queuedSubmission?: { id: string; clientUserMessageId: string } }>('thread/queue/add', {
      threadId, clientUserMessageId: message.requestId, input,
    }, 4400);
    if (reply?.queuedSubmission?.clientUserMessageId !== message.requestId) throw new Error('Codex did not confirm queue entry');
    queued = true;
    queuedId = reply.queuedSubmission.id;
    if (message.mode === 'resume' && (await readThread(connection, threadId)).status?.type === 'notLoaded') {
      await connection.request('thread/resume', { threadId, excludeTurns: true });
    }
    return { state: 'queued', queueId: queuedId } as const;
  } catch (error) {
    if (queued) return resumeWarning();
    if (error instanceof CodexRpcError || !attempted) return {
      state: 'rejected',
      detail: message.mode === 'steer' ? 'Codex 未接受本轮插队，请确认会话仍在运行。'
        : message.model ? 'Codex 未接受本次模型或消息设置。' : '本机 Codex 未接受这条消息。',
    } as const;
    return { state: 'unconfirmed', detail: '未收到 Codex 的发送回执，请先查看原会话。' } as const;
  } finally {
    connection?.close();
  }
}
