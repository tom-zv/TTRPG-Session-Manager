import type { CampaignAutomation } from "shared/DTO/campaigns/types.js";
import type { DamageEdits } from "../components/dnd5e/Shared/damageDraft.js";
import type { Editor } from "../components/dnd5e/Shared/Effects/useEffectPicker.js";
import type { SourceOption } from "../components/dnd5e/LiveEncounter/TurnDock.js";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { EncounterPhase } from "shared/domain/encounters/coreEncounter.js";
import type { BoardSeen } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterActions } from "../services/dnd5e/DnD5eEncounterActions.js";
import type { CombatEventSource } from "shared/DTO/combatStats.js";

type Action = "damage" | "heal" | "setTempHp" | "setCurrentHp" | "group" | "split" | "hide" | "reveal" | "effect";
type Selection = { ids: number[]; anchor?: number };
type Draft = Selection & {
  action: Action;
  seen: BoardSeen;
  input: string;
  onAccepted?: () => void;
  roller?: number;
  source?: CombatEventSource;
  guard?: number;
  turn?: number;
  hp?: Map<number, string>;
  damage?: DamageEdits;
  reviewedFacts?: Record<number, string>;
  effect?: Editor;
  dirty?: boolean;
  blocked?: boolean;
  origin?: HTMLElement | null;
  pending?: boolean;
  failed?: boolean;
  /** It failed without an answer, so it may have applied. */
  unconfirmed?: boolean;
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
    sidePanelElement: HTMLElement | null;
    turnName: string;
    advancing: boolean;
  };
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
  /** Server states read this visit; a failed send waits for a later one before another decision. */
  syncs?: number;
  /** Read the board again after a send without an answer. Never sends anything. */
  recheck?: () => Promise<void> | void;
  /** The last such read did not finish, so nothing was learned from it. */
  readFailed?: boolean;
  /** Bring the Activity log into view, where a hit that may have applied shows up. */
  showActivity?: () => void;
};

const empty: Selection = { ids: [] };

/** The board and the picker each own their IDs and range anchor. Keep missing draft IDs
 * until explicit review so a roster change cannot turn Apply into a partial action. */
