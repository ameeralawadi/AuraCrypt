import { DragEvent, useEffect, useRef, useState } from "react";
import { Icon } from "./Icons";
import { Modal } from "./Modal";
import {
  desktop,
  FileMode,
  Job,
  SelectedFile,
  size,
  Toast,
  useWorkspace,
} from "./workspace";
import "./files.css";

const units = (count: number) => (count === 1 ? "file" : "files");
// FileTools remounts per mode, so remember the last one to slide the mode switch from it.
let lastMode: FileMode | null = null;

export function FileTools({ mode }: { mode: FileMode }) {
  const {
      request,
      notify,
      job,
      results,
      queues,
      setQueue,
      settings,
      updateSettings,
      openSecurity,
      keyState,
      keyChecking,
      keyError,
      refreshKey,
      go,
    } = useWorkspace(),
    [passes, setPasses] = useState<3 | 7>(() =>
      sessionStorage.getItem("auracrypt_shred_passes") === "7" ? 7 : 3,
    ),
    [pin, setPin] = useState(""),
    [dragging, setDragging] = useState(false),
    [confirming, setConfirming] = useState(false),
    [confirmation, setConfirmation] = useState(""),
    [error, setError] = useState(""),
    [showKeyProgress, setShowKeyProgress] = useState(false),
    [hiddenResult, setHiddenResult] = useState<Job | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [slideMode] = useState(() => lastMode !== null && lastMode !== mode && lastMode !== "shredding");
  useEffect(() => { lastMode = mode; }, [mode]);
  const pendingRun = useRef(false);
  const resultsRef = useRef<HTMLElement>(null);
  const toastContext = useRef({ mode, passes, notify, go, request });
  toastContext.current = { mode, passes, notify, go, request };

  useEffect(() => {
    if (mode === "encrypt" || mode === "decrypt")
      void refreshKey().catch(() => {});
  }, [refreshKey, mode]);
  useEffect(() => {
    setShowKeyProgress(false);
    if (!keyChecking || keyState || mode === "shredding") return;
    const timer = setTimeout(() => setShowKeyProgress(true), 400);
    return () => clearTimeout(timer);
  }, [keyChecking, keyState, mode]);
  const files = queues[mode],
    result = results[mode],
    total = files.reduce((sum, file) => sum + file.size, 0),
    working = job.running || submitting,
    isShred = mode === "shredding";

  useEffect(() => {
    setHiddenResult(null);
  }, [result]);

  useEffect(() => {
    if (!result || !pendingRun.current) return;
    pendingRun.current = false;
    const ctx = toastContext.current;
    const done = result.results.filter((item) => item.success).length;
    const failed = result.total - done;
    const warning = result.results.find((item) => item.warning)?.warning;
    const shred = ctx.mode === "shredding";
    const verb =
      ctx.mode === "encrypt"
        ? "encrypted"
        : ctx.mode === "decrypt"
          ? "decrypted"
          : "shredded";
    const title = failed
      ? `${done} of ${result.total} files ${verb}`
      : `${done} ${units(done)} ${verb}`;
    let body: string;
    if (warning) body = warning;
    else if (shred)
      body = failed
        ? `${failed} ${units(failed)} couldn’t be removed. Review ${failed === 1 ? "it" : "them"} below.`
        : `Overwritten ${ctx.passes} times, then deleted. They can’t be recovered.`;
    else if (ctx.mode === "decrypt")
      body = failed
        ? failed === 1
          ? "1 file isn’t an encrypted file. Review it below."
          : `${failed} files aren’t encrypted files. Review them below.`
        : "Restored beside the encrypted copies.";
    else
      body = failed
        ? `${failed} ${units(failed)} couldn’t be encrypted. Review ${failed === 1 ? "it" : "them"} below.`
        : "Encrypted copies are saved beside the originals.";
    const showInFolder = (target: string) => {
      void ctx.request("reveal-path", target).catch((e) =>
        ctx.notify((e as Error).message),
      );
    };
    const output = result.results.find(
      (item) => item.success && item.output,
    )?.output;
    const action = shred
      ? { label: "View in Activity", onClick: () => ctx.go("activity") }
      : ctx.mode === "decrypt" || failed
        ? {
            label: "Review",
            onClick: () => resultsRef.current?.scrollIntoView(),
          }
        : {
            label: "Show in folder",
            onClick: () => output && showInFolder(output),
          };
    const severity: Toast["severity"] =
      done === 0 ? "error" : failed || warning ? "warning" : "success";
    ctx.notify("", severity, { title, body, action });
  }, [result]);

  const add = (items: SelectedFile[]) => {
    setQueue(mode, (current) => [
      ...new Map(
        [...current, ...items].map((file) => [file.path, file]),
      ).values(),
    ]);
    setError("");
  };
  const pick = async () => {
    try {
      add(await request<SelectedFile[]>("files-pick", { mode }));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const drop = async (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (working) return;
    try {
      add(
        await request<SelectedFile[]>(
          "files-add",
          desktop?.takeDroppedPaths() || [],
        ),
      );
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const run = async () => {
    if (!files.length || working) return;
    setSubmitting(true);
    pendingRun.current = true;
    try {
      setError("");
      await request("files-run", {
        action: mode,
        paths: files.map((file) => file.path),
        selectionTokens: files.map((file) => file.selectionToken),
        passes,
        pin,
        keepOriginals: settings.keepOriginals,
        confirmed: mode !== "shredding" || confirmation === "SHRED",
      });
      setPin("");
      setConfirming(false);
      setConfirmation("");
    } catch (e) {
      pendingRun.current = false;
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };
  const retry = (path: string) => {
    if (working || !files.some((file) => file.path === path)) return;
    if (mode === "shredding") setConfirming(true);
    else void run();
  };
  const reveal = async (path: string) => {
    try {
      await request("reveal-path", path);
    } catch (e) {
      notify((e as Error).message);
    }
  };
  const displayName = (name: string) =>
    settings.showExtensions ? name : name.replace(/\.[^.]+$/, "");

  const title = isShred
      ? "Remove files for good"
      : mode === "encrypt"
        ? "Encrypt files"
        : "Decrypt files",
    sub = isShred
      ? "Each file is overwritten, then deleted. It skips the Recycle Bin and can't be undone."
      : mode === "encrypt"
        ? "Each file gets an encrypted copy beside it, under a random name. Nothing is overwritten."
        : "Each file is restored beside its encrypted copy, with its original name, using your file key.",
    dropText = isShred
      ? "Add files one by one. Folders aren't shredded."
      : mode === "encrypt"
        ? "Drop files here, or add them from a folder."
        : "Drop .AuraCrypt files here, or add them from a folder.",
    cta = isShred
      ? "Review and shred"
      : files.length
        ? `${mode === "encrypt" ? "Encrypt" : "Decrypt"} ${files.length} ${units(files.length)}`
        : mode === "encrypt"
          ? "Encrypt files"
          : "Decrypt files",
    footer = showKeyProgress
      ? "Preparing file tools…"
      : files.length
        ? isShred
          ? `${files.length} ${units(files.length)} · ${size(total)} · ${passes} passes`
          : `${files.length} ${units(files.length)} · ${size(total)}`
        : "No files yet",
    resultTitle = isShred
      ? "Latest shredding"
      : mode === "encrypt"
        ? "Latest encryption"
        : "Latest decryption",
    doneCount = result
      ? result.results.filter((item) => item.success).length
      : 0;

  return (
    <>
      <header className="page-heading">
        <div>
          <h1 tabIndex={-1}>{title}</h1>
          <p>{sub}</p>
        </div>
        {!isShred && (
          <div className={`segmented file-mode${slideMode ? " is-sliding" : ""}`} data-mode={mode} role="group" aria-label="Mode">
            <button
              type="button"
              aria-pressed={mode === "encrypt"}
              onClick={() => go("encrypt")}
            >
              Encrypt
            </button>
            <button
              type="button"
              aria-pressed={mode === "decrypt"}
              onClick={() => go("decrypt")}
            >
              Decrypt
            </button>
          </div>
        )}
      </header>

      {!isShred && keyState?.exists === false && (
        <div className="banner warn file-key-banner" role="alert">
          <Icon name="key" size={18} />
          <div className="file-key-banner-text">
            <p className="banner-title">
              Create or restore your file key first
            </p>
            <p className="banner-body">
              Files are encrypted with it. If you used AuraCrypt before, restore
              your .acbackup instead.
            </p>
          </div>
          <div className="file-key-banner-actions">
            <button className="button" onClick={openSecurity}>
              Restore from backup
            </button>
            <button className="button primary" onClick={openSecurity}>
              Set up file key
            </button>
          </div>
        </div>
      )}

      <div className="files-grid">
        <section
          className="file-card"
          aria-labelledby="file-queue-heading"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={drop}
        >
          <div className={`file-drop ${dragging ? "is-dragging" : ""}`}>
            <div className="file-drop-info">
              {!isShred && <Icon name="download" size={20} />}
              <p>{dropText}</p>
            </div>
            <button className="button" onClick={pick} disabled={working}>
              Add files
            </button>
          </div>

          <h2 id="file-queue-heading" className="file-queue-title">
            {isShred ? "To shred" : "Queue"}{" "}
            <span className="mono">{files.length}</span>
          </h2>

          {isShred ? (
            <ul className="shred-queue" aria-label="Files to shred">
              {files.map((file) => (
                <li className="shred-row ac-row" key={file.path}>
                  <Icon name="file" size={18} />
                  <span className="shred-row-text">
                    <span className="shred-row-name">
                      {displayName(file.name)}
                    </span>
                    <span className="shred-row-path">{file.path}</span>
                  </span>
                  <span className="shred-row-size mono">{size(file.size)}</span>
                  <button
                    className="icon-button file-remove"
                    aria-label={`Remove ${file.name} from selection`}
                    disabled={working}
                    onClick={() =>
                      setQueue(
                        mode,
                        files.filter((item) => item.path !== file.path),
                      )
                    }
                  >
                    <Icon name="close" size={16} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="file-table-wrap">
              <table className="table file-queue-table">
                <thead>
                  <tr>
                    <th scope="col">File</th>
                    <th scope="col" className="is-right">
                      Size
                    </th>
                    <th scope="col">Saved as</th>
                    <th scope="col" className="file-col-remove">
                      <span className="visually-hidden">Remove</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {files.map((file) => (
                    <tr className="ac-row" key={file.path}>
                      <td className="file-col-name">
                        {displayName(file.name)}
                      </td>
                      <td className="is-right num">{size(file.size)}</td>
                      <td className="num file-col-out">
                        {mode === "encrypt"
                          ? "Random name .AuraCrypt"
                          : "Original name"}
                      </td>
                      <td className="file-col-remove">
                        <button
                          className="icon-button file-remove"
                          aria-label={`Remove ${file.name} from selection`}
                          disabled={working}
                          onClick={() =>
                            setQueue(
                              mode,
                              files.filter((item) => item.path !== file.path),
                            )
                          }
                        >
                          <Icon name="close" size={16} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {job.running && job.action === mode && (
            <div className="file-progress" role="status" aria-live="polite">
              <p>{job.message}</p>
              <div
                className="progress"
                role="progressbar"
                aria-label={`${title} progress`}
                aria-valuenow={job.current}
                aria-valuemin={0}
                aria-valuemax={job.total || 1}
              >
                <span
                  style={{
                    width: `${Math.min(100, (job.current / (job.total || 1)) * 100)}%`,
                  }}
                />
              </div>
              <span className="file-progress-count num">
                {job.current} of {job.total} complete
              </span>
            </div>
          )}

          {error && (
            <div className="banner bad file-inline-error" role="alert">
              <Icon name="alert" size={16} />
              <p className="banner-body">{error}</p>
            </div>
          )}

          <div className="file-queue-foot">
            <p className="file-total num">{footer}</p>
            <button
              className="button primary file-cta"
              disabled={
                !files.length ||
                working ||
                (!isShred && !keyState?.exists)
              }
              onClick={() => (isShred ? setConfirming(true) : void run())}
            >
              {working ? "Operation in progress…" : cta}
            </button>
          </div>
        </section>

        {isShred ? (
          <aside className="shred-side" aria-labelledby="shred-method-heading">
            <h2 id="shred-method-heading" className="file-side-title">
              Method
            </h2>
            <div
              role="radiogroup"
              aria-labelledby="shred-method-heading"
              className="shred-methods"
            >
              {([3, 7] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={passes === value}
                  className="radio-card shred-method"
                  disabled={working}
                  onClick={() => {
                    setPasses(value);
                    sessionStorage.setItem(
                      "auracrypt_shred_passes",
                      String(value),
                    );
                  }}
                >
                  <span className="radio-dot" aria-hidden="true" />
                  <span className="shred-method-text">
                    <span className="radio-card-title">{value} passes</span>
                    <span className="radio-card-desc">
                      {value === 3
                        ? "Recommended. Three overwrites, then deletion."
                        : "Seven overwrites, then deletion. Slower on large files."}
                    </span>
                  </span>
                </button>
              ))}
            </div>
            <div className="banner warn shred-caveat">
              <Icon name="alert" size={16} />
              <p className="banner-body">
                On SSDs, snapshots and backups, overwriting can't guarantee
                every copy is gone. For files on those, encrypt first and keep
                only the encrypted copy.
              </p>
            </div>
          </aside>
        ) : (
          <aside className="file-options" aria-labelledby="file-options-heading">
            <h2 id="file-options-heading" className="file-side-title">
              Options
            </h2>
            <div className="file-switches">
              <button
                type="button"
                role="switch"
                aria-checked={settings.keepOriginals}
                className="file-switch"
                onClick={() =>
                  updateSettings({ keepOriginals: !settings.keepOriginals })
                }
              >
                <span className="file-switch-text">
                  <span className="file-switch-label">Keep originals</span>
                  <span className="file-switch-hint">
                    {settings.keepOriginals
                      ? "Originals stay where they are"
                      : mode === "encrypt"
                        ? "Originals go to the Recycle Bin"
                        : "Encrypted copies go to the Recycle Bin"}
                  </span>
                </span>
                <span className="file-switch-track" aria-hidden="true">
                  <span className="file-switch-knob" />
                </span>
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={settings.showExtensions}
                className="file-switch"
                onClick={() =>
                  updateSettings({ showExtensions: !settings.showExtensions })
                }
              >
                <span className="file-switch-text">
                  <span className="file-switch-label">
                    Show file extensions
                  </span>
                  <span className="file-switch-hint">
                    In the queue and results
                  </span>
                </span>
                <span className="file-switch-track" aria-hidden="true">
                  <span className="file-switch-knob" />
                </span>
              </button>
            </div>
            <dl className="file-facts">
              <div>
                <dt>Saved to</dt>
                <dd>Same folder</dd>
              </div>
              <div>
                <dt>File names</dt>
                <dd>{mode === "encrypt" ? "Randomised" : "Restored"}</dd>
              </div>
              <div>
                <dt>Existing files</dt>
                <dd>Never overwritten</dd>
              </div>
            </dl>
            {keyState?.pinEnabled && (
              <div className="field file-pin">
                <label htmlFor="file-pin">Desktop PIN</label>
                <input
                  id="file-pin"
                  type="password"
                  inputMode="numeric"
                  maxLength={8}
                  autoComplete="off"
                  value={pin}
                  onChange={(event) => setPin(event.target.value)}
                  disabled={working}
                  aria-describedby="file-pin-help"
                />
                <p id="file-pin-help" className="field-hint">
                  Use the PIN for your file key, not a vault password.
                </p>
              </div>
            )}
            {keyError && (
              <div className="banner bad file-key-error" role="alert">
                <Icon name="alert" size={16} />
                <div>
                  <p className="banner-body">{keyError}</p>
                  <div className="button-row file-key-error-actions">
                    <button className="text-link" onClick={openSecurity}>
                      Check file key &amp; recovery
                    </button>
                    <button
                      className="text-link"
                      disabled={keyChecking}
                      onClick={() => {
                        void refreshKey(true).catch(() => {});
                      }}
                    >
                      Retry key check
                    </button>
                  </div>
                </div>
              </div>
            )}
            <button className="text-link file-recovery" onClick={openSecurity}>
              File key &amp; recovery
              <Icon name="arrow" size={15} />
            </button>
          </aside>
        )}
      </div>

      {result && result !== hiddenResult && (
        <section
          className="file-results ac-step"
          aria-labelledby="file-results-heading"
          ref={resultsRef}
        >
          <div className="file-results-head">
            <h2 id="file-results-heading" className="file-side-title">
              {resultTitle}{" "}
              <span className="num">
                {doneCount} of {result.total}{" "}
                {isShred ? "removed" : "completed"}
              </span>
            </h2>
            {!isShred && (
              <button
                className="text-link file-clear-results"
                onClick={() => setHiddenResult(result)}
              >
                Clear results
              </button>
            )}
          </div>
          <ul className="file-result-list">
            {result.results.map((item) => {
              const note = item.output ?? item.message;
              return (
                <li
                  className={`file-result ac-row ${item.success ? "" : "file-result-bad"}`}
                  key={item.path}
                >
                  <div className="file-result-main">
                    <span
                      className={`file-result-icon ${item.success ? "ok" : "bad"}`}
                      aria-hidden="true"
                    >
                      <Icon
                        name={item.success ? "check" : "alert"}
                        size={14}
                      />
                    </span>
                    <div className="file-result-text">
                      <p className="file-result-name">
                        {item.path.split(/[\\/]/).pop()}
                      </p>
                      <p
                        className={`file-result-note ${item.output ? "num" : ""}`}
                      >
                        {note}
                      </p>
                      {item.success && item.warning && (
                        <p className="file-result-note file-result-warn">
                          {item.warning}
                        </p>
                      )}
                    </div>
                  </div>
                  {item.success && item.output && (
                    <button
                      className="button file-result-action"
                      onClick={() => reveal(item.output!)}
                    >
                      Show in folder
                    </button>
                  )}
                  {!item.success && (
                    <button
                      className="button file-result-action"
                      onClick={() => retry(item.path)}
                    >
                      Try again
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {confirming && (
        <Modal
          title={`Shred ${files.length} ${units(files.length)}?`}
          busy={working}
          onClose={() => {
            setConfirming(false);
            setConfirmation("");
          }}
        >
          <p className="file-dialog-meta num">
            {size(total)} · {passes} passes
          </p>
          <p className="file-dialog-copy">
            These files skip the Recycle Bin. Once shredded, nothing can bring
            them back.
          </p>
          <ul className="file-dialog-list">
            {files.map((file) => (
              <li key={file.path}>
                <span>{displayName(file.name)}</span>
                <span className="num">{size(file.size)}</span>
              </li>
            ))}
          </ul>
          <label className="field file-shred-confirm">
            <span>
              Type <span className="num">SHRED</span> to confirm
            </span>
            <input
              data-initial-focus
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
              placeholder="SHRED"
              autoComplete="off"
            />
          </label>
          {error && (
            <p className="inline-error field-error" role="alert">
              {error}
            </p>
          )}
          <div className="file-dialog-actions">
            <button
              className="button"
              onClick={() => {
                setConfirming(false);
                setConfirmation("");
              }}
            >
              Cancel
            </button>
            <button
              className="button destructive"
              disabled={confirmation !== "SHRED" || working}
              onClick={run}
            >
              {submitting
                ? "Starting…"
                : `Shred ${files.length} ${units(files.length)}`}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
