import { Icon } from "./Icons";
import type { IconName } from "./Icons";
import { useWorkspace, size } from "./workspace";
import type { Activity, Vault } from "./workspace";
import { UpdateQuestion } from "./Updates";
import "./dashboard.css";

function operationOf(item: Activity): { label: string; icon: IconName } {
  switch (item.action) {
    case "encrypt":
      return { label: "Encryption", icon: "lock" };
    case "decrypt":
      return { label: "Decryption", icon: "unlock" };
    case "shredding":
      return { label: "Shredding", icon: "shred" };
    default:
      return { label: item.title, icon: "files" };
  }
}

function filesOf(detail: string): string {
  const match = /(\d+)\s+of\s+(\d+)/.exec(detail);
  return match ? `${match[1]} of ${match[2]}` : "—";
}

function timeOf(time: number): string {
  const date = new Date(time);
  return Number.isFinite(date.getTime())
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : "—";
}

function vaultMeta(vault: Vault): string {
  return size(vault.volumeSizeBytes ?? vault.sizeBytes);
}

export function DashboardWidgets() {
  const {
    go,
    createVault,
    openSecurity,
    vaults,
    activity,
    send,
    keyState,
  } = useWorkspace();

  const active = vaults.find((vault) => vault.mounted);
  const isFirst = keyState?.exists === false;
  const state: "first" | "ready" | "open" = isFirst
    ? "first"
    : active
      ? "open"
      : "ready";

  const [heading, subheading] =
    state === "first"
      ? ["Welcome to AuraCrypt.", "Create your file key to start."]
      : state === "open" && active
        ? [`${active.name} is open as drive V:.`, "Lock it when you’re done."]
        : ["Your file key is ready.", "No vault is open."];

  const primary =
    state === "first"
      ? {
          label: "Create file key",
          icon: "shield" as IconName,
          onClick: openSecurity,
        }
      : {
          label: "Create vault",
          icon: "plus" as IconName,
          onClick: createVault,
        };
  const secondary =
    state === "first"
      ? { label: "Open a vault", onClick: () => go("vault") }
      : state === "open"
        ? { label: "Manage vaults", onClick: () => go("vault") }
        : { label: "Open a vault", onClick: () => go("vault") };

  const dropNote =
    state === "first"
      ? "Create your file key first. Files can’t be encrypted without it."
      : "Originals stay where they are. Change this in Settings.";

  const capacity = active?.volumeSizeBytes ?? 0;
  const used = active?.usedBytes ?? 0;
  const percent = capacity ? Math.min(100, (used / capacity) * 100) : 0;
  const percentLabel = percent > 0 && percent < 1 ? "<1" : String(Math.round(percent));
  const free = Math.max(0, capacity - used);
  const hasUsage = capacity > 0;
  const metricCount =
    (hasUsage ? 1 : 0) + (active?.fileCount !== undefined ? 1 : 0);

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayCount = activity.filter(
    (item) => item.time >= todayStart.getTime(),
  ).length;
  const attentionCount = activity.filter(
    (item) => !item.success || item.warning,
  ).length;
  const activityMeta =
    activity.length === 0
      ? "none yet"
      : `${todayCount} today${
          attentionCount
            ? ` · ${attentionCount} ${attentionCount === 1 ? "needs" : "need"} attention`
            : ""
        }`;
  const recent = activity.slice(0, 5);

  return (
    <div className="dash">
      <header className="page-header dash-header">
        <div>
          <h1 tabIndex={-1}>
            {heading} <span className="dash-title-sub">{subheading}</span>
          </h1>
        </div>
        <div className="page-header-actions">
          <button type="button" className="button" onClick={secondary.onClick}>
            {secondary.label}
          </button>
          <button type="button" className="button primary" onClick={primary.onClick}>
            <Icon name={primary.icon} size={16} />
            {primary.label}
          </button>
        </div>
      </header>

      {active?.recoveryPending && (
        <div className="banner warn dash-recovery" role="alert">
          <Icon name="alert" size={18} />
          <div className="dash-recovery-copy">
            <p className="banner-title">Pending vault changes</p>
            <p className="banner-body">
              Pending vault changes remain in memory. Keep AuraCrypt running,
              check the storage connection and retry Close vault.
            </p>
          </div>
          <button type="button" className="button" onClick={() => go("vault")}>
            Review vault
          </button>
        </div>
      )}

      <div className="dash-hero">
        <section aria-labelledby="drop-h" className="dash-drop">
          <span className="dash-drop-icon" aria-hidden="true">
            <Icon name="download" size={22} />
          </span>
          <div className="dash-drop-copy">
            <h2 id="drop-h">Drop files to encrypt or decrypt</h2>
            <p>
              AuraCrypt sorts them for you. Files ending in{" "}
              <span className="dash-mono">.AuraCrypt</span> are decrypted;
              everything else gets an encrypted copy beside the original.
            </p>
          </div>
          <div className="dash-drop-foot">
            <button
              type="button"
              className="button"
              onClick={() => go("encrypt")}
            >
              Choose files
            </button>
            <p className="dash-drop-note">{dropNote}</p>
          </div>
        </section>

        {state === "first" && (
          <section aria-labelledby="setup-h" className="dash-card dash-setup">
            <div className="dash-card-head">
              <h2 id="setup-h">Set up AuraCrypt</h2>
              <span className="dash-count">0 of 3</span>
            </div>
            <div
              className="dash-progress"
              role="progressbar"
              aria-label="Setup progress"
              aria-valuemin={0}
              aria-valuemax={3}
              aria-valuenow={0}
            >
              <span style={{ width: "4%" }} />
            </div>
            <ol className="dash-checklist">
              <li className="dash-check is-active">
                <span className="dash-check-mark" aria-hidden="true">
                  <span />
                </span>
                <span className="dash-check-body">
                  <span className="dash-check-title">Create your file key</span>
                  <span className="dash-check-desc">
                    Every encrypted file needs it. It's protected by your Windows
                    account.
                  </span>
                  <button
                    type="button"
                    className="button primary dash-check-cta"
                    onClick={openSecurity}
                  >
                    Create file key
                  </button>
                </span>
              </li>
              <li className="dash-check">
                <span className="dash-check-mark" aria-hidden="true" />
                <span className="dash-check-body">
                  <span className="dash-check-title">Back up the key</span>
                  <span className="dash-check-desc">
                    So a Windows reinstall can't lock you out.
                  </span>
                </span>
              </li>
              <li className="dash-check">
                <span className="dash-check-mark" aria-hidden="true" />
                <span className="dash-check-body">
                  <span className="dash-check-title">Create a vault</span>
                  <span className="dash-check-desc">
                    One encrypted file that opens as a drive.
                  </span>
                </span>
              </li>
            </ol>
          </section>
        )}

        {state === "ready" && (
          <section aria-labelledby="vault-h" className="dash-card">
            <div className="dash-card-head">
              <h2 id="vault-h">Choose a vault to open</h2>
              <span className="dash-count">
                {vaults.length} {vaults.length === 1 ? "vault" : "vaults"}
              </span>
            </div>
            <ul className="dash-vault-list">
              {vaults.map((vault) => (
                <li className="dash-vault-row" key={vault.path}>
                  <span className="dash-vault-icon" aria-hidden="true">
                    <Icon name="lock" size={15} />
                  </span>
                  <span className="dash-vault-body">
                    <span className="dash-vault-name" title={vault.name}>
                      {vault.name}
                    </span>
                    <span className="dash-vault-meta">{vaultMeta(vault)}</span>
                  </span>
                  <button
                    type="button"
                    className="button dash-vault-open"
                    aria-label={`Open ${vault.name}`}
                    onClick={() => go("vault")}
                  >
                    Open
                  </button>
                </li>
              ))}
            </ul>
            <p className="dash-note">
              One vault can be open at a time. It opens as drive V:.
            </p>
          </section>
        )}

        {state === "open" && active && (
          <section aria-labelledby="vol-h" className="dash-card dash-open">
            <span className="ac-unlock" aria-hidden="true" />
            <div className="dash-open-head">
              <h2 id="vol-h" title={active.name}>
                {active.name}
              </h2>
              <span className="chip chip-open">
                <span className="chip-dot chip-ping" aria-hidden="true" />
                Open on V:
              </span>
            </div>
            {hasUsage && (
              <div className="dash-usage">
                <div className="dash-usage-head">
                  <span className="dash-usage-figure">
                    {size(used)} <small>of {size(capacity)}</small>
                  </span>
                  <span className="dash-usage-pct">{percentLabel}%</span>
                </div>
                <div
                  className="dash-meter"
                  role="progressbar"
                  aria-label={`Space used in ${active.name}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(percent)}
                >
                  <span className="ac-bar" style={{ width: `${percent}%` }} />
                </div>
              </div>
            )}
            {metricCount > 0 && (
              <dl className="dash-metrics">
                {active.fileCount !== undefined && (
                  <div className="dash-metric">
                    <dt>Files</dt>
                    <dd>{active.fileCount.toLocaleString()}</dd>
                  </div>
                )}
                {hasUsage && (
                  <div className="dash-metric">
                    <dt>Free</dt>
                    <dd>{size(free)}</dd>
                  </div>
                )}
              </dl>
            )}
            <div className="dash-open-actions">
              <button
                type="button"
                className="button button-show"
                disabled={active.recoveryPending}
                onClick={() => send("vault-open-drive")}
              >
                Show in File Explorer
              </button>
              <button
                type="button"
                className="button primary"
                onClick={() => send("vault-dismount")}
              >
                <Icon name="lock" size={14} />
                Lock
              </button>
            </div>
          </section>
        )}
      </div>

      {state === "first" && <UpdateQuestion />}

      <section aria-labelledby="act-h" className="dash-activity">
        <div className="dash-activity-head">
          <h2 id="act-h">
            Recent activity{" "}
            <span className="dash-activity-meta">{activityMeta}</span>
          </h2>
          <button
            type="button"
            className="text-link dash-view-all"
            onClick={() => go("activity")}
          >
            View all activity
          </button>
        </div>

        {activity.length === 0 ? (
          <div className="dash-empty">
            <p className="dash-empty-title">Nothing yet</p>
            <p className="dash-empty-body">
              Encryptions, decryptions and shredding show up here. File names and
              paths are never recorded.
            </p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Operation</th>
                  <th scope="col">Files</th>
                  <th scope="col">Result</th>
                  <th scope="col" className="is-right">
                    Time
                  </th>
                  <th scope="col">
                    <span className="dash-sr">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {recent.map((item) => {
                  const op = operationOf(item);
                  const clean = item.success && !item.warning;
                  return (
                    <tr className="ac-row" key={item.id}>
                      <td>
                        <span className="dash-op">
                          <span className="dash-op-icon" aria-hidden="true">
                            <Icon name={op.icon} size={15} />
                          </span>
                          {op.label}
                        </span>
                      </td>
                      <td className="dash-files">{filesOf(item.detail)}</td>
                      <td>
                        <span
                          className={`chip ${clean ? "chip-open" : "chip-attention"}`}
                        >
                          <span
                            className={`chip-dot${clean ? "" : " dash-dot-warn"}`}
                            aria-hidden="true"
                          />
                          {clean ? "Completed" : "Needs attention"}
                        </span>
                      </td>
                      <td className="is-right mono dash-time">{timeOf(item.time)}</td>
                      <td className="is-right">
                        <button
                          type="button"
                          className="dash-tool-link"
                          aria-label={`Open the ${op.label.toLowerCase()} tool`}
                          onClick={() => go(item.page || "activity")}
                        >
                          Open tool
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
