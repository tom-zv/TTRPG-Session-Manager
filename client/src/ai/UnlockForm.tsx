import { useState, type FormEvent } from "react";
import type { AiLockDTO } from "shared/DTO/ai/types.js";
import { Button } from "src/components/Button/Button.js";
import { FormErrorAlert, FormField } from "src/components/FormControls/index.js";
import type { useAiLock } from "./useAiLock.js";
import styles from "./AiDialog.module.css";

export const formatTime = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

/** Asks for the AI password, and on a browser that is not known for a code too. */
export const UnlockForm = ({ lock, unlock, note }: {
  lock: AiLockDTO; unlock: ReturnType<typeof useAiLock>["unlock"];
  /** Stands above the fields. */
  note?: string;
}) => {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    // A code works once, so a new try needs a new one.
    unlock.mutate(lock.knownDevice ? { password } : { password, code }, { onError: () => setCode("") });
  };

  return (
    <form className={styles.lock} onSubmit={onSubmit}>
      {note && <p className={styles.hint}>{note}</p>}
      <FormField label="AI password">
        {/* Not "current-password": a password manager would offer, or replace, the sign-in password. */}
        <input type="password" autoComplete="off" value={password} onChange={event => setPassword(event.target.value)} required />
      </FormField>
      {!lock.knownDevice && (
        <>
          <FormField label="Code from your authenticator app">
            <input type="text" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={event => setCode(event.target.value)} required />
          </FormField>
          <p className={styles.hint}>This browser is new. After this it is trusted for 30 days and asks for the password only.</p>
        </>
      )}
      <FormErrorAlert error={unlock.error?.message
        ?? (lock.closedUntil ? `Too many wrong tries. Try again after ${formatTime(lock.closedUntil)}.` : undefined)} />
      <div className="dialog-buttons">
        <Button type="submit" variant="primary" loading={unlock.isPending}>Unlock</Button>
      </div>
    </form>
  );
};
