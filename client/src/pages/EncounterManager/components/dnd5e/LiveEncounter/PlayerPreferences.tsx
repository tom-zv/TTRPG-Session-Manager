import { useLocation } from "react-router-dom";
import { useId, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { resolveCombatFeedback, type CombatFeedback } from "shared/domain/users/preferences.js";
import { PreferencesRefusedError, preferenceSession, preferencesQuery, saveUserPreferences } from "src/api/userPreferencesApi.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { Popover } from "src/components/Popover/Popover.js";
import { FiX } from "react-icons/fi";
import { useCombatFeedback } from "./useCombatFeedback.js";
import type { LiveEncounterController } from "./useLiveEncounterController.js";
import styles from "./PlayerPreferences.module.css";

const OPTIONS = {
  sound: { label: "Sound", icon: "M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8M19 5q7 7 0 14" },
  vibration: { label: "Vibration", icon: "M8 4h8v16H8zM5 7v10M2 10v4M19 7v10M22 10v4" },
  keepAwake: {
    label: "Keep screen awake",
    icon: "M12 2v2m0 16v2M4 12H2m20 0h-2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0",
  },
} satisfies Record<keyof CombatFeedback, { label: string; icon: string }>;

const focusOnOpen = (button: HTMLButtonElement | null) => button?.focus();

export function PlayerPreferences({ controller, phone = false }: { controller: LiveEncounterController; phone?: boolean }) {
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
    session={session} phone={phone} version={encounter.version} turnVersion={feedbackTurnVersion} ownTurn={ownTurn} />;
}

function FeedbackControls({ session, phone, version, turnVersion, ownTurn }: {
  session: ReturnType<typeof preferenceSession>;
  phone: boolean;
  version: number;
  turnVersion?: number;
  ownTurn: boolean;
}) {
  const client = useQueryClient();
  const query = useQuery(preferencesQuery(session));
  const feedback = resolveCombatFeedback(query.data);
  const { unlock, closeAudio, test, retryWake, wakeDenied, wakeHeld } = useCombatFeedback(feedback, version, turnVersion, ownTurn);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<{ key: keyof CombatFeedback; unanswered: boolean }>();
  const [tested, setTested] = useState("");
  const [retried, setRetried] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const wakeSwitch = useRef<HTMLButtonElement>(null);
  const id = useId();
  const reasonId = useId();

  const supported = { sound: !!window.AudioContext, vibration: !!navigator.vibrate, keepAwake: !!navigator.wakeLock };
  const tones = (["sound", "vibration"] as const).filter(key => feedback[key] && supported[key]);

  async function toggle(key: keyof CombatFeedback) {
    if (saving) return;
    if (key === "sound" && !feedback.sound) unlock();
    setSaving(true);
    setFailed(undefined);
    setTested("");
    setRetried(false);
    try {
      await saveUserPreferences(client, session, { feedback: { [key]: !feedback[key] } });
    } catch (error) {
      if (key === "sound" && !feedback.sound) closeAudio();
      const unanswered = !(error instanceof PreferencesRefusedError);
      setFailed({ key, unanswered });
      // The save may have reached the server. Read what it holds, and leave saving it again to the player.
      if (unanswered && localStorage.getItem("sessionToken") === session.token) {
        void client.invalidateQueries({ queryKey: session.queryKey });
      }
    } finally {
      setSaving(false);
    }
  }

  async function testAlert() {
    setTested("");
    setTested(await test() ? `Test only · ${tones.join(" + ")}` : "Sound could not start");
  }

  function option(key: keyof CombatFeedback, note?: string) {
    const { label, icon } = OPTIONS[key];
    return <>
      <button type="button" role="switch" className={styles.option} aria-checked={feedback[key]} ref={key === "keepAwake" ? wakeSwitch : undefined}
        // A save under way keeps focus where it is, so it marks the switches instead of disabling them.
        disabled={!query.data || !supported[key]} aria-disabled={saving || undefined} onClick={() => void toggle(key)}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={icon} /></svg>
        <span className={styles.copy}>{label}{!supported[key]
          ? <small className={styles.missing}>Unavailable here · Saved {feedback[key] ? "on" : "off"}</small>
          : note && <small className={styles.subtle}>{note}</small>}</span>
        <span className={styles.track} aria-hidden="true" />
      </button>
      {failed?.key === key && <p className={styles.issue} role="alert">{failed.unanswered
        ? `No answer when saving ${label}. Check the switch before trying again.`
        : `Could not save ${label}. Try again.`}</p>}
    </>;
  }

  const body = <>
    <p className={styles.intro}>Saved to your account across encounters.</p>
    <section className={styles.group}>
      <div className={styles.line}>
        <h3>When my turn starts</h3>
        <button type="button" className={styles.action} disabled={!query.data || !tones.length}
          aria-describedby={tones.length ? undefined : reasonId} onClick={() => void testAlert()}>Test alert</button>
      </div>
      {option("sound")}
      {option("vibration")}
      <p className={styles.hint}>
        <span role="status">{tested}</span>
        {!tested && <>
          {!!query.data && !tones.length && <span id={reasonId}>Turn on Sound or Vibration to test</span>}
          <span>One alert per turn while the encounter is on screen. Shared turns count once.</span>
        </>}
      </p>
    </section>
    <section className={styles.group}>
      {option("keepAwake", "While the live encounter is visible")}
      {wakeDenied && <div className={styles.issue}>
        <span role="status">This device declined to stay awake.</span>
        <button type="button" className={styles.action} onClick={() => {
          wakeSwitch.current?.focus();
          setRetried(true);
          retryWake();
        }}>Try again</button>
      </div>}
    </section>
    <div role="status" className={styles.note}>{retried && wakeHeld ? "Keeping the screen awake." : ""}</div>
    {query.isError && <div className={styles.issue}>
      <span role="alert">Could not load alerts.</span>
      <button type="button" className={styles.action} onClick={() => void query.refetch()}>Retry</button>
    </div>}
  </>;

  function close() {
    setOpen(false);
    setTested("");
    setRetried(false);
  }

  // A sheet at the foot of a phone, and beside its button where there is room.
  return <>
    <button type="button" ref={anchor} className="btn btn-secondary" data-alerts="" aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open && !phone ? id : undefined} onClick={() => open ? close() : setOpen(true)}>Alerts</button>
    {open && (phone
      ? <Dialog isOpen title="Alerts" className={styles.sheet} returnFocusRef={anchor} keepScrollOnReturn onClose={close}>{body}</Dialog>
      : <Popover id={id} label="Alerts" anchorRef={anchor} onClose={close} className={styles.popover}>
        <div className={styles.heading}>
          <h2>Alerts</h2>
          <button type="button" aria-label="Close" ref={focusOnOpen} onClick={() => { close(); anchor.current?.focus(); }}><FiX aria-hidden="true" /></button>
        </div>
        {body}
      </Popover>)}
  </>;
}
