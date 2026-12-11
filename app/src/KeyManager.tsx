import { useState, useEffect } from "react";
import { Modal } from "./Modal";
import { secret, useWorkspace } from "./workspace";
export type { KeyState } from "./workspace";
import { PasswordStrength } from "./PasswordStrength";
export function KeyManager() {
  const { request, notify, keyState: state, refreshKey } = useWorkspace(),
    [mode, setMode] = useState<
      "export" | "import" | "verify" | "create" | null
    >(null),
    [pin, setPin] = useState(""),
    [password, setPassword] = useState(""),
    [confirm, setConfirm] = useState(""),
    [ack, setAck] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [result, setResult] = useState(""),
    [touched, setTouched] = useState({ password: false, confirm: false });
  const needsPassword = mode === "export" || mode === "import";
  const passwordIssue = !password ? "Enter the backup password to continue."
    : password.includes("\0") ? "Use a backup password without null characters."
      : password.length > 1024 ? "Use a backup password of up to 1024 characters."
        : mode === "export" && Array.from(password).length < 12 ? "Use a backup password of at least 12 characters." : "";
  const passwordInvalid = needsPassword && Boolean(passwordIssue);
  const confirmInvalid = mode === "export" && password !== confirm;
  const pinInvalid = !/^\d{0,8}$/.test(pin);
  const showPasswordError = touched.password && passwordInvalid;
  const showConfirmError = (touched.confirm || Boolean(confirm)) && confirmInvalid;
  const blockedReason = pinInvalid
    ? "Use only digits for the desktop PIN, or leave it blank when no PIN is enabled."
    : passwordInvalid
      ? passwordIssue
      : confirmInvalid
        ? "Confirm the same backup password to continue."
        : mode === "import" && !ack
          ? "Confirm that you have protected any existing file key before restoring."
          : "";
  const refresh = () =>
    refreshKey(true)
      .then(() => { setError(""); })
      .catch((e) => setError(e.message));
  useEffect(() => {
    void refreshKey()
      .catch((e) => setError(e.message));
  }, [refreshKey]);
  const start = (next: typeof mode) => {
    setMode(next);
    setPin("");
    setPassword("");
    setConfirm("");
    setAck(false);
    setError("");
    setResult("");
    setTouched({ password: false, confirm: false });
  };
  const close = () => {
    if (busy) return;
    setMode(null); setPin(""); setPassword(""); setConfirm(""); setError("");
  };
  const execute = async () => {
    if (!mode || busy || blockedReason) return;
    setBusy(true);
    setError("");
    try {
      const response = await request<{ path?: string } | boolean | null>(
        `key-${mode}`,
        { pin, password: secret(password), confirmed: ack },
      );
      if (response === null) return;
      const message =
        mode === "export"
          ? `Encrypted key backup saved. Keep its password${state?.pinEnabled ? " and the desktop PIN" : ""} safe.`
          : mode === "import"
            ? "File key restored. Verify it, then decrypt a known file to check your setup."
            : mode === "verify"
              ? "File key verified for this Windows account."
              : "File key created. Save an encrypted backup before relying on it.";
      setResult(message);
      await refresh();
      setMode(null);
      setPin("");
      setPassword("");
      setConfirm("");
      notify(message, "success");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <section id="key" className="settings-section" aria-labelledby="key-h">
        <div className="settings-section-head-row">
          <h2 id="key-h">File key</h2>
          {/* TODO: key-state reports only exists/pinEnabled. Show "Created <date> · <backup state>" once the API exposes them. */}
          {state === null && !error && <span className="settings-meta" role="status">Checking file key…</span>}
        </div>
        <p className="settings-lead">
          Every encrypted file needs this key. It’s protected by your Windows account, so back it up before reinstalling Windows or switching accounts.
        </p>
        {state?.exists === false && (
          <div className="settings-box key-empty">
            <div>
              <h3>No file key on this PC yet</h3>
              <p>New here? Create one. Used AuraCrypt before? Restore your .acbackup so your old files open.</p>
            </div>
            <div className="button-row">
              <button type="button" className="button" onClick={() => start("import")}>Restore from backup</button>
              <button type="button" className="button primary" onClick={() => start("create")}>Create file key</button>
            </div>
          </div>
        )}
        {state?.exists && (
          <>
            <ol className="settings-list key-steps">
              <li>
                <span className="settings-step-n" aria-hidden="true">1</span>
                <div>
                  <h3>Back up the file key</h3>
                  <p>Saves an encrypted .acbackup file, locked with a password you choose.</p>
                </div>
                <button type="button" className="button primary" onClick={() => start("export")}>Back up</button>
              </li>
              <li>
                <span className="settings-step-n" aria-hidden="true">2</span>
                <div>
                  <h3>Check the key opens</h3>
                  <p>Confirms this Windows account can unlock the file key.</p>
                </div>
                <button type="button" className="button" onClick={() => start("verify")}>Verify file key</button>
              </li>
              <li>
                <span className="settings-step-n" aria-hidden="true">3</span>
                <div>
                  <h3>Keep a copy off this PC</h3>
                  <p>A USB drive or another device. Not the folder you encrypt.</p>
                </div>
                {/* TODO: no API remembers where the backup was saved, so there is no "Show backup file" action yet. */}
              </li>
            </ol>
            <div className="key-restore-row">
              <p>Covers file encryption only, not vault passwords. Restore from an <span className="mono">.acbackup</span> file.</p>
              <button type="button" className="button quiet" onClick={() => start("import")}>Restore from backup</button>
            </div>
          </>
        )}
        {result && <p className="inline-success" role="status">{result}</p>}
        {error && !mode && (
          <div className="inline-error" role="alert">{error} <button type="button" className="text-button" onClick={refresh}>Check again</button></div>
        )}
      </section>
      {mode && (
        <Modal
          title={
            mode === "export"
              ? "Back up file key"
              : mode === "import"
                ? "Restore file key"
                : mode === "create"
                  ? "Create file key"
                  : "Verify file key"
          }
          busy={busy}
          onClose={close}
        >
          <div className="key-form">
            <p>
              {mode === "export"
                ? "Choose a new password of at least 12 characters. Once the backup leaves this PC, this password is its only protection. It cannot be recovered if lost."
                : mode === "import"
                  ? "Restore a password-protected backup. If another key is present, back it up first: files encrypted with that key still require it. The previous Windows-protected key is also archived before replacement."
                  : mode === "create"
                    ? "Create a file-encryption key protected by your Windows account. This cannot recover files encrypted with a different key."
                    : `Check that the current Windows account${state?.pinEnabled ? " and desktop PIN" : ""} can unlock the file key.`}
            </p>
            {(mode === "export" || mode === "import") && (
              <label className="field" htmlFor="key-backup-password">
                <span id="key-backup-password-label">Backup password</span>
                <input
                  data-initial-focus
                  id="key-backup-password"
                  name="backup-password"
                  aria-labelledby="key-backup-password-label"
                  type="password"
                  aria-invalid={showPasswordError || undefined}
                  aria-describedby={`key-backup-password-hint${mode === "export" ? " key-backup-password-strength" : ""}${showPasswordError ? " key-backup-password-error" : ""}`}
                  autoComplete={
                    mode === "export" ? "new-password" : "current-password"
                  }
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onBlur={() => setTouched((value) => ({ ...value, password: true }))}
                />
                <small id="key-backup-password-hint">
                    {mode === "export" ? "Choose a password for this backup, separate from your vault passwords." : "Enter the password used when this backup was saved."}
                </small>
                  {mode === "export" && <PasswordStrength value={password} id="key-backup-password-strength" />}
                  {showPasswordError && <small id="key-backup-password-error" className="field-error">{passwordIssue}</small>}
              </label>
            )}
            {mode === "export" && (
              <label className="field" htmlFor="key-backup-confirm">
                <span id="key-backup-confirm-label">Confirm backup password</span>
                <input
                  type="password"
                  id="key-backup-confirm"
                  name="backup-password-confirmation"
                  aria-labelledby="key-backup-confirm-label"
                  aria-invalid={showConfirmError || undefined}
                  aria-describedby={showConfirmError ? "key-backup-confirm-error" : undefined}
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  onBlur={() => setTouched((value) => ({ ...value, confirm: true }))}
                />
                {showConfirmError && (
                  <small className="field-error" id="key-backup-confirm-error">
                    Backup passwords must match.
                  </small>
                )}
              </label>
            )}
            {/* Shown only when the current key has a PIN; new keys never do. */}
            {state?.pinEnabled && (
            <label className="field" htmlFor="key-desktop-pin">
              <span id="key-desktop-pin-label">
                Desktop PIN
              </span>
              <input
                type="password"
                id="key-desktop-pin"
                name="desktop-pin"
                aria-labelledby="key-desktop-pin-label"
                aria-invalid={pinInvalid || undefined}
                aria-describedby={`key-desktop-pin-hint${pinInvalid ? " key-desktop-pin-error" : ""}`}
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                value={pin}
                onChange={(e) => setPin(e.target.value)}
              />
              <small id="key-desktop-pin-hint">{mode === "import" ? "Most keys have no PIN. Leave this blank unless the backed-up key used one." : "Up to 8 digits."}</small>
              {pinInvalid && <small className="field-error" id="key-desktop-pin-error">Use only digits for the desktop PIN.</small>}
            </label>
            )}
            {mode === "import" && (
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={ack}
                  onChange={(e) => setAck(e.target.checked)}
                />
                I have backed up any existing file key, or do not need it. Restore
                the selected backup and its original PIN.
              </label>
            )}
            {error && (
              <div className="inline-error" role="alert">
                {error}
              </div>
            )}
            {blockedReason && <p className="supporting-text key-form-feedback" role="status">{blockedReason}</p>}
            <div className="dialog-actions">
              <button
                className="button quiet"
                disabled={busy}
                onClick={close}
              >
                Cancel
              </button>
              <button
                className="button primary"
                disabled={busy || Boolean(blockedReason)}
                onClick={execute}
              >
                {busy
                  ? "Working…"
                  : mode === "export"
                    ? "Choose backup destination"
                    : mode === "import"
                      ? "Choose backup to restore"
                      : mode === "create"
                        ? "Create file key"
                        : "Verify file key"}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
