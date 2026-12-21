import { useLayoutEffect, useRef } from "react";
import { BsPinAngle } from "react-icons/bs";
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
        title={`Current · ${activeEntityName}`} onClick={() => followReference()}>
        <svg className={styles.refCursor} width="13" height="15" viewBox="0 0 13 15" aria-hidden="true"><path d="M2 1.5 12 7.5 2 13.5Z" fill="currentColor" /></svg>Current</button>
      <div className={styles.pinStrip} ref={strip}>
        {references.pins.map(member => {
          const id = member.instanceId;
          const label = memberLabel(member, isGm);
          const duplicate = references.pins.some(other => other !== member && memberLabel(other, isGm) === label);
          const name = duplicate ? `${label} #${id}` : label;
          return <div key={id}>
            <button type="button" disabled={disabled} aria-pressed={effectiveIsPinned && references.active === member}
              title={`${label} · #${id}`} onClick={() => followReference(id)}>
              <BsPinAngle className={styles.refPin} aria-hidden="true" />Pinned · {name}</button>
            {isGm && <button type="button" disabled={disabled} aria-label={`Unpin ${name}`}
              onClick={() => references.remove(id)}>×</button>}
          </div>;
        })}
      </div>
    </nav>
  );
}
