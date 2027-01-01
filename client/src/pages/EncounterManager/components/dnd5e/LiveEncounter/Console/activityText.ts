import type { CombatEventRecord } from "shared/DTO/combatStats.js";
import { TURN_ADVANCED, type HistoryEntry, type HistoryOutcome, type HistoryPreview, type HistoryRefusal, type HistorySummary } from "shared/DTO/encounterHistory.js";
import { reactionUseCost } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { possessive } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import type { Reopened } from "../../../../hooks/useCombatTargets.js";
import type { ReopenedInput } from "../../Shared/reopenDraft.js";

export function describeEntry(entry: HistorySummary) {
  const targets = entry.affected.map(target => target.name).join(", ");
  return [entry.summary, targets, !entry.isEffective && "Undone"].filter(Boolean).join(" · ");
}

type HpEvent = CombatEventRecord & { eventType: "damage" | "heal" | "temp_hp" };
export type HpResult = { instanceId: number; name: string; event: HpEvent | null };

/** What an action did to HP, once per recipient. A fall or a death comes from the same hit. */
export function hpResults({ results }: HistorySummary): HpResult[] {
  return results.flatMap(({ instanceId, name, event }): HpResult[] => !event ? [{ instanceId, name, event }]
    : event.eventType === "damage" || event.eventType === "heal" || event.eventType === "temp_hp" ? [{ instanceId, name, event: event as HpEvent }] : []);
}

function creditName(kind: CombatEventRecord["sourceKind"], name: string | null, group?: string) {
  if (kind === "environment") return "Environment";
  if (kind === "unknown") return "Unattributed";
  return group ?? name ?? "Unattributed";
}
/** Who has the credit now. */
export const creditOf = (event: CombatEventRecord) =>
  creditName(event.sourceKind, event.sourceName, event.sourceKind === "group" ? event.sourceGroup?.name : undefined);
/** Who was recorded to have done it, whoever got the credit since. */
const doneBy = (event: CombatEventRecord) => event.actor?.name ?? (event.correctedFrom
  ? creditName(event.correctedFrom.kind, event.correctedFrom.name, event.correctedFrom.kind === "group" ? event.correctedFrom.group?.name : undefined)
  : creditOf(event));

/** What a draft that replaces this action has to know of it. */
export function reopenedOf(entry: HistoryEntry, { guard, source }: ReopenedInput): Reopened {
  const events = hpResults(entry).flatMap(({ event }) => event ?? []);
  const excluded = events.filter(event => event.isVoided).length;
  return {
    operationId: entry.operationId, title: entryTitle(entry), source,
    ...(excluded > 0 && { excluded: excluded === events.length ? "all" : "some" }),
    credits: events.filter(({ targetInstanceId }) => targetInstanceId !== guard).map(event => ({
      name: creditOf(event),
      source: event.sourceKind === "combatant" && event.sourceInstanceId !== null ? { kind: "combatant", instanceId: event.sourceInstanceId }
        : event.sourceKind === "group" && event.sourceGroup ? { kind: "group", groupId: event.sourceGroup.id }
        : { kind: event.sourceKind === "environment" ? "environment" : "unknown" },
    })),
  };
}

const KINDS = { damage: "Damage", heal: "Healing", temp_hp: "Temporary HP" };
const kindOf = (results: HpResult[]) => {
  const kinds = new Set(results.map(({ event }) => event?.eventType ?? "damage"));
  return kinds.size === 1 ? [...kinds][0] : undefined;
};

/** "Seren cast Shield · Override", for a row that is one named reaction. */
export const reactionTitle = ({ use, affected: [who] }: HistorySummary) =>
  use && who && `${who.name} ${use.spell ? "cast" : "used"} ${use.name}${use.override ? " · Override" : ""}`;

/** What an action was, in the words of the study: who did what to whom. Anything else keeps its summary. */
export function entryTitle(entry: HistorySummary): string {
  const used = reactionTitle(entry);
  if (used) return used;
  const results = hpResults(entry), kind = kindOf(results);
  if (!kind || entry.reversal) return describeEntry({ ...entry, isEffective: true });
  if (entry.actionLabel) return entry.actionLabel;
  if (results.length > 1) return `${KINDS[kind]} · ${results.length} targets`;
  const [{ name, event }] = results;
  const by = event ? doneBy(event) : undefined;
  if (by === undefined) return describeEntry({ ...entry, isEffective: true });
  if (by === "Unattributed") return kind === "damage" ? `Unattributed hit on ${name}` : `${KINDS[kind]} · ${name}`;
  return kind === "damage" ? `${by} hit ${name}` : kind === "heal" ? `${by} healed ${name}` : `${by} gave ${name} temporary HP`;
}

