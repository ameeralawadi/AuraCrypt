import { useState } from "react";
import { Icon } from "../Icons";
import { useWorkspace, Page } from "../workspace";
// Activity shows only the operation type, a file count, the result and the time:
// never a file name, path or vault opening, even if an older stored entry carries one.
const operations: Record<string, { op: string; tool: string; icon: "lock" | "unlock" | "shred" }> = {
  encrypt: { op: "Encryption", tool: "Encrypt", icon: "lock" },
  decrypt: { op: "Decryption", tool: "Decrypt", icon: "unlock" },
  shredding: { op: "Shredding", tool: "Shred", icon: "shred" },
};
function fileCount(detail: string) {
  const match = /^(\d+) of (\d+) files? completed/.exec((detail || "").trim());
  return match ? `${match[1]} of ${match[2]}` : "";
}
function dayLabel(time: number) {
  const date = new Date(time),
    start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(),
    days = Math.round((start(new Date()) - start(date)) / 864e5),
    full = date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  if (days === 0) return { name: "Today", full };
  if (days === 1) return { name: "Yesterday", full };
  return { name: date.toLocaleDateString("en-GB", { weekday: "long" }), full };
}
export function ActivityPage() {
  const { activity, clearActivity, go } = useWorkspace(),
    [search, setSearch] = useState(""),
    [filter, setFilter] = useState("all");
  const rows = activity.map((item) => {
    const kind = operations[item.action],
      valid = typeof item.time === "number" && Number.isFinite(item.time),
      done = item.success && !item.warning;
    return {
      item,
      kind,
      done,
      valid,
      op: kind?.op ?? "Operation",
      files: fileCount(item.detail),
      result: done ? "Completed" : "Needs attention",
      time: valid ? new Date(item.time).toLocaleTimeString() : "Time unavailable",
    };
  });
  const attention = rows.filter((r) => !r.done).length,
    query = search.trim().toLowerCase(),
    shown = rows.filter(
      (r) =>
        (filter === "all" || (filter === "attention" ? !r.done : r.done)) &&
        `${r.op} ${r.files} ${r.result} ${r.time}`.toLowerCase().includes(query),
    ),
    groups: { key: string; name: string; full: string; rows: typeof shown }[] = [];
  shown.forEach((r) => {
    const label = r.valid ? dayLabel(r.item.time) : { name: "Earlier", full: "" },
      key = label.name + label.full,
      last = groups[groups.length - 1];
    if (last?.key === key) last.rows.push(r);
    else groups.push({ key, ...label, rows: [r] });
  });
  const title = !rows.length
    ? "No activity yet"
    : `${rows.length} ${rows.length === 1 ? "operation" : "operations"}${attention ? `, ${attention} ${attention === 1 ? "needs" : "need"} attention` : ""}`;
  const tabs = [
    { id: "all", label: "All", count: rows.length },
    { id: "done", label: "Completed", count: rows.length - attention },
    { id: "attention", label: "Needs attention", count: attention },
  ];
  let emptyTitle: string, emptyBody: string;
  if (query) {
    emptyTitle = `No activity matches “${search.trim()}”`;
    emptyBody = "Search looks at operation types, results and times. File names are never recorded, so they can’t be searched.";
  } else if (filter === "attention") {
    emptyTitle = "Nothing needs attention";
    emptyBody = "Failed or partial operations show up here with the next step to take.";
  } else {
    emptyTitle = rows.length ? "Nothing completed yet" : "No activity yet";
    emptyBody = "Encryptions, decryptions and shredding show up here.";
  }
  return (
    <>
      <header className="page-header">
        <div>
          <h1 tabIndex={-1}>{title}</h1>
          <p className="page-lead">File names, paths and vault openings are never recorded here.</p>
        </div>
        <button type="button" className="button" onClick={clearActivity} disabled={!activity.length}>
          Clear history
        </button>
      </header>
      <div className="activity-toolbar">
        <div className="activity-filter" role="group" aria-label="Filter">
          {tabs.map((t) => (
            <button type="button" key={t.id} aria-pressed={filter === t.id} onClick={() => setFilter(t.id)}>
              {t.label} <span className="activity-count">{t.count}</span>
            </button>
          ))}
        </div>
        <label className="activity-search">
          <Icon name="search" size={16} />
          <span className="sr-only">Search activity</span>
          <input
            type="search"
            name="activity-search"
            autoComplete="off"
            placeholder="Search activity"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>
      {groups.length ? (
        groups.map((g, gi) => (
          <section className="activity-day" key={g.key} aria-labelledby={`day-${gi}`}>
            <h2 id={`day-${gi}`}>
              {g.name} {g.full && <span className="mono">{g.full}</span>}
            </h2>
            <div className="table-wrap">
              <table className="table activity-table">
                <thead>
                  <tr>
                    <th scope="col">Operation</th>
                    <th scope="col">Files</th>
                    <th scope="col">Result</th>
                    <th scope="col" className="is-right">Time</th>
                    <th scope="col"><span className="sr-only">Action</span></th>
                  </tr>
                </thead>
                <tbody>
                  {g.rows.map((r) => {
                    const action = r.kind ? (r.done ? `Open ${r.kind.tool}` : "Review") : "";
                    return (
                      <tr className="ac-row" key={r.item.id}>
                        <td>
                          <span className="activity-op">
                            <span className="activity-op-icon" aria-hidden="true">
                              <Icon name={r.kind?.icon ?? "activity"} size={16} />
                            </span>
                            {r.op}
                          </span>
                        </td>
                        <td className="mono activity-muted">{r.files}</td>
                        <td className="activity-muted">
                          <span className="activity-result">
                            <span className={`activity-dot ${r.done ? "ok" : "warn"}`} aria-hidden="true" />
                            {r.result}
                          </span>
                        </td>
                        <td className="is-right mono activity-muted">
                          <time dateTime={r.valid ? new Date(r.item.time).toISOString() : undefined}>{r.time}</time>
                        </td>
                        <td className="is-right activity-action">
                          {action && (
                            <button
                              type="button"
                              aria-label={`${action} (${r.op.toLowerCase()} at ${r.time})`}
                              onClick={() => go(r.item.page || (r.item.action as Page))}
                            >
                              {action}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        ))
      ) : (
        <div className="activity-empty" role="status">
          <p className="activity-empty-title">{emptyTitle}</p>
          <p>{emptyBody}</p>
        </div>
      )}
    </>
  );
}