export function useCombatTargets({ gm, scope, active = true, turn, phase, members, seen, actions, actionSource, guardedDamageTargetId, heading, lastSendUnconfirmed, lastSendUnsent, syncs = 0, recheck, readFailed = false, showActivity }: Options) {
  const [board, setBoard] = useState(empty);
  const [draft, setDraft] = useState<Draft>();
  const [held, setHeld] = useState<Draft>();
  const [next, nominate] = useState<number>();
  // A reaction mark in flight, or one whose reply was lost and whose board has not been read since.
  const [reaction, setReaction] = useState<{ id: number; pending: boolean; since: number }>();
  const nomination = gm?.options.find(option => option.source.kind === "combatant" && option.source.instanceId === next);
  if (members && next !== undefined && !nomination) nominate(undefined);
  const [previous, setPrevious] = useState({ scope, phase, turn });
  const trigger = useRef<HTMLElement | null>(null);
  const eligible = new Map(members?.map(member => [member.instanceId, member]));
  const selected = board.ids.filter(id => eligible.has(id));
  // A new template set can temporarily hide the phase and roster of the same board.
  if (previous.scope !== scope || (phase !== undefined && previous.phase !== phase)) {
    setPrevious({ scope, phase, turn });
    setBoard(empty);
    setDraft(undefined);
    setHeld(undefined);
    setReaction(undefined);
    nominate(undefined);
  } else if (turn !== undefined && previous.turn !== turn) {
    setPrevious({ scope, phase, turn });
    setBoard(empty);
    nominate(undefined);
  } else if (members && selected.length !== board.ids.length) {
    setBoard({ ids: selected });
  }

  const marking = reaction && (reaction.pending || !(syncs > reaction.since)) ? reaction : undefined;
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
  useLayoutEffect(() => {
    if (draft || !trigger.current) return;
    const element = trigger.current;
    trigger.current = null;
    if (!active) return;
    if (element.isConnected) element.focus();
    if (!element.isConnected || document.activeElement === document.body) heading.current?.focus();
  }, [active, draft, heading]);

  /**
   * Changes the open draft as it is when the change lands. An effect can run after a later keystroke with
   * the draft of its own render, and must not write that older draft back. A sent draft no longer changes.
   */
  const change = (patch: (latest: Draft) => Partial<Draft> | undefined) => setDraft(latest => {
    const changes = latest && !latest.pending ? patch(latest) : undefined;
    return changes ? { ...latest!, ...changes } : latest;
  });
  const current = draft ?? board;
  const ids = current.ids;
  const missing = ids.filter(id => !eligible.has(id));
  const replace = (next: number[], anchor = next.at(-1)) => {
    if (draft?.pending) return;
    const selection = { ids: [...new Set(next)], anchor };
    if (!draft) {
      setBoard(selection);
      return;
    }
    change(({ damage }) => ({
      dirty: true, ...selection,
      // A player's amounts belong to the targets they were entered for, so a removed target takes its answer along.
      ...(!gm && damage?.answers && { damage: { ...damage, answers: Object.fromEntries(
        Object.entries(damage.answers).filter(([id]) => selection.ids.includes(Number(id)))) } }),
    }));
  };
  const toggle = (id: number, range = false, additive = true, visible?: number[]) => {
    if (!eligible.has(id)) return;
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
    if (draft || (rowId !== undefined && !eligible.has(rowId))) return;
    const initial = rowId !== undefined ? [rowId] : [...selected];
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const ordinary = gm && ["damage", "heal", "effect", "setTempHp"].includes(action);
    if (ordinary) nominate(undefined);
    setDraft({ action, input, onAccepted, turn,
      hp: new Map(members?.map(m => [m.instanceId, `${m.currentHp} + ${m.tempHp}`])),
      source: ordinary ? nomination?.source ?? actionSource : initialSource,
      guard: nomination ? undefined : guardedDamageTargetId, roller: initial[0], seen: opened, ids: initial, anchor: rowId ?? initial.at(-1) });
  }

  // Work that nothing in play has touched since is sent for the board as it is now. Anything else keeps the
  // version it was opened on, which is refused where it matters.
  const versionFor = (opened: BoardSeen) => opened.play === seen.play ? seen.version : opened.version;

  // A late acknowledgement must never close a newer draft on another board.
  async function submit(send: (ids: number[], openingVersion: number) => Promise<boolean>) {
    if (!draft || draft.pending || draft.failed || missing.length || !ids.length || ids.length > 500) return;
    const pending = { ...draft, pending: true };
    setDraft(pending);
    // A sender that throws leaves the draft to review, like one that answers false.
    let applied = false;
    try {
      applied = await send(ids, versionFor(draft.seen));
    } catch { /* stays false */ }
    if (applied && currentDraft.current === pending) draft.onAccepted?.();
    const outcome = applied ? undefined : settle(!!lastSendUnconfirmed?.());
    setDraft(value => value !== pending ? value : outcome ? { ...draft, failed: true, ...outcome } : undefined);
  }

  /**
   * The personal reaction mark. One at a time on a board. A reply that never came may still have applied,
   * so the mark stays locked until the board has been read again; a refusal frees it at once.
   */
  async function mark(id: number, used: boolean): Promise<boolean> {
    if (!actions || marking) return false;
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

  function editTempHp(id: number, tempHp: number, opened: BoardSeen, input: string) {
    if (!actions || draft || !eligible.has(id)) return;
    if (selected.length || nomination) {
      begin("setTempHp", id, input, opened);
      return;
    }
    // Preserve the inline single-edit shortcut, but reopen a rejected edit for review.
    const pending: Draft = { action: "setTempHp", source: actionSource, input, seen: opened, ids: [id], pending: true };
    setDraft(pending);
    void actions.hp.applyBatch([id], { type: "setTempHp", actionSource, tempHp, expectedVersion: versionFor(opened) })
      .then(applied => {
        const outcome = applied ? undefined : settle(!!lastSendUnconfirmed?.());
        setDraft(value => value !== pending ? value : outcome ?
          { ...pending, pending: false, failed: true, ...outcome } : undefined);
      });
  }

  function dismiss(effect?: Editor, force = false) {
    if (!draft) setBoard(empty);
    else if (!draft.pending) {
      if (draft.source && (force || draft.dirty || draft.input || draft.failed || effect?.pick || effect?.quickName || effect?.search)) {
        if (held) {
          setDraft({ ...draft, blocked: true });
          return;
        }
        setHeld({ ...draft, origin: trigger.current, effect, blocked: false });
      }
      setDraft(undefined);
    }
  }
  const source = draft?.source ?? actionSource;
  const sourceKey = source.kind === "group" ? `group-${source.groupId}`
    : source.kind === "combatant" ? String(source.instanceId) : source.kind;
  const sourceOption = gm?.options.find(option => option.key === sourceKey);
  return {
    turn, gm, held, dismiss, nomination, nominate, sourceOption,
    resume: () => {
      if (!draft && held) {
        trigger.current = held.origin ?? heading.current;
        setDraft(held);
        setHeld(undefined);
      }
    },
    scope: `${scope}/${phase}`, phase, members: members ?? [], selected, ids, draft, missing,
    version: seen.version, seen, actions, actionSource: source, guardedDamageTargetId: draft ? draft.guard : guardedDamageTargetId,
    toggle, replace, begin, submit, editTempHp,
    rememberFacts: (reviewedFacts: Record<number, string>) => change(() => ({ reviewedFacts })),
    revoke: () => {
      setDraft(undefined);
      setHeld(undefined);
      nominate(undefined);
      setBoard(empty);
    },
    edit: (patch: Partial<Pick<Draft, "roller" | "input" | "source" | "damage" | "guard">>) => change(() => ({ dirty: true, ...patch })),
    /** Answers recalculated from this render's draft. Dropped if the draft has changed since, which recalculates them. */
    settleAnswers: (answers: DamageEdits["answers"]) =>
      change(latest => latest === draft ? { dirty: true, damage: { ...latest.damage, answers } } : undefined),
    /** Something in play changed since the draft was opened or reviewed. */
    outdated: !!draft && draft.seen.play !== seen.play,
    cancel: () => {
      if (!draft) setBoard(empty);
      else if (!draft.pending) setDraft(undefined);
    },
    mark,
    /** Absent, or the mark in flight, or one waiting for the board to be read again after a lost reply. */
    reaction: marking && { id: marking.id, reading: !marking.pending, failed: !marking.pending && readFailed },
    reread: () => { void Promise.resolve(recheck?.()).catch(() => {}); },
    readFailed,
    /** The board was read again after a send without an answer. */
    checked: !!draft?.unconfirmed && syncs > (draft.since ?? Infinity),
    showActivity,
    review: () => {
      if (!draft || draft.pending) return;
      // A hit that may have applied waits for the next read, then for the GM to look at Activity.
      if (draft.unconfirmed && !(syncs > (draft.since ?? Infinity))) return;
      setDraft({ ...draft, failed: false, unconfirmed: false, unsent: false, seen, ids: ids.filter(id => eligible.has(id)) });
    },
  };
}

export type CombatTargets = ReturnType<typeof useCombatTargets>;
