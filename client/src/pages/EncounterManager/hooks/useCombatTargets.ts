import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { EncounterPhase } from "shared/domain/encounters/coreEncounter.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterActions } from "../services/dnd5e/DnD5eEncounterActions.js";
import type { CombatEventSource } from "shared/DTO/combatStats.js";

type Action = "damage" | "heal" | "setTempHp" | "group" | "split" | "hide" | "reveal" | "effect";
type Selection = { ids: number[]; anchor?: number };
type Draft = Selection & {
  action: Action;
  version: number;
  input: string;
  onAccepted?: () => void;
  roller?: number;
  pending?: boolean;
  failed?: boolean;
  /** It failed without an answer, so it may have applied. */
  unconfirmed?: boolean;
};

type Options = {
  scope: string;
  phase?: EncounterPhase;
  members?: DnD5eEntity[];
  version: number;
  actions?: DnD5eEncounterActions;
  actionSource: CombatEventSource;
  guardedDamageTargetId?: number;
  heading: RefObject<HTMLElement | null>;
  lastSendUnconfirmed?: () => boolean;
};

const empty: Selection = { ids: [] };

/** The board and the picker each own their IDs and range anchor. Keep missing draft IDs
 * until explicit review so a roster change cannot turn Apply into a partial action. */
export function useCombatTargets({ scope, phase, members, version, actions, actionSource, guardedDamageTargetId, heading, lastSendUnconfirmed }: Options) {
  const [board, setBoard] = useState(empty);
  const [draft, setDraft] = useState<Draft>();
  const [previous, setPrevious] = useState({ scope, phase });
  const trigger = useRef<HTMLElement | null>(null);
  const eligible = new Map(members?.map(member => [member.instanceId, member]));
  const selected = board.ids.filter(id => eligible.has(id));
  // A new template set can temporarily hide the phase and roster of the same board.
  if (previous.scope !== scope || (phase !== undefined && previous.phase !== phase)) {
    setPrevious({ scope, phase });
    setBoard(empty);
    setDraft(undefined);
  } else if (members && selected.length !== board.ids.length) {
    setBoard({ ids: selected });
  }

  useLayoutEffect(() => {
    if (draft || !trigger.current) return;
    const element = trigger.current;
    trigger.current = null;
    if (element.isConnected) element.focus();
    if (!element.isConnected || document.activeElement === document.body) heading.current?.focus();
  }, [draft, heading]);

  const current = draft ?? board;
  const ids = current.ids;
  const missing = ids.filter(id => !eligible.has(id));
  const replace = (next: number[], anchor = next.at(-1)) => {
    if (draft?.pending) return;
    const selection = { ids: [...new Set(next)], anchor };
    if (draft) setDraft({ ...draft, ...selection });
    else setBoard(selection);
  };
  const toggle = (id: number, range = false) => {
    if (!eligible.has(id)) return;
    const order = [...eligible.keys()];
    const start = order.findIndex(key => key === current.anchor);
    const end = order.indexOf(id);
    if (range && start >= 0) {
      replace([...ids, ...order.slice(Math.min(start, end), Math.max(start, end) + 1)], current.anchor);
    } else {
      replace(ids.includes(id) ? ids.filter(key => key !== id) : [...ids, id], id);
    }
  };

  function begin(action: Action, rowId?: number, input = "", openingVersion = version, onAccepted?: () => void) {
    if (draft || (rowId !== undefined && !eligible.has(rowId))) return;
    const initial = rowId !== undefined && !selected.includes(rowId) ? [rowId] : selected;
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDraft({ action, input, onAccepted, roller: initial[0], version: openingVersion, ids: initial, anchor: rowId ?? initial.at(-1) });
  }

  // A late acknowledgement must never close a newer draft on another board.
  async function submit(send: (ids: number[], openingVersion: number) => Promise<boolean>) {
    if (!draft || draft.pending || draft.failed || missing.length || !ids.length || ids.length > 500) return;
    const pending = { ...draft, pending: true };
    setDraft(pending);
    // A sender that throws leaves the draft to review, like one that answers false.
    let applied = false;
    try {
      applied = await send(ids, draft.version);
    } catch { /* stays false */ }
    if (applied) draft.onAccepted?.();
    const unconfirmed = !applied && lastSendUnconfirmed?.();
    setDraft(value => value !== pending ? value : applied ? undefined : { ...draft, failed: true, unconfirmed });
  }

  function editTempHp(id: number, tempHp: number, openingVersion: number, input: string) {
    if (!actions || draft || !eligible.has(id)) return;
    if (selected.length) {
      begin("setTempHp", id, input, openingVersion);
      return;
    }
    // Preserve the inline single-edit shortcut, but reopen a rejected edit for review.
    const pending: Draft = { action: "setTempHp", input, version: openingVersion, ids: [id], pending: true };
    setDraft(pending);
    void actions.hp.applyBatch([id], { type: "setTempHp", actionSource, tempHp, expectedVersion: openingVersion })
      .then(applied => {
        const unconfirmed = !applied && lastSendUnconfirmed?.();
        setDraft(value => value !== pending ? value : applied ? undefined :
          { ...pending, pending: false, failed: true, unconfirmed });
      });
  }

  return {
    scope: `${scope}/${phase}`, phase, members: members ?? [], selected, ids, draft, missing,
    version, actions, actionSource, guardedDamageTargetId,
    toggle, replace, begin, submit, editTempHp,
    edit: (patch: Pick<Draft, "roller"> | Pick<Draft, "input">) => {
      if (draft && !draft.pending) setDraft({ ...draft, ...patch });
    },
    cancel: () => {
      if (!draft) setBoard(empty);
      else if (!draft.pending) setDraft(undefined);
    },
    review: () => {
      if (draft && !draft.pending) setDraft({ ...draft, failed: false, version, ids: ids.filter(id => eligible.has(id)) });
    },
  };
}

export type CombatTargets = ReturnType<typeof useCombatTargets>;
