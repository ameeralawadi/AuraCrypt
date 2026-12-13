import { useState, useEffect } from "react";
import { Icon } from "../Icons";
import { useWorkspace } from "../workspace";
import { KeyManager } from "../KeyManager";
import { UpdateSettings } from "../Updates";
import "../settings.css";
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
