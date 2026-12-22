import { useEffect, useRef, useState, type RefObject } from "react";
import { FiCornerUpLeft, FiLink2, FiX, FiZap } from "react-icons/fi";
import type { FoundAction } from "shared/domain/notes/actionScanner.js";
import { Button } from "src/components/Button/Button.js";
import type { PlacedNotice } from "../hooks/useCuePlacement.js";
import type { CarriedCue } from "../services/cueCarry.js";
import { selectedPhrase, type CueTarget, type RenderedNote } from "../services/cueTargets.js";
import styles from "./CuePlacement.module.css";

const targetHint = ({ placement, phrase }: CueTarget) => {
  if (placement.at === "phrase") return `Link “${phrase}”`;
  if (placement.at === "side") return "Beside this line";
  if (placement.at === "row") return "On its own line";
  return placement.at === "beside" ? "In this row" : "Between words";
};

/** Draws where the carried cue would go. It covers the text without moving it, so the aim is steady. */
export function CueTargetMark({ target, effect }: { target: CueTarget; effect?: string }) {
  const [first] = target.rects;
  if (!first) return null;
  return (
    <div className={styles.mark} data-at={target.placement.at} data-effect={effect} aria-hidden="true">
      {target.rects.map((rect, index) => <span key={index} className={styles.markRect} style={rect} />)}
      <span className={styles.markHint} style={{ left: Math.max(0, first.left), top: first.top }}>
        {target.placement.at === "phrase" ? <FiLink2 /> : <FiZap />}
        {targetHint(target)}
      </span>
    </div>
  );
}

const MAX_QUICK_CUES = 3;

/** Over a selected phrase: make it a cue, or give it one from the shelf. */
export function SelectionCue({ renderedRef, disabled, shelf, onMake, onUse }: {
  renderedRef: RefObject<RenderedNote | null>;
  disabled: boolean;
  shelf: FoundAction[];
  onMake: (target: CueTarget) => void;
  onUse: (cue: FoundAction, target: CueTarget) => void;
}) {
  const [target, setTarget] = useState<CueTarget | null>(null);
  const selecting = useRef(false);

  useEffect(() => {
    const read = () => {
      const rendered = renderedRef.current;
      setTarget(rendered && !selecting.current ? selectedPhrase(rendered, document.getSelection()) : null);
    };
    // Not while the pointer still draws the selection: the bar would be in its way.
    const start = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-selection-cue]")) return;
      selecting.current = true;
    };
    const end = () => {
      if (!selecting.current) return;
      selecting.current = false;
      // A click that clears the selection does so after this event.
      setTimeout(read);
    };
    document.addEventListener("selectionchange", read);
    document.addEventListener("pointerdown", start);
    document.addEventListener("pointerup", end);
    document.addEventListener("pointercancel", end);
    return () => {
      document.removeEventListener("selectionchange", read);
      document.removeEventListener("pointerdown", start);
      document.removeEventListener("pointerup", end);
      document.removeEventListener("pointercancel", end);
    };
  }, [renderedRef]);

  if (!target || disabled) return null;
  const [first] = target.rects;
  return (
    <div
      className={styles.selectionBar}
      data-selection-cue=""
      role="toolbar"
      aria-label="Cue for the selected text"
      style={{ left: first?.left ?? 0, top: first?.top ?? 0 }}
      // The selection stays while a button is pressed.
      onMouseDown={event => event.preventDefault()}
    >
      <Button variant="ghost" size="sm" icon={<FiZap aria-hidden="true" />} onClick={() => onMake(target)}>
        Make cue
      </Button>
      {shelf.slice(0, MAX_QUICK_CUES).map(cue => (
        <Button
          key={cue.range.start}
          variant="ghost"
          size="sm"
          className={styles.selectionCue}
          data-effect={cue.action.effects[0]?.type}
          aria-label={`Link to ${cue.action.label} from the shelf`}
          title={`Link to ${cue.action.label} from the shelf`}
          onClick={() => onUse(cue, target)}
        >
          {cue.action.label}
        </Button>
      ))}
    </div>
  );
}

/** What is being placed, or what was just placed with a way back. */
export function CuePlacementBar({ placing, notice, onCancel, onUndo, onDismiss }: {
  placing: CarriedCue | null;
  notice: PlacedNotice | null;
  onCancel: () => void;
  onUndo: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className={styles.barDock} data-cue-controls="">
      <div role="status" className={styles.bar} hidden={!placing && !notice}>
        {placing ? (
          <>
            <span className={styles.barText}>
              Placing <strong>{placing.action.label}</strong>
              <span className={styles.barHint}>
                Click a word, a gap, or beside or between paragraphs. <kbd>↑</kbd> <kbd>↓</kbd> to step,{" "}
                <kbd>→</kbd> for beside, <kbd>Enter</kbd> to place.
              </span>
            </span>
            <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
          </>
        ) : notice && (
          <>
            <span className={styles.barText}>{notice.message}</span>
            <Button variant="ghost" size="sm" icon={<FiCornerUpLeft aria-hidden="true" />} onClick={onUndo}>Undo</Button>
            <Button
              variant="ghost" size="sm" iconOnly icon={<FiX aria-hidden="true" />}
              aria-label="Dismiss" onClick={onDismiss}
            />
          </>
        )}
      </div>
    </div>
  );
}
