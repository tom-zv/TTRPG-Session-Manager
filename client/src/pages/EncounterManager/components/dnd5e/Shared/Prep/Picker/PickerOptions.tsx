import { useEffect, useMemo, useRef } from "react";
import type { SharingBoard } from "../../Menus/sharedTurns.js";
import { COPY_LIMIT, edit, isPc, label, setCount, splitOff, total, turnsText, type Draft } from "./draft.js";
import { PickEntry, type GroupChoice, type Tool } from "./PickEntry.js";
import { PlaceNote } from "./PickerPreview.js";
import { mayActNext, standing, type Reading } from "./reading.js";
import styles from "./Picker.module.css";

interface Props {
  board: SharingBoard;
  draft: Draft;
  reading: Reading;
  disabled: boolean;
  /** A change stands above the picks and is read first. */
  unread: boolean;
  /** A request is out, and its picker stays until the answer. */
  busy: boolean;
  expanded?: number;
  tool?: Tool;
  setExpanded: (id?: number) => void;
  setTool: (tool?: Tool) => void;
  change: (draft: Draft) => void;
  locate: (instanceId: number) => void;
}

/** Everything picked, one card per entry with one open at a time. */
export function PickerOptions({ board, draft, reading, disabled, unread, busy, expanded, tool, setExpanded, setTool, change, locate }: Props) {
  const { state } = board;
  const live = state.phase === "running";
  const picked = total(draft);
  const groups = useMemo(() => state.roster.groups.flatMap((group): GroupChoice[] => {
    const members = state.entityStates.filter(row => group.memberIds.includes(row.instanceId) && !row.inGrave);
    return members.length ? [{ id: group.id, name: group.name, reserve: !!members[0].inReserve }] : [];
  }), [state]);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (expanded !== undefined && !unread) list.current?.querySelector(`section[data-entry="${expanded}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [expanded, tool, unread]);

  if (!picked) return <div className={styles.empty}><h2>No picks yet</h2><p>Use + beside a result to pick it.</p></div>;
  return <div ref={list}>
    <div className={styles.split}><h2>{picked} picked</h2><span className={styles.muted}>{turnsText(draft, live)}</span></div>
    {draft.entries.map(entry => {
      const here = isPc(entry) ? standing(board, entry.template.templateId) : undefined;
      return <PickEntry key={entry.id} entry={entry} open={expanded === entry.id} tool={expanded === entry.id ? tool : undefined}
        live={live} disabled={disabled} room={COPY_LIMIT - picked} problem={here ? undefined : reading.problems.get(entry.id)}
        arrival={reading.arrivals.get(entry.id)} groups={groups.filter(item => !item.reserve || !live || item.id === entry.join || entry.reserve)}
        joined={entry.join === undefined ? undefined : reading.notices.get(entry.join)}
        insert={reading.after && mayActNext(board, draft, entry) ? { on: draft.insert === entry.id, label: "Act next",
          set: on => change({ ...draft, insert: on ? entry.id : undefined }) } : undefined}
        find={here && <PlaceNote name={entry.template.name} place={here} {...{ live, busy, locate }} />}
        toggle={() => {
          setExpanded(expanded === entry.id ? undefined : entry.id);
          setTool(undefined);
        }}
        setTool={setTool} edit={patch => change(edit(draft, entry.id, patch))} label={(copy, patch) => change(label(draft, entry.id, copy, patch))}
        setCount={count => {
          if (count < 2 && tool === "split") setTool(undefined);
          change(setCount(draft, entry.id, count));
        }}
        split={(count, reserve) => {
          change(splitOff(draft, entry.id, count, reserve));
          setExpanded(draft.nextId);
          setTool(undefined);
        }} />;
    })}
  </div>;
}
