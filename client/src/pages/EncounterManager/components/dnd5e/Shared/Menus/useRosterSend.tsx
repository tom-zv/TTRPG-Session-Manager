import { useContext, useState } from "react";
import styles from "./Menus.module.css";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import { useBoardHeld } from "../BoardHold.js";
import { EffectBoard } from "../Effects/useEffectPicker.js";

/**
 * Sends roster commands at the board version the menu was opened on, so an edit made on an old board is
 * refused instead of overwriting newer work. A refusal keeps the form as typed: the GM may then choose to
 * try again on the latest board, which is a separate step. Without an answer nobody knows whether it was saved.
 */
export function useRosterSend(actions: DnD5eEncounterActions, openedVersion: number | undefined, latestVersion: number | undefined, done: () => void) {
  const [version, setVersion] = useState(openedVersion);
  const [error, setError] = useState<string>();
  /** A Save got no answer, so a later refusal may be of work that the first one already did. */
  const [unanswered, setUnanswered] = useState(false);
  const held = useBoardHeld();
  const board = useContext(EffectBoard);
  const [busy, setBusy] = useState(false);

  async function send(commands: RosterRequest[]) {
    if (version === undefined || busy || held) return;
    if (!commands.length) {
      done();
      return;
    }
    setBusy(true);
    setError(undefined);
    const ok = commands.length === 1
      ? await actions.roster.apply(version, commands[0])
      : await actions.applyRosterBatch(version, commands);
    setBusy(false);
    if (ok) done();
    else if (board?.lastSendUnconfirmed()) {
      setUnanswered(true);
      setError(NO_ANSWER_NOTICE);
    } else if (unanswered) setError("The board changed since this was opened. Your first Save may have applied. Check the board. Your entries are kept.");
    else setError(latestVersion !== undefined && latestVersion !== version
      ? "The board changed since this was opened, so nothing was saved. Your entries are kept."
      : "Nothing was saved. Your entries are kept.");
  }

  const behind = latestVersion !== undefined && version !== undefined && latestVersion !== version;
  return { send, busy: busy || held, error, behind, useLatest: () => { setVersion(latestVersion); setError(undefined); setUnanswered(false); }, ready: version !== undefined };
}

/** The refusal notice, with the separate step of trying again on the latest board. */
export function SendFailure({ send, onLatest }: { send: ReturnType<typeof useRosterSend>; onLatest?: () => void }) {
  if (!send.error) return null;
  return <p role="alert" className={styles.error}>
    {send.error}{" "}
    {send.behind && <button type="button" className={styles.link} onClick={() => { onLatest?.(); send.useLatest(); }}>Use the latest board</button>}
  </p>;
}
