import { Icon } from "./Icons";
import { Modal } from "./Modal";
import { FileMode, size } from "./workspace";
import { units, useFileTools } from "./files/useFileTools";
import "./files.css";

export function FileTools({ mode }: { mode: FileMode }) {
  const {
    confirmation, confirming, cta, displayName, doneCount, dragging, drop, dropText, error, files,
    footer, go, hiddenResult, isShred, job, keyChecking, keyError, keyState, openSecurity, passes,
    pick, pin, refreshKey, result, resultTitle, resultsRef, retry, reveal, run, setConfirmation,
    setConfirming, setDragging, setHiddenResult, setPasses, setPin, setQueue, settings, slideMode,
    sub, submitting, title, total, updateSettings, working,
  } = useFileTools({ mode });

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
