import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { boardSeen, playVersion } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { moveConsequences, type MoveConsequences } from "shared/domain/encounters/dnd5e/combat/graveMove.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { fullHpOf, type DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import { boardFacts } from "../Shared/Menus/sharedTurns.js";
import { combatantName } from "../Shared/turnText.js";
import type { LiveEncounterController } from "./useLiveEncounterController.js";

/** `ready` waits for the GM. The last three sent something that is not known to have been saved. */
export type GraveStatus = "ready" | "sending" | "unsent" | "refused" | "unconfirmed";

/** Work on one combatant, bound to the board it was judged on. */
interface Judged {
  id: number;
  judged: DnD5eEncounter;
  status: GraveStatus;
  /** How many server states had been read when it failed. */
  since: number;
}
interface Move extends Judged {
  /** What the open review lists. A move without a review has none. */
  review?: { changes: MoveConsequences | null; why?: string };
}
interface Draft extends Judged {
  /** The HP as typed. */
  value: string;
}

const memberOf = (encounter: DnD5eEncounter, id: number) => encounter.entities.find(row => row.instanceId === id);
const boardOf = (encounter: DnD5eEncounter) => rosterState({ ...encounter, entityStates: encounter.entities });
const judge = (encounter: DnD5eEncounter, member: DnD5eEntity) =>
  moveConsequences(boardOf(encounter), member, boardFacts(encounter.entities));
const failed = (work: Judged | undefined) => !!work && ["unsent", "refused", "unconfirmed"].includes(work.status);

/** Newest burial first. A member that an older version buried has no facts and comes last. */
export const byBurial = (members: readonly DnD5eEntity[]) =>
  members.toSorted((a, b) => (b.burial?.version ?? -1) - (a.burial?.version ?? -1));

/** The HP a Restore may send, or null. */
export function restoredHp(value: string, fullHp: number) {
  const hp = /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  return hp <= fullHp ? hp : null;
}

/**
 * Moving to the Grave and restoring from it, for the GM. It outlives the row, tile and tool that started the work, so
 * a new mount, another tool or a look at Activity loses nothing. Each is sent for the board it was judged on alone,
 * and nothing here is ever sent twice without another press.
 */
