import { useLayoutEffect, useRef, useState } from "react";
import type { CombatantStatsRow, CombatEventRecord, CombatEventSource, EncounterCombatStats, UpdateCombatEventRequest } from "shared/DTO/combatStats.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { aggregateCombatEvents } from "shared/domain/encounters/dnd5e/combatEvents.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { useEncounterStats, useUpdateCombatEvent } from "../../api/dnd5e/stats/hooks/useEncounterStats.js";
import { EncounterApiError } from "../../api/encounterApi.js";
import { CombatLog } from "./CombatLog.js";
import { CombatStatsSummary, labelFor, type Metric } from "./CombatStatsSummary.js";
import { StatsBlank, StatsFrame, StatsNotice, type Tab } from "./StatsFrame.js";
import styles from "./StatsFrame.module.css";

const EVENT_LABEL: Record<CombatEventRecord["eventType"], string> = {
  damage: "Damage",
  heal: "Healing",
  temp_hp: "Temporary HP",
  downed: "Downed",
  killed: "Killed",
  revived: "Revived",
  death_save: "Death save",
};

type SourceChoice = { value: string; label: string; source: CombatEventSource };
const SPECIAL_SOURCES: SourceChoice[] = [
  { value: "unknown", label: "Unattributed", source: { kind: "unknown" } },
  { value: "environment", label: "Environment / Hazard", source: { kind: "environment" } },
];

function sourceName(event: CombatEventRecord) {
  if (event.sourceKind === "combatant" || event.sourceKind === "group") return event.sourceName ?? "Combatant";
  return event.sourceKind === "environment" ? "Environment / Hazard" : "Unattributed";
}

