import type { ActionProposal } from "shared/DTO/actionProposals.js";
import type { CombatEventSource } from "shared/DTO/combatStats.js";
import type { RestorationCause, UseIntent, UseSaveMark } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { portionShare } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import type { BoardSeen } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import type { ApplicationSource } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DamageLink } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { parseAmount } from "../components/dnd5e/Shared/amount.js";
import type { DamageEdits } from "../components/dnd5e/Shared/damageDraft.js";
import type { Editor } from "../components/dnd5e/Shared/Effects/useEffectPicker.js";
import type { PrintedDraft } from "../components/dnd5e/Shared/printedDamage.js";
import type { Vitals, VitalsChoices } from "../components/dnd5e/Shared/vitalsDraft.js";

type Action = "damage" | "heal" | "setTempHp" | "correctTempHp" | "setCurrentHp" | "group" | "split" | "hide" | "reveal" | "effect" | "use";

export interface ActionDraft {
  actor?: { instanceId: number; templateId: number; controllerRevision: number };
  key?: string;
  fingerprint?: string;
  poolId?: import("shared/DTO/pcSheets/types.js").PcPoolId;
  otherTotals?: string[];
  /** A divided heal as typed, by instance ID. A target that is taken off keeps its amount for its return. */
  amounts?: Record<number, string>;
  /** The Hit Dice picked for a heal that spends them, by pool. */
  hitDice?: Partial<Record<import("shared/DTO/pcSheets/types.js").PcPoolId, number>>;
  retryId?: string;
  prior?: boolean;
  tempHpChoice?: Extract<UseIntent["rolls"], { kind: "tempHp" }>["choice"];
  attack?: "hit" | "critical" | "miss";
  attackTotal?: string;
  bladeWard?: number;
  rolledAttack?: string;
  /** The faces of a damage roll made here, when the table needs them. Typing a total drops them. */
  rolledDamage?: string;
  canceled?: import("../components/dnd5e/Shared/UseAction/strikes.js").AttackModifier;
  agonizing?: boolean;
  /** The Hex die on a single attack, as typed. */
  hex?: string;
  impairment?: UseIntent["impairment"];
  damageType?: UseIntent["damageType"];
  choice?: UseIntent["choice"];
  cure?: RestorationCause;
  /** HP category when the GM entered a variable damage roll. */
  wounded?: boolean;
  /** What the GM was shown for the target's HP, and answered. */
  branch?: import("shared/domain/encounters/dnd5e/useAction/types.js").UseBranchKey;
  strikes?: import("../components/dnd5e/Shared/UseAction/strikes.js").StrikeDraft[];
  /** The concentration the player confirmed this cast ends. */
  replaces?: import("shared/domain/encounters/dnd5e/combat/applications.js").HeldConcentration;
  picking?: boolean;
  /** The request this draft answers: the GM's review of it, or the player's correction once it came back. */
  proposal?: ActionProposal;
  /** Saves the GM marked, by instance ID. A target that is taken off loses its mark. */
  marks?: Record<number, UseSaveMark>;
  /** How a mark was rolled here, to show beside it. */
  rolled?: Record<number, string>;
  /** The GM writes the note that goes back with a returned request. */
  returning?: boolean;
  note?: string;
  /** The turn on which the GM checked a request made on an earlier one. */
  timedTurn?: string;
  /** Enough to check an uncertain reply without retaining the sheet or private defenses. */
  submitted?: { runId: string; useId: string };
}
export type Selection = { ids: number[]; anchor?: number };
/** An adjustment's way back: the edits, who was left out of a heal, and whose amount was still asked for. */
export type Before = DamageEdits & { choices?: VitalsChoices; again?: number[] };
/** The effect a hit comes from and the turn it answers. The hit reaches nobody that this one does not still ask for. */
export type HitLink = DamageLink & {
  name: string;
  /** The turn in words, absent for a hit at any time. */
  when?: string;
  /** Who the effect came from when that was last looked at. */
  from: ApplicationSource;
  /** It came from somebody else while the hit was being entered. */
  moved?: true;
  /** Where in the effects it was opened, which Cancel goes back to. One that was reopened from Activity goes back there. */
  origin?: { instanceId: number; first?: string; trigger: HTMLElement };
};
/** The recorded action that a draft replaces. It was undone for that, and stays undone unless the GM restores it. */
export type Reopened = {
  operationId: string;
  title: string;
  /** How much of it was left out of the statistics. The replacement counts anew. */
  excluded?: "all" | "some";
  /** Who had the credit for each result when it was undone, without the one who only hit themselves. */
  credits: { source: CombatEventSource; name: string }[];
  /** Who was recorded to have done it. */
  source?: CombatEventSource;
};
export type Draft = Selection & {
  link?: HitLink;
  reopened?: Reopened;
  /** Tells one opening from the next, so a swap or a new draft starts its own editor. */
  opening: number;
  /** Who left the board while it was open or set aside. A return never chooses them again: only `review` clears this. */
  left?: number[];
  action: Action;
  use?: ActionDraft;
  seen: BoardSeen;
  input: string;
  /** The creature action it was opened from, as it read then, with its amounts by damage type. */
  printed?: PrintedDraft;
  onAccepted?: () => void;
  roller?: number;
  source?: CombatEventSource;
  guard?: number;
  turn?: number;
  /** Who was acting when it was opened. A player's draft keeps no name, which could be hidden since. */
  turnName?: string;
  /** The GM queued its source, so leaving it untouched still keeps it. */
  nominated?: boolean;
  /** Everyone it could be for, so a recipient who left the board still has a name. */
  people?: Map<number, DnD5eEntity>;
  /** Everyone's HP when it was opened. */
  hp?: Map<number, Vitals>;
  /** Everyone's HP when its amount was last given. */
  typed?: Map<number, Vitals>;
  choices?: VitalsChoices;
  /** Whose choice was dropped because their HP changed after it. */
  lapsed?: number[];
  damage?: DamageEdits;
  /** Adjusting by target, with the edits to go back to. */
  before?: Before;
  /** A player's targets and roll that `before` was taken on. */
  basis?: string;
  /** Whether a player's entry answers a table prompt (true) or a roll (false). Absent before the first answer came. */
  table?: boolean;
  /**
   * The amount was begun before the question it now stands under, so Apply waits. `kept`: it is still whole, and the
   * next edit or a press settles it. `cleared`: its beginning is gone, so only a press says that the rest is whole.
   */
  unchecked?: "kept" | "cleared";
  /** Temporary HP chosen from a heal, which it can go back to. */
  fromHeal?: boolean;
  /** Choosing a source, with the text searched for. */
  search?: string;
  reviewedFacts?: Record<number, string>;
  /** Whose own amount or choice could not be kept, because the hit changed or an action may have applied. Apply waits until it is made again. */
  again?: number[];
  /** The amount of the hit is what one target alone was given, with the hit as it was. It is nobody else's: whoever joins them brings that hit back. */
  single?: { input: string; was: Pick<Draft, "input" | "damage" | "again" | "unchecked"> };
  effect?: Editor;
  /** Everyone an effect was offered for, in the order they came, so whoever is skipped can still be applied to. */
  listed?: number[];
  /** Choosing an effect's recipients, with those to go back to. */
  was?: Pick<Draft, "ids" | "left" | "listed" | "dirty">;
  dirty?: boolean;
  blocked?: boolean;
  origin?: HTMLElement | null;
  pending?: boolean;
  failed?: boolean;
  /** It failed without an answer, so it may have applied. */
  unconfirmed?: boolean;
  /** Whom that send was for, whoever is chosen since. */
  sentTo?: number[];
  /** It never left: there was no connection. Nothing reached the server. */
  unsent?: boolean;
  /** How many server states had been read when it failed. A later one shows the board after it. */
  since?: number;
};

