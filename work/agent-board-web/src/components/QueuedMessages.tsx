import { useRef, useState } from "react";
import { FileText, Images, ListOrdered, Pencil, Trash2 } from "lucide-react";
import { deleteQueuedMessage, editQueuedMessage } from "../api";
import type { QueuedMessage } from "../types";

type Selection = { type: "edit" | "delete"; item: QueuedMessage };

export function QueuedMessages({ taskId, items }: { taskId: string; items: QueuedMessage[] }) {
  const [selection, setSelection] = useState<Selection>();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [overrides, setOverrides] = useState<Map<string, { before: string; next?: QueuedMessage }>>(() => new Map());
  const mutating = useRef(false);
  const queue = items.flatMap(item => {
    const local = overrides.get(item.id);
    if (!local || local.before !== item.revision) return [item];
    return local.next ? [local.next] : [];
  });
  const missing = selection && !queue.some(item => item.id === selection.item.id && item.revision === selection.item.revision);

  function start(type: Selection["type"], item: QueuedMessage) {
    setSelection({ type, item });
    setText(item.text);
    setError("");
    setNotice("");
  }

  async function submit() {
    if (!selection || missing || mutating.current) return;
    const { type, item } = selection;
    mutating.current = true;
    setBusy(true);
    setError("");
    try {
      const result = type === "edit" ? await editQueuedMessage(taskId, item, text) : await deleteQueuedMessage(taskId, item);
      const next = "message" in result ? result.message : undefined;
      setOverrides(current => new Map(current).set(item.id, { before: item.revision, next }));
      setSelection(undefined);
      setNotice(type === "edit" ? "已保存排队消息" : "已移出队列");
    } catch (err) {
      setError(err instanceof Error ? err.message : "暂时无法修改排队消息。");
    } finally {
      mutating.current = false;
      setBusy(false);
    }
  }

  if (!queue.length && !notice && !error && !selection) return null;
  return <section className="chat-queue" aria-label="排队消息">
    {!!queue.length && <header><ListOrdered size={15} /><strong>排队消息</strong><span>{queue.length}</span></header>}
    <ul className="chat-queue-items">
      {queue.map(item => {
        const active = selection?.item.id === item.id && !missing;
        return <li key={item.id}>
          <div className="chat-queue-row">
            <p>{item.text || "附件消息"}</p>
            <div className="chat-queue-actions">
              <button type="button" className="icon-btn" title={item.editable ? "编辑排队消息" : "请在原客户端编辑结构化引用"}
                aria-label="编辑排队消息" disabled={busy || !item.editable} onClick={() => start("edit", item)}><Pencil size={14} /></button>
              <button type="button" className="icon-btn" title="删除排队消息" aria-label="删除排队消息"
                disabled={busy} onClick={() => start("delete", item)}><Trash2 size={14} /></button>
            </div>
          </div>
          {(item.images > 0 || item.files.length > 0) && <div className="chat-queue-files">
            {item.images > 0 && <span><Images size={13} />{item.images} 张图片</span>}
            {item.files.map((name, index) => <span key={index}><FileText size={13} />{name}</span>)}
          </div>}
          {active && <div className="chat-queue-editor">
            {selection.type === "edit"
              ? <textarea aria-label="编辑排队消息内容" rows={3} maxLength={8000} value={text} disabled={busy}
                  onChange={event => setText(event.target.value)} autoFocus />
              : <p>删除这条排队消息？</p>}
            <div>
              <button type="button" disabled={busy} onClick={() => { setSelection(undefined); setError(""); }}>取消</button>
              <button type="button" className={selection.type === "delete" ? "queue-delete" : "queue-save"}
                disabled={busy || (selection.type === "edit" && !text.trim() && !item.images && !item.files.length)} onClick={() => void submit()}>
                {selection.type === "edit" ? "保存修改" : "确认删除"}
              </button>
            </div>
          </div>}
        </li>;
      })}
    </ul>
    {missing && !busy && <div className="chat-queue-missing" role="status">这条排队消息已更新或开始执行。<button type="button" onClick={() => setSelection(undefined)}>关闭</button></div>}
    {notice && <div className="chat-queue-missing" role="status">{notice}<button type="button" onClick={() => setNotice("")}>关闭</button></div>}
    {error && <p className="chat-error" role="alert">{error}</p>}
  </section>;
}
