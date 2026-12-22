import { useLocation } from "react-router-dom";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { resolveCombatFeedback, type CombatFeedback } from "shared/domain/users/preferences.js";
import { preferenceSession, preferencesQuery, saveUserPreferences } from "src/api/userPreferencesApi.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { useCombatFeedback } from "./useCombatFeedback.js";
import type { LiveEncounterController } from "./useLiveEncounterController.js";

export function PlayerPreferences({ controller }: { controller: LiveEncounterController }) {
  const { currentUser, sessionToken } = useAuth();
  const picking = new URLSearchParams(useLocation().search).has("past");
  const { encounter, isPlayerBoard, isRunning, isWritable, isBootstrapping, controlsHeld, sheetRoute,
    sourceCombatants, activeMembers, feedbackTurnVersion } = controller;
  if (picking || !currentUser || currentUser.isGm || !sessionToken || !isPlayerBoard || !isRunning ||
    !sheetRoute.boardActive || !encounter || !sourceCombatants.length) return null;
  // Unmounting the controls below keeps alerts and their dialog off while the board is out of date.
  if (controlsHeld) return <button type="button" className="btn btn-secondary" data-alerts="" aria-haspopup="dialog" disabled>Alerts</button>;
  if (!isWritable || isBootstrapping) return null;

  const session = preferenceSession(currentUser, sessionToken);
  const ownTurn = activeMembers.some(member => sourceCombatants.some(actor => actor.instanceId === member.instanceId));
  return <FeedbackControls key={`${session.scope}/${controller.campaignId}/${controller.encounterId}`}
    session={session} version={encounter.version} turnVersion={feedbackTurnVersion} ownTurn={ownTurn} />;
}

function FeedbackControls({ session, version, turnVersion, ownTurn }: {
  session: ReturnType<typeof preferenceSession>;
  version: number;
  turnVersion?: number;
  ownTurn: boolean;
}) {
  const client = useQueryClient();
  const query = useQuery(preferencesQuery(session));
  const feedback = resolveCombatFeedback(query.data);
  const { unlock, closeAudio, wakeDenied } = useCombatFeedback(feedback, version, turnVersion, ownTurn);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function toggle(key: keyof CombatFeedback) {
    if (saving) return;
    if (key === "sound" && !feedback.sound) unlock();
    setSaving(true);
    setFailed(false);
    try {
      await saveUserPreferences(client, session, { feedback: { [key]: !feedback[key] } });
    } catch {
      if (key === "sound" && !feedback.sound) closeAudio();
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  function option(key: keyof CombatFeedback, label: string, supported: boolean) {
    return <p><label className="btn btn-secondary"><input type="checkbox" checked={feedback[key]} disabled={saving || !query.data}
      onChange={() => void toggle(key)} /> {label}</label>{!supported && " (unavailable here)"}</p>;
  }

  return <>
    <button type="button" className="btn btn-secondary" data-alerts="" aria-haspopup="dialog" onClick={() => setOpen(true)}>Alerts</button>
    {open && <Dialog isOpen title="Combat alerts" onClose={() => setOpen(false)}>
      {option("sound", "Play a sound on my turn", !!window.AudioContext)}
      {option("vibration", "Vibrate on my turn", !!navigator.vibrate)}
      {option("keepAwake", "Keep screen awake", !!navigator.wakeLock)}
      {wakeDenied && <p role="status">This device declined to keep the screen awake.</p>}
      {query.isError && <p role="alert">Could not load alerts. <button type="button" onClick={() => void query.refetch()}>Retry</button></p>}
      {failed && <p role="alert">Could not save this change. Try again.</p>}
    </Dialog>}
  </>;
}
