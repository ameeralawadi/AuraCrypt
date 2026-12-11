import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icons";
import { Modal } from "./Modal";
import { desktop, Message, secret, size, useWorkspace, Vault } from "./workspace";
import { validateVault, VaultDraft } from "./vaultValidation";
import { PasswordStrength } from "./PasswordStrength";
import "./vaults.css";

const blank: VaultDraft = {
  type: "standard",
  name: "",
  capacity: "10",
  primary: "",
  primaryConfirm: "",
  hidden: "",
  hiddenConfirm: "",
  recovery: false,
  separation: false,
};

function useDialogFocus(open: boolean, busy: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const busyRef = useRef(busy);
  const closeRef = useRef(close);
  busyRef.current = busy;
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const background = document.querySelector(".app-shell") as HTMLElement | null;
    const wasInert = background?.inert || false;
    if (background) background.inert = true;
    const node = ref.current;
    const focusable = () =>
      Array.from(
        node?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],[tabindex="0"]',
        ) || [],
      ).filter((el) => el.getClientRects().length > 0);
    (
      node?.querySelector<HTMLElement>("[data-initial-focus]:not(:disabled)") ||
      focusable()[0] ||
      node
    )?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!busyRef.current) closeRef.current();
      }
      if (event.key === "Tab") {
        const items = focusable(),
          first = items[0],
          last = items[items.length - 1];
        if (!first) {
          event.preventDefault();
          node?.focus();
        } else if (
          event.shiftKey &&
          (document.activeElement === first ||
            !node?.contains(document.activeElement))
        ) {
          event.preventDefault();
          last.focus();
        } else if (
          !event.shiftKey &&
          (document.activeElement === last ||
            !node?.contains(document.activeElement))
        ) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      if (background) background.inert = wasInert;
      if (previous?.isConnected) previous.focus();
    };
  }, [open]);
  return ref;
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  error,
  showStrength = false,
  autoComplete = "new-password",
  initialFocus = false,
  invalid = false,
  describedBy,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  showStrength?: boolean;
  autoComplete?: string;
  initialFocus?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className={`field ${error || invalid ? "error" : ""}`}>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div className="password-control">
        <input
          id={id}
          name={id}
          data-initial-focus={initialFocus || undefined}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={!!(error || invalid)}
          aria-describedby={
            [
              showStrength ? `${id}-strength` : "",
              error ? `${id}-error` : "",
              describedBy || "",
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
        />
        <button
          type="button"
          className="text-button"
          aria-label={`${visible ? "Hide" : "Show"} ${label.toLowerCase()}`}
          aria-pressed={visible}
          onClick={() => setVisible(!visible)}
        >
          {visible ? "Hide" : "Show"}
        </button>
      </div>
      {showStrength && <PasswordStrength value={value} id={`${id}-strength`} />}
      {error && (
        <small id={`${id}-error`} className="field-error">
          {error}
        </small>
      )}
    </div>
  );
}

const titles = [
  "What kind of vault?",
  "Name it and pick a size",
  "Set the vault password",
  "Check and create",
];
const nextLabels = [
  "Next",
  "Next",
  "Next",
  "Create vault",
];

function createdDate(vault: Vault) {
  return vault.createdAt
    ? new Date(vault.createdAt).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : "—";
}