/** The amount entered for one target alone. Someone who is skipped takes none. */
const amountOf = ({ damage }: Draft, id: number) => {
  const answer = damage?.shares?.[id] === "zero" ? undefined : damage?.answers?.[id];
  return answer?.finalAmount ?? answer?.settledAmount;
};
/** Several targets of a hit without a roll: one amount for all, and any of them may have another. */
const shared = ({ table, ids, left = [] }: Draft) => !!table && ids.length + left.length > 1;
/** Who has an amount of their own. Beside a common amount, only one that differs from it is their own. */
function ownAmounts(draft: Draft): number[] {
  const typed = parseAmount(draft.input, true);
  return draft.ids.filter(id => {
    const amount = amountOf(draft, id);
    if (amount === undefined) return false;
    if (!draft.table || draft.damage?.answers?.[id].finalAmount !== undefined) return true;
    return shared(draft) && amount !== (typed === null ? undefined : portionShare(typed, draft.damage?.shares?.[id] ?? "full"));
  });
}
/**
 * An amount given for one target is never replaced unseen. Whoever had one before a change and has none after it is
 * asked about again, unless the change was the decision about them. Two cases ask or answer by themselves: beside a
 * roll an amount from the table has a field that is empty now, and a target alone at the table has the amount of the hit.
 */