export function useGraveDesk(controller: LiveEncounterController) {
  const { encounter, actions, boardScope, phase, hold, syncs, readFailed, lastSendUnconfirmed, lastSendUnsent, refreshBoard, headingRef } = controller;
  const ready = controller.canMutate && controller.isRunning && !controller.isBootstrapping && !controller.checkingRun && !hold;
  const [move, setMove] = useState<Move>();
  const [draft, setDraft] = useState<Draft>();
  /** What came of a move, said over the board, or of a restore, said in the Grave. */
  const [notice, setNotice] = useState<string>();
  const [result, setResult] = useState<{ text: string; done?: true }>();
  const [search, setSearch] = useState<{ version: number; count: number }>();
  /** A Restore without an answer whose form was closed. Until the board is read again, opening it shows it as it was. */
  const unknown = useRef<Draft>(undefined);
  /** The control in the Grave that takes focus once it is drawn. */
  const focusOn = useRef<string>(undefined);

  const [scope, setScope] = useState(boardScope);
  if (scope !== boardScope || (phase !== undefined && phase !== "running" && (move || draft || notice || result))) {
    setScope(boardScope);
    setMove(undefined);
    setDraft(undefined);
    setNotice(undefined);
    setResult(undefined);
  }

  const latest = useRef({ encounter, syncs });
  useLayoutEffect(() => { latest.current = { encounter, syncs }; });
  const outdated = (work: Judged) => !!encounter && playVersion(encounter) !== playVersion(work.judged);
  /** The board on screen is one read after the failure, so it can be judged. */
  const reread = (work: Judged) => ready && (work.status === "unconfirmed" ? syncs > work.since
    : work.status === "refused" && (outdated(work) || syncs > work.since));

  // An answer is on the board. A review that is open waits for the GM. A single press is judged once on the new board.
  if (move && encounter && ready && move.status !== "sending") {
    const name = combatantName(move.judged, move.id);
    const member = memberOf(encounter, move.id);
    const known = !failed(move) || move.status === "unsent" || reread(move);
    if (known && (!member || member.inGrave || member.inReserve)) {
      setMove(undefined);
      setNotice(!member ? `${name} is no longer in this encounter.` : member.inGrave ? `${name} is in the Grave.` : `${name} is in reserve. Nothing was moved.`);
    } else if (member && !move.review && reread(move)) {
      const changes = judge(encounter, member);
      const why = move.status === "unconfirmed" ? `The board was read again. ${name} is not in the Grave.`
        : outdated(move) ? "The board changed before the move." : "The move was refused.";
      setMove(changes ? { ...move, judged: encounter, status: "ready", review: { changes, why } } : undefined);
      setNotice(changes ? undefined : `${why} ${name} was not moved. Press Move to Grave again to move them.`);
    }
  }
  if (draft && encounter && ready && draft.status !== "sending" && !(draft.status === "unconfirmed" && !reread(draft))) {
    const member = memberOf(encounter, draft.id);
    if (!member?.inGrave) {
      const name = combatantName(draft.judged, draft.id);
      setDraft(undefined);
      setResult({ text: !member ? `${name} is no longer in this encounter.` : `${name} is in initiative again, at ${member.currentHp} HP.` });
    }
  }

  /** Sends once, for the board it was judged on or a newer one that nothing in play has changed. */
  async function send(work: Judged, run: (version: number) => Promise<boolean>): Promise<GraveStatus | "done"> {
    const shown = boardSeen(latest.current.encounter), judged = boardSeen(work.judged);
    let accepted = false;
    try {
      accepted = await run(judged.play === shown.play ? shown.version : judged.version);
    } catch { /* stays false */ }
    if (accepted) return "done";
    if (lastSendUnsent()) return "unsent";
    return lastSendUnconfirmed() ? "unconfirmed" : "refused";
  }
  const readAgain = () => { void Promise.resolve(refreshBoard()).catch(() => {}); };
  /** Reads the board again unless a newer one is already here. */
  function follow(work: Judged, status: GraveStatus) {
    const board = latest.current.encounter;
    if (status === "unconfirmed" || status === "refused" && (!board || playVersion(board) === playVersion(work.judged))) readAgain();
    return { status, since: latest.current.syncs };
  }

  async function sendMove(work: Move) {
    if (!ready || !actions) return;
    const pending: Move = { ...work, status: "sending" };
    setMove(pending);
    setNotice(undefined);
    const status = await send(work, version => actions.combat.moveToGrave(work.id, version));
    if (status !== "done") {
      const after = follow(work, status);
      if (status === "unsent" && !work.review) {
        setMove(current => current === pending ? undefined : current);
        setNotice(`Not sent. The connection was down. ${combatantName(work.judged, work.id)} was not moved.`);
      } else setMove(current => current === pending ? { ...work, ...after } : current);
      return;
    }
    setMove(current => current === pending ? undefined : current);
    // The row that was pressed is gone. This follows the dialog's own return of focus.
    window.setTimeout(() => {
      if (!document.activeElement || document.activeElement === document.body) headingRef.current?.focus({ preventScroll: true });
    }, 0);
  }
  const pressMove = useStableCallback((id: number) => {
    // One move at a time, and none while the last one's outcome is unknown.
    if (!ready || !encounter || !actions || move) return;
    const member = memberOf(encounter, id);
    if (!member || member.inGrave || member.inReserve) return;
    const changes = judge(encounter, member);
    const work: Move = { id, judged: encounter, status: "ready", since: syncs, ...(changes && { review: { changes } }) };
    setNotice(undefined);
    if (changes) setMove(work);
    else void sendMove(work);
  });

  const buried = byBurial(controller.graveEntities);
  const restoreButton = (id: number) => `[data-restore="${id}"]`;
  async function sendDraft() {
    const member = draft && memberOf(draft.judged, draft.id);
    if (!draft || !member || !ready || !actions || !["ready", "unsent"].includes(draft.status) || outdated(draft)) return;
    const hp = restoredHp(draft.value, fullHpOf(member));
    if (hp === null) return;
    const pending: Draft = { ...draft, status: "sending" };
    setDraft(pending);
    setResult(undefined);
    // The button that was pressed is disabled meanwhile, which would leave the keyboard on the page.
    if (document.activeElement?.closest("form")?.querySelector("[data-restore-hp]")) focusOn.current = "[data-restore-hp]";
    const index = buried.findIndex(row => row.instanceId === draft.id);
    const rest = buried.filter(row => row.instanceId !== draft.id);
    const status = await send(draft, version => actions.combat.restoreFromGrave(draft.id, hp, version));
    if (status === "done") {
      setDraft(current => current === pending ? undefined : current);
      setResult({ done: true, text: `${combatantName(draft.judged, draft.id)} returned to initiative at ${hp} HP.` });
      focusOn.current = rest.length ? restoreButton(rest[Math.min(index, rest.length - 1)].instanceId) : "[data-close-grave]";
    } else {
      const after = follow(draft, status);
      setDraft(current => current === pending ? { ...draft, ...after } : current);
    }
  }
  /** What the form being left knows about its last send. */
  const keepUnknown = () => { if (draft?.status === "unconfirmed" && !reread(draft)) unknown.current = draft; };

  // A move that waits for the board or for the read after it says so meanwhile.
  const waiting = move && !move.review && (move.status === "unconfirmed" || move.status === "refused") ? {
    text: move.status === "unconfirmed" ? `No answer. ${combatantName(move.judged, move.id)} may be in the Grave already.` : `${combatantName(move.judged, move.id)} was not moved.`,
    failed: readFailed,
  } : undefined;
  useEffect(() => {
    if (!result?.done) return;
    const timer = window.setTimeout(() => setResult(current => current === result ? undefined : current), 8000);
    return () => window.clearTimeout(timer);
  }, [result]);

  const view = <T extends Judged>(work: T) => ({
    ...work, outdated: outdated(work), readFailed: readFailed && !reread(work), ready,
    /** Another look at the board can clear what blocks it. */
    canRejudge: ready && (reread(work) || (work.status === "ready" || work.status === "unsent") && outdated(work)),
    /** Nothing may be sent until the GM has looked at the current board. */
    blocked: !ready || work.status === "sending" || work.status === "refused" || work.status === "unconfirmed" || outdated(work),
  });
  return {
    pressMove, buried, focusOn, readAgain, notice, result, waiting, search,
    dismissNotice: () => setNotice(undefined),
    /** A send of this desk is out, or its failure is said here and not in the page's line. */
    sending: move?.status === "sending" || draft?.status === "sending",
    failed: failed(move) || failed(draft) || !!notice || !!move?.review?.why,
    review: move?.review && {
      ...view(move), ...move.review,
      confirm: () => { if (!view(move).blocked) void sendMove(move); },
      rejudge: () => {
        const member = encounter && memberOf(encounter, move.id);
        if (encounter && member && view(move).canRejudge) setMove({ ...move, judged: encounter, status: "ready", review: { changes: judge(encounter, member) } });
      },
      /** A sent move cannot be taken back. Its answer is still followed. */
      cancel: () => { if (move.status !== "sending") setMove(move.status === "unconfirmed" && !reread(move) ? { ...move, review: undefined } : undefined); },
    },
    draft: draft && {
      ...view(draft),
      type: (value: string) => setDraft(current => current === draft && draft.status !== "sending" ? { ...draft, value } : current),
      submit: () => void sendDraft(),
      rejudge: () => { if (encounter && view(draft).canRejudge) setDraft({ ...draft, judged: encounter, status: "ready" }); },
      close: () => {
        if (draft.status === "sending") return;
        keepUnknown();
        focusOn.current = restoreButton(draft.id);
        setDraft(undefined);
      },
    },
    openRestore: (id: number) => {
      if (!encounter || draft?.status === "sending") return;
      setResult(undefined);
      keepUnknown();
      const waiting = unknown.current;
      setDraft(waiting?.id === id && waiting.judged.id === encounter.id && syncs <= waiting.since ? waiting
        : { id, judged: encounter, status: "ready", since: syncs, value: "1" });
      focusOn.current = "[data-restore-hp]";
    },
    /** Takes the GM to the action that buried this member, as Activity recorded it. */
    showAction: (version: number) => setSearch(current => ({ version, count: (current?.count ?? 0) + 1 })),
  };
}

export type GraveDesk = ReturnType<typeof useGraveDesk>;