/** What one recipient got. */
export function resultText({ event }: HpResult): string {
  if (!event) return "No damage";
  if (event.eventType === "temp_hp") return `${event.effectiveAmount} temporary HP`;
  if (event.eventType === "heal") {
    return [`${event.effectiveAmount} HP regained`, event.rawAmount > event.effectiveAmount && `${event.rawAmount - event.effectiveAmount} overhealing`]
      .filter(Boolean).join(" · ");
  }
  return [`${event.effectiveAmount} HP lost`, event.tempHpAbsorbed > 0 && `${event.tempHpAbsorbed} temporary`, event.causedKill ? "Killed" : event.causedDown && "Down"]
    .filter(Boolean).join(" · ");
}

export function entryDetail(entry: HistoryEntry): string {
  const results = hpResults(entry), events = results.flatMap(({ event }) => event ?? []);
  const title = entryTitle(entry);
  const rest = kindOf(results) ? entry.summary.split(", ").slice(1) : [];
  const excluded = events.filter(event => event.isVoided).length;
  return [
    entry.use && reactionUseCost(entry.use),
    entry.actionLabel && results.length === 1 && results[0].name,
    results.length > 1 ? results.map(({ name }) => name).join(", ") : results.length === 1 && resultText(results[0]),
    ...rest,
    entry.offTurn && (title.startsWith(entry.offTurn) ? "Off turn" : `By ${entry.offTurn}, off turn`),
    events.length === 1 && events[0].correctedFrom && `Credit to ${creditOf(events[0])}`,
    events.length > 1 && events.some(event => event.correctedFrom) && "Credit corrected",
    excluded > 0 && (excluded === events.length ? "Excluded from stats" : `${excluded} excluded from stats`),
    entry.source === "player" && "By a player",
  ].filter(Boolean).join(" · ");
}

/** The number at the end of a row, and its colour. */
export function entryAmount(entry: HistorySummary): { kind: "damage" | "heal" | "effect" | "reaction" | "other"; text?: string } {
  const results = hpResults(entry), kind = kindOf(results);
  if (entry.use) return { kind: "reaction" };
  if (entry.reversal) return { kind: "other" };
  if (!kind) return { kind: /effect|condition/i.test(entry.summary) ? "effect" : "other" };
  if (results.length > 1) {
    const total = results.reduce((sum, { event }) => sum + (event?.effectiveAmount ?? 0), 0);
    return { kind: kind === "damage" ? "damage" : "heal", text: kind === "temp_hp" ? undefined : `${total} HP ${kind === "damage" ? "lost" : "regained"}` };
  }
  const amount = results[0].event?.rawAmount ?? 0;
  return { kind: kind === "damage" ? "damage" : "heal", text: `${kind === "damage" ? "−" : "+"}${amount}` };
}

const LIFE: Record<string, string> = { up: "Up", down: "Down", stable: "Stable", dead: "Dead", grave: "In the Grave" };
const PLACE: Record<string, string> = { play: "In play", reserve: "In reserve", null: "Not in the fight" };
const REMINDER: Record<string, string> = { scheduled: "Scheduled", pending: "Pending", done: "Done", null: "None" };
const CHECK: Record<string, string> = { due: "Due now", deferred: "Deferred", passed: "Passed", failed: "Failed", dismissed: "Dismissed", null: "Not asked" };
const saves = (value: HistoryOutcome["before"]) => {
  const [passed, failed] = String(value).split("/");
  return `${passed} passed, ${failed} failed`;
};

/** An action that ended a turn, with whatever was answered in its review. */
export const isAdvance = ({ summary }: Pick<HistorySummary, "summary">) => summary.startsWith(TURN_ADVANCED);
export const turnOutcome = (outcomes: readonly HistoryOutcome[] | undefined) => outcomes?.find(({ kind }) => kind === "turn");

const effectOf = ({ subject, source }: Pick<HistoryOutcome, "subject" | "source">) => source ? `${subject} (${source})` : subject;

/** What a review adds to its lines: the checks of that turn that have an action of their own, and stay as they are. */
export function settledText(outcomes: readonly HistoryOutcome[]): string | undefined {
  const kept = outcomes.filter(({ kind }) => kind === "settledCheck");
  return kept.length ? `Settled on their own and stay so: ${kept.map(({ name, after, ...row }) =>
    `${[name, effectOf(row)].filter(Boolean).join(" · ")} ${String(after)}`).join(", ")}.` : undefined;
}

