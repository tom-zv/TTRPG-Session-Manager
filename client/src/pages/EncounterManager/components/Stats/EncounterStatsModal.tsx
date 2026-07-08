import { useId, useRef, useState, type KeyboardEvent } from "react";
import type { CombatEventRecord, CombatEventSource, UpdateCombatEventRequest } from "shared/DTO/combatStats.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { useEncounterStats, useUpdateCombatEvent } from "../../api/dnd5e/stats/hooks/useEncounterStats.js";
import { CombatStatsSummary } from "./CombatStatsSummary.js";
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
  if (event.sourceKind === "combatant") return event.sourceName ?? "Combatant";
  return event.sourceKind === "environment" ? "Environment / Hazard" : "Unattributed";
}

function LogSource({ event, sources, disabled, onChange }: {
  event: CombatEventRecord;
  sources: readonly SourceChoice[];
  disabled: boolean;
  onChange: (source: CombatEventSource) => void;
}) {
  const currentValue = event.sourceKind === "combatant" ? String(event.sourceInstanceId) : event.sourceKind;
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
      {event.sourceKind === "combatant" && !sources.some(({ value }) => value === currentValue) && (
        <option value={currentValue} disabled>{sourceName(event)}</option>
      )}
      {sources.map(({ value, label }) => (
        <option key={value} value={value}>
          {event.sourceKind === "combatant" && value === currentValue ? sourceName(event) : label}
        </option>
      ))}
    </select>
  );
}

type EncounterStatsModalProps = {
  system: SystemType;
  encounterId: number;
  isGm: boolean;
  combatants: readonly Pick<DnD5eEntity, "instanceId" | "displayName" | "name">[];
  onClose: () => void;
};

export function EncounterStatsModal({ system, encounterId, isGm, combatants, onClose }: EncounterStatsModalProps) {
  const id = useId();
  const summaryTab = useRef<HTMLButtonElement>(null);
  const logTab = useRef<HTMLButtonElement>(null);
  const [tab, setTab] = useState<Tab>("Summary");
  const [unattributedOnly, setUnattributedOnly] = useState(false);
  const { data, isError, error, refetch } = useEncounterStats(system, encounterId, { enabled: true });
  const correction = useUpdateCombatEvent(system, encounterId);

  const sources = [
    ...SPECIAL_SOURCES,
    ...combatants.map((entity): SourceChoice => ({
      value: String(entity.instanceId),
      label: entity.displayName ?? entity.name,
      source: { kind: "combatant", instanceId: entity.instanceId },
    })),
  ];

  const events = data?.events.filter((event) => (isGm || !event.isVoided) && (!unattributedOnly
    || (event.eventType === "damage" && event.sourceKind === "unknown" && !event.isVoided)));
  const changeTab = (next: Tab) => {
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
    <Dialog isOpen onClose={onClose} title="Encounter Statistics" className={styles.modal} initialFocusRef={summaryTab}>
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
              onClick={() => setTab(label)}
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
      {!data && !isError && <p role="status">Loading encounter statistics…</p>}

      <div role="tabpanel" id={`${id}-panel-0`} aria-labelledby={`${id}-tab-0`} hidden={tab !== "Summary"} tabIndex={0}>
        {data && (
          <CombatStatsSummary
            combatants={data.combatants}
            attribution={data.attribution}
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
            {isGm && (
              <label className={styles.filter}>
                <input type="checkbox" checked={unattributedOnly} onChange={(event) => setUnattributedOnly(event.target.checked)} />
                Unattributed damage only
              </label>
            )}
            {correction.isError && <p className={styles.error} role="alert">{correction.error.message}</p>}
            {events?.length ? (
              // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- keyboard-scrollable table
              <div className={styles.tableScroll} role="region" aria-label="Combat events" tabIndex={0}>
                <table className={styles.table} aria-label="Combat events">
                  <thead>
                    <tr>
                      <th scope="col">Round / Turn</th>
                      <th scope="col">Event</th>
                      <th scope="col">Source</th>
                      <th scope="col">Target</th>
                      <th scope="col">Result</th>
                      {isGm && <th scope="col">Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {events.map((event) => (
                      <tr key={event.id} className={event.isVoided ? styles.voided : undefined}>
                        <td>{event.roundNum} / {event.turnIndex + 1}</td>
                        <th scope="row">
                          <span>{EVENT_LABEL[event.eventType]}</span>
                          {event.isVoided && <small>Voided</small>}
                        </th>
                        <td>{isGm
                          ? <LogSource event={event} sources={sources} disabled={correction.isPending} onChange={(source) => patchEvent(event.id, { source })} />
                          : sourceName(event)}</td>
                        <td>{event.targetName}</td>
                        <td>{eventResult(event)}</td>
                        {isGm && (
                          <td>
                            <button
                              type="button"
                              className={`btn ${event.isVoided ? "btn-secondary" : "btn-danger-ghost"}`}
                              disabled={correction.isPending}
                              aria-label={`${event.isVoided ? "Restore" : "Void"} event ${event.id}`}
                              onClick={() => patchEvent(event.id, { isVoided: !event.isVoided })}
                            >
                              {event.isVoided ? "Restore" : "Void"}
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p>{unattributedOnly ? "No unattributed damage." : "No combat events recorded."}</p>}
          </>
        )}
      </div>
    </Dialog>
  );
}
