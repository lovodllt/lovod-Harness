import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Mic, Settings2, X } from "lucide-react";
import { dictation, dictationError, type DictationStatus } from "../dictation";
import {
  DEFAULT_SESSION_PREFERENCES, MAX_HISTORY_DAYS, MAX_TIMELINE_KIB, MIN_TIMELINE_KIB,
  validHistoryDays, validTimelineLength, validUserMessageLimit, type SessionPreferences,
} from "../sessionPreferences";

const dictationNotes: Record<DictationStatus["provider"], { available: string; unavailable: string }> = {
  windows: { available: "使用 Windows 11 语音键入，需要联网。", unavailable: "当前设备无法启动 Windows 11 语音键入。" },
  myna: { available: "使用当前桌面的 Myna，点麦克风开始或结束听写。", unavailable: "未检测到正在运行的 Myna。你也可以使用已有的桌面听写工具。" },
  android: { available: "使用 Android 的设备端语音识别，支持的语言取决于手机。", unavailable: "此设备未向应用提供系统语音识别，可以使用输入法自带的麦克风。" },
  unsupported: { available: "", unavailable: "当前平台未提供可调用的系统听写。" },
};

export function SessionSettings({ preferences, voiceInput, voiceStatusError, onVoiceToggle, onSave, onClose }: {
  preferences: SessionPreferences; onSave: (value: SessionPreferences) => void; onClose: () => void;
  voiceInput?: DictationStatus; voiceStatusError: boolean; onVoiceToggle: (enabled: boolean) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [days, setDays] = useState(String(preferences.historyDays));
  const [all, setAll] = useState(preferences.userMessageLimit === "all");
  const [count, setCount] = useState(String(preferences.userMessageLimit === "all"
    ? DEFAULT_SESSION_PREFERENCES.userMessageLimit : preferences.userMessageLimit));
  const [timeline, setTimeline] = useState(String(preferences.timelineKiB));
  const [error, setError] = useState("");
  const [voiceSaving, setVoiceSaving] = useState(false);
  const [voiceError, setVoiceError] = useState("");

  useEffect(() => {
    const panel = dialog.current;
    if (panel && !panel.open) panel.showModal();
  }, []);

  async function toggleVoice(enabled: boolean) {
    setVoiceSaving(true);
    setVoiceError("");
    try { await onVoiceToggle(enabled); }
    catch (error) { setVoiceError(dictationError(error, "无法更改麦克风设置。")); }
    finally { setVoiceSaving(false); }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const historyDays = Number(days);
    const userMessageLimit = all ? "all" : Number(count);
    const timelineKiB = Number(timeline);
    if (!validHistoryDays(historyDays) || !validUserMessageLimit(userMessageLimit) || !validTimelineLength(timelineKiB)) return;
    try { onSave({ historyDays, userMessageLimit, timelineKiB }); }
    catch { setError("无法在当前客户端保存设置。"); }
  }

  return <dialog ref={dialog} className="api-dialog session-settings" aria-labelledby={id} onClose={onClose}>
    <div className="api-dialog-head">
      <span className="toolmark tm-all" aria-hidden="true"><Settings2 size={16} /></span>
      <h2 id={id}>会话设置</h2>
      <button type="button" className="icon-btn" onClick={() => dialog.current?.close()} aria-label="关闭会话设置"><X size={17} /></button>
    </div>
    <form className="api-form" onSubmit={save}>
      {dictation && <>
        <label className="session-voice-toggle">
          <Mic size={16} aria-hidden="true" />
          <span>{voiceInput?.androidSystem ? "启用系统语音输入" : "启用麦克风输入"}</span>
          <input type="checkbox" aria-describedby={`${id}-voice-note`} checked={voiceInput?.enabled ?? false}
            disabled={voiceSaving || voiceStatusError || (!voiceInput?.available && !voiceInput?.enabled)}
            onChange={event => void toggleVoice(event.target.checked)} />
        </label>
        <p id={`${id}-voice-note`} className="api-note">{voiceStatusError ? "无法读取系统语音识别状态，请重新打开会话设置。"
          : voiceInput?.androidSystem ? "使用手机提供的系统语音识别。启用后，系统服务可能联网处理录音。"
          : voiceInput ? dictationNotes[voiceInput.provider][voiceInput.available ? "available" : "unavailable"]
          : "正在读取本机的听写支持…"}</p>
        {voiceError && <p className="api-result" role="alert">{voiceError}</p>}
      </>}
      <label className="api-field">
        <span>会话保留时间（天）</span>
        <input type="number" inputMode="numeric" min={1} max={MAX_HISTORY_DAYS} step={1} required value={days}
          onChange={e => setDays(e.target.value)} />
      </label>
      <p className="api-note">工作中和待处理的会话始终显示。</p>
      <label className="api-field">
        <span>会话消息上限</span>
        <select value={all ? "all" : "count"} onChange={e => setAll(e.target.value === "all")}>
          <option value="count">指定条数</option>
          <option value="all">全部</option>
        </select>
      </label>
      {!all && <label className="api-field">
        <span>最近用户消息数</span>
        <input type="number" inputMode="numeric" min={1} max={Number.MAX_SAFE_INTEGER} step={1} required value={count}
          onChange={e => setCount(e.target.value)} />
      </label>}
      <p className="api-note">按你发出的消息计数，保留对应的 AI 回复和附件。</p>
      <label className="api-field">
        <span>执行记录总长度（KiB）</span>
        <input type="number" inputMode="numeric" min={MIN_TIMELINE_KIB} max={MAX_TIMELINE_KIB} step={1} required
          value={timeline} onChange={e => setTimeline(e.target.value)} />
      </label>
      <p className="api-note">包括命令和输出，达到上限后保留最新的记录。</p>
      {error && <p className="api-result" role="alert">{error}</p>}
      <div className="api-actions"><button type="submit" className="api-primary">保存设置</button></div>
    </form>
  </dialog>;
}
