import type { CampaignAutomation } from "shared/DTO/campaigns/types.js";
import type { DamageEdits } from "../components/dnd5e/Shared/damageDraft.js";
import type { Editor } from "../components/dnd5e/Shared/Effects/useEffectPicker.js";
import type { SourceOption } from "../components/dnd5e/LiveEncounter/TurnDock.js";
import { parseAmount } from "../components/dnd5e/Shared/amount.js";
import { printedEdits, rollPrinted, type PrintedDraft, type PrintedHit } from "../components/dnd5e/Shared/printedDamage.js";
import type { ReopenedInput } from "../components/dnd5e/Shared/reopenDraft.js";
import { hasLapsed, isTempAction, vitalsKey, vitalsOf, type Vitals, type VitalsChoice, type VitalsChoices } from "../components/dnd5e/Shared/vitalsDraft.js";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { EncounterPhase } from "shared/domain/encounters/coreEncounter.js";
import { portionShare } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import type { BoardSeen } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import type { ApplicationSource, DamageSettlement } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DamageLink, LinkedDamage } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterActions } from "../services/dnd5e/DnD5eEncounterActions.js";
import type { CombatEventSource } from "shared/DTO/combatStats.js";

type Action = "damage" | "heal" | "setTempHp" | "correctTempHp" | "setCurrentHp" | "group" | "split" | "hide" | "reveal" | "effect";
type Selection = { ids: number[]; anchor?: number };
/** `selecting`: a press on a row chooses it instead of opening it. Only a player's board has this mode. */
type BoardSelection = Selection & { selecting?: boolean };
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
/** What the board says of a link. `now` is null once its effect or turn is gone. What was recorded outlives both. */
export type LinkStatus = { now: LinkedDamage | null; settled: DamageSettlement[] };
type Draft = Selection & {
  link?: HitLink;
  reopened?: Reopened;
  /** Tells one opening from the next, so a swap or a new draft starts its own editor. */
  opening: number;
  /** Who left the board while it was open or set aside. A return never chooses them again: only `review` clears this. */
  left?: number[];
  action: Action;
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

type Options = {
  gm?: {
    partyRevision: number;
    retryRun: () => void;
    automation?: Partial<CampaignAutomation>;
    campaignId: number;
    encounterId: number;
    runId: string | null | undefined;
    options: SourceOption[];
    /** The dead, who are still credited for what an effect of theirs does. */
    graves: SourceOption[];
    /** Undefined while there is no board to ask. */
    linked: (link: DamageLink) => LinkStatus | undefined;
    nameOf: (instanceId: number) => string;
    sidePanelElement: HTMLElement | null;
    turnName: string;
    advancing: boolean;
  };
  /** What a player may read about the turn. A player's board is one without `gm`. */
  player?: { turnName: string };
  scope: string;
  turn?: number;
  active?: boolean;
  phase?: EncounterPhase;
  members?: DnD5eEntity[];
  seen: BoardSeen;
  actions?: DnD5eEncounterActions;
  actionSource: CombatEventSource;
  guardedDamageTargetId?: number;
  heading: RefObject<HTMLElement | null>;
  lastSendUnconfirmed?: () => boolean;
  lastSendUnsent?: () => boolean;
  /** The board on screen waits for a newer one. Drafts stay as they are and nothing is sent. */
  paused?: boolean;
  /** Server states read this visit; a failed send waits for a later one before another decision. */
  syncs?: number;
  /** Read the board again after a send without an answer. Never sends anything. */
  recheck?: () => Promise<unknown> | void;
  /** The last such read did not finish, so nothing was learned from it. */
  readFailed?: boolean;
  /** Bring the Activity log into view, where a hit that may have applied shows up. */
  showActivity?: () => void;
};

const empty: BoardSelection = { ids: [] };

/** A key held since before the keyboard was given back was meant for what is gone now. Only a new press counts. */
function ignoreHeldKey(event: KeyboardEvent) {
  if (!event.repeat) document.removeEventListener("keydown", ignoreHeldKey, true);
  else if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    event.stopPropagation();
  }
}

const populated = (draft: Draft, effect?: Editor) => !!(draft.dirty || draft.failed || draft.nominated
  || draft.action === "effect" && (effect?.pick || effect?.search || effect?.unusable));

const sameLink = (draft: Draft | undefined, { applicationId, dueId }: DamageLink) =>
  draft?.link?.applicationId === applicationId && draft.link.dueId === dueId;
/** Whom a hit of an effect is credited to. */
const creditOf = (source: ApplicationSource): CombatEventSource => typeof source === "number" ? { kind: "combatant", instanceId: source }
  : { kind: source === "environment" ? source : "unknown" };
const sameCredit = (a: CombatEventSource | undefined, b: CombatEventSource) => a?.kind === b.kind
  && (a.kind !== "combatant" || b.kind === "combatant" && a.instanceId === b.instanceId);