function LogSource({ event, sources, busy, onChange }: {
  event: CombatEventRecord;
  sources: readonly SourceChoice[];
  busy: boolean;
  onChange: (source: CombatEventSource) => void;
}) {
  // A member of a group with shared credit is still listed as that member.
  const credited = event.sourceKind === "combatant" || event.sourceKind === "group";
  const currentValue = !credited ? event.sourceKind
    : event.sourceInstanceId === null ? `group:${event.sourceGroup?.id}` : String(event.sourceInstanceId);
  return (
    <select
      aria-label={`Source for ${EVENT_LABEL[event.eventType].toLowerCase()} to ${event.targetName} (event ${event.id})`}
      // Not `disabled`, which would drop the focus to the page.
      aria-disabled={busy || undefined}
      value={currentValue}
      onChange={(change) => {
        const choice = sources.find(({ value }) => value === change.target.value);
        if (choice && !busy) onChange(choice.source);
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

const everyRow = (rows: readonly CombatantStatsRow[]) => rows.flatMap(row => [row, ...row.members ?? []]);

/** The entries that made up one figure, by the arithmetic, side and pool identities of the comparison itself. */
function contributing(events: readonly CombatEventRecord[], { key, metric, campaignMaximum }: Omit<Trace, "name">, maximum: number) {
  const mode = campaignMaximum !== undefined ? "campaign" : "encounter";
  return events.filter(event => {
    const row = everyRow(aggregateCombatEvents([event], mode)).find(entry => entry.key === key);
    return !!row && row[metric] > 0 && (metric !== "biggestHit" || row.biggestHit === maximum);
  });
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
  const summaryTab = useRef<HTMLButtonElement>(null);
  const logTab = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<Tab>(initialTrace ? "Combat Log" : "Summary");
  const [trace, setTrace] = useState(initialTrace);
  const [unattributedOnly, setUnattributedOnly] = useState(false);
  const { data: response, isError, error, refetch, isFetchedAfterMount } = useEncounterStats(system, encounterId, isGm ? undefined : campaignId);
  const correction = useUpdateCombatEvent(system, encounterId);

  // The last results read while this was open. A failed refresh leaves them, a lost or replaced fight takes them.
  const [kept, setKept] = useState<EncounterCombatStats>();
  const [retired, setRetired] = useState(false);
  const fresh = isFetchedAfterMount && !isError ? response : undefined;
  const latest = fresh ?? kept;
  const lost = isError && error instanceof EncounterApiError && [401, 403, 404].includes(error.status);
  const replaced = !!latest && (latest.encounterId !== encounterId ||
    (campaignId !== undefined && latest.campaignId !== campaignId) ||
    (expectedRun !== undefined && latest.runId !== expectedRun) || (!isGm && latest.phase !== "ended") ||
    // Once shown, another run never takes its place. A fight recorded before runs has none yet.
    (!!kept && kept.runId !== null && latest.runId !== kept.runId));
  if (kept && !retired && (replaced || lost)) setRetired(true);
  const gone = retired || replaced;
  if (fresh && !gone && fresh !== kept) setKept(fresh);
  const data = gone || lost ? undefined : latest;

  const place = useRef<{ from?: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!panel.current) return;
    if (tab === "Combat Log") panel.current.scrollTop = 0;
    else if (place.current) {
      const { from, top } = place.current;
      if (from) (from.isConnected ? from : summaryTab.current)?.focus({ preventScroll: true });
      panel.current.scrollTop = top;
      place.current = null;
    }
  }, [tab]);
  // A refresh or a correction can remove the control that had the focus.
  useLayoutEffect(() => {
    if (kept && document.activeElement === document.body) panel.current?.focus({ preventScroll: true });
  });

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

  // A campaign trace carries the campaign's identity, which this fight's rows do not have.
  const tracedRow = data && trace && everyRow(trace.campaignMaximum !== undefined
    ? aggregateCombatEvents(data.events, "campaign") : data.combatants).find(row => row.key === trace.key);
  const events = tab === "Summary" || !data ? []
    : trace ? contributing(data.events, trace, trace.campaignMaximum ?? tracedRow?.biggestHit ?? 0)
      : data.events.filter(event => (isGm || !event.isVoided) && (!unattributedOnly ||
        (event.eventType === "damage" && event.sourceKind === "unknown" && !event.isVoided)));
  const showAll = () => {
    setTrace(undefined);
    setUnattributedOnly(false);
  };
  const changeTab = (next: Tab, from?: HTMLElement) => {
    if (next === tab) return;
    if (tab === "Summary") place.current = { from, top: panel.current?.scrollTop ?? 0 };
    else showAll();
    setTab(next);
    if (next === "Combat Log") logTab.current?.focus();
  };
  const patchEvent = (eventId: number, patch: UpdateCombatEventRequest) => correction.mutate({ eventId, patch });

  const blank = gone
    ? <StatsBlank role="alert" title="This fight is no longer available.">It was reset or deleted while this was open.</StatsBlank>
    : data ? undefined
      : isError ? <StatsBlank role="alert" title={error.message} onRetry={() => void refetch()} />
        : <StatsBlank role="status" title="Loading encounter statistics…" />;
  const notice = data && (isError
    ? <StatsNotice onRetry={() => void refetch()}>Couldn’t refresh. These are the last results.</StatsNotice>
    : correction.isError && tab === "Combat Log" && <StatsNotice>{correction.error.message}</StatsNotice>);

  return (
    <Dialog isOpen hideHeader onClose={onClose} title="Encounter Statistics" className={styles.dialog}
      initialFocusRef={initialTrace ? logTab : summaryTab}>
      <StatsFrame name={data?.encounterName} state={data && (data.phase === "running" ? `Running · round ${data.totalRounds}`
        : `Ended · ${data.totalRounds} ${data.totalRounds === 1 ? "round" : "rounds"}`)}
      tab={tab} onTab={changeTab} tabRefs={{ Summary: summaryTab, "Combat Log": logTab }} panelRef={panel} onClose={onClose}
      notice={notice}>
        {blank}
        {data && <>
          {/* Stays mounted, so the sort, the open rows and the figure to return to are still there. */}
          <div hidden={tab !== "Summary"}>
            <CombatStatsSummary combatants={data.combatants} attribution={data.attribution} playerView={!isGm}
              countEntries={(row, metric) => contributing(data.events, { key: row.key, metric }, row.biggestHit).length}
              onTrace={(row, metric, from) => {
                setTrace({ key: row.key, metric, name: row.name });
                setUnattributedOnly(false);
                changeTab("Combat Log", from);
              }}
              onReviewUnattributed={isGm ? () => {
                setUnattributedOnly(true);
                changeTab("Combat Log", document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
              } : undefined} />
          </div>
          {tab === "Combat Log" && <CombatLog events={events} showTurns={isGm}
            filter={trace ? `${trace.name} · ${labelFor(trace.metric)} · ${tracedRow?.[trace.metric] ?? 0}`
              : unattributedOnly ? "Unattributed damage" : undefined}
            empty={unattributedOnly ? "No unattributed damage." : undefined}
            onShowAll={() => { showAll(); logTab.current?.focus(); }}
            onBack={initialTrace ? onClose : () => changeTab("Summary")}
            backLabel={initialTrace ? "Back to totals" : "Summary"}
            corrections={isGm ? event => <>
              <LogSource event={event} sources={sources} busy={correction.isPending}
                onChange={source => patchEvent(event.id, { source })} />
              <Button size="sm" aria-disabled={correction.isPending || undefined}
                aria-label={`${event.isVoided ? "Restore" : "Void"} event ${event.id}`}
                // The second click of a double click would undo the first.
                onClick={click => { if (click.detail < 2 && !correction.isPending) patchEvent(event.id, { isVoided: !event.isVoided }); }}>
                {event.isVoided ? "Restore" : "Void"}
              </Button>
            </> : undefined} />}
        </>}
      </StatsFrame>
    </Dialog>
  );
}
