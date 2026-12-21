import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { CombatEventRecord, CombatEventSource, UpdateCombatEventRequest } from "shared/DTO/combatStats.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { useEncounterStats, useUpdateCombatEvent } from "../../api/dnd5e/stats/hooks/useEncounterStats.js";
import { aggregateCombatEvents } from "shared/domain/encounters/dnd5e/combatEvents.js";
import { CombatStatsSummary, labelFor, type Metric } from "./CombatStatsSummary.js";
import styles from "./EncounterStatsModal.module.css";

const TABS = ["Summary", "Combat Log"] as const;
type Tab = typeof TABS[number];

const EVENT_LABEL: Record<CombatEventRecord["eventType"], string> = {
  damage: "Damage",
  heal: "Healing",
  temp_hp: "Temporary HP",
  downed: "Downed",
  killed: "Killed",
  revived: "Revived",
  death_save: "Death save",
};

function eventResult(event: CombatEventRecord) {
  const notes: string[] = [];
  if (event.eventType === "damage" || event.eventType === "heal" || event.eventType === "temp_hp") {
    notes.push(`${event.effectiveAmount} of ${event.rawAmount} HP`);
  }
  if (event.tempHpAbsorbed) notes.push(`${event.tempHpAbsorbed} absorbed by temp HP`);
  if (event.overkillAmount) notes.push(`${event.overkillAmount} ${event.eventType === "heal" ? "overhealing" : "overkill"}`);
  if (event.causedDown) notes.push("Downed");
  if (event.causedKill) notes.push("Killed");
  if (event.deathSaveOutcome) notes.push(event.deathSaveOutcome === "success" ? "Success" : "Failure");
  return notes.join(" · ") || "—";
}

type SourceChoice = { value: string; label: string; source: CombatEventSource };
const SPECIAL_SOURCES: SourceChoice[] = [
  { value: "unknown", label: "Unattributed", source: { kind: "unknown" } },
  { value: "environment", label: "Environment / Hazard", source: { kind: "environment" } },
];

function sourceName(event: CombatEventRecord) {
  if (event.sourceKind === "combatant" || event.sourceKind === "group") return event.sourceName ?? "Combatant";
  return event.sourceKind === "environment" ? "Environment / Hazard" : "Unattributed";
}

function LogSource({ event, sources, disabled, onChange }: {
  event: CombatEventRecord;
  sources: readonly SourceChoice[];
  disabled: boolean;
  onChange: (source: CombatEventSource) => void;
}) {
  // A member of a group with shared credit is still listed as that member.
  const credited = event.sourceKind === "combatant" || event.sourceKind === "group";
  const currentValue = !credited ? event.sourceKind
    : event.sourceInstanceId === null ? `group:${event.sourceGroup?.id}` : String(event.sourceInstanceId);
  return (
    <select
      aria-label={`Source for ${EVENT_LABEL[event.eventType].toLowerCase()} to ${event.targetName} (event ${event.id})`}
      className={styles.source}
      disabled={disabled}
      value={currentValue}
      onChange={(change) => {
        const choice = sources.find(({ value }) => value === change.target.value);
        if (choice) onChange(choice.source);
      }}
    >
      {credited && !sources.some(({ value }) => value === currentValue) && (
        <option value={currentValue} disabled>{sourceName(event)}</option>
      )}
      {sources.map(({ value, label }) => (
        <option key={value} value={value}>
          {credited && value === currentValue ? sourceName(event) : label}
        </option>
      ))}
    </select>
  );
}

export type Trace = { key: string; metric: Metric; name: string; campaignMaximum?: number };

function contributes(event: CombatEventRecord, trace: Trace, maximum: number) {
  // Use the same arithmetic, side and pool identities as the comparison, including self-hits.
  const rows = aggregateCombatEvents([event], trace.campaignMaximum !== undefined ? "campaign" : "encounter");
  const row = rows.flatMap(entry => [entry, ...entry.members ?? []]).find(entry => entry.key === trace.key);
  return !!row && row[trace.metric] > 0 && (trace.metric !== "biggestHit" || row.biggestHit === maximum);
}

