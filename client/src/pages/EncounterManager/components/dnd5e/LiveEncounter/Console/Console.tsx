import { useEffect, useState, type ReactNode } from "react";
import { useHistory, type HistoryScope } from "../../../../api/dnd5e/encounters/query/useHistory.js";
import { Activity, describeEntry } from "./Activity.js";
import styles from "./Console.module.css";

type Tab = "Activity" | "Pending" | "Overview" | "Reserves" | "Notes";
type Slots = Partial<Record<Exclude<Tab, "Activity">, ReactNode>>;
const tabs: Tab[] = ["Activity", "Pending", "Overview", "Reserves", "Notes"];

function preferences(key: string) {
  try {
    const [expanded, height, tab] = localStorage.getItem(key)?.split("/") ?? [];
    return {
      expanded: expanded === "open",
      height: height === "320" ? 320 : 200,
      tab: tabs.find(name => name === tab) ?? tabs[0],
    };
  } catch {
    return { expanded: false, height: 200, tab: tabs[0] };
  }
}

export function Console({ slots = {}, pendingCount, ...scope }: HistoryScope & { slots?: Slots; pendingCount?: number }) {
  const key = `ttrpg.console.${scope.userId}`;
  const [prefs, setPrefs] = useState(() => preferences(key));
  const { expanded, height, tab } = prefs;
  const available = tabs.filter(name => name === "Activity" || slots[name]);
  const active = available.includes(tab) ? tab : "Activity";
  if (active !== tab) setPrefs({ ...prefs, tab: active });
  useEffect(() => {
    try {
      localStorage.setItem(key, [expanded ? "open" : "closed", height, active].join("/"));
    } catch {
      // Preferences remain usable for this session when storage is blocked.
    }
  }, [key, expanded, height, active]);

  const { entries, failed, retry, hasOlder, busy, loadOlder } = useHistory(scope);
  const latest = entries?.[0];
  const summary = latest ? describeEntry(latest) : failed ? "Activity unavailable" : entries ? "No activity yet" : "Loading activity…";
  return (
    <section aria-label="Encounter console" className={styles.console} style={{ height: expanded ? height : undefined }}>
      <div className={styles.bar}>
        <button type="button" className={styles.toggle} aria-expanded={expanded}
          onClick={() => setPrefs({ ...prefs, expanded: !expanded })}>
          {expanded ? "Collapse" : "Activity"}
          {!expanded && <span className={styles.summary} title={summary}>{summary}</span>}
        </button>
        {expanded && available.map(name => (
          <button key={name} type="button" aria-pressed={name === active}
            onClick={() => setPrefs({ ...prefs, tab: name })}>{name}</button>
        ))}
        {!!pendingCount && <span>{pendingCount} pending</span>}
        {expanded && <button type="button" className={styles.size}
          onClick={() => setPrefs({ ...prefs, height: height === 200 ? 320 : 200 })}>
          {height === 200 ? "Taller" : "Shorter"}
        </button>}
      </div>
      {expanded && <div key={active} className={styles.body} role="region" aria-label={active} tabIndex={0}>
        {active !== "Activity" ? slots[active] : failed ? (
          <p>Activity unavailable. <button type="button" onClick={retry}>Retry</button></p>
        ) : !entries ? <p>Loading activity…</p> : (
          <>
            <Activity entries={entries} />
            {hasOlder && <button type="button" className="btn btn-secondary" disabled={busy} onClick={loadOlder}>
              Load older
            </button>}
          </>
        )}
      </div>}
    </section>
  );
}
