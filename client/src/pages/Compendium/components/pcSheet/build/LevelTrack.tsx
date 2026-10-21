import { useEffect, useRef } from "react";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import type { BuildStop } from "./buildStatus.js";
import styles from "./LevelTrack.module.css";

/**
 * The Build track (design §4, §7): the stops as a row, or on a phone one strip that scrolls sideways
 * with the open stop centred. Stops are plain labels until finished stops can be opened.
 */
export function LevelTrack({ stops, layout }: { stops: BuildStop[]; layout: PcSheetLayout }) {
  const current = useRef<HTMLLIElement>(null);
  const open = stops.find(stop => stop.kind === "next");
  useEffect(() => {
    if (layout === "compact") current.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [layout, open?.level]);

  if (stops.length === 0) return null;
  return (
    <nav aria-label="Build track" className={styles.track} data-layout={layout}>
      <ol className={styles.stops}>
        {stops.map(stop => {
          const isOpen = stop.kind === "next";
          return (
            <li
              key={stop.kind === "untracked" ? "untracked" : `${stop.kind}:${stop.level}`}
              ref={isOpen ? current : undefined}
              className={styles.stop}
              data-kind={stop.kind}
              aria-current={isOpen ? "step" : undefined}
            >
              {stop.label}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