export function EncryptedVaults() {
  const {
    vaults,
    online,
    vaultDirectory,
    send,
    request,
    notify,
    refresh,
    vaultIntent,
    clearVaultIntent,
  } = useWorkspace();
  const [wizard, setWizard] = useState(false),
    [step, setStep] = useState(1),
    [draft, setDraft] = useState<VaultDraft>(blank),
    [errors, setErrors] = useState<Record<string, string>>({}),
    [focusAttempt, setFocusAttempt] = useState(0),
    [savedAck, setSavedAck] = useState(false),
    [creating, setCreating] = useState(false),
    [formError, setFormError] = useState(""),
    [target, setTarget] = useState<Vault | null>(null),
    [password, setPassword] = useState(""),
    [opening, setOpening] = useState(false),
    [unlockError, setUnlockError] = useState(""),
    [deleting, setDeleting] = useState<Vault | null>(null),
    [deleteName, setDeleteName] = useState(""),
    [deleteBusy, setDeleteBusy] = useState(false),
    [deleteError, setDeleteError] = useState("");

  const launchWizard = () => {
    setWizard(true);
    setStep(1);
    setDraft({ ...blank });
    setErrors({});
    setSavedAck(false);
    setFormError("");
  };
  const closeWizard = () => {
    if (creating) return;
    setWizard(false);
    setDraft({ ...blank });
    setSavedAck(false);
  };
  const wizardRef = useDialogFocus(wizard, creating, closeWizard);
  const mounted = useRef(true);
  useEffect(() => () => {
    mounted.current = false;
  }, []);

  useEffect(() => {
    if (vaultIntent === "create") {
      // Open the wizard once the page has finished sliding in, so the transition doesn't play behind it.
      const pageIn = document.querySelector(".page-enter")?.getAnimations() ?? [];
      void Promise.all(pageIn.map((a) => a.finished.catch(() => undefined))).then(() => {
        if (!mounted.current) return;
        setWizard(true);
        setStep(1);
        setDraft({ ...blank });
        setErrors({});
        setSavedAck(false);
        setFormError("");
      });
    }
    if (vaultIntent === "open")
      void request<Vault | null>("vault-import")
        .then((vault) => {
          if (vault) {
            refresh();
            setTarget(vault);
            setPassword("");
            setUnlockError("");
          }
        })
        .catch((error) => notify(error.message));
    if (vaultIntent) clearVaultIntent();
  }, [vaultIntent, clearVaultIntent, request, refresh, notify]);
  useEffect(
    () =>
      desktop?.onMessage((raw) => {
        const m = JSON.parse(raw) as Message;
        if (m.action === "vault_created") {
          setCreating(false);
          if (m.success) {
            setWizard(false);
            setDraft({ ...blank });
            setSavedAck(false);
          } else
            setFormError(
              m.message ||
                "Could not create this vault. Check the name and available disk space.",
            );
        }
        if (m.action === "vault_mounted") {
          setOpening(false);
          if (m.success) {
            setTarget(null);
            setPassword("");
            setUnlockError("");
          } else
            setUnlockError(
              m.message ||
                "Could not open the vault. Check the password and try again.",
            );
        }
        if (m.action === "backend_status" && !m.success) {
          setCreating(false);
          setOpening(false);
          setFormError("Engine disconnected. Restart AuraCrypt and try again.");
        }
      }),
    [],
  );
  useLayoutEffect(() => {
    if (!wizard || !focusAttempt) return;
    // Run once at the failed submission's commit, before a new keystroke can
    // change which field is invalid. Deferred focusing can steal later input.
    wizardRef.current
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
  }, [focusAttempt, wizard, wizardRef]);
  const update = <K extends keyof VaultDraft>(key: K, value: VaultDraft[K]) => {
    setDraft((old) => ({ ...old, [key]: value }));
    setErrors((old) => ({ ...old, [key]: "" }));
  };
  const valid = (number: number) =>
    !Object.keys(validateVault(draft, number)).length;
  const move = (next: number) => {
    if (next < step) {
      setStep(next);
      setErrors({});
      return;
    }
    for (let number = 1; number < next; number++) {
      const issues = validateVault(draft, number);
      if (Object.keys(issues).length) {
        setStep(number);
        setErrors(issues);
        setFocusAttempt((attempt) => attempt + 1);
        return;
      }
    }
    setErrors({});
    setStep(next);
  };
  const destination = `${vaultDirectory.replace(/[\\/]+$/, "")}\\${draft.name.trim() || "Vault name"}.vault`,
    bytes = Number(draft.capacity) * 1024 ** 3,
    acksOk =
      draft.recovery &&
      savedAck &&
      (draft.type !== "separate" || draft.separation);
  const open = (vault: Vault) => {
    setTarget(vault);
    setPassword("");
    setUnlockError("");
  };
  const existing = async () => {
    try {
      const vault = await request<Vault | null>("vault-import");
      if (vault) {
        refresh();
        open(vault);
      }
    } catch (error) {
      notify((error as Error).message);
    }
  };
  const create = () => {
    if (!valid(2) || !valid(3)) {
      move(4);
      return;
    }
    setCreating(true);
    setFormError("");
    send("vault-create", {
      name: draft.name.trim(),
      sizeGB: Number(draft.capacity),
      isDeniable: draft.type === "separate",
      primaryPassword: secret(draft.primary),
      hiddenPassword: secret(draft.type === "separate" ? draft.hidden : ""),
    });
  };
  const remove = async () => {
    if (!deleting || deleteName !== deleting.name) return;
    setDeleteBusy(true);
    setDeleteError("");
    try {
      await request("vault-delete", {
        path: deleting.path,
        name: deleteName,
        token: deleting.deleteToken,
      });
      setDeleting(null);
      setDeleteName("");
      refresh();
      notify("Vault moved to the Recycle Bin.", "success");
    } catch (error) {
      setDeleteError((error as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };
  const active = vaults.find((v) => v.mounted);

  const stepIndex = creating ? 4 : step - 1;
  const stepMeta = [
    {
      label: "Vault type",
      sub: draft.type === "standard" ? "Standard" : "Separate volumes",
    },
    {
      label: "Name & size",
      sub: draft.name.trim()
        ? `${draft.name.trim()} · ${draft.capacity || "?"} GB`
        : "",
    },
    { label: "Password", sub: valid(3) ? "Set" : "" },
    { label: "Review", sub: "" },
  ];
  const stepLabel = creating ? "Creating" : `Step ${step} of 4`;
  const title = creating ? `Creating ${draft.name.trim()}` : titles[step - 1];
  const review = [
    {
      k: "Type",
      v: draft.type === "standard" ? "Standard" : "Separate volumes",
    },
    { k: "File", v: `${draft.name.trim()}.vault` },
    { k: "Capacity", v: size(bytes) },
    { k: "Encryption", v: "AES-256-XTS · Argon2id" },
    { k: "Location", v: vaultDirectory || "—" },
  ];

  return (
    <div className="vault-page">
      <header className="page-header">
        <div>
          <h1 tabIndex={-1}>Encrypted containers</h1>
          <p>Each vault opens as a drive. One can be open at a time.</p>
        </div>
        {vaults.length > 0 && (
          <div className="page-header-actions">
            <button className="button" onClick={existing}>
              Open existing vault
            </button>
            <button className="button primary" onClick={launchWizard}>
              <Icon name="plus" size={16} />
              Create vault
            </button>
          </div>
        )}
      </header>

      {!online && (
        <div className="banner warn" role="alert">
          <Icon name="alert" size={16} />
          <p className="banner-body">
            Engine disconnected. Restart AuraCrypt before opening a vault.
          </p>
        </div>
      )}

      {active && (
        <div
          className={`vault-status-banner ${active.recoveryPending || active.readOnly ? "warn" : ""}`}
          role={active.recoveryPending ? "alert" : "status"}
        >
          <p>
            <span className="vault-status-dot" aria-hidden="true" />
            <span>
              <strong>
                {active.recoveryPending
                  ? "Vault paused after a storage error"
                  : `${active.name} is open as drive V:.`}
              </strong>{" "}
              {active.recoveryPending
                ? "AuraCrypt kept the pending changes in memory. Check the storage connection, then retry Lock. Keep AuraCrypt running until closing succeeds."
                : active.readOnly
                  ? "This vault is open read-only. Copy its files into a new vault to keep editing."
                  : "Save and close open files before you lock it."}
            </span>
          </p>
          <button
            type="button"
            className="button"
            disabled={active.recoveryPending}
            onClick={() => send("vault-open-drive")}
          >
            Show in File Explorer
          </button>
        </div>
      )}

      <section aria-labelledby="vault-list-h" className="vault-section">
        {vaults.length > 0 && (
          <div className="vault-section-head">
            <h2 id="vault-list-h">
              Your vaults <span className="vault-count">{vaults.length}</span>
            </h2>
            <span className="vault-section-note">
              One volume can be open at a time
            </span>
          </div>
        )}

        {vaults.length === 0 ? (
          <div className="vault-empty">
            <div className="vault-empty-card">
              <div className="vault-illustration" aria-hidden="true">
                <div className="vault-file">
                  <span className="vault-file-line" />
                  <span className="vault-file-line vault-file-line-short" />
                  <span className="vault-file-label">.vault</span>
                </div>
                <svg
                  className="vault-arrow"
                  width="28"
                  height="14"
                  viewBox="0 0 28 14"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M1 7h24M20 2l5 5-5 5" />
                </svg>
                <div className="vault-drive">
                  <svg
                    width="30"
                    height="30"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M4 6h16v12H4zM4 14h16M7 16.5h2" />
                  </svg>
                  <span>V:</span>
                </div>
              </div>
              <div className="vault-empty-copy">
                <h2>Make your first vault</h2>
                <p>
                  A vault is one encrypted file. Enter its password and it opens
                  as drive V:, like a USB stick. Lock it and it's an unreadable
                  file again.
                </p>
                <div className="vault-empty-actions">
                  <button className="button primary" onClick={launchWizard}>
                    <Icon name="plus" size={16} />
                    Create vault
                  </button>
                  <button className="button" onClick={existing}>
                    I already have one
                  </button>
                </div>
              </div>
            </div>

            <ol aria-label="How a vault works" className="vault-howto">
              {[
                {
                  n: "01",
                  title: "Create",
                  desc: "Pick a name, a size and a password. AuraCrypt writes one encrypted container file.",
                },
                {
                  n: "02",
                  title: "Open",
                  desc: "Enter the password. The vault shows up as drive V: in File Explorer.",
                },
                {
                  n: "03",
                  title: "Lock",
                  desc: "When you’re done, lock it. Everything inside is encrypted again.",
                },
              ].map((item) => (
                <li key={item.n}>
                  <span className="vault-howto-n">{item.n}</span>
                  <h3>{item.title}</h3>
                  <p>{item.desc}</p>
                </li>
              ))}
            </ol>

            <p className="vault-inline-warn">
              <Icon name="alert" size={16} />
              <span>
                <strong>Vault passwords can't be reset.</strong> Your file-key
                backup doesn't cover them, so keep a record somewhere safe.
              </span>
            </p>
          </div>
        ) : (
          <div className="vault-list">
            {vaults.map((v) => {
              const isPaused = !!v.recoveryPending;
              const isOpen = v.mounted;
              const total = v.volumeSizeBytes ?? v.sizeBytes;
              const used = v.usedBytes ?? 0;
              const usage = total
                ? Math.min(100, Math.max(0, Math.round((used / total) * 100)))
                : 0;
              return (
                <article
                  key={v.path}
                  className={`vault-card ${isOpen ? "is-open" : ""} ${
                    isPaused ? "is-paused" : ""
                  }`}
                >
                  {isOpen && <div className="ac-unlock" aria-hidden="true" />}
                  <div className="vault-card-head">
                    <span className="vault-card-icon" aria-hidden="true">
                      <Icon
                        name={isPaused ? "alert" : isOpen ? "unlock" : "lock"}
                        size={18}
                      />
                    </span>
                    <div className="vault-card-main">
                      <div className="vault-card-title-row">
                        <h3 className="vault-card-name" title={v.name}>
                          {v.name}
                        </h3>
                        {isPaused ? (
                          <span className="chip chip-attention">
                            <span
                              className="chip-dot vault-dot-warn"
                              aria-hidden="true"
                            />
                            Paused
                          </span>
                        ) : isOpen ? (
                          <span className="chip chip-open">
                            <span
                              className="chip-dot chip-ping"
                              aria-hidden="true"
                            />
                            Open on V:
                          </span>
                        ) : (
                          <span className="chip chip-locked">
                            <span
                              className="chip-dot vault-dot-muted"
                              aria-hidden="true"
                            />
                            Locked
                          </span>
                        )}
                      </div>
                      <code className="vault-card-path" title={v.path}>
                        {v.path}
                      </code>
                    </div>
                    <div className="vault-card-actions">
                      {isOpen ? (
                        <>
                          <button
                            type="button"
                            className="button"
                            disabled={!online || isPaused}
                            onClick={() => send("vault-open-drive")}
                          >
                            Show files
                          </button>
                          <button
                            type="button"
                            className="button primary"
                            disabled={!online}
                            onClick={() => send("vault-dismount")}
                          >
                            <Icon name="lock" size={14} />
                            Lock
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="button"
                            disabled={!online}
                            onClick={() => {
                              setDeleting(v);
                              setDeleteName("");
                              setDeleteError("");
                            }}
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            className="button primary"
                            disabled={!online}
                            onClick={() => open(v)}
                          >
                            <Icon name="unlock" size={14} />
                            Open
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <dl className="vault-stats">
                    {isOpen ? (
                      <>
                        <div className="vault-stat">
                          <dt>Used</dt>
                          <dd>
                            {size(v.usedBytes)} of {size(total)}
                          </dd>
                          <div
                            className="progress ok vault-usage"
                            role="progressbar"
                            aria-label="Vault usage"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={usage}
                          >
                            <span
                              className="ac-bar"
                              style={{ width: `${usage}%` }}
                            />
                          </div>
                        </div>
                        <div className="vault-stat">
                          <dt>Files</dt>
                          <dd>{v.fileCount ?? "—"}</dd>
                        </div>
                        <div className="vault-stat">
                          <dt>Created</dt>
                          <dd>{createdDate(v)}</dd>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="vault-stat">
                          <dt>Container size</dt>
                          <dd>{size(v.sizeBytes)}</dd>
                        </div>
                        <div className="vault-stat">
                          <dt>Encryption</dt>
                          <dd>{v.readOnly ? "Read-only" : "AES-256-XTS"}</dd>
                        </div>
                        <div className="vault-stat">
                          <dt>Created</dt>
                          <dd>{createdDate(v)}</dd>
                        </div>
                      </>
                    )}
                  </dl>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {vaults.length > 0 && (
        <details className="vault-guide">
          <summary>
            Passwords, separate volumes and compatibility
            <span aria-hidden="true">+</span>
          </summary>
          <div className="vault-guide-body">
            <p>
              Vault passwords can't be reset, and your file-key backup doesn't
              cover them. Keep a record and back up closed containers.
            </p>
            <p>
              A separate-volumes vault holds a second volume in a quarter of the
              container. It separates files by password; it isn't forensic
              deniability.
            </p>
            <p>
              Vaults use AES-256-XTS, with the password protected by
              Argon2id.
            </p>
          </div>
        </details>
      )}

      {wizard &&
        createPortal(
          <div
            className="vault-wizard-backdrop ac-overlay"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && !creating)
                closeWizard();
            }}
          >
            <div
              className="vault-wizard ac-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="vault-wizard-title"
              ref={wizardRef}
              tabIndex={-1}
              aria-busy={creating}
            >
              <aside className="vault-wizard-rail">
                <h2 id="vault-wizard-title">Create vault</h2>
                <ol className="vault-stepper">
                  {stepMeta.map((meta, i) => {
                    const done = i < stepIndex,
                      current = i === stepIndex;
                    return (
                      <li
                        key={meta.label}
                        className={done ? "done" : undefined}
                        aria-current={current ? "step" : undefined}
                      >
                        <span className="vault-step-mark" aria-hidden="true">
                          {done ? <Icon name="check" size={12} /> : i + 1}
                        </span>
                        <span className="vault-step-copy">
                          <span className="vault-step-label">{meta.label}</span>
                          {done && meta.sub && (
                            <span className="vault-step-sub">{meta.sub}</span>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ol>
                <p className="vault-wizard-format">
                  AES-256-XTS · Argon2id
                </p>
              </aside>

              <div className="vault-wizard-main">
                <div className="vault-wizard-top">
                  <p className="vault-step-count">{stepLabel}</p>
                  <button
                    type="button"
                    className="icon-button vault-wizard-close"
                    aria-label="Close"
                    onClick={closeWizard}
                    disabled={creating}
                  >
                    <Icon name="close" size={18} />
                  </button>
                </div>

                <div className="vault-wizard-body">
                  <h3 className="vault-wizard-title">{title}</h3>

                  {creating ? (
                    <>
                      <div
                        className="vault-creating ac-step"
                        role="status"
                        aria-live="polite"
                      >
                        <div className="vault-creating-head">
                          <span>Writing the encrypted container</span>
                          <span
                            className="ac-spin vault-spinner"
                            aria-hidden="true"
                          />
                        </div>
                        <ul className="vault-creating-steps">
                          <li>
                            <Icon name="check" size={16} />
                            Keys derived from your password
                          </li>
                          <li className="vault-creating-current">
                            <span
                              className="ac-spin vault-spinner"
                              aria-hidden="true"
                            />
                            Writing the encrypted container
                          </li>
                          <li className="vault-creating-pending">
                            <span
                              className="vault-pending-dot"
                              aria-hidden="true"
                            />
                            Formatting the volume
                          </li>
                        </ul>
                      </div>
                      <p className="vault-note ac-step">
                        Keep AuraCrypt open. You can keep using your PC.
                      </p>
                    </>
                  ) : step === 1 ? (
                    <>
                      <div
                        className="ac-step vault-type-group"
                        role="radiogroup"
                        aria-label="Vault type"
                      >
                        {(
                          [
                            {
                              id: "standard" as const,
                              label: "Standard vault",
                              desc: "One password opens one encrypted volume. The right choice for most people.",
                            },
                            {
                              id: "separate" as const,
                              label: "Separate volumes",
                              desc: "Two passwords, each opening its own volume inside the same container.",
                            },
                          ]
                        ).map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            role="radio"
                            aria-checked={draft.type === t.id}
                            data-initial-focus={
                              draft.type === t.id || undefined
                            }
                            className="radio-card vault-type-card"
                            onClick={() => update("type", t.id)}
                          >
                            <span
                              className="vault-type-ring"
                              aria-hidden="true"
                            />
                            <span className="vault-type-copy">
                              <span className="vault-type-title">
                                {t.label}
                              </span>
                              <span className="vault-type-desc">
                                {t.desc}
                              </span>
                            </span>
                          </button>
                        ))}
                      </div>
                      <p className="vault-note ac-step">
                        Separate volumes is password-based separation, not
                        forensic deniability. A quarter of the container is
                        reserved for the second volume.
                      </p>
                    </>
                  ) : step === 2 ? (
                    <>
                      <div className="ac-step vault-row">
                        <div
                          className={`field vault-name-field ${errors.name ? "error" : ""}`}
                        >
                          <label className="field-label" htmlFor="vault-name">
                            Vault name
                          </label>
                          <input
                            data-initial-focus
                            id="vault-name"
                            value={draft.name}
                            onChange={(e) => update("name", e.target.value)}
                            aria-invalid={!!errors.name}
                            aria-describedby={
                              errors.name ? "vault-name-error" : undefined
                            }
                          />
                          {errors.name && (
                            <small id="vault-name-error" className="field-error">
                              {errors.name}
                            </small>
                          )}
                        </div>
                        <div
                          className={`field vault-size-field ${errors.capacity ? "error" : ""}`}
                        >
                          <label
                            className="field-label"
                            htmlFor="vault-capacity"
                          >
                            Container size
                          </label>
                          <div className="vault-size-control">
                            <input
                              id="vault-capacity"
                              type="number"
                              min={1}
                              max={500}
                              value={draft.capacity}
                              onChange={(e) =>
                                update("capacity", e.target.value)
                              }
                              aria-invalid={!!errors.capacity}
                              aria-describedby="vault-capacity-hint vault-capacity-error"
                            />
                            <div className="vault-size-stepper">
                              {([1, -1] as const).map((delta) => (
                                <button
                                  key={delta}
                                  type="button"
                                  tabIndex={-1}
                                  aria-label={delta > 0 ? "Increase size" : "Decrease size"}
                                  onClick={() =>
                                    update(
                                      "capacity",
                                      String(Math.min(500, Math.max(1, Math.round(Number(draft.capacity) || 0) + delta))),
                                    )
                                  }
                                >
                                  <Icon name="chevron" size={12} style={{ transform: `rotate(${delta > 0 ? -90 : 90}deg)` }} />
                                </button>
                              ))}
                            </div>
                            <span aria-hidden="true">GB</span>
                          </div>
                          <small id="vault-capacity-hint" className="field-hint">
                            1 to 500 GB
                          </small>
                          {errors.capacity && (
                            <small
                              id="vault-capacity-error"
                              className="field-error"
                            >
                              {errors.capacity}
                            </small>
                          )}
                        </div>
                      </div>
                      <div className="ac-step vault-destination">
                        <p className="field-label">Destination</p>
                        <div className="vault-path-box">
                          <code title={destination}>{destination}</code>
                        </div>
                        <p className="vault-note">
                          If this folder is synced (OneDrive and similar), lock
                          the vault before it uploads.
                        </p>
                      </div>
                    </>
                  ) : step === 3 ? (
                    <>
                      <div className="banner warn ac-step">
                        <Icon name="alert" size={16} />
                        <p className="banner-body">
                          <span className="banner-title">
                            Lost vault passwords can't be reset.
                          </span>{" "}
                          Your file-key backup doesn't cover them.
                        </p>
                      </div>
                      <div className="ac-step">
                        <PasswordField
                          id="primary-password"
                          label="Password"
                          value={draft.primary}
                          onChange={(v) => update("primary", v)}
                          error={errors.primary}
                          showStrength
                        />
                      </div>
                      <div className="ac-step">
                        <PasswordField
                          id="primary-confirm"
                          label="Confirm password"
                          value={draft.primaryConfirm}
                          onChange={(v) => update("primaryConfirm", v)}
                          error={errors.primaryConfirm}
                        />
                      </div>
                      {draft.type === "separate" && (
                        <>
                          <div className="ac-step">
                            <PasswordField
                              id="second-password"
                              label="Second password"
                              value={draft.hidden}
                              onChange={(v) => update("hidden", v)}
                              error={errors.hidden}
                              showStrength
                            />
                          </div>
                          <div className="ac-step">
                            <PasswordField
                              id="second-confirm"
                              label="Confirm second password"
                              value={draft.hiddenConfirm}
                              onChange={(v) =>
                                update("hiddenConfirm", v)
                              }
                              error={errors.hiddenConfirm}
                            />
                          </div>
                        </>
                      )}
                      <div className="ac-step vault-acks">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={draft.recovery}
                          className="check-row"
                          onClick={() => update("recovery", !draft.recovery)}
                        >
                          <span className="check-box" aria-hidden="true">
                            {draft.recovery && <Icon name="check" size={11} />}
                          </span>
                          I understand a lost vault password can’t be
                          recovered.
                        </button>
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={savedAck}
                          className="check-row"
                          onClick={() => setSavedAck(!savedAck)}
                        >
                          <span className="check-box" aria-hidden="true">
                            {savedAck && <Icon name="check" size={11} />}
                          </span>
                          I’ve saved this password somewhere safe.
                        </button>
                        {draft.type === "separate" && (
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={draft.separation}
                            className="check-row"
                            onClick={() =>
                              update("separation", !draft.separation)
                            }
                          >
                            <span className="check-box" aria-hidden="true">
                              {draft.separation && (
                                <Icon name="check" size={11} />
                              )}
                            </span>
                            I understand separate volumes don't guarantee
                            concealment.
                          </button>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <dl className="ac-step vault-review">
                        {review.map((row) => (
                          <div key={row.k} className="vault-review-row">
                            <dt>{row.k}</dt>
                            <dd>{row.v}</dd>
                          </div>
                        ))}
                      </dl>
                      <p className="vault-note ac-step">
                        A small part of the container is reserved for its
                        header. Creating a {size(bytes)} vault takes about a
                        minute.
                      </p>
                    </>
                  )}

                  {formError && !creating && (
                    <div className="banner bad ac-step" role="alert">
                      <Icon name="alert" size={16} />
                      <p className="banner-body">{formError}</p>
                    </div>
                  )}
                </div>

                {!creating && (
                  <div className="vault-wizard-footer">
                    <button
                      type="button"
                      className="vault-cancel"
                      onClick={closeWizard}
                    >
                      Cancel
                    </button>
                    <div className="vault-wizard-buttons">
                      {step > 1 && (
                        <button
                          type="button"
                          className="button"
                          onClick={() => move(step - 1)}
                        >
                          Back
                        </button>
                      )}
                      {step < 4 ? (
                        <button
                          type="button"
                          className="button primary"
                          disabled={step === 3 && !acksOk}
                          onClick={() => move(step + 1)}
                        >
                          {nextLabels[step - 1]}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="button primary"
                          disabled={!online || !valid(2) || !valid(3)}
                          onClick={create}
                        >
                          Create vault
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}

      {target && (
        <Modal
          title={`Open ${target.name}`}
          onClose={() => {
            setTarget(null);
            setPassword("");
          }}
          busy={opening}
        >
          <div className="vault-dialog-body">
            <code className="vault-dialog-path">{target.path}</code>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!password || opening) return;
                if (password.includes("\0")) {
                  setUnlockError(
                    "Enter a password without null characters.",
                  );
                  return;
                }
                setOpening(true);
                setUnlockError("");
                send("vault-mount", {
                  path: target.path,
                  password: secret(password),
                  mode: "auto",
                });
              }}
            >
              <PasswordField
                id="vault-password"
                label="Password"
                value={password}
                onChange={setPassword}
                error={undefined}
                invalid={!!unlockError}
                describedBy={unlockError ? "unlock-error" : undefined}
                autoComplete="current-password"
                initialFocus
              />
              {unlockError && (
                <div id="unlock-error" className="banner bad" role="alert">
                  <Icon name="alert" size={16} />
                  <p className="banner-body">
                    <span className="banner-title">
                      That password didn't open {target.name}.
                    </span>{" "}
                    {unlockError} Check Caps Lock and the keyboard language,
                    then try again.
                  </p>
                </div>
              )}
              <p className="vault-note">
                Either password opens its matching volume. The vault opens as
                drive V:. Lock it from the sidebar when you’re done.
              </p>
              <div className="vault-dialog-actions">
                <button
                  type="button"
                  className="button quiet"
                  onClick={() => {
                    setTarget(null);
                    setPassword("");
                  }}
                  disabled={opening}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="button primary"
                  disabled={!online || !password || opening}
                >
                  {opening ? "Opening…" : "Open vault"}
                </button>
              </div>
            </form>
          </div>
        </Modal>
      )}

      {deleting && (
        <Modal
          title={`Delete ${deleting.name}?`}
          onClose={() => setDeleting(null)}
          busy={deleteBusy}
        >
          <div className="vault-dialog-body">
            <code className="vault-dialog-path">{deleting.path}</code>
            <ul className="vault-delete-list">
              <li>
                <Icon name="shred" size={16} />
                The container file moves to the Recycle Bin
              </li>
              <li>
                <Icon name="folder" size={16} />
                Every file inside it goes with it · {size(deleting.sizeBytes)}
              </li>
              <li>
                <Icon name="refresh" size={16} />
                You can restore it from the Recycle Bin until it's emptied
              </li>
            </ul>
            <div className="field">
              <label className="field-label" htmlFor="delete-confirm">
                Type <span className="mono">{deleting.name}</span> to confirm
              </label>
              <input
                id="delete-confirm"
                data-initial-focus
                autoComplete="off"
                className="mono-input"
                value={deleteName}
                onChange={(e) => setDeleteName(e.target.value)}
              />
            </div>
            {deleteError && (
              <div className="banner bad" role="alert">
                <Icon name="alert" size={16} />
                <p className="banner-body">{deleteError}</p>
              </div>
            )}
            <div className="vault-dialog-actions">
              <button
                type="button"
                className="button quiet"
                onClick={() => setDeleting(null)}
                disabled={deleteBusy}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button destructive"
                disabled={deleteName !== deleting.name || deleteBusy}
                onClick={remove}
              >
                {deleteBusy ? "Deleting…" : "Delete vault"}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
