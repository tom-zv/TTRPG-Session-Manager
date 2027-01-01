import type { SpendMark, Spends } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { CampaignAutomation } from "shared/DTO/campaigns/types.js";
import type { DamageEdits } from "../components/dnd5e/Shared/damageDraft.js";
import type { Editor } from "../components/dnd5e/Shared/Effects/useEffectPicker.js";
import type { SourceOption } from "../components/dnd5e/LiveEncounter/TurnDock.js";
import { printedEdits, rollPrinted, type PrintedHit } from "../components/dnd5e/Shared/printedDamage.js";
import { newDraft, raisesAt, targetsOf, type ActionDraft } from "../components/dnd5e/Shared/UseAction/useDraft.js";
import type { ReopenedInput } from "../components/dnd5e/Shared/reopenDraft.js";
import { hasLapsed, isTempAction, vitalsKey, vitalsOf, type VitalsChoice } from "../components/dnd5e/Shared/vitalsDraft.js";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { EncounterPhase } from "shared/domain/encounters/coreEncounter.js";
import type { BoardSeen } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import type { ApplicationSource, DamageSettlement } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DamageLink, LinkedDamage } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterActions } from "../services/dnd5e/DnD5eEncounterActions.js";
import type { CombatEventSource } from "shared/DTO/combatStats.js";
import {
  basisOf, chooseRecipients, guardAmounts, retireDraft, settleMode, singleTarget, withoutDeparted, withTargets,
  type Draft, type HitLink, type Reopened, type Selection,
} from "./combatDraft.js";

export { withoutSuggestion, type Before, type HitLink, type Reopened } from "./combatDraft.js";

export type UseOpening = { use: Partial<ActionDraft>; ids: number[]; source?: CombatEventSource };
/** A use as this tab keeps it through a reload, open or set aside. */
export type KeptUse = Pick<Draft, "ids" | "left" | "source" | "dirty" | "failed" | "unconfirmed" | "sentTo"> & { use: ActionDraft; held?: boolean };

/** `selecting`: a press on a row chooses it instead of opening it. Only a player's board has this mode. */
type BoardSelection = Selection & { selecting?: boolean };
/** What the board says of a link. `now` is null once its effect or turn is gone. What was recorded outlives both. */
export type LinkStatus = { now: LinkedDamage | null; settled: DamageSettlement[] };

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
    /** The same people as targets, for a use that brings them back. */
    buried?: DnD5eEntity[];
    spends?: Spends;
    /** Undefined while there is no board to ask. */
    linked: (link: DamageLink) => LinkStatus | undefined;
    nameOf: (instanceId: number) => string;
    sidePanelElement: HTMLElement | null;
    turnName: string;
    advancing: boolean;
  };
  /** What a player may read about the turn. A player's board is one without `gm`. */
  player?: { turnName: string; connectionLost?: boolean };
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

/** It may have been applied, and nobody has asked the server yet. */
const unanswered = (draft: Draft | undefined) => !!draft?.unconfirmed && !!draft.use?.submitted && !draft.use.receipt;
/** The board's choice always is the active place's. */
const chosenIn = (use: ActionDraft, ids: number[]) => {
  const own = use.active === undefined ? ids : targetsOf(use, use.active);
  return own.length === ids.length && own.every(id => ids.includes(id)) ? ids : own;
};

const sameLink = (draft: Draft | undefined, { applicationId, dueId }: DamageLink) =>
  draft?.link?.applicationId === applicationId && draft.link.dueId === dueId;
/** Whom a hit of an effect is credited to. */
const creditOf = (source: ApplicationSource): CombatEventSource => typeof source === "number" ? { kind: "combatant", instanceId: source }
  : { kind: source === "environment" ? source : "unknown" };
const sameCredit = (a: CombatEventSource | undefined, b: CombatEventSource) => a?.kind === b.kind
  && (a.kind !== "combatant" || b.kind === "combatant" && a.instanceId === b.instanceId);