export function guardAmounts(before: Draft, after: Draft, decided?: number): Draft {
  const lost = ownAmounts(before).filter(id => id !== decided && after.ids.includes(id)
    && after.damage?.shares?.[id] !== "zero" && amountOf(after, id) === undefined
    && (after.table ? shared(after) : (after.damage?.answers?.[id] ?? before.damage?.answers?.[id])?.hit.mode !== "settled"));
  return lost.length ? { ...after, again: joined(after.again, lost) } : after;
}
/**
 * With one recipient left at the table there is no field, share or adjustment for each. What the player gave that one
 * becomes the amount of the hit. It is empty, so that Apply waits, for one who was skipped or is still asked about.
 * An amount of their own was given whole. What the hit still had to be asked about stays with the hit.
 */
export function singleTarget(draft: Draft): Draft {
  const { damage, input, table, ids: [id, ...others], left = [], again, unchecked } = draft;
  const answer = damage?.answers?.[id], share = damage?.shares?.[id] ?? "full";
  if (!table || id === undefined || others.length || left.length || !answer && share === "full" && !again?.includes(id)) return draft;
  const typed = parseAmount(input, true);
  const amount = share === "zero" || again?.includes(id) ? undefined
    : answer ? answer.settledAmount : typed === null ? undefined : portionShare(typed, share);
  const single = amount === typed ? input : String(amount ?? "");
  return { ...draft, input: single, single: { input: single, was: { input, damage, again, unchecked } }, damage: { ...damage, answers: {}, shares: {} },
    again: undefined, before: undefined, basis: undefined, ...(answer && { unchecked: undefined }) };
}
/** The same list when it holds everyone already, so that a draft with nothing new to it stays the same draft. */
const joined = (some: number[] | undefined, more: number[]) =>
  more.every(id => some?.includes(id)) ? some : [...new Set([...some ?? [], ...more])];

/** What an adjustment was taken on. Other targets or another roll end it. */
export const basisOf = ({ ids, left = [], input }: Pick<Draft, "ids" | "left" | "input">) =>
  JSON.stringify([[...ids, ...left].sort((a, b) => a - b), input]);

/**
 * The first answer for these targets came, or another kind of answer. The player can be in the middle of typing, so
 * what they typed is never left in part: either it stays whole, or Apply waits for a press on what follows.
 * Before any answer an amount had no kind, and stays. A roll and an amount agreed at the table are different things,
 * so an entry made for the other one goes.
 */
export function settleMode(latest: Draft, table: boolean): Partial<Draft> | undefined {
  if (latest.table === table) return undefined;
  if (latest.table === undefined) return { table, single: undefined, ...(table && latest.input !== "" && { unchecked: "kept" }) };
  // The adjustment was of the other kind of answer.
  const ended = { before: undefined, basis: undefined };
  const { shares, answers } = latest.damage ?? {};
  if (latest.input === "" && !Object.keys(answers ?? {}).length) return { table, single: undefined, ...ended };
  const next: Draft = { ...latest, ...ended, dirty: true, blocked: false, table, input: "", single: undefined,
    ...(latest.input !== "" && { unchecked: "cleared" }) };
  // An amount agreed for the one who is left is the amount of the hit. Beside others they are asked again.
  const last = table ? singleTarget(next) : next;
  if (last !== next) return last.input === "" ? last : { ...last, unchecked: undefined };
  // Shares were chosen by the player for whom they are for, whatever the amount. So was an amount from the table
  // for one of several, which counts beside a roll too.
  return { ...next, damage: { ...shares && { shares }, ...!table && { answers: Object.fromEntries(ownAmounts(latest).map(id => [id, answers![id]])) } } };
}

