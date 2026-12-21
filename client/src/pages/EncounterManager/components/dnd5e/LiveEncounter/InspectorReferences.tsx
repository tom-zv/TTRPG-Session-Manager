import { useLayoutEffect, useRef } from "react";
import { memberLabel } from "../Shared/Effects/useEffectPicker.js";
import type { LiveEncounterController } from "./useLiveEncounterController.js";
import styles from "./LiveEncounterView.module.css";

export function InspectorReferences({ controller }: { controller: LiveEncounterController }) {
  const { references, inspecting, effectiveIsPinned, followReference, targets, isGm, activeEntityName } = controller;
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    strip.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [references.active?.instanceId, inspecting]);
  if (!references.pins.length) return null;
  const disabled = !!targets?.draft;
  return (
    <nav className={styles.references} aria-label="Inspector references" aria-keyshortcuts={isGm ? "[ ]" : undefined}>
      <button type="button" disabled={disabled} aria-pressed={!effectiveIsPinned && !inspecting}
        title={`Current · ${activeEntityName}`} onClick={() => followReference()}>Current</button>
      <div className={styles.pinStrip} ref={strip}>
        {references.pins.map(member => {
          const id = member.instanceId;
          const label = memberLabel(member, isGm);
          const duplicate = references.pins.some(other => other !== member && memberLabel(other, isGm) === label);
          const name = duplicate ? `${label} #${id}` : label;
          return <div key={id}>
            <button type="button" disabled={disabled} aria-pressed={effectiveIsPinned && references.active === member}
              title={`${label} · #${id}`} onClick={() => followReference(id)}>Pinned · {name}</button>
            {isGm && <button type="button" disabled={disabled} aria-label={`Unpin ${name}`}
              onClick={() => references.remove(id)}>×</button>}
          </div>;
        })}
      </div>
    </nav>
  );
}
