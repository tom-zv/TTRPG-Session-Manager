import type { EffectPreset } from "shared/DTO/effects/types.js";
import type { PcBuild, PcSheet } from "shared/DTO/pcSheets/types.js";
import { linked, prune, type HeldConcentration } from "./combat/applications.js";
import type { EffectApplication, EffectsState, MovingSpell, SaveTurn } from "./combat/effectsState.js";
import type { RosterMember, RosterState } from "./combat/rosterTypes.js";
import { currentSlot } from "./combat/turnSlots.js";
import type { DnD5eEntityState } from "./entity.js";
import { pcIncapacitated } from "./pcConditions.js";
import { hpDisplayFor, isInPlay, isVisibleTo, type EncounterViewer } from "./view.js";

export type MarkPrinting = NonNullable<EffectApplication["cast"]>["printing"];
const MOVING: Record<MovingSpell, string> = { huntersMark: "Hunter's Mark", hex: "Hex" };
/** The printed name of the spell that put this here, if it is one that moves. */
export const movingSpell = ({ cast }: Pick<EffectApplication, "cast">): string | undefined => cast && cast.name in MOVING ? MOVING[cast.name as MovingSpell] : undefined;
type MarkCopy = NonNullable<PcSheet["huntersMarks"]>[number];

/** The build's copies of an official Hunter's Mark, from any source. Match on the build before its links are hidden. */
export function markCopies(build: PcBuild, printed: ReadonlyMap<number, MarkPrinting>): MarkCopy[] {
  return build.spellSources.flatMap(source => source.spells.flatMap(spell => {
    const printing = spell.spellId === undefined ? undefined : printed.get(spell.spellId);
    return printing ? [{ sourceId: source.id, spellId: spell.id, printing }] : [];
  }));
}

export const markCopy = (copies: readonly MarkCopy[] | undefined, { sourceId, spellId }: Pick<MarkCopy, "sourceId" | "spellId">) =>
  copies?.find(row => row.sourceId === sourceId && row.spellId === spellId);

/** Whom Hunter's Mark can be put on. Range and sight stay at the table. */
export const canBeQuarry = (member: Pick<DnD5eEntityState, "instanceId" | "hidden" | "inGrave" | "inReserve">, casterId: number) =>
  member.instanceId !== casterId && !member.hidden && isInPlay(member);

/** Whether what this caster holds is a mark that a cast put on the board. A GM's effect of the same name is not one. */
export const holdsMark = (effects: EffectsState | undefined, held: HeldConcentration) =>
  !!effects?.applications.some(app => app.cast?.name === "huntersMark" && held.applications.some(row => row.id === app.id));

/** The effects without this caster's marks on creatures out of play. A new cast may end those unseen.
 * Everything else that goes with them keeps its place, also what stands on the same creature. */
export function withoutLostMarks(effects: EffectsState, casterId: number, members: readonly DnD5eEntityState[]): EffectsState {
  const lost = new Set(effects.applications.filter(app => app.cast?.name === "huntersMark" && app.source === casterId)
    .flatMap(app => app.recipients).filter(row => !members.some(member => member.instanceId === row.instanceId && isInPlay(member))).map(row => row.id));
  if (!lost.size) return effects;
  return {
    ...effects,
    applications: effects.applications.map(app => ({ ...app, recipients: app.recipients.filter(row => !lost.has(row.id)) })).filter(app => app.recipients.length),
    pending: effects.pending.filter(row => row.recipientId === null || !lost.has(row.recipientId)),
  };
}

function actingTurn(board: RosterState): SaveTurn | null {
  const slot = currentSlot(board);
  return slot ? { occurrence: board.roster.schedule.occurrence?.id ?? null, slotId: slot.id, round: board.currentRound } : null;
}

/** Records that this creature fell to 0 HP for the cast marks and curses on it. The first fall stands. `board` is the one it fell on. */
export function recordMarkDrop(effects: EffectsState, instanceId: number, board: RosterState): EffectsState {
  const known = effects.markDrops ?? [];
  const added = effects.applications.filter(app => movingSpell(app) && !known.some(drop => drop.id === app.id) &&
    app.recipients.some(row => !row.dormant && row.instanceId === instanceId)).map(app => ({ id: app.id, turn: actingTurn(board) }));
  return added.length ? { ...effects, markDrops: [...known, ...added].sort((a, b) => a.id - b.id) } : effects;
}

