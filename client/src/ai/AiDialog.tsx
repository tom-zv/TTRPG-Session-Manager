import { useEffect, useRef, type RefObject } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AI_LOCK_SETUP_COMMAND, AI_STEP_MESSAGES } from "shared/domain/ai/lock.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { FormErrorAlert } from "src/components/FormControls/index.js";
import { ToggleSwitch } from "src/pages/EncounterManager/components/dnd5e/Shared/ToggleSwitch/ToggleSwitch.js";
import { formatTime, UnlockForm } from "./UnlockForm.js";
import { useAiProviders } from "./useAiProviders.js";
import { useAiDevices, useAiLock } from "./useAiLock.js";
import { useAiSwitch } from "./useAiSwitch.js";
import { addAiStarterNotes } from "./aiApi.js";
import { AI_KEYS } from "./keys.js";
import styles from "./AiDialog.module.css";

export interface AiDialogProps {
  userId: number;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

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
              <Agents userId={userId} />
              <StarterNotes userId={userId} />
              <Devices userId={userId} />
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
};

/** The program of each agent at the server. Looking starts none. */
const Agents = ({ userId }: { userId: number }) => {
  const providers = useAiProviders(userId, true);
  const { error } = providers;
  const data = providers.data?.providers;
  return (
    <section aria-labelledby="ai-agents" className={styles.lock}>
      <h3 id="ai-agents" className={styles.heading}>Agents</h3>
      <FormErrorAlert error={error?.message} />
      <ul className={styles.devices}>
        {data?.map(({ id, name, isRunning, problem }) => (
          <li key={id}>
            <div className={styles.name}>
              {name} {problem ? <Badge tone="danger">Not ready</Badge> : isRunning && <Badge tone="success">Running</Badge>}
            </div>
            <div className={styles.hint}>
              {problem ? problem.message : isRunning ? "Stops by itself when it has nothing to do." : "Starts with your first message."}
              {problem?.command && <> <code>{problem.command}</code></>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
};

const StarterNotes = ({ userId }: { userId: number }) => {
  const client = useQueryClient();
  const add = useMutation({
    mutationFn: addAiStarterNotes,
    onSuccess: () => client.invalidateQueries({ queryKey: AI_KEYS.libraries(userId) }),
  });
  const added = add.data?.added;
  return (
    <div className={styles.lock}>
      <div><Button size="sm" loading={add.isPending} onClick={() => add.mutate()}>Add prompts and profiles to the vault</Button></div>
      <FormErrorAlert error={add.error?.message} />
      {added && (
        <p role="status" className={styles.hint}>
          {added.length === 0 ? "They are all there already." : `Added: ${added.map(path => path.slice(path.lastIndexOf("/") + 1, -3)).join(", ")}.`}
        </p>
      )}
    </div>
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
