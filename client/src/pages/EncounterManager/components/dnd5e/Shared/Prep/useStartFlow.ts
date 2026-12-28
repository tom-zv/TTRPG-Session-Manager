import { useCallback, useEffect, useRef, useState } from "react";
import type { OpeningHpReview } from "shared/domain/encounters/dnd5e/openingHp.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { readOpeningHp, StartReadError } from "src/pages/EncounterManager/api/dnd5e/encounters/startApi.js";
import { choose, noChoices, openingRequest, reconcile, setAllFull, type Choice, type Choices } from "./openingChoices.js";

export type StartState =
  | { kind: "idle" }
  /** Some opening turns have no score. Starting anyway needs one confirmation for these scores. */
  | { kind: "asking" }
  | { kind: "sending" }
  | { kind: "refused"; notes: string[] }
  /** No answer came. Another send waits until the board has been read again. */
  | { kind: "reconciling" }
  | { kind: "notApplied" }
  | { kind: "started" }
  | { kind: "ended" };

interface Options {
  campaignId: number;
  encounterId: number;
  actions: DnD5eEncounterActions;
  unanswered: () => boolean;
  /** Changes with every opening score, so a confirmation never outlives the scores it covered. */
  scores: string;
  hasBlanks: boolean;
  /** PC names by instance ID, for notes on what changed. */
  names: ReadonlyMap<number, string>;
  /** Changes when a PC arrives, leaves or moves, which changes who Starting HP covers. */
  partyKey: string;
  /** True when this page sends Start, false once that Start was refused or got no answer. */
  onStart?: (sent: boolean) => void;
}