/** A turn taken back and taken again, or regrouped while it lasts, is still the same turn. */
const sameTurn = (a: SaveTurn | null, b: SaveTurn) => !!a &&
  ((a.occurrence !== null && a.occurrence === b.occurrence) || (a.round === b.round && a.slotId === b.slotId));

export interface MovableMark {
  applicationId: number;
  quarryId: number;
  /** What it still waits for: a turn of the caster, for some one after that of the fall. */
  wait?: "turn" | "laterTurn";
}

/** The mark that this caster can put on another creature, now or on a turn to come. Undefined also when this viewer is not shown
 * that the quarry fell, so that nothing built on this can tell them. The Bonus Action, range and sight stay at the table. */
export function movableMark(board: RosterState, casterId: number, viewer: EncounterViewer,
  roleOf: (member: RosterMember) => string | undefined): MovableMark | undefined {
  const { effects, entityStates, phase, settings } = board;
  const caster = entityStates.find(member => member.instanceId === casterId);
  // The first source is who cast it, whatever the GM's edits made of it in between.
  const app = effects?.applications.find(row => movingSpell(row) && row.source === casterId && row.recipients.length === 1 &&
    (row.formerSources?.[0] ?? casterId) === casterId && row.recipients.some(recipient => linked(row, recipient)));
  const drop = effects?.markDrops?.find(row => row.id === app?.id);
  const quarry = entityStates.find(member => member.instanceId === app?.recipients[0].instanceId);
  if (phase !== "running" || !app || !drop || !quarry || !caster || caster.inGrave || caster.inReserve || pcIncapacitated({
    currentHp: caster.currentHp, exhaustion: caster.exhaustion ?? 0, conditions: caster.conditions ?? [] })) return undefined;
  if (!viewer.isGm && (!isVisibleTo(viewer, quarry) ||
    (!quarry.inGrave && hpDisplayFor(viewer, { role: roleOf(quarry) ?? "creature" }, settings) === "hidden"))) return undefined;
  const now = actingTurn(board);
  // Hex says "a later turn" in both printings.
  const wait = (app.cast?.name === "hex" || app.cast?.printing === "older") && now && sameTurn(drop.turn, now) ? "laterTurn"
    : !currentSlot(board)?.memberIds.includes(casterId) ? "turn" : undefined;
  return { applicationId: app.id, quarryId: quarry.instanceId, ...(wait && { wait }) };
}

/** The same casting on another creature: its clock, focus and checks of that focus go on. It has to fall for itself. */
export function moveMark(effects: EffectsState, applicationId: number, quarryId: number): EffectsState {
  const draft = structuredClone(effects);
  const app = draft.applications.find(row => row.id === applicationId)!;
  const [recipient] = app.recipients;
  // A length the GM tied to the quarry's own turns counts those of the new one.
  if (recipient.clock?.instanceId === recipient.instanceId) recipient.clock.instanceId = quarryId;
  recipient.instanceId = quarryId;
  app.revision++;
  draft.markDrops = draft.markDrops?.filter(drop => drop.id !== applicationId);
  prune(draft, effects);
  return draft;
}

const reminders = {
  revised: "The caster has Advantage on Perception and Survival checks to find the target. If it drops to 0 HP, a Bonus Action can move the mark.",
  older: "The caster has Advantage on Perception and Survival checks to find the target. If it drops to 0 HP, a Bonus Action on a later turn can move the mark.",
};

/** Both printings last longer from a level 3 and a level 5 slot. `rimed`: a Winter Walker cast it. */
export function markEffect(castLevel: number, printing: MarkPrinting, die: "1d6" | "1d10" = "1d6", rimed = false): EffectPreset {
  return {
    name: "Hunter's Mark", concentration: true,
    duration: { kind: "minutes", count: castLevel >= 5 ? 1440 : castLevel >= 3 ? 480 : 60, anchor: "source", boundary: "start" },
    changes: [{ kind: "add", to: "damage", amount: { count: 1, sides: die === "1d10" ? 10 : 6 }, of: "caster",
      ...(printing === "revised" ? { type: "force" } : { only: { with: ["meleeWeapon", "rangedWeapon", "unarmed"] } }) }],
    reminders: [{ context: "active", text: reminders[printing] + (rimed ? " The target can't take the Disengage action." : "") }],
  };
}