/** Work on hit points and effects can be set aside. A roster edit is finished or canceled where it stands. */
const holdable = ({ action }: Draft) => !["group", "split", "hide", "reveal"].includes(action);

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
function guarded(before: Draft, after: Draft, decided?: number): Draft {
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
function alone(draft: Draft): Draft {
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
const basisOf = ({ ids, left = [], input }: Pick<Draft, "ids" | "left" | "input">) =>
  JSON.stringify([[...ids, ...left].sort((a, b) => a - b), input]);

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
function bare(draft: Draft | undefined): Draft | undefined {
  if (!draft || draft.pending) return draft;
  if (!draft.unconfirmed) return undefined;
  const { action, opening, ids, left, seen, input, table, source, turn, since, onAccepted, roller, anchor, fromHeal, basis, single, listed, was, link, sentTo, reopened } = draft;
  // Clearing temporary HP is a choice about the balance too.
  const lost = ids.filter(id => draft.choices?.[id]?.use || action === "setTempHp" && parseAmount(input, true) === 0
    || draft.damage?.answers?.[id]?.hit.facts.status === "known" && draft.damage.answers[id].finalAmount !== undefined);
  const again = joined(draft.again, lost);
  const before = draft.before && entered({ ...draft.before, choices: skips(draft.before.choices) });
  const kept: Draft = { action, opening, ids, left, seen, input, table, source, turn, since, onAccepted, roller, anchor, fromHeal, basis, single, listed, was, link, sentTo, reopened,
    dirty: true, failed: true, unconfirmed: true, again, damage: entered(draft.damage), choices: skips(draft.choices),
    before: before && draft.before && (Object.keys(before) as (keyof Before)[]).every(key => before[key] === draft.before![key]) ? draft.before : before,
    effect: draft.effect && withoutSuggestion(draft.effect) };
  const same = (Object.keys(draft) as (keyof Draft)[]).every(key => draft[key] === undefined || draft[key] === kept[key] || key === "origin");
  return same ? draft : kept;
}

/** A draft's edits without what was entered for the members in `gone`. */
const keepOthers = <T,>(entries: Record<number, T> | undefined, gone: number[]) =>
  entries && Object.fromEntries(Object.entries(entries).filter(([id]) => !gone.includes(Number(id))));
function without<Edits extends Before>(damage: Edits | undefined, gone: number[]): Edits | undefined {
  if (!damage?.shares && !damage?.answers && !damage?.choices) return damage;
  const keep = <T,>(entries: Record<number, T> | undefined) => keepOthers(entries, gone);
  return { ...damage, ...(damage.choices && { choices: keep(damage.choices) }), ...(damage.shares && { shares: keep(damage.shares) }), ...(damage.answers && { answers: keep(damage.answers) }) };
}

/** The board and the picker each own their IDs and range anchor. A draft remembers who left it
 * until explicit review, so a roster change cannot turn Apply into a partial action. */
export function useCombatTargets({ gm, player, scope, active = true, turn, phase, members, seen, actions, actionSource, guardedDamageTargetId, heading, lastSendUnconfirmed, lastSendUnsent, paused = false, syncs = 0, recheck, readFailed = false, showActivity }: Options) {
  const [board, setBoard] = useState(empty);
  const [draft, setDraft] = useState<Draft>();
  const [held, setHeld] = useState<Draft>();
  const [next, nominate] = useState<number>();
  // An action is being undone to be edited. The place for its draft is kept free until it is there.
  const [reserved, reserve] = useState(false);
  // The last reopened draft that was canceled. Its action is still undone, which Activity says.
  const [abandoned, setAbandoned] = useState<Reopened & { count: number }>();
  // A reaction mark in flight, or one whose reply was lost and whose board has not been read since.
  const [reaction, setReaction] = useState<{ id: number; pending: boolean; since: number }>();
  const nomination = gm?.options.find(option => option.source.kind === "combatant" && option.source.instanceId === next);
  if (members && next !== undefined && !nomination) nominate(undefined);
  const [previous, setPrevious] = useState({ scope, phase, turn });
  const trigger = useRef<HTMLElement | null>(null);
  const eligible = new Map(members?.map(member => [member.instanceId, member]));
  const selected = board.ids.filter(id => eligible.has(id));
  // A new template set can temporarily hide the phase and roster of the same board.
  const replaced = previous.scope !== scope || (phase !== undefined && previous.phase !== phase);
  if (replaced) {
    setPrevious({ scope, phase, turn });
    setBoard(empty);
    setDraft(undefined);
    setHeld(undefined);
    setReaction(undefined);
    nominate(undefined);
    reserve(false);
    setAbandoned(undefined);
  } else if (turn !== undefined && previous.turn !== turn) {
    setPrevious({ scope, phase, turn });
    setBoard(empty);
    nominate(undefined);
  } else if (members && selected.length !== board.ids.length) {
    setBoard({ ids: selected, selecting: board.selecting && selected.length > 0 });
  }

  const hpNow = () => new Map(members?.map(member => [member.instanceId, vitalsOf(member)]));
  /** In play, and for a hit of an effect still owed it. An effect that is gone asks for nobody, so its hit stays as it was entered. */
  const mayHit = ({ link }: Pick<Draft, "link">, id: number) => {
    const now = link && gm?.linked(link)?.now;
    return eligible.has(id) && (!now || now.open.some(recipient => recipient.instanceId === id));
  };
  /** The hit goes on being credited to whoever its effect comes from, unless the GM chose somebody. */
  const credited = (value: Draft | undefined): Draft | undefined => {
    const now = value?.link && !value.pending ? gm?.linked(value.link)?.now : undefined;
    if (!value?.link || !now || now.app.source === value.link.from) return value;
    const follows = sameCredit(value.source, creditOf(value.link.from));
    return { ...value, link: { ...value.link, from: now.app.source, moved: true }, ...(follows && { source: creditOf(now.app.source),
      damage: value.damage && { ...value.damage, answers: undefined } }) };
  };
  // Whoever leaves the board leaves the draft, and what was entered for them goes along. A sent draft waits for its answer.
  const departing = (value: Draft | undefined): Draft | undefined => {
    if (!members || !value || value.pending) return value;
    const { was } = value;
    // What answered for them can be this very hit, so one without a reply keeps everyone until it is reviewed.
    const away = (id: number) => value.unconfirmed ? !eligible.has(id) : !mayHit(value, id);
    const gone = [...new Set([...value.ids, ...value.listed ?? [], ...was?.ids ?? []])].filter(away);
    if (!gone.length) return value;
    const here = (ids: number[]) => ids.filter(id => !away(id));
    const lost = ({ ids, left }: Pick<Draft, "ids" | "left">) => joined(left, ids.filter(away));
    const stay = <T,>(entries: Map<number, T> | undefined) => entries && new Map([...entries].filter(([id]) => !gone.includes(id)));
    return { ...value, ids: here(value.ids), left: lost(value), listed: value.listed && here(value.listed),
      was: was && { ...was, ids: here(was.ids), left: lost(was), listed: was.listed && here(was.listed) },
      damage: without(value.damage, gone), before: without(value.before, gone), choices: keepOthers(value.choices, gone),
      // The GM still reads who left. A player's draft forgets them at once, also while it is set aside.
      ...(!gm && { people: stay(value.people), hp: stay(value.hp), typed: stay(value.typed), reviewedFacts: keepOthers(value.reviewedFacts, gone),
        single: undefined, lapsed: value.lapsed?.filter(id => !gone.includes(id)), again: value.again?.filter(id => !gone.includes(id)) }) };
  };
  // A choice about one recipient's balance ends when that balance changes, also while its draft is held.
  const settled = (opened: Draft | undefined): Draft | undefined => {
    const value = credited(departing(opened));
    if (!value?.choices || value.pending) return value;
    const gone = Object.entries(value.choices).filter(([id, choice]) => {
      const member = eligible.get(Number(id));
      return member && hasLapsed(choice, member);
    }).map(([id]) => Number(id));
    if (!gone.length) return value;
    return { ...value, lapsed: [...new Set([...value.lapsed ?? [], ...gone])],
      choices: Object.fromEntries(Object.entries(value.choices).filter(([id]) => !gone.includes(Number(id)))) };
  };
  // A replaced board has just dropped both drafts, so nothing may write them back.
  const nextDraft = settled(draft), nextHeld = settled(held);
  if (!replaced && nextDraft !== draft) setDraft(nextDraft);
  if (!replaced && nextHeld !== held) setHeld(nextHeld);

  const marking = reaction && (reaction.pending || paused || !(syncs > reaction.since)) ? reaction : undefined;
  const currentDraft = useRef<Draft | undefined>(undefined);
  const readStates = useRef(syncs);
  useLayoutEffect(() => { readStates.current = syncs; }, [syncs]);
  /** A send that got no answer can have applied. Read the board again, and decide nothing from the draft's own numbers. */
  const settle = (unconfirmed: boolean) => {
    if (unconfirmed) void Promise.resolve(recheck?.()).catch(() => {});
    return { unconfirmed, unsent: !unconfirmed && !!lastSendUnsent?.(), since: readStates.current };
  };
  useLayoutEffect(() => {
    currentDraft.current = draft;
    return () => { currentDraft.current = undefined; };
  }, [draft]);
  const resumeButton = useRef<HTMLButtonElement>(null);
  const parked = useRef(false);
  const openings = useRef(0);
  // Set by whoever opens, resumes or switches a draft, for its form to take the keyboard once. A form that is only
  // built again finds it unset and leaves the keyboard where it is.
  const arriving = useRef(false);
  useLayoutEffect(() => {
    if (draft) return;
    const element = parked.current ? resumeButton.current ?? trigger.current : trigger.current;
    parked.current = false;
    if (!element) return;
    trigger.current = null;
    if (!active) return;
    document.addEventListener("keydown", ignoreHeldKey, true);
    if (element.isConnected) element.focus();
    if (!element.isConnected || document.activeElement === document.body) heading.current?.focus();
  }, [active, draft, heading]);

  /**
   * Changes the open draft as it is when the change lands. An effect can run after a later keystroke with
   * the draft of its own render, and must not write that older draft back. A sent draft no longer changes.
   * `decided`: whose own amount or share this change is about, or everyone's.
   */
  const change = (patch: (latest: Draft) => Partial<Draft> | undefined, decided?: number | "all") => setDraft(latest => {
    const changes = latest && !latest.pending ? patch(latest) : undefined;
    if (!changes) return latest;
    const next = { ...latest!, ...changes };
    return decided === "all" ? next : guarded(latest!, next, decided);
  });
  const current = draft ?? board;
  const ids = current.ids;
  // Without a list of members nobody is known to have left: the board is being read again, or a sheet covers it.
  const missing = [...new Set([...draft?.left ?? [], ...members ? ids.filter(id => !eligible.has(id)) : []])];
  const replace = (next: number[], anchor = next.at(-1)) => {
    if (draft?.pending) return;
    // A player removes the slot of someone who left before choosing them again.
    const selection = { ids: [...new Set(next)].filter(id => gm ? !draft || mayHit(draft, id) : !draft?.left?.includes(id)), anchor };
    if (!draft) {
      setBoard({ ...selection, selecting: board.selecting && selection.ids.length > 0 });
      return;
    }
    change(({ people, single, ...latest }) => {
      const joins = single?.input === latest.input && selection.ids.some(id => !latest.ids.includes(id));
      const { damage, again, ...rest } = joins ? { ...latest, ...single.was, single: undefined } : { ...latest, single };
      return alone({
        ...rest, dirty: true, ...selection, ...(rest.action === "effect" && { listed: joined(joined(rest.listed, rest.ids), selection.ids) }), people: new Map([...people ?? [], ...eligible]), again: again?.filter(id => selection.ids.includes(id)), damage,
        // A player's amounts belong to the targets they were entered for, so a removed target takes its answer along.
        ...(!gm && damage?.answers && { damage: { ...damage, answers: Object.fromEntries(
          Object.entries(damage.answers).filter(([id]) => selection.ids.includes(Number(id)))) } }),
      });
    });
  };
  const toggle = (id: number, range = false, additive = true, visible?: number[]) => {
    if (!mayHit(draft ?? {}, id)) return;
    const order = visible?.filter(key => eligible.has(key)) ?? [...eligible.keys()];
    const start = order.findIndex(key => key === current.anchor);
    const end = order.indexOf(id);
    if (range && start >= 0 && end >= 0) {
      replace([...(additive ? ids : []), ...order.slice(Math.min(start, end), Math.max(start, end) + 1)], current.anchor);
    } else if (range && !additive) {
      replace([id]);
    } else {
      replace(ids.includes(id) ? ids.filter(key => key !== id) : [...ids, id], id);
    }
  };

  /** `initialSource` is a player's own default for this one action. A GM's comes from the nomination. */
  function begin(action: Action, rowId?: number, input = "", opened = seen, onAccepted?: () => void,
    initialSource?: CombatEventSource) {
    if (draft || reserved || (rowId !== undefined && !eligible.has(rowId))) return;
    const initial = rowId !== undefined ? [rowId] : [...selected];
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    arriving.current = true;
    if (board.selecting) setBoard({ ...board, selecting: false });
    // Exact HP credits nobody, so it leaves the queued source for the next ordinary action.
    const ordinary = gm && ["damage", "heal", "effect", "setTempHp"].includes(action);
    if (ordinary) nominate(undefined);
    // A player's forms open filled with the balance as it is, which is no work. An amount the GM brought along is.
    setDraft({ opening: ++openings.current, action, input, dirty: !!gm && !!input, onAccepted, turn, turnName: gm?.turnName, nominated: !!ordinary && !!nomination,
      people: eligible, hp: hpNow(), typed: hpNow(),
      source: ordinary ? nomination?.source ?? actionSource : gm && action === "setCurrentHp" ? actionSource : initialSource,
      guard: nomination ? undefined : guardedDamageTargetId, roller: initial[0], seen: opened, ids: initial, anchor: rowId ?? initial.at(-1) });
  }

  /**
   * Opens the damage a creature action prints, rolled, for the board selection and credited to that creature, whoever
   * is on turn or nominated. A queued next source stays queued, and nobody is guarded against hitting themselves.
   */
  function beginPrinted(creatureId: number, hit: PrintedHit) {
    if (draft || reserved) return;
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    arriving.current = true;
    const printed = rollPrinted(hit);
    const { input, parts, remainder } = printedEdits(printed);
    setDraft({ opening: ++openings.current, action: "damage", input, printed, damage: { parts, remainder }, dirty: true,
      turn, turnName: gm?.turnName, people: eligible, hp: hpNow(), typed: hpNow(), source: { kind: "combatant", instanceId: creatureId },
      roller: selected[0], seen, ids: [...selected], anchor: selected.at(-1) });
  }

  /**
   * Opens the hit of an effect for everyone it is still owed by, or brings back the one already begun for that turn.
   * An open draft is set aside for it. Answers false when there is no room for that.
   */
  function beginLinked(link: Omit<HitLink, "from">, effect?: Editor): boolean {
    const now = gm?.linked(link)?.now;
    if (!now?.open.length || draft?.pending || reserved) return false;
    if (draft && sameLink(draft, link)) {
      // A new opening of the same draft, so its editor takes the keyboard.
      setDraft({ ...draft, opening: ++openings.current });
      return true;
    }
    if (sameLink(held, link)) {
      if (draft) swap(effect);
      else resume();
      return true;
    }
    if (draft && populated(draft, effect)) {
      if (held || !holdable(draft)) return false;
      setHeld(park(draft, effect));
    }
    const recipients = now.open.map(recipient => recipient.instanceId).filter(id => eligible.has(id));
    trigger.current = link.origin?.trigger ?? heading.current;
    arriving.current = true;
    setDraft({ opening: ++openings.current, action: "damage", input: "", turn, turnName: gm?.turnName, people: eligible, hp: hpNow(), typed: hpNow(),
      link: { ...link, from: now.app.source }, source: creditOf(now.app.source), seen, ids: recipients, anchor: recipients.at(-1) });
    return true;
  }

  /** Why an undone action could not be opened as a draft, asked before it is undone and again when it was. */
  function noRoom(link: DamageLink | undefined, effect?: Editor): string | undefined {
    if (draft?.pending) return "The open draft is being applied.";
    if (link && (sameLink(draft, link) || sameLink(held, link))) return "A hit for this effect and turn is open already.";
    if (draft && populated(draft, effect) && (held || !holdable(draft))) {
      return held ? "Two drafts have changes. Finish or cancel one of them first." : "Finish or cancel the open draft first.";
    }
    return undefined;
  }

  /**
   * Opens an action that was just undone with everything it was entered with, on the board as it is now. A queued next
   * source stays queued. Answers why it did not open.
   */
  function reopen({ action, input, recipients, source: recorded, guard, damage, reviewedFacts, link }: ReopenedInput, about: Reopened,
    words?: Pick<HitLink, "name" | "when">, effect?: Editor): string | undefined {
    reserve(false);
    const now = link && gm?.linked(link)?.now;
    const chosen = recipients.map(({ instanceId }) => instanceId);
    const here = recipients.filter(({ instanceId, templateId }) => eligible.get(instanceId)?.templateId === templateId && mayHit({ link: now ? { ...link!, name: "", from: now.app.source } : undefined }, instanceId))
      .map(({ instanceId }) => instanceId);
    if (link && (!now || !here.length)) return "The effect or its turn asks for no damage any more.";
    const full = noRoom(link, effect);
    if (full) return full;
    if (draft && populated(draft, effect)) setHeld(park(draft, effect));
    trigger.current = heading.current;
    arriving.current = true;
    const left = chosen.filter(id => !here.includes(id));
    setDraft({ opening: ++openings.current, action, input, dirty: true, reopened: about, turn, turnName: gm?.turnName,
      people: eligible, hp: hpNow(), typed: hpNow(), source: recorded ?? actionSource, guard, damage, reviewedFacts,
      // It replaced their balance before, and that balance is back. Any other one is asked about.
      ...(isTempAction(action) && { choices: Object.fromEntries(here.map(id => [id, { at: vitalsKey(eligible.get(id)!), use: true }])) }),
      ...(link && now && { link: { ...link, name: words?.name ?? now.app.snapshot.name, when: words?.when, from: now.app.source } }),
      seen, ids: here, ...(left.length && { left }), anchor: here.at(-1) });
    return undefined;
  }

  // Work that nothing in play has touched since is sent for the board as it is now. Anything else keeps the
  // version it was opened on, which is refused where it matters.
  const versionFor = (opened: BoardSeen) => opened.play === seen.play ? seen.version : opened.version;

  // A late acknowledgement must never close a newer draft on another board.
  async function submit(send: (ids: number[], openingVersion: number) => Promise<boolean>) {
    if (paused || !members || !draft || draft.pending || draft.failed || draft.was || missing.length || !ids.length || ids.length > 500) return;
    const pending = { ...draft, pending: true };
    setDraft(pending);
    // A sender that throws leaves the draft to review, like one that answers false.
    let applied = false;
    try {
      applied = await send(ids, versionFor(draft.seen));
    } catch { /* stays false */ }
    if (applied && currentDraft.current === pending) draft.onAccepted?.();
    const outcome = applied ? undefined : settle(!!lastSendUnconfirmed?.());
    setDraft(value => value !== pending ? value : outcome ? { ...draft, failed: true, sentTo: ids, ...outcome } : undefined);
  }

  /**
   * The personal reaction mark. One at a time on a board. A reply that never came may still have applied,
   * so the mark stays locked until the board has been read again; a refusal frees it at once.
   */
  async function mark(id: number, used: boolean): Promise<boolean> {
    if (paused || !actions || marking) return false;
    setReaction({ id, pending: true, since: readStates.current });
    let applied = false;
    try {
      applied = await actions.combat.setReactionUsed(id, used);
    } catch { /* stays false */ }
    const unconfirmed = !applied && !!lastSendUnconfirmed?.();
    if (unconfirmed) void Promise.resolve(recheck?.()).catch(() => {});
    setReaction(value => value?.id === id && value.pending ? unconfirmed ? { id, pending: false, since: readStates.current } : undefined : value);
    return applied;
  }

  const park = (value: Draft, effect?: Editor): Draft => ({ ...value, origin: trigger.current, effect, blocked: false });

  /** Leaves Adjust with the edits it started from. */
  const back = () => change(({ before, ...latest }) => {
    if (!before) return undefined;
    const { choices, again, ...damage } = before;
    return alone({ ...latest, blocked: false, before: undefined, basis: undefined, damage, choices, again: again?.filter(id => latest.ids.includes(id)) });
  }, "all");

  /** Leaves the choice of recipients as it was before it. Whoever left the board since is not brought back. */
  const dropRecipients = () => change(({ was }) => was && { ...was, was: undefined, blocked: false });

  /**
   * Sets a draft with work in it aside and closes an untouched one. The choice of recipients or a player's innermost
   * choice closes first, unless the draft leaves the screen as a `whole`. Answers whether the draft is gone from the screen.
   */
  function dismiss(effect?: Editor, force = false, whole = false): boolean {
    if (!draft) {
      setBoard(empty);
      return true;
    }
    if (draft.pending) return false;
    if (draft.was && !force && !whole) {
      dropRecipients();
      return false;
    }
    if (!gm && !whole && (draft.search !== undefined || draft.before)) {
      if (draft.search !== undefined) change(() => ({ search: undefined }));
      else back();
      return false;
    }
    if (holdable(draft) && (force || populated(draft, effect))) {
      if (held) {
        setDraft({ ...draft, blocked: true });
        return false;
      }
      setHeld(park(draft, effect));
      // A hit opened from a creature's text gives the keyboard back to the number that was pressed.
      parked.current = !draft.printed;
    }
    setDraft(undefined);
    return true;
  }

  /** Exchanges the open draft with the held one. An untouched one closes instead of taking the place. */
  function swap(effect?: Editor) {
    if (!draft || draft.pending || !held || reserved) return;
    setHeld(populated(draft, effect) ? park(draft, effect) : undefined);
    trigger.current = held.origin ?? heading.current;
    arriving.current = true;
    setDraft(held);
  }

  /** Takes one unavailable recipient off a player's draft. Which one it was is never told, only its place. */
  const removeLost = (index: number) => change(latest => {
    const left = latest.left?.filter((_, place) => place !== index) ?? [];
    // Taking the last one off is the look at the board that whoever left asked for.
    return alone({ ...latest, dirty: true, blocked: false, ...(left.length ? { left } : { left: undefined, seen }),
      // Whoever left is no change of the hit being adjusted.
      ...(latest.before && latest.basis === basisOf(latest) && { basis: basisOf({ ...latest, left }) }) });
  });
  function resume() {
    if (draft || !held || reserved) return;
    trigger.current = held.origin?.isConnected ? held.origin : heading.current;
    arriving.current = true;
    setDraft(held);
    setHeld(undefined);
  }
  // The caster is offered for what their effect does, also from the Grave.
  const caster = draft?.link && gm?.graves.find(({ source }) => sameCredit(source, creditOf(draft.link!.from)));
  const seenGm = gm && caster ? { ...gm, options: [...gm.options, caster] } : gm;
  const source = draft?.source ?? actionSource;
  const sourceKey = source.kind === "group" ? `group-${source.groupId}`
    : source.kind === "combatant" ? String(source.instanceId) : source.kind;
  const sourceOption = seenGm?.options.find(option => option.key === sourceKey);
  const defaultSource = gm?.options.find(option => option.source === actionSource || JSON.stringify(option.source) === JSON.stringify(actionSource));
  return {
    turn, gm: seenGm, paused, held, beginLinked, reopen, reserve, noRoom, abandoned,
    /** What the board says of the effect the open hit comes from. */
    linked: draft?.link && gm?.linked(draft.link),
    /** This draft can be for that combatant. */
    allows: (id: number) => mayHit(draft ?? {}, id),
    /** The hit of this effect and turn that was begun and not applied. */
    begun: (link: DamageLink) => sameLink(draft, link) || sameLink(held, link),
    /** Neither place for a draft is free for another one. */
    full: (effect?: Editor) => !!draft && populated(draft, effect) && (!!held || !holdable(draft)), dismiss, swap, back, removeLost, resumeButton, dropRecipients,
    /** Opens the choice of recipients on a copy that Escape gives back. */
    chooseRecipients: () => change(({ was, ids, left, listed, dirty }) => was ? undefined : { was: { ids, left, listed, dirty }, listed: joined(listed, ids) }),
    keepRecipients: () => change(({ was, ids }) => was && ids.length ? { was: undefined } : undefined),
    /** Answers once whether the draft was just opened, resumed or switched to. */
    arrived: () => {
      const answer = arriving.current;
      arriving.current = false;
      return answer;
    },
    /** The turn passed since the open draft was started, and who a player reads is acting now. */
    turned: !!draft && draft.turn !== undefined && turn !== undefined && draft.turn !== turn, turnName: player?.turnName,
    basis: draft && basisOf(draft),
    /** The board was away or being read again, so nothing can be decided on it. */
    ready: members !== undefined,
    selecting: !!board.selecting && !draft,
    /** Enters or leaves the mode in which a press on a row chooses it. */
    select: (selecting: boolean) => { if (!draft) setBoard({ ...board, selecting: selecting && selected.length > 0 }); },
    /** Chooses a row or lets it go, and stays in that mode while anyone is chosen. */
    press: (id: number) => {
      if (draft || !eligible.has(id)) return;
      const next = selected.includes(id) ? selected.filter(other => other !== id) : [...selected, id];
      setBoard({ ids: next, anchor: id, selecting: next.length > 0 });
    },
    nomination, nominate, sourceOption, defaultSource,
    resume,
    scope: `${scope}/${phase}`, phase, members: members ?? [], selected, ids, draft, missing,
    /** The missing recipients, as they were when the targets were last chosen. */
    departed: missing.flatMap(id => draft?.people?.get(id) ?? []),
    version: seen.version, seen, actions, actionSource: source, guardedDamageTargetId: draft ? draft.guard : guardedDamageTargetId,
    toggle, replace, begin, beginPrinted, submit,
    /** A new amount starts over: only a recipient who was left out stays out. */
    enter: (input: string) => change(({ choices = {}, ids, left = [] }) => ({
      dirty: true, blocked: false, input, typed: hpNow(), lapsed: undefined, again: undefined,
      choices: Object.fromEntries(Object.entries(choices).filter(([, choice]) => ids.length + left.length > 1 && choice.use === false)
        .map(([id, { at }]) => [id, { at, use: false }])),
    })),
    /** Records what was decided for recipients on the balance each is shown with. */
    decide: (ids: number[], patch: Omit<VitalsChoice, "at">) => change(({ choices, lapsed, again }) => ({
      dirty: true, blocked: false, lapsed: lapsed?.filter(id => !ids.includes(id)), again: again?.filter(id => !ids.includes(id)),
      choices: { ...choices, ...Object.fromEntries(ids.flatMap(id => {
        const member = eligible.get(id);
        return member ? [[id, { ...choices?.[id], ...patch, at: vitalsKey(member) }]] : [];
      })) },
    })),
    /** The same amount and recipients as another kind of change. Its source waits for a return to a grant. */
    switchTo: (action: "heal" | "setTempHp" | "correctTempHp") => {
      arriving.current = true;
      change(latest => ({
        dirty: true, blocked: false, action, fromHeal: latest.action === "heal", choices: undefined, lapsed: undefined, again: undefined, typed: hpNow(),
      }));
    },
    /** Where the editor stands. Looking around is no edit. */
    trigger,
    show: (patch: Pick<Draft, "before" | "basis" | "search">) => change(({ again }) =>
      patch.before ? { ...patch, before: { ...patch.before, again } } : patch),
    /**
     * The first answer for these targets came, or another kind of answer. The player can be in the middle of typing, so
     * what they typed is never left in part: either it stays whole, or Apply waits for a press on what follows.
     * Before any answer an amount had no kind, and stays. A roll and an amount agreed at the table are different things,
     * so an entry made for the other one goes.
     */
    settleMode: (table: boolean) => change(latest => {
      if (latest.table === table) return undefined;
      if (latest.table === undefined) return { table, single: undefined, ...(table && latest.input !== "" && { unchecked: "kept" }) };
      // The adjustment was of the other kind of answer.
      const ended = { before: undefined, basis: undefined };
      const { shares, answers } = latest.damage ?? {};
      if (latest.input === "" && !Object.keys(answers ?? {}).length) return { table, single: undefined, ...ended };
      const next: Draft = { ...latest, ...ended, dirty: true, blocked: false, table, input: "", single: undefined,
        ...(latest.input !== "" && { unchecked: "cleared" }) };
      // An amount agreed for the one who is left is the amount of the hit. Beside others they are asked again.
      const last = table ? alone(next) : next;
      if (last !== next) return last.input === "" ? last : { ...last, unchecked: undefined };
      // Shares were chosen by the player for whom they are for, whatever the amount. So was an amount from the table
      // for one of several, which counts beside a roll too.
      return { ...next, damage: { ...shares && { shares }, ...!table && { answers: Object.fromEntries(ownAmounts(latest).map(id => [id, answers![id]])) } } };
    }),
    /** The player says that the amount in the field is the whole answer to the question above it. */
    confirmAmount: () => change(() => ({ unchecked: undefined })),
    rememberFacts: (reviewedFacts: Record<number, string>) => change(() => ({ reviewedFacts })),
    /**
     * The player lost what the drafts rested on: what was not sent goes at once, also behind a send without an answer.
     * That one stays, because it may have applied and still has to be checked.
     */
    retire: () => {
      setDraft(bare);
      setHeld(bare);
      setBoard(empty);
    },
    /** Something would go with `retire`. */
    retirable: bare(draft) !== draft || bare(held) !== held || board.ids.length > 0,
    /** Something the player worked on and never sent would go. */
    unsent: [draft, held].some(value => value && !value.pending && !value.unconfirmed),
    revoke: () => {
      setDraft(undefined);
      setHeld(undefined);
      nominate(undefined);
      setBoard(empty);
    },
    /** `decided`: whose own amount or share this edit gives. `emptied`: it takes their amount away and gives none yet. */
    edit: (patch: Partial<Pick<Draft, "roller" | "input" | "source" | "damage" | "guard" | "table">>, decided?: number, emptied = false) => change(({ again }) => ({
      dirty: true, blocked: false, ...patch, again: emptied ? again : again?.filter(id => id !== decided),
      // Answers given now carry every ruling with them.
      ...(patch.damage?.answers && patch.damage.rulings && { damage: { ...patch.damage, rulings: undefined } }),
    }), decided),
    /** Another roll or another source. What was answered on the old one goes. An amount agreed at the table does not depend on who hit. */
    restart: (patch: Partial<Pick<Draft, "input" | "source" | "damage" | "guard" | "table" | "printed">>) => change(latest => {
      const { answers = {}, ...damage } = { ...latest.damage, ...patch.damage };
      return { dirty: true, blocked: false, ...patch, ...(patch.input !== undefined && { single: undefined, ...(latest.unchecked === "kept" && { unchecked: undefined }) }),
        ...(patch.source && latest.link?.moved && { link: { ...latest.link, moved: undefined } }), damage: { ...damage, answers: patch.input !== undefined ? {}
        : Object.fromEntries(Object.entries(answers).filter(([, { hit }]) => hit.mode === "settled")) } };
    }),
    /** What everyone else takes will do for whoever had an amount that could not be kept. */
    settleAgain: () => change(() => ({ again: undefined })),
    /** Answers recalculated from this render's draft. Dropped if the draft has changed since, which recalculates them. */
    settleAnswers: (answers: DamageEdits["answers"]) =>
      change(latest => latest === draft ? { dirty: true, damage: { ...latest.damage, answers } } : undefined),
    /** Something in play changed since the draft was opened or reviewed. */
    outdated: !!draft && draft.seen.play !== seen.play,
    cancel: () => {
      if (!draft) setBoard(empty);
      else if (!draft.pending) setDraft(undefined);
    },
    /** Discards a reopened draft. Its action stays undone, and the keyboard goes to what can restore it. */
    abandon: () => {
      if (!draft?.reopened || draft.pending) return;
      const { reopened } = draft;
      trigger.current = null;
      setAbandoned(last => ({ ...reopened, count: (last?.count ?? 0) + 1 }));
      setDraft(undefined);
    },
    mark,
    /** Absent, or the mark in flight, or one waiting for the board to be read again after a lost reply. */
    reaction: marking && { id: marking.id, reading: !marking.pending, failed: !marking.pending && readFailed },
    reread: () => { void Promise.resolve(recheck?.()).catch(() => {}); },
    readFailed,
    /** The board was read again after a send without an answer. */
    checked: !!draft?.unconfirmed && !paused && syncs > (draft.since ?? Infinity),
    showActivity,
    review: () => {
      if (!draft || draft.pending) return;
      // A hit that may have applied waits for the next read, then for the GM to look at Activity.
      if (draft.unconfirmed && (paused || !(syncs > (draft.since ?? Infinity)))) return;
      setDraft(alone({ ...draft, failed: false, unconfirmed: false, unsent: false, left: undefined, seen,
        // A hit that ended its own effect leaves nobody it is owed by, but what it recorded still stands.
        ids: ids.filter(id => mayHit(draft, id) && !(draft.link && gm?.linked(draft.link)?.settled.some(row => row.instanceId === id))),
        was: draft.was && { ...draft.was, left: undefined } }));
    },
  };
}

export type CombatTargets = ReturnType<typeof useCombatTargets>;