/** One line of a review of that kind. `players` marks something they would newly see. */
export function outcomeLine({ kind, name, subject, source, turn, effect, save, before, after }: HistoryOutcome, reversal?: HistoryPreview["kind"]): { label: string; value: string; players?: true } {
  const change = (was: string, is: string) => was === is ? "Changes" : `${was} → ${is}`;
  const words = (map: Record<string, string>) => change(map[String(before)] ?? String(before), map[String(after)] ?? String(after));
  const plain = (nothing: string) => change(before === null ? nothing : String(before), after === null ? nothing : String(after));
  const state = (back: string, gone: string) => before && after ? "Changes" : after ? back : gone;
  const about = [name, effectOf({ subject, source })].filter(Boolean).join(" · ");
  switch (kind) {
    case "hp": return { label: `${name} · HP`, value: plain("—") };
    case "maxHp": return { label: `${name} · Maximum HP`, value: plain("—") };
    case "tempHp": return { label: `${name} · Temporary HP`, value: plain("0") };
    case "exhaustion": return { label: `${name} · Exhaustion`, value: plain("0") };
    case "armorClass": return { label: `${name} · Armor Class`, value: plain("Worked out") };
    case "initiative": return { label: `${name} · Initiative`, value: plain("Not entered") };
    case "life": return { label: name, value: words(LIFE) };
    case "deathSaves": return { label: `${name} · Death saves`, value: change(saves(before), saves(after)) };
    case "spend": return { label: about, value: typeof after === "number" ? `${String(before)} → ${after} used` : before === after ? `Stays ${after ? "used" : "ready"}` : words({ true: "Used", false: "Ready" }) };
    case "item": return { label: about, value: state("Returned to inventory", "Used up") };
    case "resource": return { label: about, value: `${String(before)} → ${String(after)} remaining` };
    case "keptResource": return { label: about, value: [before === null ? "No longer on the sheet." : `Stays at ${String(before)} remaining.`,
      reversal === "redo" ? "Never given back, so not taken again." : before === null ? "Not given back." : "Changed since."].join(" ") };
    case "concentration": return { label: `${name} · Concentration`, value: state("Restored", "Ends") };
    case "effect": return { label: about, value: typeof before === "string" ? words({ active: "Active", ended: "Ended" }) : state("Restored", "Removed") };
    case "turnCheck": {
      const check = (value: typeof before) => value === "turnEnd" ? turn ? `Save at ${possessive(turn)} turn end` : "Save at turn end" : CHECK[String(value)];
      if (!effect) return { label: `${about} · ${save ? `${save.toUpperCase()} save` : "Check"}`, value: change(check(before), check(after)) };
      if (effect === "stays") return { label: about, value: change(check(before), check(after)) };
      const ended = (value: typeof before) => value === null ? "Ended" : `${check(value)}, ended`;
      const active = (value: typeof before) => value === null ? "Active" : `Active, ${check(value)[0].toLowerCase()}${check(value).slice(1)}`;
      return { label: about, value: effect === "endedBefore" ? change(ended(before), active(after)) : change(active(before), ended(after)) };
    }
    case "settledCheck": return { label: `${about} · Check`, value: `Stays ${String(after)}` };
    case "check": return { label: `${about} · Check`, value: state("Pending again", "Pending check removed") };
    case "damage": return { label: `${about} · Damage`, value: state("Due again", "No longer due") };
    case "reminder": return { label: `Reminder · ${name}`, value: words(REMINDER) };
    case "combatant": return { label: name, value: words(PLACE) };
    case "turn": return { label: "Turn", value: plain("None") };
    case "order": return { label: "Initiative order", value: "Changes" };
    case "label": return { label: `${name} · Private label`, value: plain("None") };
    case "side": return { label: `${name} · Side`, value: plain("Not set") };
    case "identity": return { label: `${name} · Players see`, value: plain("Nothing") };
    case "reveal": return { label: `${name} · Players will see`, value: `${plain("Nothing").replace(/^Changes$/, String(after))}${subject ? ` · recognized as ${subject}` : ""}`, players: true };
    case "publicName": return { label: `${name} · Public name`, value: plain("None") };
    case "settings": return { label: name, value: before === null && after === null ? "Changes" : plain("None") };
    default: return name ? { label: name, value: "Changes" } : { label: "Something changes that cannot be named here.", value: "" };
  }
}

/** A spell that hurts every turn has a row of the same name for each, some undone and some not. */
const blockerTitle = (entry: HistorySummary) => entry.actionLabel && entry.affected.length
  ? `${entryTitle(entry)} (round ${entry.round}, ${entry.affected.map(({ name }) => name).join(", ")})` : entryTitle(entry);

/** Why a correction is not possible, about the action that stands in its way when that one was read.
 * A rewind or Redo can hold several uses, so it does not say that the counter is that of the action at hand. */
export function refusalText(refusal: HistoryRefusal, blocker: HistorySummary | undefined, kind: HistoryPreview["kind"] = "undo"): string {
  switch (refusal.reason) {
    case "dependency": return !blocker ? "Another action has to be corrected first."
      : blocker.isEffective ? `${blockerTitle(blocker)} came later and depends on this. Undo it first.` : `${blockerTitle(blocker)} comes before this. Restore it first.`;
    case "handoff": return "Cannot cross a character sheet handoff.";
    case "boundary": return "This change cannot be reversed.";
    case "reminder": return "A reminder’s time has passed since. Set it again in Schedule, or press Next Turn.";
    case "resource": return kind === "rewind" ? "A resource used here has changed since. Nothing was rewound. Review it again."
      : kind === "redo" ? "A resource used here has changed since. Adjust it on Play." : "This resource changed since. Adjust it on Play.";
    case "stale": case "mismatch": return "The board changed since. Look at the latest activity.";
    default: return "Correction unavailable.";
  }
}
