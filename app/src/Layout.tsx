import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Icon, IconName } from "./Icons";
import { useWorkspace, Page, Toast } from "./workspace";
import { Titlebar } from "./Titlebar";
import { AppLogo } from "./AppLogo";
import { DashboardWidgets } from "./DashboardWidgets";
import { EncryptedVaults } from "./EncryptedVaults";
import { FileTools } from "./FileTools";
import { UpdateCard, UpdateDialog } from "./Updates";
import { ActivityPage } from "./pages/ActivityPage";
import { Assistant } from "./pages/AssistantPage";
import { SettingsPage } from "./pages/SettingsPage";

type NavEntry = { page: Page; label: string; icon: IconName };

const mainNav: NavEntry[] = [
  { page: "dashboard", label: "Dashboard", icon: "dashboard" },
  { page: "vault", label: "Vaults", icon: "shield" },
  { page: "encrypt", label: "Encrypt & decrypt", icon: "lock" },
  { page: "shredding", label: "Shred", icon: "shred" },
];

const helpNav: NavEntry[] = [
  { page: "ai_assistant", label: "Assistant", icon: "message" },
  { page: "activity", label: "Activity", icon: "activity" },
];

const isNavActive = (item: Page, page: Page) =>
  item === page || (item === "encrypt" && page === "decrypt");

