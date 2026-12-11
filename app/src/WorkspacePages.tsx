import { useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Icon } from "./Icons";
import { stored, useWorkspace, Page } from "./workspace";
import { Modal } from "./Modal";
import { KeyManager } from "./KeyManager";
import { UpdateSettings } from "./Updates";
import "./settings.css";
// Activity shows only the operation type, a file count, the result and the time:
// never a file name, path or vault opening, even if an older stored entry carries one.
const operations: Record<string, { op: string; tool: string; icon: "lock" | "unlock" | "shred" }> = {
  encrypt: { op: "Encryption", tool: "Encrypt", icon: "lock" },
  decrypt: { op: "Decryption", tool: "Decrypt", icon: "unlock" },
  shredding: { op: "Shredding", tool: "Shred", icon: "shred" },
};
function fileCount(detail: string) {
  const match = /^(\d+) of (\d+) files? completed/.exec((detail || "").trim());
  return match ? `${match[1]} of ${match[2]}` : "";
}
function dayLabel(time: number) {
  const date = new Date(time),
    start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(),
    days = Math.round((start(new Date()) - start(date)) / 864e5),
    full = date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  return { name: days === 0 ? "Today" : days === 1 ? "Yesterday" : date.toLocaleDateString("en-GB", { weekday: "long" }), full };
}
export function ActivityPage() {
  const { activity, clearActivity, go } = useWorkspace(),
    [search, setSearch] = useState(""),
    [filter, setFilter] = useState("all");
  const rows = activity.map((item) => {
    const kind = operations[item.action],
      valid = typeof item.time === "number" && Number.isFinite(item.time),
      done = item.success && !item.warning;
    return {
      item,
      kind,
      done,
      valid,
      op: kind?.op ?? "Operation",
      files: fileCount(item.detail),
      result: done ? "Completed" : "Needs attention",
      time: valid ? new Date(item.time).toLocaleTimeString() : "Time unavailable",
    };
  });
  const attention = rows.filter((r) => !r.done).length,
    query = search.trim().toLowerCase(),
    shown = rows.filter(
      (r) =>
        (filter === "all" || (filter === "attention" ? !r.done : r.done)) &&
        `${r.op} ${r.files} ${r.result} ${r.time}`.toLowerCase().includes(query),
    ),
    groups: { key: string; name: string; full: string; rows: typeof shown }[] = [];
  shown.forEach((r) => {
    const label = r.valid ? dayLabel(r.item.time) : { name: "Earlier", full: "" },
      key = label.name + label.full,
      last = groups[groups.length - 1];
    if (last?.key === key) last.rows.push(r);
    else groups.push({ key, ...label, rows: [r] });
  });
  const title = !rows.length
    ? "No activity yet"
    : `${rows.length} ${rows.length === 1 ? "operation" : "operations"}${attention ? `, ${attention} ${attention === 1 ? "needs" : "need"} attention` : ""}`;
  const tabs = [
    { id: "all", label: "All", count: rows.length },
    { id: "done", label: "Completed", count: rows.length - attention },
    { id: "attention", label: "Needs attention", count: attention },
  ];
  return (
    <>
      <header className="page-header">
        <div>
          <h1 tabIndex={-1}>{title}</h1>
          <p className="page-lead">File names, paths and vault openings are never recorded here.</p>
        </div>
        <button type="button" className="button" onClick={clearActivity} disabled={!activity.length}>
          Clear history
        </button>
      </header>
      <div className="activity-toolbar">
        <div className="activity-filter" role="group" aria-label="Filter">
          {tabs.map((t) => (
            <button type="button" key={t.id} aria-pressed={filter === t.id} onClick={() => setFilter(t.id)}>
              {t.label} <span className="activity-count">{t.count}</span>
            </button>
          ))}
        </div>
        <label className="activity-search">
          <Icon name="search" size={16} />
          <span className="sr-only">Search activity</span>
          <input
            type="search"
            name="activity-search"
            autoComplete="off"
            placeholder="Search activity"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>
      {groups.length ? (
        groups.map((g, gi) => (
          <section className="activity-day" key={g.key} aria-labelledby={`day-${gi}`}>
            <h2 id={`day-${gi}`}>
              {g.name} {g.full && <span className="mono">{g.full}</span>}
            </h2>
            <div className="table-wrap">
              <table className="table activity-table">
                <thead>
                  <tr>
                    <th scope="col">Operation</th>
                    <th scope="col">Files</th>
                    <th scope="col">Result</th>
                    <th scope="col" className="is-right">Time</th>
                    <th scope="col"><span className="sr-only">Action</span></th>
                  </tr>
                </thead>
                <tbody>
                  {g.rows.map((r) => {
                    const action = r.kind ? (r.done ? `Open ${r.kind.tool}` : "Review") : "";
                    return (
                      <tr className="ac-row" key={r.item.id}>
                        <td>
                          <span className="activity-op">
                            <span className="activity-op-icon" aria-hidden="true">
                              <Icon name={r.kind?.icon ?? "activity"} size={16} />
                            </span>
                            {r.op}
                          </span>
                        </td>
                        <td className="mono activity-muted">{r.files}</td>
                        <td className="activity-muted">
                          <span className="activity-result">
                            <span className={`activity-dot ${r.done ? "ok" : "warn"}`} aria-hidden="true" />
                            {r.result}
                          </span>
                        </td>
                        <td className="is-right mono activity-muted">
                          <time dateTime={r.valid ? new Date(r.item.time).toISOString() : undefined}>{r.time}</time>
                        </td>
                        <td className="is-right activity-action">
                          {action && (
                            <button
                              type="button"
                              aria-label={`${action} (${r.op.toLowerCase()} at ${r.time})`}
                              onClick={() => go(r.item.page || (r.item.action as Page))}
                            >
                              {action}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        ))
      ) : (
        <div className="activity-empty" role="status">
          <p className="activity-empty-title">
            {query
              ? `No activity matches “${search.trim()}”`
              : filter === "attention"
                ? "Nothing needs attention"
                : rows.length
                  ? "Nothing completed yet"
                  : "No activity yet"}
          </p>
          <p>
            {query
              ? "Search looks at operation types, results and times. File names are never recorded, so they can’t be searched."
              : filter === "attention"
                ? "Failed or partial operations show up here with the next step to take."
                : "Encryptions, decryptions and shredding show up here."}
          </p>
        </div>
      )}
    </>
  );
}
type Draft = { id: string; title: string; draft: string; time: number };
type DraftEditor = { selected: string; text: string };
function readDrafts(): Draft[] {
  const value = stored<unknown>("auracrypt_ai_drafts", []);
  return Array.isArray(value) ? value.filter((item): item is Draft =>
    Boolean(item) && typeof item.id === "string" && typeof item.title === "string" &&
    typeof item.draft === "string" && typeof item.time === "number" && Number.isFinite(item.time),
  ) : [];
}
function readDraftEditor(): DraftEditor {
  try {
    const value = JSON.parse(sessionStorage.getItem("auracrypt_question_buffer") || "null");
    if (value?.version === 1 && typeof value.selected === "string" && typeof value.text === "string")
      return { selected: value.selected, text: value.text };
    return { selected: "", text: sessionStorage.getItem("auracrypt_question_edit") || "" };
  } catch {
    return { selected: "", text: "" };
  }
}
type AssistantAction =
  | { kind: "editor"; editor: DraftEditor }
  | { kind: "new" }
  | { kind: "chat"; id: string };
function AssistantAnswer({ text }: { text: string }) {
  const parts: React.ReactNode[] = [];
  let paragraph: string[] = [], steps: string[] = [];
  const flushParagraph = () => {
    if (paragraph.length) parts.push(<p key={`p-${parts.length}`}>{paragraph.join("\n")}</p>);
    paragraph = [];
  };
  const flushSteps = () => {
    if (steps.length) parts.push(<ol key={`steps-${parts.length}`}>{steps.map((step, index) => <li key={index}>{step}</li>)}</ol>);
    steps = [];
  };
  for (const line of text.split("\n")) {
    const step = line.match(/^\d+\.\s+(.+)$/);
    if (step) { flushParagraph(); steps.push(step[1]); }
    else if (!line.trim()) { flushParagraph(); flushSteps(); }
    else { flushSteps(); paragraph.push(line); }
  }
  flushParagraph(); flushSteps();
  return <div className="assistant-answer-copy">{parts}</div>;
}
// Reveals a new answer word by word, like a streamed reply. Long answers finish in about 1.5 s; reduced motion shows it at once.
function StreamedAnswer({ text, onGrow, onDone }: { text: string; onGrow: () => void; onDone: () => void }) {
  const tokens = useMemo(() => text.split(/(\s+)/), [text]);
  const [shown, setShown] = useState(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? tokens.length : 0);
  const callbacks = useRef({ onGrow, onDone });
  callbacks.current = { onGrow, onDone };
  useEffect(() => {
    if (shown >= tokens.length) { callbacks.current.onDone(); return; }
    const timer = setTimeout(() => {
      setShown(count => Math.min(tokens.length, count + Math.max(1, Math.ceil(tokens.length / 80))));
      callbacks.current.onGrow();
    }, 18);
    return () => clearTimeout(timer);
  }, [shown, tokens.length]);
  return <div aria-busy={shown < tokens.length}><AssistantAnswer text={tokens.slice(0, shown).join("")} /></div>;
}
const starterPrompts = ["What can you help me with?", "How do I open my vault?", "I forgot my vault password", "How do I encrypt my files?"];
export function Assistant() {
  const { notify, go, openPage, request, assistantThread, assistantPending, assistantError,
      assistantChats, assistantActiveChatId, assistantPendingQuestion,
      askAssistant, cancelAssistant, clearAssistant, newAssistantChat,
      selectAssistantChat, deleteAssistantChats } = useWorkspace();
  // Only answers that arrive while this page is open are streamed; earlier ones appear in full.
  const seenAnswers = useRef<Set<string> | null>(null);
  if (!seenAnswers.current) seenAnswers.current = new Set(assistantChats.flatMap(chat => chat.exchanges.map(item => item.id)));
  const [streamingId, setStreamingId] = useState<string | null>(null);
  useEffect(() => setStreamingId(null), [assistantActiveChatId]); // switching chats finishes any reveal
  useLayoutEffect(() => {
    const latest = assistantThread[assistantThread.length - 1];
    if (latest && !seenAnswers.current?.has(latest.id)) { seenAnswers.current?.add(latest.id); setStreamingId(latest.id); }
  }, [assistantThread]);
  const [drafts, setDrafts] = useState<Draft[]>(readDrafts);
  const [editor, setEditor] = useState<DraftEditor>(readDraftEditor);
  const [search, setSearch] = useState("");
  const [chatSearch, setChatSearch] = useState("");
  const [showDrafts, setShowDrafts] = useState(false);
  const [showGuides, setShowGuides] = useState(false);
  const [clearing, setClearing] = useState<"current" | "all" | null>(null);
  const [deleting, setDeleting] = useState<Draft | null>(null);
  const [pendingAction, setPendingAction] = useState<AssistantAction | null>(null);
  const [draftError, setDraftError] = useState("");
  const [bufferError, setBufferError] = useState("");
  const [connection, setConnection] = useState<{ ready: boolean; model?: string; message?: string } | null>(null);
  const [connectionChecking, setConnectionChecking] = useState(true);
  const [connectionCheck, setConnectionCheck] = useState(0);
  const editorRef = useRef(editor), composer = useRef<HTMLTextAreaElement>(null);
  const messages = useRef<HTMLDivElement>(null), stickToBottom = useRef(true), mounted = useRef(true);
  editorRef.current = editor;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    setConnectionChecking(true);
    request<{ ready: boolean; model?: string; message?: string }>("assistant-status")
      .then(status => { if (active) setConnection(status); })
      .catch(() => { if (active) setConnection({ ready: false, message: "Connection unavailable. Quick guides and saved drafts still work." }); })
      .finally(() => { if (active) setConnectionChecking(false); });
    return () => { active = false; };
  }, [request, connectionCheck]);
  useEffect(() => { // quietly refresh the status line after each answer: the model may have finished loading or stopped
    if (!assistantThread.length) return;
    let active = true;
    request<{ ready: boolean; model?: string; message?: string }>("assistant-status").then(status => { if (active) setConnection(status); }).catch(() => undefined);
    return () => { active = false; };
  }, [request, assistantThread.length]);
  useEffect(() => {
    if (stickToBottom.current) messages.current?.scrollTo({ top: messages.current.scrollHeight });
  }, [assistantThread.length, assistantPending, assistantActiveChatId]);
  const selectedDraft = drafts.find(item => item.id === editor.selected);
  const dirty = selectedDraft ? editor.text !== selectedDraft.draft : Boolean(editor.text);
  const matchingDrafts = drafts.filter(item => item.title.toLowerCase().includes(search.trim().toLowerCase()));
  const matchingChats = assistantChats.filter(chat => `${chat.title} ${chat.exchanges.map(item => item.question).join(" ")}`.toLowerCase().includes(chatSearch.trim().toLowerCase()));
  const activeChat = assistantChats.find(chat => chat.id === assistantActiveChatId);
  const canSave = Boolean(editor.text.trim()) && (Boolean(selectedDraft) || drafts.length < 30);
  const questionTooLong = editor.text.trim().length > 2000;
  const atLimit = assistantThread.length >= 20;
  const canAsk = !assistantPending && Boolean(connection?.ready) && !connectionChecking && !atLimit;
  const canSend = Boolean(editor.text.trim()) && !questionTooLong && canAsk;
  const updateEditor = (next: DraftEditor) => {
    editorRef.current = next;
    setEditor(next); setDraftError("");
    try { sessionStorage.setItem("auracrypt_question_buffer", JSON.stringify({ version: 1, ...next })); setBufferError(""); }
    catch { setBufferError("Your edit could not be kept for navigation. Save or copy it before leaving this page."); }
  };
  const focusComposer = () => { requestAnimationFrame(() => composer.current?.focus()); };
  const performAction = (action: AssistantAction) => {
    let changed = true;
    if (action.kind === "new") changed = newAssistantChat();
    else if (action.kind === "chat") changed = selectAssistantChat(action.id);
    if (!changed) return;
    updateEditor(action.kind === "editor" ? action.editor : { selected: "", text: "" });
    setPendingAction(null); setShowDrafts(false);
    stickToBottom.current = true; focusComposer();
  };
  const chooseAction = (action: AssistantAction) => {
    if (assistantPending) return;
    if (action.kind === "chat" && action.id === assistantActiveChatId) { return; }
    if (action.kind === "editor" && action.editor.selected && action.editor.selected === editor.selected) { setShowDrafts(false); focusComposer(); return; }
    if (dirty) setPendingAction(action);
    else performAction(action);
  };
  const save = () => {
    if (!editor.text.trim()) return false;
    if (!selectedDraft && drafts.length >= 30) { setDraftError("The 30-draft limit is reached. Delete a draft before saving another."); return false; }
    const value: Draft = { id: selectedDraft?.id || crypto.randomUUID(), title: editor.text.trim(), draft: editor.text.trim(), time: Date.now() };
    const updated = selectedDraft ? drafts.map(item => item.id === value.id ? value : item) : [value, ...drafts];
    try { localStorage.setItem("auracrypt_ai_drafts", JSON.stringify(updated)); }
    catch { setDraftError("This draft could not be saved. Keep this page open and copy your question before retrying."); return false; }
    setDrafts(updated); updateEditor({ selected: value.id, text: value.draft }); notify("Draft saved.", "success"); return true;
  };
  const remove = () => {
    if (!deleting) return;
    const updated = drafts.filter(item => item.id !== deleting.id);
    try { localStorage.setItem("auracrypt_ai_drafts", JSON.stringify(updated)); }
    catch { setDraftError("This draft could not be deleted. Try again before closing the app."); return; }
    setDrafts(updated);
    if (editor.selected === deleting.id) updateEditor({ selected: "", text: "" });
    setDeleting(null);
  };
  const sendQuestion = async () => {
    if (!canSend) return;
    const submitted = { ...editorRef.current };
    stickToBottom.current = true;
    updateEditor({ selected: "", text: "" }); // the question moves into the chat at once
    const success = await askAssistant(submitted.text.trim());
    if (success) return;
    // Failed or stopped: give the question back unless something new was typed meanwhile.
    if (mounted.current) { if (!editorRef.current.text) updateEditor(submitted); }
    else try { if (!JSON.parse(sessionStorage.getItem("auracrypt_question_buffer") || "{}").text) sessionStorage.setItem("auracrypt_question_buffer", JSON.stringify({ version: 1, ...submitted })); } catch { /* the error banner still says the question was not sent */ }
  };
  const copy = (text: string, label: string) => navigator.clipboard.writeText(text)
    .then(() => notify(`${label} copied.`, "success")).catch(() => notify(`Could not copy this ${label.toLowerCase()}.`));
  const suggestions = [
    ["How do I encrypt a file?", "Encrypt a file"],
    ["Where are my encrypted files stored?", "Find my files"],
    ["How do I create a key backup?", "Create a backup"],
    ["How do I open the other volume?", "Open a volume"],
  ];
  return (
    <>
      <div className="assistant-chat-shell">
        <section className="assistant-chat-rail" id="assistant-chat-history" aria-label="Chats">
          <div className="assistant-rail-head"><h1 tabIndex={-1}>Assistant</h1><button type="button" className="icon-button assistant-new-chat" aria-label="New chat" title="New chat" disabled={assistantPending || assistantChats.length >= 30} onClick={() => chooseAction({ kind: "new" })}><Icon name="plus" size={18} /></button></div>
          <label className="search-field assistant-chat-search"><Icon name="search" size={16} /><input type="search" name="chat-search" aria-label="Search chats" autoComplete="off" placeholder="Search chats" value={chatSearch} onChange={event => setChatSearch(event.target.value)} /></label>
          <div className="assistant-history-label">This session</div>
          <div className="assistant-chat-list">
            {matchingChats.map(chat => <button key={chat.id} className={`assistant-chat-item ${chat.id === assistantActiveChatId ? "selected" : ""}`} aria-pressed={chat.id === assistantActiveChatId} disabled={assistantPending} onClick={() => chooseAction({ kind: "chat", id: chat.id })}>
              <span><strong>{chat.title}</strong><time dateTime={new Date(chat.createdAt).toISOString()}>{new Date(chat.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time></span>
            </button>)}
            {!matchingChats.length && <div className="assistant-history-empty"><p>No matching chats.</p><button className="text-button" onClick={() => setChatSearch("")}>Clear search</button></div>}
          </div>
          <div className="assistant-rail-actions">
            <button className="assistant-rail-button" onClick={() => setShowDrafts(true)}><Icon name="files" size={16} /><span>Saved drafts</span><span className="assistant-draft-count">{drafts.length}</span></button>
            <button className="assistant-rail-button" onClick={() => setShowGuides(true)}><Icon name="help" size={16} /><span>Quick guides</span></button>
            <button className="assistant-rail-button" disabled={assistantPending || !assistantChats.some(chat => chat.exchanges.length) && assistantChats.length <= 1} onClick={() => setClearing("all")}><Icon name="shred" size={16} /><span>Clear conversations</span></button>
            <p>{assistantChats.length >= 30 ? "30 chats in this session. Clear conversations to make room. Saved drafts stay." : "Chats clear when AuraCrypt closes."}</p>
          </div>
        </section>
        <section className="assistant-chat-main" aria-label="Current chat">
          <div className="assistant-chat-toolbar">
            <div className="assistant-service-status" role="status">{(connectionChecking || !connection?.ready || connection.model === "unavailable" || connection.model === "loading") && <><span className={`assistant-status-dot ${connection?.ready ? "ready" : ""}`} aria-hidden="true" /><span>{connectionChecking ? "Connecting…" : !connection?.ready ? "Assistant unavailable" : connection.model === "unavailable" ? "AuraCrypt assistant · keyword matching" : "AuraCrypt assistant · loading model"}</span></>}</div>
            {!connection?.ready && !connectionChecking && <button className="text-button" onClick={() => setConnectionCheck(value => value + 1)}>Reconnect</button>}
            <button className="icon-button" aria-label="Clear conversation" title="Clear conversation" disabled={assistantPending || !assistantThread.length} onClick={() => setClearing("current")}><Icon name="shred" size={16} /></button>
          </div>
          <div className="assistant-message-scroll" ref={messages} tabIndex={0} role="region" aria-label="Chat messages" onScroll={event => { const element = event.currentTarget; stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80; }}>
            {!assistantThread.length && !assistantPending && <div className="assistant-welcome"><span className="assistant-avatar welcome-avatar"><Icon name="message" size={24} /></span><h2>How can I help?</h2><p>Ask about encryption, vaults or recovery, and<br /> I’ll point you to the steps in AuraCrypt.</p>
              <div className="assistant-starters" role="group" aria-label="Starter questions">{starterPrompts.map(prompt => <button key={prompt} dir="auto" disabled={!canAsk} onClick={() => { stickToBottom.current = true; focusComposer(); void askAssistant(prompt); }}>{prompt}</button>)}</div></div>}
            <ol className="assistant-thread" aria-label={activeChat?.title || "Conversation"}>
              {assistantThread.map(item => {
                const arabic = item.lang === "ar", live = item.id === streamingId;
                return <li className="assistant-exchange" key={item.id}>
                <div className="assistant-message-row user-message"><div className="assistant-question"><span className="sr-only">You</span><p dir="auto">{item.question}</p><time dateTime={new Date(item.createdAt).toISOString()}>{new Date(item.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time></div><span className="assistant-user-avatar" aria-hidden="true"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="12" cy="7" r="3.5" /><path d="M5 21v-3a7 7 0 0 1 14 0v3" /></svg></span></div>
                <div className="assistant-message-row reply-message"><span className="assistant-avatar"><Icon name="message" size={18} /></span><div className="assistant-answer" lang={arabic ? "ar" : "en"} dir={arabic ? "rtl" : "ltr"}><span className="sr-only">AuraCrypt help</span>
                  {live ? <StreamedAnswer text={item.answer} onGrow={() => { if (stickToBottom.current) messages.current?.scrollTo({ top: messages.current.scrollHeight }); }} onDone={() => setStreamingId(null)} /> : <AssistantAnswer text={item.answer} />}
                  {!live && <div className="assistant-answer-extras">
                    {item.action && <button className="button assistant-go" onClick={() => item.action && openPage(item.action.page, item.action.section)}>{item.action.label}<Icon name="chevron" size={14} /></button>}
                    {!!item.options?.length && <div className="assistant-options" role="group" aria-label={arabic ? "مواضيع مقترحة" : "Suggested topics"}>{item.options.map(topic => <button key={topic.id} disabled={assistantPending || atLimit} onClick={() => { stickToBottom.current = true; focusComposer(); void askAssistant(topic.title); }}>{topic.title}</button>)}</div>}
                    {!!item.related?.length && <div className="assistant-related" role="group" aria-label={arabic ? "أدلة ذات صلة" : "Related guides"}><span>{arabic ? "هل تقصد" : "Did you mean"}</span>{item.related.map(guide => <button key={guide.id} className="text-button" disabled={assistantPending || atLimit} onClick={() => void askAssistant(guide.title)}>{guide.title}</button>)}</div>}
                    <div className="assistant-reply-actions"><button className="icon-button" title="Copy answer" aria-label="Copy answer" onClick={() => void copy(item.answer, "Answer")}><Icon name="copy" size={16} /></button></div>
                  </div>}
                </div></div>
              </li>; })}
              {assistantPending && <li className="assistant-pending-exchange"><div className="assistant-message-row user-message"><div className="assistant-question"><span className="sr-only">You</span><p dir="auto">{assistantPendingQuestion}</p></div></div><div className="assistant-message-row reply-message"><span className="assistant-avatar"><Icon name="message" size={18} /></span><p className="assistant-thinking" role="status"><span className="assistant-thinking-dots" aria-hidden="true"><i /><i /><i /></span>Thinking…</p></div></li>}
            </ol>
          </div>
          <div className="assistant-composer-area">
          <div className="assistant-suggestions" aria-label="Suggested questions">{suggestions.map(([question, label]) => <button key={question} disabled={assistantPending} onClick={() => chooseAction({ kind: "editor", editor: { selected: "", text: question } })}>{label}</button>)}</div>
          {!connectionChecking && !connection?.ready && <p className="assistant-connection-error" role="status">{connection?.message || "Could not connect. Try Reconnect, or use Quick guides."}</p>}
          {assistantError && <p className="assistant-request-error" role="alert">{assistantError}</p>}
          {atLimit && <p className="assistant-limit-note" role="status">This chat has 20 answers. Start a new chat to continue; these answers will stay available.</p>}
          {questionTooLong && <p className="inline-error assistant-question-limit" id="assistant-question-limit">Shorten your question to 2,000 characters. You can still save the full draft.</p>}
          {(draftError || bufferError) && <p className="inline-error draft-feedback" role="alert">{draftError || bufferError}</p>}
          <div className="assistant-composer">
            <label className="sr-only" htmlFor="assistant-question-input">Question draft</label>
            <textarea id="assistant-question-input" ref={composer} dir="auto" aria-label="Question draft" aria-describedby={`assistant-privacy-note${questionTooLong ? " assistant-question-limit" : ""}`} name="question-draft" autoComplete="off" value={editor.text} placeholder="Ask AuraCrypt assistant" rows={2} onChange={event => updateEditor({ ...editor, text: event.target.value })} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); void sendQuestion(); } }} />
            {assistantPending ? <button className="assistant-send-button stop" aria-label="Stop request" title="Stop request" onClick={cancelAssistant}><span className="assistant-stop-square" aria-hidden="true" /></button> : <button className="assistant-send-button" aria-label="Ask assistant" title="Ask assistant" disabled={!canSend} onClick={() => void sendQuestion()}><Icon name="send" size={22} /></button>}
          </div>
          <p className="assistant-privacy-note" id="assistant-privacy-note">Questions stay on this computer, but do not type passwords here for extra safety.</p>
          </div>
        </section>
      </div>
      <div className="sr-only" role="status" aria-live="polite">{assistantPending ? "Finding relevant AuraCrypt help. You can stop this request." : assistantError ? "Request not completed. Your question has been kept." : streamingId ? "" : assistantThread.length ? "Answer ready in the conversation." : ""}</div>
      {showDrafts && !pendingAction && !deleting && <Modal title="Saved drafts" wide onClose={() => setShowDrafts(false)}>
        <section className="assistant-drafts-dialog assistant-library" aria-label="Saved questions"><div className="assistant-drafts-heading"><p>Keep questions to send later. Saved drafts stay until you delete them.</p><button className="button" disabled={assistantPending} onClick={() => chooseAction({ kind: "editor", editor: { selected: "", text: "" } })}><Icon name="plus" size={15} /> New draft</button></div>
          <label className="search-field"><Icon name="search" size={16} /><input aria-label="Search drafts" name="draft-search" autoComplete="off" placeholder="Search drafts" value={search} onChange={event => setSearch(event.target.value)} /></label>
          <p className="assistant-drafts-counter" role="status">{search.trim() ? `${matchingDrafts.length} of ${drafts.length} drafts match` : `${drafts.length} of 30 saved`}</p>
          <div className="managed-drafts">{matchingDrafts.map(item => <div key={item.id} className={`draft-list-item ${selectedDraft?.id === item.id ? "selected" : ""}`}><button className="draft-list-copy" disabled={assistantPending} aria-pressed={selectedDraft?.id === item.id} onClick={() => chooseAction({ kind: "editor", editor: { selected: item.id, text: item.draft } })} aria-label={`Edit draft: ${item.title}`}><strong>{item.title}</strong><small>{new Date(item.time).toLocaleDateString()}</small></button><button className="icon-button" aria-label={`Delete draft: ${item.title}`} onClick={() => { setDraftError(""); setDeleting(item); }}><Icon name="shred" size={16} /></button></div>)}
            {!matchingDrafts.length && <div className="draft-empty" role="status"><Icon name={drafts.length ? "search" : "files"} size={24} /><strong>{drafts.length ? "No matching drafts" : "No saved drafts."}</strong><p>{drafts.length ? "Try a different phrase to find your question." : "Questions you save before switching chats appear here."}</p>{search && <button className="text-button" onClick={() => setSearch("")}>Clear search</button>}</div>}
          </div>
          {!selectedDraft && drafts.length >= 30 && <p className="notice warning draft-feedback" role="status">All 30 draft slots are in use. Delete a saved question to make room, or copy this one.</p>}
        </section>
      </Modal>}
      {pendingAction && <Modal title="Save question changes?" onClose={() => { setPendingAction(null); setDraftError(""); }}><p>Your question has unsaved changes. Save them before replacing it or switching chats.</p>{draftError && <p className="inline-error" role="alert">{draftError}</p>}{!canSave && <p className="supporting-text">{!editor.text.trim() ? "An empty question cannot be saved." : "The draft limit is reached. Copy your question or cancel and delete an older draft first."}</p>}<div className="dialog-actions"><button className="button quiet" onClick={() => { setPendingAction(null); setDraftError(""); }}>Cancel</button><button className="button" onClick={() => performAction(pendingAction)}>Discard changes</button><button className="button primary" disabled={!canSave} onClick={() => { if (save()) performAction(pendingAction); }}>Save and continue</button></div></Modal>}
      {deleting && <Modal title="Delete draft" onClose={() => { setDeleting(null); setDraftError(""); }}><p>This removes the saved question:</p><p className="draft-delete-preview">{deleting.draft}</p>{deleting.id === editor.selected && dirty && <p className="notice warning">This also discards the unsaved changes for this question.</p>}{draftError && <p className="inline-error" role="alert">{draftError}</p>}<div className="dialog-actions"><button className="button quiet" onClick={() => { setDeleting(null); setDraftError(""); }}>Cancel</button><button className="button danger" onClick={remove}>Delete draft</button></div></Modal>}
      {clearing && <Modal title={clearing === "all" ? "Clear conversations?" : "Clear this conversation?"} onClose={() => setClearing(null)}><p>{clearing === "all" ? "This removes all chats from this app session. Saved drafts and the question you are writing will stay." : "This removes the answers in this chat. Saved drafts and the question you are writing will stay."}</p><div className="dialog-actions"><button className="button quiet" onClick={() => setClearing(null)}>Cancel</button><button className="button danger" onClick={() => { if (clearing === "all") deleteAssistantChats(); else clearAssistant(); setClearing(null); }}>Clear {clearing === "all" ? "conversations" : "conversation"}</button></div></Modal>}
      {showGuides && <Modal title="Quick guides" wide onClose={() => setShowGuides(false)}><div className="offline-guides assistant-guide-dialog">{([
        { title: "Encrypt and decrypt files", text: "Create or restore a file key in Settings > Security. Add files, review the destination and originals setting, then run the operation. Existing output files are never overwritten. When Keep original files is off, completed originals move to the Recycle Bin after processing succeeds.", page: "encrypt" },
        { title: "Open a separate volume", text: "Choose Open vault and enter either password. Each password opens its own file set. This separates access but does not guarantee concealment of the second volume.", page: "vault" },
        { title: "Understand shredding", text: "Review the exact files and method, then type SHRED to confirm. Shredding is irreversible and cannot guarantee removal from SSD spare blocks, snapshots or backups.", page: "shredding" },
      ] as { title: string; text: string; page: Page }[]).map(item => <details key={item.title}><summary>{item.title}</summary><p>{item.text}</p><button className="text-button" onClick={() => { setShowGuides(false); go(item.page); }}>Open {item.page === "vault" ? "Vault" : item.page === "encrypt" ? "Encrypt" : "Shredding"}</button></details>)}</div></Modal>}
    </>
  );
}
export function SettingsPage() {
  const {
      settings,
      updateSettings,
      vaultDirectory,
      changeVaultFolder,
      request,
      notify,
      settingsSection,
      go,
      openExistingVault,
    } = useWorkspace(),
    [tab, setTab] = useState(settingsSection),
    [copied, setCopied] = useState(""),
    [changingFolder, setChangingFolder] = useState(false),
    [info, setInfo] = useState<{ appVersion: string } | null>(null);
  useEffect(() => {
    setTab(settingsSection);
  }, [settingsSection]);
  useEffect(() => {
    void request<typeof info>("app-info")
      .then(setInfo)
      .catch(() => {});
  }, [request]);
  const sections = [
      { id: "general", label: "General", title: "General" },
      { id: "storage", label: "Storage", title: "Storage" },
      { id: "security", label: "Security", title: "Security & recovery" },
      { id: "about", label: "About", title: "About" },
    ],
    current = sections.find((s) => s.id === tab) ?? sections[0],
    themes: { value: "dark" | "light" | "system"; label: string }[] = [
      { value: "dark", label: "Dark" },
      { value: "light", label: "Light" },
      { value: "system", label: "System" },
    ];
  const action = async (channel: string, ...args: unknown[]) => {
    try {
      await request(channel, ...args);
    } catch (error) {
      notify((error as Error).message);
    }
  };
  const copy = (id: string, text: string) =>
    navigator.clipboard
      .writeText(text)
      .then(() => setCopied(id))
      .catch(() => notify("Could not copy to the clipboard."));
  const changeFolder = async () => {
    setChangingFolder(true);
    try {
      await changeVaultFolder();
    } finally {
      setChangingFolder(false);
    }
  };
  const pick = (id: string) => {
    setTab(id);
    setCopied("");
  };
  return (
    <>
      <header className="page-header">
        <h1 tabIndex={-1}>{current.title}</h1>
      </header>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {sections.map((s) => (
            <button
              type="button"
              key={s.id}
              aria-current={s.id === current.id ? "page" : undefined}
              onClick={() => pick(s.id)}
            >
              {s.label}
            </button>
          ))}
        </nav>
        <div className="settings-content" key={current.id}>
          {current.id === "general" ? (
            <>
              <section className="settings-section" aria-labelledby="ap-h">
                <div className="settings-section-head">
                  <h2 id="ap-h">Appearance</h2>
                  <p>Pick a display mode. System follows your Windows setting.</p>
                </div>
                <div className="theme-cards" role="radiogroup" aria-labelledby="ap-h">
                  {themes.map((t) => {
                    const on = settings.theme === t.value;
                    return (
                      <button
                        type="button"
                        role="radio"
                        aria-checked={on}
                        key={t.value}
                        className="theme-card"
                        onClick={() => updateSettings({ theme: t.value })}
                      >
                        <span className={`theme-preview theme-preview-${t.value}`} aria-hidden="true">
                          <span className="theme-preview-side" />
                          <span className="theme-preview-body">
                            <span />
                            <span />
                            <span />
                          </span>
                        </span>
                        <span className="theme-card-label">
                          {t.label}
                          <span className="radio-dot" aria-hidden="true">
                            {on && <Icon name="check" size={12} />}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
              <section className="settings-section settings-section-rule" aria-labelledby="fh-h">
                <div className="settings-section-head">
                  <h2 id="fh-h">File handling</h2>
                  <p>Readable names and predictable output.</p>
                </div>
                <ul className="settings-list">
                  {[
                    { id: "ext-h", title: "Show file extensions", desc: "Show complete names, such as report.pdf, in file lists.", on: settings.showExtensions, flip: () => updateSettings({ showExtensions: !settings.showExtensions }) },
                    { id: "keep-h", title: "Keep original files", desc: "Turn off to move originals to the Recycle Bin after each successful encryption or decryption.", on: settings.keepOriginals, flip: () => updateSettings({ keepOriginals: !settings.keepOriginals }) },
                  ].map((x) => (
                    <li key={x.id}>
                      <div>
                        <h3 id={x.id}>{x.title}</h3>
                        <p>{x.desc}</p>
                      </div>
                      <button type="button" role="switch" className="switch" aria-checked={x.on} aria-labelledby={x.id} onClick={x.flip}>
                        <span aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="settings-hint">
                  <Icon name="help" size={16} />
                  <p>
                    Keep originals until you’ve checked the output and backed up your file key. If processing fails, originals stay where they are. Files in the Recycle Bin can be restored; to remove one for good, use{" "}
                    <a className="text-link" href="#" onClick={(e) => { e.preventDefault(); go("shredding"); }}>Shred</a>.
                  </p>
                </div>
              </section>
              <UpdateSettings />
            </>
          ) : current.id === "storage" ? (
            <>
              <section className="settings-section" aria-labelledby="df-h">
                <div className="settings-section-head">
                  <h2 id="df-h">Default vault folder</h2>
                  <p>New vault containers are created here. Existing vaults stay where they are and remain listed.</p>
                </div>
                <div className="settings-box">
                  <div className="settings-path">
                    <Icon name="folder" size={18} />
                    <code>{vaultDirectory || "Folder unavailable"}</code>
                  </div>
                  <div className="settings-box-foot">
                    <button type="button" className="button" disabled={!vaultDirectory || changingFolder} onClick={() => void changeFolder()}>
                      <Icon name="folder" size={16} />
                      Change folder
                    </button>
                    <button type="button" className="button" disabled={!vaultDirectory} onClick={() => action("reveal-path", vaultDirectory)}>
                      <Icon name="external" size={16} />
                      Open in File Explorer
                    </button>
                  </div>
                </div>
              </section>
              <section className="settings-section settings-section-rule" aria-labelledby="mv-h">
                <div className="settings-section-head settings-section-head-row">
                  <div>
                    <h2 id="mv-h">Moving a vault</h2>
                    <p>A vault is one container file. Move it like any other file, then tell AuraCrypt where it went.</p>
                  </div>
                  <button type="button" className="button primary" onClick={openExistingVault}>Open existing vault</button>
                </div>
                <ol className="settings-steps">
                  {[
                    ["Close the vault", "A container that is open is locked by Windows."],
                    ["Move the container", "Use File Explorer to put it in its new folder or drive."],
                    ["Open it from there", "Choose Open existing vault and pick the moved file."],
                  ].map(([title, desc], i) => (
                    <li key={title}>
                      <span className="settings-step-n" aria-hidden="true">{i + 1}</span>
                      <h3>{title}</h3>
                      <p>{desc}</p>
                    </li>
                  ))}
                </ol>
                <div className="settings-hint warn">
                  <Icon name="cloud" size={16} />
                  <p><span className="settings-hint-strong">Close a vault before you copy or sync it.</span> OneDrive and similar services can upload a container while it’s open, or keep older copies of it. Check your provider’s version-history settings.</p>
                </div>
              </section>
            </>
          ) : current.id === "security" ? (
            <>
              <KeyManager />
              <section className="settings-section settings-section-rule" aria-labelledby="vp-h">
                <h2 id="vp-h">Vault passwords</h2>
                <div className="settings-hint warn">
                  <Icon name="alert" size={16} />
                  <p>Each vault has its own password, and it can’t be recovered from a file-key backup. Keep a record of it, and back up closed containers separately.</p>
                </div>
                <dl className="settings-facts">
                  <div><dt>Vault encryption</dt><dd>AES-256-XTS · Argon2id</dd></div>
                </dl>
                <details className="settings-details">
                  <summary>Separate volumes: limits and records</summary>
                  <p>Two passwords control two separate file sets. This is not a promise of forensic deniability. Current vault listings do not store type flags or volume-specific activity. External traces, old backups and operating-system records may remain.</p>
                </details>
                <div className="button-row">
                  <button type="button" className="button" onClick={() => go("vault")}>Open a vault</button>
                  <button type="button" className="text-link" onClick={() => action("open-help")}>Read the recovery guide</button>
                </div>
              </section>
            </>
          ) : (
            <>
              <section className="settings-box" aria-labelledby="app-h">
                <div className="about-head">
                  <span className="about-mark" aria-hidden="true"><svg viewBox="0 0 100 100" width="34" height="34" fill="currentColor"><path d="M8 82 43 16h19L27 82Z" /><path d="M63 28 92 82H72l-7.5-14H42Z" /></svg></span>
                  <div>
                    <h2 id="app-h">AuraCrypt</h2>
                    <p>Encrypted vaults and files for Windows.</p>
                  </div>
                </div>
                <dl className="settings-facts settings-facts-flush">
                  <div><dt>Application version</dt><dd>{info?.appVersion || "Unavailable"}</dd></div>
                </dl>
              </section>
              <section className="settings-section" aria-labelledby="help-h">
                <div className="settings-section-head">
                  <h2 id="help-h">Getting help</h2>
                  <p>Start with the user guide that comes with the app. If you report an issue, include the versions above and the steps that cause it.</p>
                </div>
                <div className="settings-hint">
                  <Icon name="lock" size={16} />
                  <p>Never include passwords, key backups or the contents of private files in a report.</p>
                </div>
                <div className="button-row">
                  <button type="button" className="button primary" onClick={() => action("open-help")}>Open user guide</button>
                  <button type="button" className="button" aria-live="polite" disabled={!info?.appVersion} onClick={() => copy("version", `AuraCrypt ${info?.appVersion}`)}>
                    <Icon name={copied === "version" ? "check" : "copy"} size={16} />
                    {copied === "version" ? "Copied" : "Copy version info"}
                  </button>
                </div>
              </section>
              <section className="settings-section settings-section-rule" aria-labelledby="lic-h">
                <h2 id="lic-h">Licenses</h2>
                <p className="settings-lead">AuraCrypt is free software under the GNU General Public License, version 3 or later.</p>
                <div className="settings-license">
                  <div>
                    <h3>WinFsp</h3>
                    <p>Windows File System Proxy · © Bill Zissimopoulos</p>
                  </div>
                  <span className="mono">github.com/winfsp/winfsp</span>
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </>
  );
}
