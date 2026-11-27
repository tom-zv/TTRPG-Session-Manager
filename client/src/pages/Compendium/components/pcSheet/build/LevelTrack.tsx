import { useEffect, useId, useRef, type ReactNode } from "react";
import { FiCheck } from "react-icons/fi";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { stopKey, type BuildStop, type StopKey } from "./buildStatus.js";
import changeStyles from "./ChangePreview.module.css";
import styles from "./LevelTrack.module.css";

/** A stop that can be open: the next level (`level`), Origin, or a finished one. */
export type OpenStop = "level" | StopKey;

/** The next level when nobody can take it yet: a dashed last stop with what it waits for. */
export type LockedStop = { level: number; note: string };

const openable = (stop: BuildStop): OpenStop => stop.kind === "next" ? "level" : stopKey(stop) ?? "origin";

/** The stop's name and the line under it. */
function names(stop: BuildStop): { name: string; sub?: string } {
  switch (stop.kind) {
    case "untracked":
      return { name: stop.to === 1 ? "Level 1" : `Levels 1–${stop.to}`, sub: "Built before level tracking" };
    case "next":
      return { name: stop.label, sub: "Available" };
    default: {
      const [name, ...rest] = stop.label.split(" · ");
      return { name, ...(rest.length > 0 ? { sub: rest.join(" · ") } : {}) };
    }
  }
}

/** Finished (a check), open (filled), or neither (Origin not answered yet, the next level). */
function marker(stop: BuildStop, isOpen: boolean, originDone: boolean): { state: string; glyph?: ReactNode } {
  if (isOpen) return { state: "open" };
  if (stop.kind === "untracked") return { state: "done", glyph: "…" };
  if (stop.kind === "recorded" || (stop.kind === "origin" && originDone)) return { state: "done", glyph: <FiCheck /> };
  return { state: "todo" };
}

/**
 * The Build track (design §7): a vertical line with one marker per stop, or on a phone one strip that
 * scrolls sideways with the open stop centred. Every stop opens: Origin and the next level to be
 * answered, a finished stop to be read back with what is still open on it (its count beside it). A
 * level nobody can take yet is a dashed last stop.
 */
export function LevelTrack({ stops, layout, open, originDone = false, locked, openCounts = {}, offCounts = {}, touched = [], onOpen }: {
  stops: BuildStop[];
  touched?: readonly number[];
  layout: PcSheetLayout;
  /** The stop shown in the main area; none while a Details section is. */
  open?: OpenStop;
  /** Origin has its background, species and ability scores. */
  originDone?: boolean;
  locked?: LockedStop;
  /** Open decisions by stop. */
  openCounts?: Partial<Record<StopKey, number>>;
  /** Decisions answered outside the standard on each stop (design §5), counted beside its open ones. */
  offCounts?: Partial<Record<StopKey, number>>;
  onOpen?: (stop: OpenStop) => void;
}) {
  const baseId = useId();
  const current = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (layout === "compact") current.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [layout, open]);

  if (stops.length === 0) return null;
  return (
    <nav aria-label="Build track" className={styles.track} data-layout={layout}>
      <ol className={styles.stops}>
        {stops.map((stop, index) => {
          const kind = openable(stop);
          const isOpen = kind === open;
          const { name, sub } = names(stop);
          const { state, glyph } = marker(stop, isOpen, originDone);
          const subId = `${baseId}-${index}`;
          const countId = `${baseId}-${index}-open`;
          const key = stopKey(stop);
          const count = key ? openCounts[key] ?? 0 : 0;
          const off = key ? offCounts[key] ?? 0 : 0;
          const offId = `${baseId}-${index}-off`;
          // Origin without its background, species or scores says so quietly while nothing is counted there yet (O3); once
          // the status is read, its open rows are counted like any stop's (D17).
          const unfinished = stop.kind === "origin" && !originDone && count === 0;
          const changed = stop.kind === "recorded" && !isOpen && touched.includes(stop.level);
          const flagId = `${baseId}-${index}-changed`;
          const described = [changed ? flagId : undefined, sub ? subId : undefined, count > 0 || unfinished ? countId : undefined, off > 0 ? offId : undefined].filter(Boolean).join(" ");
          const body = (
            <>
              <span className={styles.marker} aria-hidden="true">{glyph}</span>
              <span className={styles.text}>
                <span className={styles.name}>{name}</span>
                {changed && <span id={flagId} className={changeStyles.flag}>Changed by this</span>}
                {sub && <span id={subId} className={styles.sub}>{sub}</span>}
              </span>
              {count > 0 && <span id={countId} className={styles.count}>{count} open</span>}
              {unfinished && <span id={countId} className={styles.unfinished}>Not finished</span>}
              {off > 0 && <span id={offId} className={`${styles.count} ${styles.offCount}`}>{off} custom</span>}
            </>
          );
          return (
            <li
              key={stop.kind === "untracked" || stop.kind === "origin" ? stop.kind : `${stop.kind}:${stop.level}`}
              ref={isOpen ? current : undefined}
              className={styles.item}
            >
              {onOpen ? (
                <button
                  type="button"
                  className={styles.stop}
                  data-state={state}
                  aria-label={name}
                  aria-describedby={described || undefined}
                  aria-current={isOpen ? "step" : undefined}
                  onClick={() => onOpen(kind)}
                >
                  {body}
                </button>
              ) : (
                <span className={styles.stop} data-state={state} aria-current={isOpen ? "step" : undefined}>{body}</span>
              )}
            </li>
          );
        })}
        {locked && (
          <li className={styles.item}>
            <span className={styles.stop} data-state="locked">
              <span className={styles.marker} aria-hidden="true" />
              <span className={styles.text}>
                <span className={styles.name}>Level {locked.level}</span>
                <span className={styles.sub}>{locked.note}</span>
              </span>
            </span>
          </li>
        )}
      </ol>
    </nav>
  );
}