export function Layout() {
  const { page, go, online, toast, notify, refresh, vaults, send } =
    useWorkspace();
  const main = useRef<HTMLElement>(null);
  const nav = useRef<HTMLElement>(null);
  const [highlightTop, setHighlightTop] = useState<number | null>(null);

  const mountedVault = vaults.find((vault) => vault.mounted);
  const mountedPath = mountedVault?.path;
  const [seenMount, setSeenMount] = useState<Record<string, number>>({});
  const [clock, setClock] = useState(() => Date.now());

  const [shownToast, setShownToast] = useState<Toast | null>(null);
  const [toastClosing, setToastClosing] = useState(false);
  const [toastPaused, setToastPaused] = useState(false);
  const lastToast = useRef<Toast | null>(null);
  const closeToken = useRef(0);
  const toastFocus = useRef(false);

  useEffect(() => {
    if (page === "dashboard" || page === "vault") refresh();
  }, [page, refresh]);

  useEffect(() => {
    main.current?.scrollTo({ top: 0 });
    const heading = main.current?.querySelector<HTMLElement>("h1");
    if (heading) {
      if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    }
  }, [page]);

  const measureHighlight = useCallback(() => {
    const active = nav.current?.querySelector<HTMLElement>(
      '.nav-item[aria-current="page"]',
    );
    if (active) setHighlightTop(active.offsetTop);
  }, []);

  useLayoutEffect(() => {
    measureHighlight();
  }, [page, measureHighlight]);

  useEffect(() => {
    const onResize = () => measureHighlight();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [measureHighlight]);

  useEffect(() => {
    setSeenMount((previous) => {
      const next: Record<string, number> = {};
      let changed = false;
      for (const vault of vaults) {
        if (!vault.mounted) continue;
        const seen = previous[vault.path];
        next[vault.path] = seen ?? Date.now();
        if (seen === undefined) changed = true;
      }
      if (!changed && Object.keys(previous).length === Object.keys(next).length) {
        return previous;
      }
      return next;
    });
  }, [vaults]);

  useEffect(() => {
    if (!mountedPath) return;
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, [mountedPath]);

  useEffect(() => {
    if (!toast || toast === lastToast.current) return;
    lastToast.current = toast;
    closeToken.current += 1;
    toastFocus.current = false;
    setToastPaused(false);
    setShownToast(toast);
    setToastClosing(false);
  }, [toast]);

  const dismissToast = useCallback(() => {
    const token = (closeToken.current += 1);
    setToastClosing(true);
    window.setTimeout(() => {
      if (token !== closeToken.current) return;
      setShownToast(null);
      setToastClosing(false);
      lastToast.current = null;
      notify("");
    }, 240);
  }, [notify]);

  useEffect(() => {
    if (!shownToast || toastPaused || toastClosing) return;
    const timer = window.setTimeout(dismissToast, 4500);
    return () => window.clearTimeout(timer);
  }, [shownToast, toastPaused, toastClosing, dismissToast]);

  const openMinutes = mountedVault
    ? Math.max(
        0,
        Math.floor(
          (clock - (seenMount[mountedVault.path] ?? clock)) / 60000,
        ),
      )
    : 0;

  const renderNav = (items: NavEntry[]) =>
    items.map((item) => {
      const active = isNavActive(item.page, page);
      return (
        <button
          key={item.page}
          type="button"
          className="nav-item"
          onClick={() => go(item.page)}
          aria-current={active ? "page" : undefined}
        >
          <Icon name={item.icon} size={18} />
          <span>{item.label}</span>
        </button>
      );
    });

  const toastTitle = shownToast ? shownToast.title ?? shownToast.message : "";
  const toastBody =
    shownToast && shownToast.body
      ? shownToast.body
      : shownToast &&
          shownToast.title &&
          shownToast.message &&
          shownToast.message !== shownToast.title
        ? shownToast.message
        : undefined;

  return (
    <div className="app-shell">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          main.current?.focus();
        }}
      >
        Skip to content
      </a>
      <Titlebar />
      <aside className="sidebar">
        <a
          className="brand"
          href="#"
          draggable={false}
          aria-label="AuraCrypt, go to dashboard"
          onClick={(event) => {
            event.preventDefault();
            go("dashboard");
          }}
        >
          <AppLogo />
        </a>

        <nav className="sidebar-nav" aria-label="Main" ref={nav}>
          <span
            className="nav-highlight"
            aria-hidden="true"
            style={
              highlightTop === null
                ? { opacity: 0 }
                : { transform: `translateY(${highlightTop}px)` }
            }
          />
          <div className="nav-group">{renderNav(mainNav)}</div>
          <div className="nav-group">
            <p className="nav-group-label">Help</p>
            {renderNav(helpNav)}
          </div>
          <div className="nav-group nav-settings">
            {renderNav([
              { page: "settings", label: "Settings", icon: "settings" },
            ])}
          </div>
        </nav>

        <div className="sidebar-foot">
          {!online && (
            <div
              className="engine-offline"
              role="status"
              aria-live="polite"
            >
              <div className="engine-offline-row">
                <Icon name="alert" size={16} />
                <span>Engine offline</span>
              </div>
              <small>Restart AuraCrypt to reconnect.</small>
            </div>
          )}
          {mountedVault ? (
            <section className="vault-status" aria-label="Open vault">
              <div className="vault-status-head">
                <span className="chip chip-open">
                  <span
                    className="chip-dot chip-ping"
                    aria-hidden="true"
                  />
                  Open
                </span>
                <span className="vault-status-drive">Drive V:</span>
              </div>
              <div className="vault-status-body">
                <span
                  className="vault-status-name"
                  title={mountedVault.name}
                >
                  {mountedVault.name}
                </span>
                <span className="vault-status-meta">
                  Open for {openMinutes} min
                </span>
              </div>
              <button
                type="button"
                className="button vault-lock"
                onClick={() => send("vault-dismount")}
              >
                <Icon name="lock" size={14} />
                Lock vault
              </button>
            </section>
          ) : (
            <p className="vault-locked-note">
              <Icon name="lock" size={16} />
              All vaults locked
            </p>
          )}
          <UpdateCard />
        </div>
      </aside>

      <main
        id="main-content"
        tabIndex={-1}
        ref={main}
        className={`main-workspace page-${page}`}
      >
        {/* Encrypt and Decrypt share a container so switching modes slides the toggle instead of re-entering the page. */}
        <div className="page-container page-enter" key={page === "decrypt" ? "encrypt" : page}>
          {page === "dashboard" ? (
            <DashboardWidgets />
          ) : page === "vault" ? (
            <EncryptedVaults />
          ) : page === "encrypt" ||
            page === "decrypt" ||
            page === "shredding" ? (
            <FileTools key={page} mode={page} />
          ) : page === "ai_assistant" ? (
            <Assistant />
          ) : page === "activity" ? (
            <ActivityPage />
          ) : (
            <SettingsPage />
          )}
        </div>
      </main>

      <UpdateDialog />
      {shownToast && (
        <div
          className={`toast ${toastClosing ? "toast-out" : "ac-toast"}`}
          role={shownToast.severity === "error" ? "alert" : "status"}
          aria-live={shownToast.severity === "error" ? "assertive" : "polite"}
          onMouseEnter={() => setToastPaused(true)}
          onMouseLeave={() => {
            if (!toastFocus.current) setToastPaused(false);
          }}
          onFocus={() => {
            toastFocus.current = true;
            setToastPaused(true);
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              toastFocus.current = false;
              setToastPaused(false);
            }
          }}
        >
          <span
            className={`toast-icon toast-icon-${shownToast.severity}`}
            aria-hidden="true"
          >
            {shownToast.severity === "success" ? (
              <Icon name="check" size={13} />
            ) : (
              "!"
            )}
          </span>
          <div className="toast-body">
            <p className="toast-title">{toastTitle}</p>
            {toastBody && <p className="toast-line">{toastBody}</p>}
            {shownToast.action && (
              <button
                type="button"
                className="toast-action"
                onClick={() => {
                  shownToast.action?.onClick();
                  dismissToast();
                }}
              >
                {shownToast.action.label}
              </button>
            )}
          </div>
          <button
            type="button"
            className="toast-dismiss"
            aria-label="Dismiss notification"
            onClick={dismissToast}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
