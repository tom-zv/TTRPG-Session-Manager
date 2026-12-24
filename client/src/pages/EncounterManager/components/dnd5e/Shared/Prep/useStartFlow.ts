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

  /** Always the server's answer now, whatever other reads are in flight. Undefined only when the board changed meanwhile. */
  const readNumbered = useCallback(async (): Promise<{ next: OpeningHpReview; mine: number } | undefined> => {
    const mine = ++readCount.current;
    const at = board.current;
    setReading("reading");
    try {
      const next = await readOpeningHp(campaignId, encounterId);
      if (at !== board.current) return undefined;
      if (mine > shown.current) {
        shown.current = mine;
        setReview(next);
      }
      if (mine === readCount.current) setReading("idle");
      return { next, mine };
    } catch (error) {
      if (at === board.current && mine === readCount.current) setReading("failed");
      throw error;
    }
  }, [campaignId, encounterId]);
  const read = useCallback(async () => (await readNumbered())?.next, [readNumbered]);

  const describe = useCallback((changed: number[], setChanged: boolean) => [
    ...changed.map(id => `${names.get(id) ?? `PC ${id}`}'s sheet or fight changed. Choose again.`),
    ...(setChanged ? ["The party changed. Review Set all to full HP again."] : []),
  ], [names]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) void read().catch(() => undefined);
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
    let reviewed = review;
    if (choices.byPc.size) {
      // Choices go out only on the vitals now. Anything that moved since the GM chose needs another look.
      try {
        reviewed = await read();
      } catch (error) {
        setState({ kind: "refused", notes: [error instanceof StartReadError && error.status === 409
          ? "Setup has ended on the board. Refresh it." : "Could not read the starting HP. Your choices are kept."] });
        return;
      }
      if (!reviewed) {
        setState({ kind: "idle" });
        return;
      }
      const next = reconcile(choices, reviewed);
      if (next.changed.length || next.setChanged) {
        setChoices(next.choices);
        setState({ kind: "refused", notes: describe(next.changed, next.setChanged) });
        return;
      }
      request = openingRequest(choices, reviewed);
    }
    const sentVersion = reviewed?.version;
    onStart?.(true);
    const accepted = request ? await actions.global.startWithOpeningHp(request) : await actions.global.start();
    if (accepted) {
      setState({ kind: "started" });
      return;
    }
    onStart?.(false);
    const silent = unanswered();
    setState(silent ? { kind: "reconciling" } : { kind: "sending" });
    try {
      const now = await read();
      if (!now) {
        setState({ kind: "idle" });
        return;
      }
      const next = reconcile(choices, now);
      if (silent && sentVersion !== undefined && now.version === sentVersion && !next.changed.length && !next.setChanged) {
        setState({ kind: "notApplied" });
        return;
      }
      setChoices(next.choices);
      setState(silent && !request ? { kind: "notApplied" } : { kind: "refused", notes: describe(next.changed, next.setChanged) });
    } catch (error) {
      // A board that left setup answers 409. The live board decides what happened, not this reply.
      if (error instanceof StartReadError && error.status === 409) setState({ kind: "ended" });
      else setState(silent ? { kind: "reconciling" } : { kind: "refused", notes: ["Start was refused. Your choices are kept."] });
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
  /** After a lost reply, only a successful read of the board allows another send. */
  const recheck = async () => {
    setState({ kind: "reconciling" });
    try {
      const now = await read();
      setState(now ? { kind: "notApplied" } : { kind: "idle" });
    } catch (error) {
      setState(error instanceof StartReadError && error.status === 409 ? { kind: "ended" } : { kind: "reconciling" });
    }
  };

  return {
    state, begin, startWithBlanks, cancel, recheck,
    /** Sending or waiting for the board: nothing that Start reads may change meanwhile. */
    locked: working,
    hp: { open, toggle, review, reading, choices, notes, setAll, pick, clear, reread: () => void read().catch(() => undefined) },
  };
}
