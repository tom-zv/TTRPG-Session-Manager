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
  const [wakeDenied, setWakeDenied] = useState(false);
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
    let held: WakeLockSentinel | undefined;
    async function acquire() {
      try {
        const lock = await navigator.wakeLock.request("screen");
        if (disposed) return void release(lock);
        held = lock;
        setWakeDenied(false);
      } catch {
        if (!disposed) setWakeDenied(true);
      }
    }
    void acquire();
    return () => {
      disposed = true;
      if (held) void release(held);
    };
  }, [keepAwake, visible]);

  // Unlock in a user gesture. Never queue a tone on a suspended context.
  function unlock() {
    if (!window.AudioContext || document.hidden) return;
    try {
      const context = audio.current ??= new AudioContext();
      if (context.state === "suspended") void context.resume().catch(() => {});
    } catch {
      // Audio is optional.
    }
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
    if (version !== turnVersion || !ownTurn || !visible || document.hidden) return;
    if (sound && audio.current) {
      try {
        chime(audio.current);
      } catch {
        // A failed chime must not suppress the independent vibration.
      }
    }
    if (vibration) vibrate(100);
  }, [turnVersion, version, ownTurn, visible, sound, vibration]);

  useEffect(() => {
    if (visible && vibration && ownTurn) return () => vibrate(0);
  }, [visible, vibration, ownTurn]);

  return { unlock, closeAudio, wakeDenied: keepAwake && wakeDenied };
}
