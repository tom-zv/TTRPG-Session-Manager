import { useEffect, useRef, useState } from "react";
import type { CombatFeedback } from "shared/domain/users/preferences.js";

function vibrate(duration: number) {
  try {
    navigator.vibrate?.(duration);
  } catch {
    // A browser policy can deny vibration even on a supported device.
  }
}

async function release(lock: WakeLockSentinel) {
  try {
    await lock.release();
  } catch {
    // The browser may already have withdrawn the lock.
  }
}

function chime(context: AudioContext) {
  if (context.state !== "running") return;
  const tone = context.createOscillator();
  const level = context.createGain();
  const now = context.currentTime;
  tone.frequency.value = 660;
  level.gain.setValueAtTime(0.08, now);
  level.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
  tone.connect(level);
  level.connect(context.destination);
  tone.start();
  tone.stop(now + 0.2);
}

/** Mounted only while the player controls a visible combatant on the current board. */
export function useCombatFeedback({ sound, vibration, keepAwake }: CombatFeedback,
  version: number, turnVersion: number | undefined, ownTurn: boolean) {
  const [visible, setVisible] = useState(!document.hidden);
  const [wake, setWake] = useState<"held" | "denied">();
  const [wakeAttempt, setWakeAttempt] = useState(0);
  const audio = useRef<AudioContext | undefined>(undefined);
  const consumed = useRef(Math.max(version, turnVersion ?? 0));

  useEffect(() => {
    const update = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  useEffect(() => {
    if (!visible || !keepAwake || !navigator.wakeLock) return;
    let disposed = false;
    let dropped = false;
    let held: WakeLockSentinel | undefined;
    async function acquire() {
      try {
        const lock = await navigator.wakeLock.request("screen");
        if (disposed) return void release(lock);
        held = lock;
        setWake("held");
        lock.addEventListener("release", () => {
          // Hiding and leaving end the lock too. Only a drop on the page in view is asked for again, once.
          if (disposed || document.hidden) return;
          held = undefined;
          if (dropped) return setWake("denied");
          dropped = true;
          void acquire();
        });
      } catch {
        if (!disposed) setWake("denied");
      }
    }
    void acquire();
    return () => {
      disposed = true;
      if (held) void release(held);
    };
  }, [keepAwake, visible, wakeAttempt]);

  function retryWake() {
    setWake(undefined);
    setWakeAttempt(attempt => attempt + 1);
  }

  // Unlock in a user gesture. Never queue a tone on a suspended context.
  function unlock() {
    if (!window.AudioContext || document.hidden) return;
    try {
      const context = audio.current ??= new AudioContext();
      if (context.state === "suspended") return context.resume().catch(() => {});
    } catch {
      // Audio is optional.
    }
  }

  function ring() {
    if (!audio.current) return false;
    try {
      chime(audio.current);
      return audio.current.state === "running";
    } catch {
      // A failed chime must not suppress the independent vibration.
      return false;
    }
  }

  /** The enabled cues, asked for by a press. It counts as no turn. False when the sound could not start. */
  async function test() {
    if (vibration) vibrate(100);
    if (!sound || !window.AudioContext) return true;
    // Some browsers never settle a resume they will not allow.
    await Promise.race([unlock(), new Promise(resolve => setTimeout(resolve, 1000))]);
    return ring();
  }

  useEffect(() => {
    if (!visible || !sound) return;
    // Back and rejoin can remount after the gesture that activated this document.
    if (navigator.userActivation?.hasBeenActive) unlock();
    document.addEventListener("click", unlock);
    document.addEventListener("keydown", unlock);
    return () => {
      document.removeEventListener("click", unlock);
      document.removeEventListener("keydown", unlock);
    };
  }, [visible, sound]);

  function closeAudio() {
    const context = audio.current;
    audio.current = undefined;
    if (context) void context.close().catch(() => {});
  }

  useEffect(() => {
    if (visible) return closeAudio;
  }, [visible]);

  useEffect(() => {
    if (!sound) closeAudio();
  }, [sound]);

  // The operation can arrive a render before the updated board. Consume it
  // once, even when hidden, unowned or still waiting for preferences.
  useEffect(() => {
    if (turnVersion === undefined || turnVersion <= consumed.current || version < turnVersion) return;
    consumed.current = turnVersion;
    if (!ownTurn || !visible || document.hidden) return;
    if (sound) ring();
    if (vibration) vibrate(100);
  }, [turnVersion, version, ownTurn, visible, sound, vibration]);

  useEffect(() => {
    if (visible && vibration && ownTurn) return () => vibrate(0);
  }, [visible, vibration, ownTurn]);

  return { unlock, closeAudio, test, retryWake, wakeDenied: keepAwake && wake === "denied", wakeHeld: keepAwake && wake === "held" };
}
