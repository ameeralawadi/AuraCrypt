import { useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Icon } from "../Icons";
import { stored, useWorkspace, Page } from "../workspace";
import { Modal } from "../Modal";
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
  let statusLabel = "AuraCrypt assistant · loading model";
  if (connectionChecking) statusLabel = "Connecting…";
  else if (!connection?.ready) statusLabel = "Assistant unavailable";
  else if (connection.model === "unavailable") statusLabel = "AuraCrypt assistant · keyword matching";
  let liveStatus = "";
  if (assistantPending) liveStatus = "Finding relevant AuraCrypt help. You can stop this request.";
  else if (assistantError) liveStatus = "Request not completed. Your question has been kept.";
  else if (!streamingId && assistantThread.length) liveStatus = "Answer ready in the conversation.";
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
            <div className="assistant-service-status" role="status">{(connectionChecking || !connection?.ready || connection.model === "unavailable" || connection.model === "loading") && <><span className={`assistant-status-dot ${connection?.ready ? "ready" : ""}`} aria-hidden="true" /><span>{statusLabel}</span></>}</div>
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
      <div className="sr-only" role="status" aria-live="polite">{liveStatus}</div>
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