type EncounterStatsModalProps = {
  expectedRun?: string | null;
  initialTrace?: Trace;
  campaignId?: number;
  system: SystemType;
  encounterId: number;
  isGm: boolean;
  combatants: readonly Pick<DnD5eEntity, "instanceId" | "displayName" | "name">[];
  onClose: () => void;
};

export function EncounterStatsModal({ system, encounterId, isGm, combatants, onClose, expectedRun, initialTrace, campaignId }: EncounterStatsModalProps) {
  const id = useId();
  const summaryTab = useRef<HTMLButtonElement>(null);
  const logTab = useRef<HTMLButtonElement>(null);
  const [tab, setTab] = useState<Tab>(initialTrace ? "Combat Log" : "Summary");
  const [trace, setTrace] = useState(initialTrace);
  const content = useRef<HTMLDivElement>(null);
  const place = useRef<{ button: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    if (tab === "Summary" && place.current && content.current) {
      const { button, top } = place.current;
      (button.isConnected ? button : summaryTab.current)?.focus({ preventScroll: true });
      content.current.scrollTop = top;
      place.current = null;
    }
  }, [tab]);
  const [unattributedOnly, setUnattributedOnly] = useState(false);
  const { data: response, isError, error, refetch, isFetchedAfterMount } = useEncounterStats(system, encounterId, isGm ? undefined : campaignId);
  const correction = useUpdateCombatEvent(system, encounterId);

  const stale = response && isFetchedAfterMount && (response.encounterId !== encounterId ||
    (campaignId !== undefined && response.campaignId !== campaignId) ||
    (expectedRun !== undefined && response.runId !== expectedRun) || (!isGm && response.phase !== "ended"));
  const data = isFetchedAfterMount && !stale && !isError ? response : undefined;
  const choices = new Map<string, SourceChoice>();
  const add = (id: number, label: string) => choices.set(String(id), {
    value: String(id), label, source: { kind: "combatant", instanceId: id },
  });
  const sides = ["party", "ally", "neutral", "enemy", "unknown"];
  const ordered = [...data?.combatants ?? []].sort((a, b) => sides.indexOf(a.side) - sides.indexOf(b.side));
  for (const row of ordered) {
    if (row.groupId !== undefined) choices.set("group:" + row.groupId, {
      value: "group:" + row.groupId, label: row.name, source: { kind: "group", groupId: row.groupId },
    });
    for (const member of row.members ?? [row]) if (member.instanceId !== null) add(member.instanceId, member.name);
  }
  for (const entity of combatants) add(entity.instanceId, entity.displayName ?? entity.name);
  const sources = [...SPECIAL_SOURCES, ...choices.values()];
  const tracedRow = data?.combatants.flatMap(row => [row, ...row.members ?? []]).find(row => row.key === trace?.key);
  const maximum = trace?.campaignMaximum ?? tracedRow?.biggestHit ?? 0;
  const events = tab === "Summary" ? undefined : data?.events.filter(event => (isGm || !event.isVoided) &&
    (!trace || contributes(event, trace, maximum)) && (!unattributedOnly ||
      (event.eventType === "damage" && event.sourceKind === "unknown" && !event.isVoided)));
  const changeTab = (next: Tab) => {
    if (next === "Summary") setTrace(undefined);
    if (next === "Combat Log" && tab !== next && content.current) content.current.scrollTop = 0;
    setTab(next);
    (next === "Summary" ? summaryTab : logTab).current?.focus();
  };
  const handleTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Home" || event.key === "End" || event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      changeTab(event.key === "Home" || (event.key !== "End" && tab === "Combat Log") ? "Summary" : "Combat Log");
    }
  };
  const patchEvent = (eventId: number, patch: UpdateCombatEventRequest) => correction.mutate({ eventId, patch });

  return (
    <Dialog isOpen onClose={onClose} title="Encounter Statistics" className={styles.modal} contentRef={content} initialFocusRef={initialTrace ? logTab : summaryTab}>
      <div className={styles.header}>
        {data && <p>{data.encounterName} · {data.totalRounds} {data.totalRounds === 1 ? "round" : "rounds"}</p>}
        <div className={styles.tabs} role="tablist" aria-label="Encounter statistics views">
          {TABS.map((label, index) => (
            <button
              type="button"
              role="tab"
              key={label}
              ref={label === "Summary" ? summaryTab : logTab}
              id={`${id}-tab-${index}`}
              aria-selected={tab === label}
              aria-controls={`${id}-panel-${index}`}
              tabIndex={tab === label ? 0 : -1}
              onClick={() => changeTab(label)}
              onKeyDown={handleTabKey}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {isError && (
        <div className={styles.error}>
          <p role="alert">{error.message}</p>
          <button type="button" className="btn btn-secondary" onClick={() => void refetch()}>Retry</button>
        </div>
      )}
      {stale && <p role="alert">This fight is no longer available.</p>}
      {!data && !stale && !isError && <p role="status">Loading encounter statistics…</p>}

      <div role="tabpanel" id={`${id}-panel-0`} aria-labelledby={`${id}-tab-0`} hidden={tab !== "Summary"} tabIndex={0}>
        {data && (
          <CombatStatsSummary
            combatants={data.combatants}
            attribution={data.attribution}
            detail={(row, metric) => row[metric] > 0 && <button type="button" className="btn btn-secondary"
              aria-label={`View ${row.name} · ${labelFor(metric)} in log`} onClick={event => {
                place.current = { button: event.currentTarget, top: content.current?.scrollTop ?? 0 };
                setTrace({ key: row.key, metric, name: row.name });
                setUnattributedOnly(false);
                changeTab("Combat Log");
              }}>View in log</button>}
            onReviewUnattributed={isGm ? () => {
              setUnattributedOnly(true);
              changeTab("Combat Log");
            } : undefined}
          />
        )}
      </div>
      <div role="tabpanel" id={`${id}-panel-1`} aria-labelledby={`${id}-tab-1`} hidden={tab !== "Combat Log"} tabIndex={0}>
        {data && (
          <>
            <div className={styles.header}>
              <button type="button" className="btn btn-secondary" onClick={initialTrace ? onClose : () => changeTab("Summary")}>
                {initialTrace ? "Back to totals" : "Back to summary"}
              </button>
              {trace && <><strong>{trace.name} · {labelFor(trace.metric)}</strong>
                <button type="button" className="btn btn-secondary" onClick={() => setTrace(undefined)}>Show all</button></>}
            </div>
            {isGm && !trace && (
              <label className={styles.filter}>
                <input type="checkbox" checked={unattributedOnly} onChange={(event) => setUnattributedOnly(event.target.checked)} />
                Unattributed damage only
              </label>
            )}
            {correction.isError && <p className={styles.error} role="alert">{correction.error.message}</p>}
            {events?.length ? (
              <ol className={styles.log} aria-label="Combat events">
                {events.map((event, index) => (
                  <li key={event.id} className={event.isVoided ? styles.voided : undefined}>
                    {events[index - 1]?.roundNum !== event.roundNum && <h3>Round {event.roundNum}</h3>}
                    <details>
                      <summary>
                        {sourceName(event)} → {event.targetName} · {EVENT_LABEL[event.eventType]}
                        {["damage", "heal", "temp_hp"].includes(event.eventType) && ` ${event.effectiveAmount} HP`}
                        {event.isVoided && <small>Voided</small>}
                      </summary>
                      <p>Turn {event.turnIndex + 1} · <span>{eventResult(event)}</span></p>
                      {isGm && <div className={styles.controls}>
                        <LogSource event={event} sources={sources} disabled={correction.isPending}
                          onChange={source => patchEvent(event.id, { source })} />
                        <button type="button" className="btn btn-secondary" disabled={correction.isPending}
                          aria-label={`${event.isVoided ? "Restore" : "Void"} event ${event.id}`}
                          onClick={() => patchEvent(event.id, { isVoided: !event.isVoided })}>
                          {event.isVoided ? "Restore" : "Void"}
                        </button>
                      </div>}
                    </details>
                  </li>
                ))}
              </ol>
            ) : <p>{trace ? "No matching results." : unattributedOnly ? "No unattributed damage." : "No combat events recorded."}</p>}
          </>
        )}
      </div>
    </Dialog>
  );
}
