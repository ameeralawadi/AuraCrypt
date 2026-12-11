/* eslint-disable react-refresh/only-export-components -- Shared workspace context and hooks. */
import {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useRef,
  ReactNode,
} from "react";
export type Page =
  | "dashboard"
  | "vault"
  | "encrypt"
  | "decrypt"
  | "shredding"
  | "ai_assistant"
  | "activity"
  | "settings";
export type FileMode = "encrypt" | "decrypt" | "shredding";
export type Vault = {
  name: string;
  path: string;
  sizeBytes: number;
  deleteToken: string;
  mounted: boolean;
  mountedMode: string;
  readOnly: boolean;
  recoveryPending?: boolean;
  volumeSizeBytes?: number;
  usedBytes?: number;
  fileCount?: number;
  createdAt?: number;
};
export type SelectedFile = { path: string; name: string; size: number; selectionToken: string };
export type KeyState = { exists: boolean; pinEnabled: boolean; backendVersion?: string };
export type AssistantTopic = { id: string; title: string };
export type AssistantGoTo = { page: Page; section: string | null; label: string };
export type AssistantContext = {
  topic: string | null; seen: string[]; offer: string | null; awaiting: "which_password" | null; refused: boolean;
};
export type AssistantExchange = {
  id: string; question: string; answer: string; guideIds: string[]; related?: AssistantTopic[]; createdAt: number;
  kind?: "answer" | "clarify" | "chat" | "refuse" | "off_topic"; lang?: "en" | "ar"; options?: AssistantTopic[]; action?: AssistantGoTo | null; context?: AssistantContext;
};
const assistantPages: Page[] = ["dashboard", "vault", "encrypt", "decrypt", "shredding", "ai_assistant", "activity", "settings"];
const THINKING_MS = 800; // a short, steady pause reads as considered rather than instant or erratic
export type AssistantChat = { id: string; title: string; createdAt: number; exchanges: AssistantExchange[] };
type AssistantSession = { chats: AssistantChat[]; activeId: string };
export type Result = {
  path: string;
  success: boolean;
  message: string;
  output?: string;
  originalDisposition?: "retained" | "recycled" | "retained-warning";
  warning?: string;
};
export type Job = {
  running: boolean;
  action: string;
  current: number;
  total: number;
  message: string;
  results: Result[];
  keepOriginals?: boolean;
};
export type Activity = {
  id: string;
  action: string;
  title: string;
  detail: string;
  time: number;
  success: boolean;
  warning?: boolean;
  page?: Page;
};
export type Message = {
  action?: string;
  status?: string;
  success?: boolean;
  warning?: boolean;
  message?: string;
  path?: string;
  mountedPath?: string;
  mountedMode?: string;
  readOnly?: boolean;
  vaults?: Vault[];
  job?: Job;
  page?: Page;
  update?: UpdateState;
};
/** Mirrors the states in update-service.cjs. */
export type UpdateState = {
  status: "idle" | "checking" | "current" | "unpublished" | "offline" | "available" | "waiting" | "downloading" | "confirm" | "restarting" | "failed";
  current: string;
  version: string;
  percent: number;
  vault: string;
  message: string;
  updated: string;
};
export type DesktopBridge = {
  send: (channel: string, args?: unknown) => void;
  request: <T>(channel: string, ...args: unknown[]) => Promise<T>;
  onMessage: (callback: (raw: string) => void) => () => void;
  takeDroppedPaths: () => string[];
};
declare global {
  interface Window {
    auracrypt?: DesktopBridge;
  }
}
export const desktop = window.auracrypt;
// Passwords leave the page as UTF-8 bytes, zeroed right after sending. (The text field's own string cannot be wiped.)
export const secret = (text: string) => new TextEncoder().encode(text);
function wipeSecrets(args: unknown) {
  if (args && typeof args === "object")
    for (const value of Object.values(args)) if (value instanceof Uint8Array) value.fill(0);
}
export function stored<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") ?? fallback;
  } catch {
    return fallback;
  }
}
export function size(value?: number): string {
  if (value === undefined) return "—";
  if (value === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"],
    index = Math.min(
      4,
      Math.max(0, Math.floor(Math.log(value) / Math.log(1024))),
    );
  return `${(value / 1024 ** index).toLocaleString(undefined, { maximumFractionDigits: index > 1 ? 1 : 0 })} ${units[index]}`;
}
export type Toast = {
  message: string;
  severity: "success" | "warning" | "error";
  title?: string;
  body?: string;
  action?: { label: string; onClick: () => void };
};
// checkUpdates stays undefined, which means off, until the user answers the question or uses the switch.
type Settings = { theme: "dark" | "light" | "system"; showExtensions: boolean; keepOriginals: boolean; checkUpdates?: boolean };
type Workspace = {
  page: Page;
  go: (page: Page) => void;
  createVault: () => void;
  openExistingVault: () => void;
  vaultIntent: "create" | "open" | null;
  clearVaultIntent: () => void;
  online: boolean;
  vaults: Vault[];
  vaultDirectory: string;
  changeVaultFolder: () => Promise<void>;
  message: Message | null;
  activity: Activity[];
  clearActivity: () => void;
  notify: (
    message: string,
    severity?: Toast["severity"],
    details?: { title?: string; body?: string; action?: Toast["action"] },
  ) => void;
  toast: Toast | null;
  settings: Settings;
  updateSettings: (value: Partial<Settings>) => void;
  update: UpdateState;
  send: (channel: string, args?: unknown) => void;
  request: <T>(channel: string, ...args: unknown[]) => Promise<T>;
  job: Job;
  results: Record<FileMode, Job | null>;
  queues: Record<FileMode, SelectedFile[]>;
  setQueue: (mode: FileMode, files: SelectedFile[] | ((current: SelectedFile[]) => SelectedFile[])) => void;
  refresh: () => void;
  settingsSection: string;
  openSecurity: () => void;
  openPage: (page: Page, section?: string | null) => void;
  keyState: KeyState | null;
  keyChecking: boolean;
  keyError: string;
  refreshKey: (force?: boolean) => Promise<KeyState>;
  assistantThread: AssistantExchange[];
  assistantChats: AssistantChat[];
  assistantActiveChatId: string;
  assistantPendingQuestion: string;
  assistantPending: boolean;
  assistantError: string;
  askAssistant: (question: string) => Promise<boolean>;
  cancelAssistant: () => void;
  clearAssistant: () => void;
  newAssistantChat: () => boolean;
  selectAssistantChat: (id: string) => boolean;
  deleteAssistantChats: () => void;
};
const Context = createContext<Workspace | null>(null);
const emptyJob: Job = {
  running: false,
  action: "",
  current: 0,
  total: 0,
  message: "",
  results: [],
};
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [keyState, setKeyState] = useState<KeyState | null>(null);
  const [keyChecking, setKeyChecking] = useState(false);
  const [keyError, setKeyError] = useState("");
  const keyPending = useRef<Promise<KeyState> | null>(null);
  const [assistantSession, setAssistantSession] = useState<AssistantSession>(() => {
    const chat: AssistantChat = { id: crypto.randomUUID(), title: "New chat", createdAt: Date.now(), exchanges: [] };
    return { chats: [chat], activeId: chat.id };
  });
  // The synchronous ref guards same-tick actions and keeps an in-flight reply tied to its chat.
  const assistantSessionRef = useRef(assistantSession);
  const updateAssistantSession = useCallback((session: AssistantSession) => {
    assistantSessionRef.current = session; setAssistantSession(session);
  }, []);
  const assistantThread = assistantSession.chats.find(chat => chat.id === assistantSession.activeId)?.exchanges || [];
  const [assistantPendingQuestion, setAssistantPendingQuestion] = useState("");
  const [assistantPending, setAssistantPending] = useState(false);
  const [assistantError, setAssistantError] = useState("");
  const assistantBusy = useRef(false);
  const assistantStop = useRef<(() => void) | null>(null);
  const [page, setPage] = useState<Page>("dashboard"),
    [vaultIntent, setVaultIntent] = useState<"create" | "open" | null>(null),
    [online, setOnline] = useState(false),
    [vaults, setVaults] = useState<Vault[]>([]),
    [vaultDirectory, setDirectory] = useState(""),
    [message, setMessage] = useState<Message | null>(null),
    [toast, setToast] = useState<Toast | null>(null),
    [activity, setActivity] = useState<Activity[]>(() =>
      stored<Activity[]>("auracrypt_activity", [])
        .filter((item) => !item.action.startsWith("vault_"))
        .map((item) =>
          item.action === "file_job_done"
            ? {
                ...item,
                title: "Earlier file operation",
                detail:
                  "The operation type was not recorded by the earlier version.",
                page: "encrypt" as Page,
              }
            : item,
        ),
    ),
    [settings, setSettings] = useState<Settings>(() => {
      const saved = stored<Settings>("auracrypt_settings", {
        theme: "dark",
        showExtensions: true,
        keepOriginals: true,
      });
      return {
        theme: ["dark", "light", "system"].includes(saved.theme)
          ? saved.theme
          : "dark",
        showExtensions: saved.showExtensions !== false,
        keepOriginals: saved.keepOriginals !== false,
        checkUpdates: typeof saved.checkUpdates === "boolean" ? saved.checkUpdates : undefined,
      };
    }),
    [job, setJob] = useState<Job>(emptyJob),
    [results, setResults] = useState<Record<FileMode, Job | null>>({
      encrypt: null,
      decrypt: null,
      shredding: null,
    }),
    [queues, setQueues] = useState<Record<FileMode, SelectedFile[]>>({
      encrypt: [],
      decrypt: [],
      shredding: [],
    }),
    [settingsSection, setSettingsSection] = useState("general"),
    [update, setUpdate] = useState<UpdateState>({ status: "idle", current: "", version: "", percent: 0, vault: "", message: "", updated: "" });
  const go = useCallback((next: Page) => setPage(next), []);
  const clearVaultIntent = useCallback(() => setVaultIntent(null), []);
  const notify = useCallback(
    (
      text: string,
      severity: Toast["severity"] = "error",
      details?: { title?: string; body?: string; action?: Toast["action"] },
    ) =>
      setToast(
        text || details?.title ? { message: text, severity, ...details } : null,
      ),
    [],
  );
  const refresh = useCallback(() => desktop?.send("vault-list"), []);
  const send = (channel: string, args?: unknown) => {
    try {
      if (desktop) desktop.send(channel, args);
      else notify("Open the desktop app to use this action.");
    } finally {
      wipeSecrets(args);
    }
  };
  const request = useCallback(
    async <T,>(channel: string, ...args: unknown[]): Promise<T> => {
      try {
        if (!desktop) throw Error("This action requires the desktop app.");
        return desktop.request<T>(channel, ...args);
      } finally {
        args.forEach(wipeSecrets);
      }
    },
    [],
  );
  const changeVaultFolder = useCallback(async () => {
    try {
      const folder = await request<string | null>("vault-folder-change");
      if (folder) {
        setDirectory(folder);
        notify("Vault folder changed.", "success");
      }
    } catch (error) {
      notify(
        (error as Error).message?.replace(/^Error invoking remote method 'vault-folder-change': (?:Error: )?/, "") ||
          "Could not change the vault folder. Try again.",
      );
    }
  }, [request, notify]);
  const refreshKey = useCallback((force = false): Promise<KeyState> => {
    if (keyPending.current && !force) return keyPending.current;
    setKeyChecking(true);
    const pending = request<KeyState>("key-state");
    keyPending.current = pending;
    void pending.then((value) => {
      if (keyPending.current !== pending) return;
      setKeyState(value);
      setKeyError("");
    }, (error: Error) => {
      if (keyPending.current !== pending) return;
      setKeyState(null);
      setKeyError(error.message || "Could not check your file key. Try again.");
    }).finally(() => {
      if (keyPending.current !== pending) return;
      keyPending.current = null;
      setKeyChecking(false);
    });
    return pending;
  }, [request]);
  const askAssistant = useCallback(async (text: string) => {
    if (assistantBusy.current) return false;
    const session = assistantSessionRef.current;
    const chat = session.chats.find(item => item.id === session.activeId);
    if (!chat) return false;
    if (chat.exchanges.length >= 20) {
      setAssistantError("This chat has reached 20 answers. Start a new chat to continue; these answers will stay here."); return false;
    }
    const question = text.trim();
    if (!question || question.length > 2000) {
      setAssistantError("Use a question of up to 2,000 characters."); return false;
    }
    const createdAt = Date.now();
    assistantBusy.current = true; setAssistantPending(true); setAssistantError(""); setAssistantPendingQuestion(question);
    try {
      const priorGuideIds = chat.exchanges[chat.exchanges.length - 1]?.guideIds || [];
      const context = chat.exchanges[chat.exchanges.length - 1]?.context;
      const started = performance.now();
      const stopped = new Promise<never>((_, reject) => { assistantStop.current = () => reject(new Error("Request stopped. Your question has been kept.")); });
      const answer = await Promise.race([request<Omit<AssistantExchange, "id" | "question" | "createdAt">>("assistant-ask", { question, priorGuideIds, ...(context ? { context } : {}) }), stopped]);
      await Promise.race([new Promise(resolve => setTimeout(resolve, Math.max(0, THINKING_MS - (performance.now() - started)))), stopped]);
      const action = answer.action && assistantPages.includes(answer.action.page) ? answer.action : null;
      const current = assistantSessionRef.current;
      updateAssistantSession({ ...current, chats: current.chats.map(item => item.id === chat.id ? {
        ...item, title: item.exchanges.length ? item.title : question.slice(0, 80),
        exchanges: [...item.exchanges, { id: crypto.randomUUID(), question, answer: answer.answer, guideIds: answer.guideIds, related: answer.related,
          kind: answer.kind, lang: answer.lang === "ar" ? "ar" : "en", options: answer.options, action, context: answer.context, createdAt }],
      } : item) });
      return true;
    } catch (error) {
      const message = (error as Error).message || "The assistant could not answer. Your question has been kept.";
      setAssistantError(message.replace(/^Error invoking remote method 'assistant-ask': (?:Error: )?/, ""));
      return false;
    } finally { assistantStop.current = null; assistantBusy.current = false; setAssistantPending(false); setAssistantPendingQuestion(""); }
  }, [request, updateAssistantSession]);
  const cancelAssistant = useCallback(() => {
    if (!assistantBusy.current) return;
    assistantStop.current?.(); // answering has no side effects, so the window simply stops waiting
    void request("assistant-cancel").catch(() => undefined);
  }, [request]);
  const clearAssistant = useCallback(() => {
    if (assistantBusy.current) return;
    const session = assistantSessionRef.current;
    updateAssistantSession({ ...session, chats: session.chats.map(chat => chat.id === session.activeId ? { ...chat, title: "New chat", exchanges: [] } : chat) });
    setAssistantError("");
  }, [updateAssistantSession]);
  const selectAssistantChat = useCallback((id: string) => {
    if (assistantBusy.current || !assistantSessionRef.current.chats.some(chat => chat.id === id)) return false;
    updateAssistantSession({ ...assistantSessionRef.current, activeId: id }); setAssistantError(""); return true;
  }, [updateAssistantSession]);
  const newAssistantChat = useCallback(() => {
    if (assistantBusy.current) return false;
    const session = assistantSessionRef.current;
    const empty = session.chats.find(chat => !chat.exchanges.length);
    if (empty) return selectAssistantChat(empty.id);
    if (session.chats.length >= 30) {
      setAssistantError("All 30 session chat slots are in use. Clear conversations when you are ready to make room."); return false;
    }
    const chat: AssistantChat = { id: crypto.randomUUID(), title: "New chat", createdAt: Date.now(), exchanges: [] };
    updateAssistantSession({ chats: [chat, ...session.chats], activeId: chat.id }); setAssistantError(""); return true;
  }, [selectAssistantChat, updateAssistantSession]);
  const deleteAssistantChats = useCallback(() => {
    if (assistantBusy.current) return;
    const chat: AssistantChat = { id: crypto.randomUUID(), title: "New chat", createdAt: Date.now(), exchanges: [] };
    updateAssistantSession({ chats: [chat], activeId: chat.id }); setAssistantError("");
  }, [updateAssistantSession]);
  useEffect(() => { void refreshKey().catch(() => {}); }, [refreshKey]);
  useEffect(() => {
    // Keep the fixed accent key readable by the saved pre-review build too.
    localStorage.setItem("auracrypt_settings", JSON.stringify({...settings,accent:'#3ad2ad'}));
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const theme =
        settings.theme === "system"
          ? media.matches
            ? "dark"
            : "light"
          : settings.theme;
      document.documentElement.dataset.theme = theme;
      document.documentElement.style.setProperty(
        "--accent",
        theme === "light" ? "#087f67" : "#3ad2ad",
      );
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [settings]);
  useEffect(() => {
    localStorage.setItem("auracrypt_activity", JSON.stringify(activity));
  }, [activity]);
  useEffect(() => {
    // Stop retaining volume-type flags and historical volume-specific records.
    localStorage.removeItem("auracrypt_vault_meta");
  }, []);
  useEffect(() => {
    if (!desktop) return;
    const remove = desktop.onMessage((raw) => {
      try {
        const m = JSON.parse(raw) as Message;
        setMessage(m);
        if (m.status === "ready" || (m.action === "status" && m.success))
          setOnline(true);
        if (m.action === "backend_status") {
          setOnline(!!m.success);
          if (!m.success)
            setVaults((list) =>
              list.map((v) => ({ ...v, mounted: false, mountedMode: "" })),
            );
        }
        // From the tray menu. An open dialog blocks navigation, as it does for the sidebar.
        if (m.action === "open_page" && m.page && !document.querySelector('[aria-modal="true"]')) setPage(m.page);
        if (m.action === "update_state" && m.update) setUpdate(m.update);
        if (m.action === "vault_list" && m.vaults) setVaults(m.vaults);
        if (m.job) {
          setJob(m.job);
          if (
            m.action === "file_job_done" &&
            ["encrypt", "decrypt", "shredding"].includes(m.job.action)
          )
            setResults((old) => ({ ...old, [m.job!.action]: m.job! }));
        }
        if (m.action === "file_job_done" && m.job) {
          if (["encrypt", "decrypt", "shredding"].includes(m.job.action)) {
            const removed = new Set(
              m.job.results
                .filter((item) => item.success && (m.job!.action === "shredding" || item.originalDisposition === "recycled"))
                .map((item) => item.path),
            );
            setQueues((old) => ({
              ...old,
              [m.job!.action]: old[m.job!.action as FileMode].filter(
                (item) => !removed.has(item.path),
              ),
            }));
          }
          const j = m.job,
            done = j.results.filter((r) => r.success).length,
            verb =
              j.action === "encrypt"
                ? "Encryption"
                : j.action === "decrypt"
                  ? "Decryption"
                  : "Shredding";
          setActivity((list) =>
            [
              {
                id: crypto.randomUUID(),
                action: j.action,
                title: `${verb} ${m.success && !m.warning ? "completed" : "needs attention"}`,
                detail: `${done} of ${j.total} ${j.total === 1 ? "file" : "files"} completed${m.success ? "" : `; ${j.total - done} failed`}${m.warning ? ". Review the warnings in the results." : ""}`,
                time: Date.now(),
                success: m.success !== false,
                warning: m.warning === true,
                page: j.action as Page,
              },
              ...list,
            ].slice(0, 100),
          );
        }
        // Vault activity is session-only: do not persist paths, volume types, or password mode.
        if (
          m.action?.startsWith("vault_") &&
          [
            "vault_created",
            "vault_mounted",
            "vault_dismounted",
            "vault_deleted",
            "vault_shutdown",
          ].includes(m.action)
        )
          refresh();
        if (
          m.message &&
          m.action &&
          [
            "vault_created",
            "vault_mounted",
            "vault_dismounted",
            "vault_deleted",
            "vault_shutdown",
            "error",
            "file_job_done",
          ].includes(m.action)
        )
          notify(m.message, m.success === false ? "error" : m.warning ? "warning" : "success");
      } catch {
        notify(
          "Could not read the app response. Restart AuraCrypt and try again.",
        );
      }
    });
    request<{ online: boolean; vaultDirectory: string }>("vault-state")
      .then((state) => {
        if (state) {
          setOnline(state.online);
          setDirectory(state.vaultDirectory);
        }
      })
      .catch(() => notify("Could not connect to the vault engine."));
    request<Job>("file-job-state")
      .then((value) => {
        if (value) {
          setJob(value);
          if (value.action && !value.running)
            setResults((old) => ({ ...old, [value.action]: value }));
        }
      })
      .catch(() => {});
    request<UpdateState>("update-state")
      .then((value) => {
        setUpdate(value);
        if (value.updated)
          notify("All vaults are locked.", "success", {
            title: `Updated to ${value.updated}`,
            action: { label: "What’s new", onClick: () => void request("update-notes") },
          });
        // The only automatic network request in AuraCrypt: once per start, and only with the switch on.
        if (stored<Partial<Settings>>("auracrypt_settings", {}).checkUpdates === true) void request("update-check");
      })
      .catch(() => {});
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => {
      remove();
      clearInterval(timer);
    };
  }, [refresh, request, notify]);
  return (
    <Context.Provider
      value={{
        page,
        go,
        createVault: () => {
          setPage("vault");
          setVaultIntent("create");
        },
        openExistingVault: () => {
          setPage("vault");
          setVaultIntent("open");
        },
        vaultIntent,
        clearVaultIntent,
        online,
        vaults,
        vaultDirectory,
        changeVaultFolder,
        message,
        activity,
        clearActivity: () => setActivity([]),
        notify,
        toast,
        settings,
        update,
        updateSettings: (value) => setSettings((old) => ({ ...old, ...value })),
        send,
        request,
        keyState,
        keyChecking,
        keyError,
        refreshKey,
        assistantThread,
        assistantChats: assistantSession.chats,
        assistantActiveChatId: assistantSession.activeId,
        assistantPendingQuestion,
        assistantPending,
        assistantError,
        askAssistant,
        cancelAssistant,
        clearAssistant,
        newAssistantChat,
        selectAssistantChat,
        deleteAssistantChats,
        job,
        results,
        queues,
        setQueue: (mode, files) =>
          setQueues((old) => ({ ...old, [mode]: typeof files === "function" ? files(old[mode]) : files })),
        refresh,
        settingsSection,
        openSecurity: () => {
          setSettingsSection("security");
          setPage("settings");
        },
        openPage: (next, section) => {
          if (next === "settings" && section) setSettingsSection(section);
          setPage(next);
        },
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useWorkspace() {
  const value = useContext(Context);
  if (!value) throw Error("Workspace context is missing");
  return value;
}