export function clearAttack(use?: ActionDraft) {
  if (!use?.attack && !use?.attackTotal && !use?.canceled && use?.bladeWard === undefined) return;
  return { input: "", use: { ...use, attack: undefined, attackTotal: undefined, bladeWard: undefined, rolledAttack: undefined, canceled: undefined, otherTotals: undefined, hex: undefined } };
}

/** Choosing another target restores the shared hit if the one left alone still has its original amount. */
export function withTargets({ people, single, ...latest }: Draft, selection: Selection, eligible: ReadonlyMap<number, DnD5eEntity>, gm: boolean): Draft {
  const joins = single?.input === latest.input && selection.ids.some(id => !latest.ids.includes(id));
  const { damage, again, ...rest } = joins ? { ...latest, ...single.was, single: undefined } : { ...latest, single };
  return singleTarget({
    ...rest, dirty: true, ...selection,
    ...(rest.use?.cure && (selection.ids.length !== 1 || selection.ids[0] !== rest.ids[0]) &&
      { use: { ...rest.use, cure: undefined } }),
    ...(rest.use?.marks && { use: { ...rest.use, marks: keepOnly(rest.use.marks, selection.ids), rolled: keepOnly(rest.use.rolled, selection.ids) } }),
    ...(rest.use?.wounded !== undefined && (selection.ids.length !== 1 || selection.ids[0] !== rest.ids[0]) &&
      { input: "", use: { ...rest.use, wounded: undefined, marks: {}, rolled: {} } }),
    // The answer was about the old target's HP.
    ...(rest.use?.branch && (selection.ids.length !== 1 || selection.ids[0] !== rest.ids[0]) &&
      { input: "", use: { ...rest.use, branch: undefined } }),
    // A physical note can precede the first pick. A grade always belongs to a target,
    // even on a request reopened after that creature left play.
    ...((rest.ids.length > 0 || rest.use?.attack) && (selection.ids.length !== 1 || selection.ids[0] !== rest.ids[0]) &&
      clearAttack(rest.use)),
    ...(rest.action === "effect" && { listed: joined(joined(rest.listed, rest.ids), selection.ids) }),
    people: new Map([...people ?? [], ...eligible]), again: again?.filter(id => selection.ids.includes(id)), damage,
    // A player's amounts belong to the targets they were entered for, so a removed target takes its answer along.
    ...(!gm && damage?.answers && { damage: { ...damage, answers: Object.fromEntries(
      Object.entries(damage.answers).filter(([id]) => selection.ids.includes(Number(id)))) } }),
  });
}

const keepOnly = <T,>(entries: Record<number, T> | undefined, ids: number[]) =>
  entries && Object.fromEntries(Object.entries(entries).filter(([id]) => ids.includes(Number(id))));

/** Remember the original recipients so Cancel can restore those still on the board. */
export function chooseRecipients({ was, ids, left, listed, dirty }: Draft): Partial<Draft> | undefined {
  return was ? undefined : { was: { ids, left, listed, dirty }, listed: joined(listed, ids) };
}

/** A draft's edits without what was entered for the members in `gone`. */
const keepOthers = <T,>(entries: Record<number, T> | undefined, gone: number[]) =>
  entries && Object.fromEntries(Object.entries(entries).filter(([id]) => !gone.includes(Number(id))));
function without<Edits extends Before>(damage: Edits | undefined, gone: number[]): Edits | undefined {
  if (!damage?.shares && !damage?.answers && !damage?.choices) return damage;
  const keep = <T,>(entries: Record<number, T> | undefined) => keepOthers(entries, gone);
  return { ...damage, ...(damage.choices && { choices: keep(damage.choices) }), ...(damage.shares && { shares: keep(damage.shares) }), ...(damage.answers && { answers: keep(damage.answers) }) };
}