/** Work on hit points and effects can be set aside. A roster edit is finished or canceled where it stands. */
const holdable = ({ action }: Draft) => !["group", "split", "hide", "reveal"].includes(action);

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
  const buried = gm?.buried ?? [];
  /** The one check of who a place of a use can have: anybody in play, and from the Grave whoever it brings back. */
  const reaches = (use: ActionDraft | undefined, place: number | undefined, id: number) => eligible.has(id)
    || !!use && place !== undefined && raisesAt(use, place) && buried.some(member => member.instanceId === id);
  const present = (use: ActionDraft | undefined, id: number) => reaches(use, use?.active, id);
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
  const mayHit = ({ link, use }: Pick<Draft, "link" | "use">, id: number) => {
    const now = link && gm?.linked(link)?.now;
    return present(use, id) && (!now || now.open.some(recipient => recipient.instanceId === id));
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
    // What answered for them can be this very hit, so one without a reply keeps everyone until it is reviewed.
    const away = (id: number) => value.unconfirmed ? !present(value.use, id) : !mayHit(value, id);
    return withoutDeparted(value, away, (place, id) => !reaches(value.use, place, id), !!gm);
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
    return decided === "all" ? next : guardAmounts(latest!, next, decided);
  });
  // Reviewing a hit can drop someone the hit itself killed and recalculate everyone else's
  // shares. Only a deliberate edit makes that a new hit. Keep automatic updates on change().
  const edit = (patch: (latest: Draft) => Partial<Draft> | undefined, decided?: number | "all") =>
    change(latest => {
      const changes = patch(latest);
      return changes && latest.action === "damage" ? { ...changes, requestKey: undefined } : changes;
    }, decided);
  const current = draft ?? board;
  const ids = current.ids;
  // Without a list of members nobody is known to have left: the board is being read again, or a sheet covers it.
  const missing = [...new Set([...draft?.left ?? [], ...members ? ids.filter(id => !present(draft?.use, id)) : []])];
  const replace = (next: number[], anchor = next.at(-1)) => {
    if (draft?.pending) return;
    // A player removes the slot of someone who left before choosing them again.
    const selection = { ids: [...new Set(next)].filter(id => gm ? !draft || mayHit(draft, id) : !draft?.left?.includes(id)), anchor };
    if (!draft) {
      setBoard({ ...selection, selecting: board.selecting && selection.ids.length > 0 });
      return;
    }
    edit(latest => withTargets(latest, selection, eligible, !!gm));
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
  function begin(action: Draft["action"], rowId?: number, input = "", opened = seen, onAccepted?: () => void,
    initialSource?: CombatEventSource) {
    if (draft || reserved || (rowId !== undefined && !eligible.has(rowId))) return;
    const initial = rowId !== undefined ? [rowId] : [...selected];
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    arriving.current = true;
    if (board.selecting) setBoard({ ...board, selecting: false });
    // Exact HP credits nobody, so it leaves the queued source for the next ordinary action.
    const ordinary = gm && (["damage", "heal", "effect", "setTempHp"].includes(action) || (action === "use" && !initialSource));
    if (ordinary) nominate(undefined);
    // A player's forms open filled with the balance as it is, which is no work. An amount the GM brought along is.
    setDraft({ opening: ++openings.current, action, input, ...(action === "use" && { use: newDraft() }), dirty: !!gm && !!input, onAccepted, turn, turnName: gm?.turnName, nominated: !!ordinary && !!nomination,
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

  /**
   * Opens a use from somewhere else than the board's Use: a stat block, a request that waits or one that came back.
   * A queued next source stays queued and an open draft is set aside. Answers false when there is no room for that.
   */
  function beginUse({ use, ids: chosen, source: credit }: UseOpening, effect?: Editor): boolean {
    if (draft?.pending || reserved) return false;
    const same = (value?: Draft) => !!use.proposal && value?.use?.proposal?.useId === use.proposal.useId
      && value.use.proposal.revision === use.proposal.revision;
    if (draft && same(draft)) return true;
    if (same(held)) {
      if (draft) swap(effect);
      else resume();
      return true;
    }
    if (draft && populated(draft, effect)) {
      if (held || !holdable(draft)) return false;
      setHeld(park(draft, effect));
    }
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    arriving.current = true;
    const here = chosen.filter(id => eligible.has(id));
    const left = chosen.filter(id => !eligible.has(id));
    setDraft({ opening: ++openings.current, action: "use", use: { ...newDraft(), ...use }, input: "", turn, turnName: gm?.turnName, people: eligible, hp: hpNow(), typed: hpNow(),
      source: credit, seen, ids: here, ...(left.length && { left }), anchor: here.at(-1) });
    return true;
  }

  /** Puts back what this tab kept, each where it was. Beside a draft that is open already there is room for one, and one without an answer goes first. */
  function restoreUses(kept: readonly KeptUse[]) {
    const drafts = kept.map(({ held: aside, ...work }): [boolean, Draft] => [!!aside, { opening: ++openings.current, action: "use", input: "", turn, turnName: gm?.turnName,
      people: eligible, hp: hpNow(), typed: hpNow(), seen, anchor: work.ids.at(-1), ...work, ...(work.unconfirmed && { since: readStates.current }) }]);
    if (draft) {
      const [first] = drafts.map(([, value]) => value).sort((a, b) => Number(!!b.unconfirmed) - Number(!!a.unconfirmed));
      if (!held && first) setHeld(first);
      return;
    }
    const opened = drafts.find(([aside]) => !aside)?.[1], aside = drafts.find(([set]) => set)?.[1];
    if (opened) {
      trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      arriving.current = true;
      setDraft(opened);
    }
    if (aside && !held) setHeld(aside);
  }

  /** A request that goes to the GM or back. The board takes nothing from it, so a failure leaves the draft as it was. */
  async function handOff(send: () => Promise<boolean>) {
    if (!draft || draft.pending) return;
    const pending = { ...draft, pending: true };
    setDraft(pending);
    let done = false;
    try {
      done = await send();
    } catch { /* stays false */ }
    if (done && currentDraft.current === pending) draft.onAccepted?.();
    setDraft(value => value !== pending ? value : done ? undefined : draft);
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
  async function submit(send: (ids: number[], openingVersion: number, requestKey: symbol) => Promise<boolean>,
    use?: NonNullable<Draft["use"]>["submitted"]) {
    if (paused || !members || !draft || draft.pending || draft.failed || draft.was || missing.length || draft.action !== "use" && !ids.length || ids.length > 500) return;
    const requestKey = draft.requestKey ?? Symbol();
    const pending = { ...draft, pending: true, ...(draft.use && use && { use: { ...draft.use, submitted: use, receipt: undefined } }) };
    setDraft(pending);
    // A sender that throws leaves the draft to review, like one that answers false.
    let applied = false, refused: string | undefined;
    try {
      // The form of a use shows the board as it is now, so it is judged on that one.
      applied = await send(ids, draft.use ? seen.version : versionFor(draft.seen), requestKey);
    } catch (error) {
      if (error instanceof Error) refused = error.message;
    }
    if (applied && currentDraft.current === pending) draft.onAccepted?.();
    // A retry can conflict with a late original. Look it up again before allowing another attempt.
    const unconfirmed = !applied && (!!lastSendUnconfirmed?.() || !!draft.use?.retried);
    // A plain refusal wrote nothing. The form of a use says why and stays open for another answer.
    if (!applied && !unconfirmed && draft.use) return setDraft(value => value !== pending ? value : { ...draft, use: { ...draft.use!, refused: refused ?? "This was not applied. Check it and try again." } });
    const outcome = applied ? undefined : settle(unconfirmed);
    setDraft(value => value !== pending ? value : outcome ? { ...draft, requestKey, ...(outcome.unconfirmed && use && { use: pending.use }), failed: true, sentTo: ids, ...outcome } : undefined);
  }

  /**
   * An action, bonus action or reaction of one combatant. One at a time on a board. A reply that never came may still have applied,
   * so the mark stays locked until the board has been read again; a refusal frees it at once.
   */
  async function mark(values: SpendMark): Promise<boolean> {
    const id = values.targetId;
    if (paused || !actions || marking) return false;
    setReaction({ id, pending: true, since: readStates.current });
    let applied = false;
    try {
      applied = await actions.combat.setSpend(values);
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
    return singleTarget({ ...latest, blocked: false, before: undefined, basis: undefined, damage, choices, again: again?.filter(id => latest.ids.includes(id)) });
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
    if (draft.use?.picking && !force && !whole) {
      change(({ use }) => use && ({ use: { ...use, picking: false } }));
      return false;
    }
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
    return singleTarget({ ...latest, dirty: true, blocked: false, ...(left.length ? { left } : { left: undefined, seen }),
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
  // A mixed hit keeps credit for the other targets. A hit only on the automatic source starts unattributed.
  const selfHit = draft?.action === "damage" && ids.length === 1 && draft.guard === ids[0];
  const source = selfHit ? { kind: "unknown" as const } : draft?.source ?? actionSource;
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
    chooseRecipients: () => change(chooseRecipients),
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
    version: seen.version, seen, actions, actionSource: source, guardedDamageTargetId: selfHit ? undefined : draft ? draft.guard : guardedDamageTargetId,
    toggle, replace, begin, beginPrinted, beginUse, restoreUses, submit, handOff, buried,
    /** What the draft was filled in on, unless it has changed since. */
    pinUse: (from: ActionDraft, use: ActionDraft) => change(latest => latest.use === from ? { use, ids: chosenIn(use, latest.ids) } : undefined, "all"),
    chooseEffect: (instanceId: number) => change(() => ({ action: "effect", use: undefined,
      source: { kind: "combatant", instanceId }, dirty: true }), "all"),
    editUse: (use: ActionDraft) => change(({ ids: now }) => ({ use, ids: chosenIn(use, now), dirty: true, blocked: false }), "all"),
    /** What the server said of a use that got no reply. */
    noteReceipt: (useId: string, receipt: NonNullable<ActionDraft["receipt"]>) =>
      change(({ use, unconfirmed }) => unconfirmed && use?.useId === useId ? { use: { ...use, receipt } } : undefined, "all"),
    unanswered: unanswered(draft),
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
    settleMode: (table: boolean) => change(latest => settleMode(latest, table)),
    /** The player says that the amount in the field is the whole answer to the question above it. */
    confirmAmount: () => edit(() => ({ unchecked: undefined })),
    rememberFacts: (reviewedFacts: Record<number, string>) => change(() => ({ reviewedFacts })),
    /**
     * The player lost what the drafts rested on: what was not sent goes at once, also behind a send without an answer.
     * That one stays, because it may have applied and still has to be checked.
     */
    retire: () => {
      setDraft(value => retireDraft(value, player?.connectionLost));
      setHeld(retireDraft);
      setBoard(empty);
    },
    /** Something would go with `retire`. */
    retirable: retireDraft(draft, player?.connectionLost) !== draft || retireDraft(held) !== held || board.ids.length > 0,
    revoke: () => {
      setDraft(undefined);
      setHeld(undefined);
      nominate(undefined);
      setBoard(empty);
    },
    /** `decided`: whose own amount or share this edit gives. `emptied`: it takes their amount away and gives none yet. */
    edit: (patch: Partial<Pick<Draft, "roller" | "input" | "source" | "damage" | "guard" | "table">>, decided?: number, emptied = false) => edit(({ again }) => ({
      dirty: true, blocked: false, ...patch, again: emptied ? again : again?.filter(id => id !== decided),
      // Answers given now carry every ruling with them.
      ...(patch.damage?.answers && patch.damage.rulings && { damage: { ...patch.damage, rulings: undefined } }),
    }), decided),
    /** Another roll or another source. What was answered on the old one goes. An amount agreed at the table does not depend on who hit. */
    restart: (patch: Partial<Pick<Draft, "input" | "source" | "damage" | "guard" | "table" | "printed">>) => edit(latest => {
      const { answers = {}, ...damage } = { ...latest.damage, ...patch.damage };
      return { dirty: true, blocked: false, ...patch, ...(patch.input !== undefined && { single: undefined, ...(latest.unchecked === "kept" && { unchecked: undefined }) }),
        ...(patch.source && latest.link?.moved && { link: { ...latest.link, moved: undefined } }), damage: { ...damage, answers: patch.input !== undefined ? {}
        : Object.fromEntries(Object.entries(answers).filter(([, { hit }]) => hit.mode === "settled")) } };
    }),
    /** What everyone else takes will do for whoever had an amount that could not be kept. */
    settleAgain: () => edit(() => ({ again: undefined })),
    /** Answers recalculated from this render's draft. Dropped if the draft has changed since, which recalculates them. */
    settleAnswers: (answers: DamageEdits["answers"]) =>
      change(latest => latest === draft ? { dirty: true, damage: { ...latest.damage, answers } } : undefined),
    /** Something in play changed since the draft was opened or reviewed. */
    outdated: !!draft && draft.seen.play !== seen.play,
    cancel: () => {
      if (!draft) setBoard(empty);
      else if (unanswered(draft)) dismiss(undefined, true);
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
      setDraft(singleTarget({ ...draft,
        ...(draft.use?.submitted && { use: { ...draft.use, retried: true, submitted: undefined, receipt: undefined } }),
        failed: false, unconfirmed: false, unsent: false, left: undefined, seen,
        // A hit that ended its own effect leaves nobody it is owed by, but what it recorded still stands.
        ids: ids.filter(id => mayHit(draft, id) && !(draft.link && gm?.linked(draft.link)?.settled.some(row => row.instanceId === id))),
        was: draft.was && { ...draft.was, left: undefined } }));
    },
  };
}

export type CombatTargets = ReturnType<typeof useCombatTargets>;