/** Reading, choosing and sending the opening HP, and Start itself. Nothing here is sent before Start. */
export function useStartFlow({ campaignId, encounterId, actions, unanswered, scores, hasBlanks, names, partyKey, onStart }: Options) {
  const [state, setState] = useState<StartState>({ kind: "idle" });
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<OpeningHpReview>();
  const [reading, setReading] = useState<"idle" | "reading" | "failed">("idle");
  const [choices, setChoices] = useState<Choices>(noChoices);
  const [notes, setNotes] = useState<string[]>([]);
  const confirmed = useRef<string | undefined>(undefined);
  // Every read has a number. The newest one decides what the panel says, the newest to arrive decides
  // what it shows, and a send reads for itself: it never depends on what the panel is doing.
  const readCount = useRef(0);
  const shown = useRef(0);
  const latestCheck = useRef(0);
  const board = useRef(0);
  const choicesRef = useRef(choices);
  useEffect(() => { choicesRef.current = choices; });

  // A different board or campaign is a different review.
  useEffect(() => () => { board.current++; }, [campaignId, encounterId]);
  // A correction to any score invalidates the confirmation that covered the old ones.
  const [lastScores, setLastScores] = useState(scores);
  if (scores !== lastScores) {
    setLastScores(scores);
    if (state.kind === "asking") setState({ kind: "idle" });
  }
  const working = state.kind === "sending" || state.kind === "reconciling" || state.kind === "started";

  /** Start reads for itself. Panel reads and lost-reply checks yield to a newer check or displayed review. */
  const readNumbered = useCallback(async (purpose: "panel" | "start" | "check" = "panel"): Promise<{ next: OpeningHpReview; mine: number } | undefined> => {
    const mine = ++readCount.current;
    const at = board.current;
    if (purpose === "check") latestCheck.current = mine;
    const superseded = () => at !== board.current || (purpose !== "start" && (mine < latestCheck.current || mine < shown.current));
    setReading("reading");
    try {
      const next = await readOpeningHp(campaignId, encounterId);
      if (superseded()) return undefined;
      if (mine > shown.current) {
        shown.current = mine;
        setReview(next);
      }
      if (mine === readCount.current) setReading("idle");
      return { next, mine };
    } catch (error) {
      if (superseded()) return undefined;
      if (error instanceof StartReadError && error.status === 409) {
        // Even the panel can discover that setup ended. Retire all outstanding reads for this setup.
        board.current++;
        setReading("idle");
        setState({ kind: "ended" });
        return undefined;
      }
      if (mine === readCount.current) setReading("failed");
      throw error;
    }
  }, [campaignId, encounterId]);
  const readPanel = () => void readNumbered().catch(() => undefined);

  const describe = useCallback((changed: number[], setChanged: boolean) => [
    ...changed.map(id => `${names.get(id) ?? `PC ${id}`}'s sheet or fight changed. Choose again.`),
    ...(setChanged ? ["The party changed. Review Set all to full HP again."] : []),
  ], [names]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) readPanel();
  };
  const setAll = () => {
    if (!review || working) return;
    setNotes([]);
    setChoices(setAllFull(review));
  };
  const pick = (instanceId: number, hp: Choice | undefined) => {
    if (!review || working) return;
    setNotes([]);
    setChoices(choose(choices, review, instanceId, hp));
  };

  /** Back to carried HP for everyone: only the local choices, nothing is sent. */
  const clear = () => {
    if (working) return;
    setNotes([]);
    setChoices(noChoices);
  };

  // The party moved while the review is open: look again and keep the choices that still hold.
  const lastParty = useRef(partyKey);
  useEffect(() => {
    if (lastParty.current === partyKey) return;
    lastParty.current = partyKey;
    if (!open || working) return;
    void readNumbered().then(result => {
      // A reply that the panel itself rejected as out of date must not reconcile choices made on a newer one.
      if (!result || result.mine !== shown.current) return;
      const now = reconcile(choicesRef.current, result.next);
      setChoices(now.choices);
      setNotes(describe(now.changed, now.setChanged));
    }, () => undefined);
  }, [partyKey, open, working, readNumbered, describe]);

  const send = async () => {
    setState({ kind: "sending" });
    let request;
    if (choices.byPc.size) {
      let reviewed;
      // Choices go out only on the vitals now. Anything that moved since the GM chose needs another look.
      try {
        reviewed = (await readNumbered("start"))?.next;
      } catch {
        setState({ kind: "refused", notes: ["Could not read the starting HP. Your choices are kept."] });
        return;
      }
      if (!reviewed) return;
      const next = reconcile(choices, reviewed);
      if (next.changed.length || next.setChanged) {
        setChoices(next.choices);
        setState({ kind: "refused", notes: describe(next.changed, next.setChanged) });
        return;
      }
      request = openingRequest(choices, reviewed);
    }
    const at = board.current;
    onStart?.(true);
    const accepted = request ? await actions.global.startWithOpeningHp(request) : await actions.global.start();
    if (accepted) {
      setState({ kind: "started" });
      return;
    }
    onStart?.(false);
    if (at === board.current) await checkBoard(unanswered(), request?.expectedVersion);
  };

  /** The automatic check and Check the board both review choices without resending Start. */
  const checkBoard = async (silent: boolean, sentVersion?: number) => {
    setState(silent ? { kind: "reconciling" } : { kind: "sending" });
    try {
      const result = await readNumbered(silent ? "check" : "start");
      if (!result) return;
      const now = result.next;
      const next = reconcile(choices, now);
      const notes = describe(next.changed, next.setChanged);
      setChoices(next.choices);
      if (silent && !notes.length && (sentVersion === undefined || now.version === sentVersion)) {
        setState({ kind: "notApplied" });
      } else {
        setState({ kind: "refused", notes });
      }
    } catch {
      if (!silent) setState({ kind: "refused", notes: ["Start was refused. Your choices are kept."] });
    }
  };

  const begin = () => {
    if (state.kind === "sending" || state.kind === "reconciling" || state.kind === "started") return;
    if (hasBlanks && confirmed.current !== scores) {
      setState({ kind: "asking" });
      return;
    }
    void send();
  };
  const startWithBlanks = () => {
    confirmed.current = scores;
    void send();
  };
  const cancel = () => setState({ kind: "idle" });
  const recheck = () => checkBoard(true);

  return {
    state, begin, startWithBlanks, cancel, recheck,
    /** Sending or waiting for the board: nothing that Start reads may change meanwhile. */
    locked: working,
    hp: { open, toggle, review, reading, choices, notes, setAll, pick, clear, reread: readPanel },
  };
}