/** Strip a departure from both the current edits and the ones Back would restore. */
export function withoutDeparted(value: Draft, away: (id: number) => boolean, gm: boolean): Draft {
  const { was } = value;
  const gone = [...new Set([...value.ids, ...value.listed ?? [], ...was?.ids ?? []])].filter(away);
  if (!gone.length) return value;
  const here = (ids: number[]) => ids.filter(id => !away(id));
  const lost = ({ ids, left }: Pick<Draft, "ids" | "left">) => joined(left, ids.filter(away));
  const stay = <T,>(entries: Map<number, T> | undefined) => entries && new Map([...entries].filter(([id]) => !gone.includes(id)));
  const lostTarget = value.ids.some(id => gone.includes(id));
  return { ...value, ids: here(value.ids), left: lost(value),
    ...(lostTarget && clearAttack(value.use)),
    ...(lostTarget && value.use?.cure && { use: { ...value.use, cure: undefined } }),
    ...(value.use?.marks && { use: { ...value.use, marks: keepOthers(value.use.marks, gone), rolled: keepOthers(value.use.rolled, gone) } }), listed: value.listed && here(value.listed),
    was: was && { ...was, ids: here(was.ids), left: lost(was), listed: was.listed && here(was.listed) },
    damage: without(value.damage, gone), before: without(value.before, gone), choices: keepOthers(value.choices, gone),
    // The GM still reads who left. A player's draft forgets them at once, also while it is set aside.
    ...(!gm && { people: stay(value.people), hp: stay(value.hp), typed: stay(value.typed), reviewedFacts: keepOthers(value.reviewedFacts, gone),
      single: undefined, lapsed: value.lapsed?.filter(id => !gone.includes(id)), again: value.again?.filter(id => !gone.includes(id)) }) };
}

/** What was entered for a hit, without the defenses it was entered on. Amounts agreed at the table rest on none. */
function entered<Edits extends DamageEdits>(edits: Edits | undefined): Edits | undefined {
  const known = Object.entries(edits?.answers ?? {}).filter(([, { hit }]) => hit.facts.status === "known");
  if (!edits || !known.length) return edits;
  const rulings = known.flatMap(([id, answer]) => answer.rulings?.length ? [[id, answer.rulings]] : []);
  return { ...edits, answers: keepOthers(edits.answers, known.map(([id]) => Number(id))),
    ...(rulings.length && { rulings: { ...edits.rulings, ...Object.fromEntries(rulings) } }) };
}
/** Who was left out stays out. Any other choice was made on a balance, which is not kept. */
function skips(choices: VitalsChoices | undefined): VitalsChoices | undefined {
  if (!choices || Object.values(choices).every(choice => choice.use === false && !choice.at)) return choices;
  return Object.fromEntries(Object.entries(choices).flatMap(([id, choice]) => choice.use === false ? [[id, { at: "", use: false }]] : []));
}
/** An effect chosen from what a character's sheet suggests goes with it, and has to be chosen again. */
export const withoutSuggestion = (editor: Editor): Editor => editor.pick?.suggestion || editor.unusable
  ? { ...editor, ...(editor.pick?.suggestion && { pick: undefined }), unusable: undefined, again: true } : editor;

/**
 * An action that may have applied stays to be checked, without anything read through the control that was lost.
 * What the player entered stays, so that a second request says what the first one did. A choice that cannot stay is
 * remembered in `again`, and nothing is sent before it was made once more.
 */
export function retireDraft(draft: Draft | undefined): Draft | undefined {
  if (!draft || draft.pending) return draft;
  if (!draft.unconfirmed) return undefined;
  const { action, opening, ids, left, seen, input, table, source, turn, since, onAccepted, roller, anchor, fromHeal, basis, single, listed, was, link, sentTo, reopened } = draft;
  // Clearing temporary HP is a choice about the balance too.
  const lost = ids.filter(id => draft.choices?.[id]?.use || action === "setTempHp" && parseAmount(input, true) === 0
    || draft.damage?.answers?.[id]?.hit.facts.status === "known" && draft.damage.answers[id].finalAmount !== undefined);
  const again = joined(draft.again, lost);
  const before = draft.before && entered({ ...draft.before, choices: skips(draft.before.choices) });
  const use = draft.use?.submitted && (Object.keys(draft.use).length === 1 ? draft.use : { submitted: draft.use.submitted });
  const kept: Draft = { action, use, opening, ids, left, seen, input, table, source, turn, since, onAccepted, roller, anchor, fromHeal, basis, single, listed, was, link, sentTo, reopened,
    dirty: true, failed: true, unconfirmed: true, again, damage: entered(draft.damage), choices: skips(draft.choices),
    before: before && draft.before && (Object.keys(before) as (keyof Before)[]).every(key => before[key] === draft.before![key]) ? draft.before : before,
    effect: draft.effect && withoutSuggestion(draft.effect) };
  const same = (Object.keys(draft) as (keyof Draft)[]).every(key => draft[key] === undefined || draft[key] === kept[key] || key === "origin");
  return same ? draft : kept;
}
