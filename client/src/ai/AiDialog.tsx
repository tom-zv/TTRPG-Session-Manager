import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import type { AiLockDTO } from "shared/DTO/ai/types.js";
import { AI_LOCK_SETUP_COMMAND, AI_STEP_MESSAGES } from "shared/domain/ai/lock.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { FormErrorAlert, FormField } from "src/components/FormControls/index.js";
import { ToggleSwitch } from "src/pages/EncounterManager/components/dnd5e/Shared/ToggleSwitch/ToggleSwitch.js";
import { useAiDevices, useAiLock } from "./useAiLock.js";
import { useAiSwitch } from "./useAiSwitch.js";
import styles from "./AiDialog.module.css";

export interface AiDialogProps {
  userId: number;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

const formatTime = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
const formatDay = (iso: string) => new Date(iso).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });

/** The GM's AI settings: the switch, and the lock with its trusted devices. */
export const AiDialog = ({ userId, returnFocusRef, onClose }: AiDialogProps) => {
  const aiSwitch = useAiSwitch();
  const { lock, unlock, lockNow } = useAiLock(userId);
  const sectionRef = useRef<HTMLDivElement>(null);
  const step = lock.data?.step;

  // Unlocking and locking replace the control that held focus.
  useEffect(() => {
    if (document.activeElement === document.body) sectionRef.current?.querySelector<HTMLElement>("input, button")?.focus();
  }, [step]);

  return (
    <Dialog isOpen onClose={onClose} title="AI" returnFocusRef={returnFocusRef}>
      <div className={styles.body}>
        <ToggleSwitch
          label="Use AI in this app"
          help="Your own AI agents, for your account only. Players never see it."
          checked={aiSwitch.shown}
          disabled={!aiSwitch.loaded || aiSwitch.saving}
          onChange={aiSwitch.set}
        />
        <FormErrorAlert error={aiSwitch.error?.message} />
        <div ref={sectionRef} className={styles.lock}>
          {lock.isError && (
            <>
              <FormErrorAlert error={lock.error.message} />
              <div><Button size="sm" loading={lock.isFetching} onClick={() => void lock.refetch()}>Try again</Button></div>
            </>
          )}
          {step === "elsewhere" && (
            <p role="status">{AI_STEP_MESSAGES.elsewhere}. Open the app at http://localhost on the PC, or at its Tailscale address.</p>
          )}
          {aiSwitch.enabled && step === "notSetUp" && (
            <p role="status">AI has a lock of its own, and it is not set up yet. On the PC, in the app's folder, run <code>{AI_LOCK_SETUP_COMMAND}</code></p>
          )}
          {aiSwitch.enabled && step === "locked" && lock.data && <UnlockForm lock={lock.data} unlock={unlock} />}
          {aiSwitch.enabled && step === null && lock.data?.unlockedUntil && (
            <>
              <div className={styles.row}>
                <p role="status">Unlocked until {formatTime(lock.data.unlockedUntil)}</p>
                <Button size="sm" loading={lockNow.isPending} onClick={() => lockNow.mutate()}>Lock now</Button>
              </div>
              <FormErrorAlert error={lockNow.error?.message} />
              <Devices userId={userId} />
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
};

const UnlockForm = ({ lock, unlock }: { lock: AiLockDTO; unlock: ReturnType<typeof useAiLock>["unlock"] }) => {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    // A code works once, so a new try needs a new one.
    unlock.mutate(lock.knownDevice ? { password } : { password, code }, { onError: () => setCode("") });
  };

  return (
    <form className={styles.lock} onSubmit={onSubmit}>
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

const Devices = ({ userId }: { userId: number }) => {
  const { devices, remove } = useAiDevices(userId);
  return (
    <section aria-labelledby="ai-devices" className={styles.lock}>
      <h3 id="ai-devices" className={styles.heading}>Trusted devices</h3>
      <FormErrorAlert error={remove.error?.message ?? devices.error?.message} />
      <ul className={styles.devices}>
        {devices.data?.map(device => (
          <li key={device.id} className={styles.row}>
            <div>
              <div className={styles.name}>{device.label} {device.current && <Badge tone="accent">This browser</Badge>}</div>
              <div className={styles.hint}>Last used {formatDay(device.lastUsedAt)}, trusted until {formatDay(device.trustedUntil)}</div>
            </div>
            <Button
              size="sm"
              variant="danger-ghost"
              aria-label={`Remove ${device.label}${device.current ? " (this browser)" : ""}`}
              disabled={remove.isPending}
              onClick={() => remove.mutate(device.id)}
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
};
