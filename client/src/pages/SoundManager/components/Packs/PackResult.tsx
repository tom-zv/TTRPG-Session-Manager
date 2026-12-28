import { useEffect, useRef } from "react";
import { PACK_ROLES, type AudioPack } from "shared/audio/packs.js";
import { Button } from "src/components/Button/Button.js";
import { packLabel } from "./PacksDialog.js";
import styles from "./Packs.module.css";

const missingLabels = { playlist: "playlist", ambience: "ambience", sfx: "soundboard" };

export function PackResult({ pack, dismiss }: { pack: AudioPack; dismiss: () => void }) {
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Follow the dialog's deferred focus restoration and playlist mount focus.
    const timer = window.setTimeout(() => result.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [pack]);
  const opened = PACK_ROLES.some((role) => pack.slots[role].available);
  return (
    <div className={styles.result} role="status" tabIndex={-1} ref={result}>
      <strong>{opened ? "Opened" : "No panels changed for"} {packLabel(pack)}</strong>
      {PACK_ROLES.map((role) => {
        const slot = pack.slots[role];
        return !slot.available && <span key={role}>
          Missing {missingLabels[role]} — {slot.savedName} (panel unchanged)
        </span>;
      })}
      <Button size="sm" variant="ghost" onClick={dismiss}>Dismiss</Button>
    </div>
  );
}
