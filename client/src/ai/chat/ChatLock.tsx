import { useEffect, useRef } from "react";
import { LuLock } from "react-icons/lu";
import type { AiLockDTO } from "shared/DTO/ai/types.js";
import { AI_LOCK_SETUP_COMMAND, AI_STEP_MESSAGES } from "shared/domain/ai/lock.js";
import { UnlockForm } from "../UnlockForm.js";
import type { useAiLock } from "../useAiLock.js";
import styles from "./ChatLock.module.css";

/** Stands in the panel's place while the lock is closed. */
export const ChatLock = ({ lock, unlock, hasDraft, takesFocus }: {
  lock: AiLockDTO; unlock: ReturnType<typeof useAiLock>["unlock"];
  /** Something typed waits behind the lock. */
  hasDraft: boolean;
  /** The GM just asked for the chat, or was in it when it locked. */
  takesFocus: boolean;
}) => {
  const root = useRef<HTMLDivElement>(null);
  const wantsFocus = useRef(takesFocus);
  useEffect(() => { if (wantsFocus.current) root.current?.querySelector("input")?.focus(); }, [wantsFocus]);

  if (lock.step === null || lock.step === "off") return null;
  return (
    <div ref={root} className={styles.lock}>
      <LuLock className={styles.icon} aria-hidden="true" />
      <h2>{lock.step === "elsewhere" ? "Not from here" : lock.step === "notSetUp" ? "No lock yet" : "AI is locked"}</h2>
      {lock.step === "elsewhere" && <p>{AI_STEP_MESSAGES.elsewhere}. Open the app at http://localhost on the PC, or at its Tailscale address.</p>}
      {lock.step === "notSetUp" && <p>AI has a lock of its own, and it is not set up yet. On the PC, in the app’s folder, run <code>{AI_LOCK_SETUP_COMMAND}</code></p>}
      {lock.step === "locked" && (
        <div className={styles.form}><UnlockForm lock={lock} unlock={unlock} note={hasDraft ? "What you typed is kept." : undefined} /></div>
      )}
    </div>
  );
};
