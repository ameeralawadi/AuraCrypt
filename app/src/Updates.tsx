import { useEffect, useState } from "react";
import { Icon } from "./Icons";
import { Modal } from "./Modal";
import { useWorkspace } from "./workspace";
import type { UpdateState } from "./workspace";
import "./updates.css";

/** Sidebar card: shown on every page, only while there is something to say. */
export function UpdateCard() {
  const { update, request } = useWorkspace();
  const { status, version, current, percent, message } = update;
  const card: Partial<Record<UpdateState["status"], { title: string; button?: string }>> = {
    available: { title: "Update available", button: "Update and restart" },
    confirm: { title: "Update available", button: "Update and restart" },
    waiting: { title: "Update starts soon", button: "Cancel" },
    downloading: { title: "Downloading update", button: "Cancel" },
    restarting: { title: "Restarting…" },
    failed: { title: "Update didn’t install", button: "Try again" },
  };
  const shown = card[status];
  if (!shown) return null;
  const busy = status === "waiting" || status === "downloading";
  return (
    <section className="update-card ac-step" aria-label="App update">
      <div className="update-card-copy" role="status">
        <p className="update-card-title">
          <Icon
            name={status === "failed" ? "alert" : status === "restarting" ? "spinner" : "download"}
            size={16}
            className={status === "failed" ? "update-failed" : status === "restarting" ? "ac-spin" : ""}
          />
          {shown.title}
        </p>
        <p className="update-card-text">
          {status === "waiting" ? (
            "Waiting for your files to finish."
          ) : status === "downloading" ? (
            // The progress bar carries the number, so screen readers aren't told every percent.
            <><span aria-hidden="true">{percent}% · </span>you can keep working</>
          ) : status === "restarting" ? (
            "AuraCrypt will open again by itself."
          ) : status === "failed" ? (
            message || `Nothing changed. You’re still on ${current}.`
          ) : (
            <>Version {version} · <button type="button" className="text-link" onClick={() => void request("update-notes")}>What’s new</button></>
          )}
        </p>
      </div>
      {status === "downloading" && (
        <div className="update-progress" role="progressbar" aria-label={`Downloading version ${version}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <span style={{ width: `${percent}%` }} />
        </div>
      )}
      {shown.button && (
        <button type="button" className="button" onClick={() => void request(busy ? "update-cancel" : "update-start")}>
          {shown.button}
        </button>
      )}
    </section>
  );
}

/** Asked only when a vault is open. A download can finish while another dialog is in use, so it waits for that one to close. */
export function UpdateDialog() {
  const { update, request } = useWorkspace();
  const asking = update.status === "confirm";
  const [open, setOpen] = useState(false);
  useEffect(() => {
    setOpen(false);
    if (!asking) return;
    const tryOpen = () => {
      if (document.querySelector('[aria-modal="true"]')) return;
      window.clearInterval(timer);
      setOpen(true);
    };
    const timer = window.setInterval(tryOpen, 300);
    tryOpen();
    return () => window.clearInterval(timer);
  }, [asking]);
  if (!asking || !open) return null;
  const notNow = () => void request("update-cancel");
  return (
    <Modal title={`Lock ${update.vault} and update?`} onClose={notNow}>
      <p>AuraCrypt has to close to install version {update.version}, so drive V: will close too. Save your work in that drive first.</p>
      <p className="update-dialog-note">Windows may ask for permission. AuraCrypt then opens again by itself.</p>
      <div className="dialog-actions">
        <button type="button" className="button" onClick={notNow}>Not now</button>
        <button type="button" className="button primary" onClick={() => void request("update-confirm")}>Lock and update</button>
      </div>
    </Modal>
  );
}

/** First-run question on the dashboard. Either answer is final; ignoring it leaves checks off. */
export function UpdateQuestion() {
  const { settings, updateSettings, openPage } = useWorkspace();
  const [answered, setAnswered] = useState(false);
  if (settings.checkUpdates !== undefined && !answered) return null;
  if (answered)
    return (
      <p className="update-answer" role="status">
        Update checks are {settings.checkUpdates ? "on" : "off"}.{" "}
        <button type="button" className="text-link" onClick={() => openPage("settings", "general")}>Change it in Settings</button>
      </p>
    );
  const answer = (checkUpdates: boolean) => {
    updateSettings({ checkUpdates });
    setAnswered(true);
  };
  return (
    <section className="update-question" aria-labelledby="upq-h">
      <div>
        <h2 id="upq-h">Check for updates?</h2>
        <p>It’s off unless you turn it on. AuraCrypt would go online when it starts, only to see if there’s a newer version. Nothing about your files or vaults is sent.</p>
      </div>
      <div className="button-row">
        <button type="button" className="button" onClick={() => answer(false)}>Keep off</button>
        <button type="button" className="button primary" onClick={() => answer(true)}>Turn on</button>
      </div>
    </section>
  );
}

export function UpdateSettings() {
  const { settings, updateSettings, update, request } = useWorkspace();
  const { status, version, current } = update;
  const found = !["idle", "checking", "current", "unpublished", "offline"].includes(status);
  const text = found
    ? `Version ${version} is available. You have ${current}.`
    : status === "checking"
      ? "Checking…"
      : status === "offline"
        ? "Couldn’t check. Connect to the internet, then try again."
        : status === "current"
          ? `You have the newest version, ${current}.`
          : status === "unpublished"
            ? `No published version was found online. You have ${current}.`
          : `You have version ${current}.`;
  return (
    <section className="settings-section settings-section-rule" aria-labelledby="up-h">
      <div className="settings-section-head">
        <h2 id="up-h">Updates</h2>
        <p>AuraCrypt never goes online for this unless you ask it to.</p>
      </div>
      <ul className="settings-list">
        <li>
          <div>
            <h3 id="upd-h">Check for updates</h3>
            <p>Looks for a newer version when AuraCrypt starts. Nothing about your files or vaults is sent.</p>
          </div>
          <button
            type="button"
            role="switch"
            className="switch"
            aria-checked={settings.checkUpdates === true}
            aria-labelledby="upd-h"
            onClick={() => updateSettings({ checkUpdates: !settings.checkUpdates })}
          >
            <span aria-hidden="true" />
          </button>
        </li>
        <li className="update-row">
          <p role="status">{text}</p>
          <button
            type="button"
            className="button"
            disabled={status === "checking" || (found && status !== "available" && status !== "failed")}
            onClick={() => void request(found ? "update-start" : "update-check")}
          >
            {found ? "Update and restart" : "Check now"}
          </button>
        </li>
      </ul>
    </section>
  );
}
