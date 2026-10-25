import { useEffect, useRef } from "react";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import type { BuildStop } from "./buildStatus.js";
import styles from "./LevelTrack.module.css";

/** A stop that can be open: Origin, or the next level. */
export type OpenStop = "origin" | "level";

const openable = (stop: BuildStop): OpenStop | undefined =>
  stop.kind === "origin" ? "origin" : stop.kind === "next" ? "level" : undefined;

/**
 * The Build track (design §4, §7): the stops as a row, or on a phone one strip that scrolls sideways
 * with the open stop centred. Origin and the next level open their stop; finished stops are plain
 * labels until they can be opened.
 */
export function LevelTrack({ stops, layout, open, onOpen }: {
  stops: BuildStop[];
  layout: PcSheetLayout;
  /** The stop shown below the track. */
  open?: OpenStop;
  onOpen?: (stop: OpenStop) => void;
}) {
  const current = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (layout === "compact") current.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [layout, open]);

  if (stops.length === 0) return null;
  return (
    <nav aria-label="Build track" className={styles.track} data-layout={layout}>
      <ol className={styles.stops}>
        {stops.map(stop => {
          const kind = openable(stop);
          const isOpen = kind !== undefined && kind === open;
          return (
            <li
              key={stop.kind === "untracked" || stop.kind === "origin" ? stop.kind : `${stop.kind}:${stop.level}`}
              ref={isOpen ? current : undefined}
              className={styles.item}
            >
              {kind && onOpen ? (
                <button
                  type="button"
                  className={styles.stop}
                  data-kind={stop.kind}
                  aria-current={isOpen ? "step" : undefined}
                  onClick={() => onOpen(kind)}
                >
                  {stop.label}
                </button>
              ) : (
                <span className={styles.stop} data-kind={stop.kind} aria-current={isOpen ? "step" : undefined}>{stop.label}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
