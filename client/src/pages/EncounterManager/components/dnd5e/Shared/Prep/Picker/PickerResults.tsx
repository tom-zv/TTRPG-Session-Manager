import { memo, useLayoutEffect, useRef, type ReactNode } from "react";
import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { Glyph } from "src/pages/Compendium/components/entities/art/Glyph.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import { kindText, rating, sourceText, type Results } from "./browse.js";
import { Quantity } from "./Quantity.js";
import type { Standing } from "./reading.js";
import styles from "./Picker.module.css";

/** What is already picked of a template, and whether its entries have to be told apart first. */
export interface Picked { count: number; entries: number }

export interface RowActions {
  show: (templateId: number) => void;
  setCount: (template: EncounterPrepTemplate, count: number) => void;
  openEntries: (templateId: number) => void;
}

interface RowProps extends RowActions {
  template: EncounterPrepTemplate;
  current: boolean;
  match: string;
  picked?: Picked;
  /** Where this character already is. */
  place?: Standing["place"];
  room: number;
  disabled: boolean;
}

const PLACE = { roster: "On roster", reserve: "In reserves", grave: "In grave" } as const;

const Row = memo(function Row({ template, current, match, picked, place, room, disabled, show, setCount, openEntries }: RowProps) {
  const { templateId, name, tacticalRoles, role, hp } = template;
  const who = `${name} · ${sourceText(template)}`;
  const quiet = !current;
  const tabIndex = quiet ? -1 : undefined;
  let controls: ReactNode;
  if (role === "pc") {
    controls = picked ? <button type="button" className={styles.duplicate} tabIndex={tabIndex} disabled={disabled} aria-label={`Unpick ${who}`} onClick={() => setCount(template, 0)}>Unpick</button>
      : place ? <button type="button" className={styles.duplicate} tabIndex={tabIndex} aria-label={`${PLACE[place]} · ${who}`} onClick={() => show(templateId)}>{PLACE[place]} ›</button> : undefined;
  } else if (picked && picked.entries > 1) {
    controls = <button type="button" className={styles.duplicate} tabIndex={tabIndex} title="Choose which entry to change"
      aria-label={`${picked.count} picked · ${who} · Choose which entry to change`} onClick={() => openEntries(templateId)}>{picked.count} picked ›</button>;
  }
  return <li className={styles.line} data-current={current || undefined} data-row={templateId}>
    <button type="button" className={styles.cell} aria-pressed={current} tabIndex={tabIndex} onClick={() => show(templateId)}
      title={[name, sourceText(template), kindText(template), ...(tacticalRoles ?? [])].join(" · ")}>
      <span className={styles.glyph} aria-hidden="true"><Glyph iconKey={template.iconKey} /></span>
      <span className={styles.identity}>
        <strong>{name}</strong>
        <small>{sourceText(template)} · {kindText(template)}{tacticalRoles?.map((tactic, index) =>
          <span key={tactic}>{index ? " / " : " · "}<span className={tactic === match ? styles.match : undefined}>{tactic}</span></span>)}</small>
      </span>
      <span className={styles.facts}><span>{rating(template)}</span><span className={styles.hp}>{role === "pc" ? "Carry" : `${hp} HP`}</span></span>
    </button>
    {controls ? <span className={styles.qty}>{controls}</span> : <Quantity name={who} value={picked?.count ?? 0} max={role === "pc" ? 1 : (picked?.count ?? 0) + room}
      disabled={disabled} quiet={quiet} change={count => setCount(template, count)} />}
  </li>;
});

interface Props extends RowActions {
  results: Results;
  current?: number;
  match: string;
  picked: ReadonlyMap<number, Picked>;
  places: ReadonlyMap<number, Standing["place"]>;
  room: number;
  disabled: boolean;
  /** Shown instead of an empty list. */
  empty: ReactNode;
  move: (delta: number) => void;
}

/**
 * The results, each a preview button beside its count. They are no listbox: options may not hold controls. The
 * search field moves the current row with the arrows, and only that row is in the tab order.
 */
export function PickerResults({ results, current, match, picked, places, room, disabled, empty, move, ...actions }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const show = useStableCallback(actions.show);
  const setCount = useStableCallback(actions.setCount);
  const openEntries = useStableCallback(actions.openEntries);
  const { rows, recent, fresh } = results;
  useLayoutEffect(() => {
    if (current === undefined) return;
    const row = list.current?.querySelector(`[data-row="${current}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
    // The arrows also move between the rows themselves.
    if (document.activeElement?.closest("[data-row]") && list.current?.contains(document.activeElement) && !row?.contains(document.activeElement)) {
      row?.querySelector("button")?.focus({ preventScroll: true });
    }
  }, [current, rows]);
  const part = (from: number, to: number) => <ul>{rows.slice(from, to).map(template => {
    const { templateId } = template;
    return <Row key={templateId} {...{ template, match, disabled, show, setCount, openEntries }} room={template.role === "pc" ? 1 : room}
      current={templateId === current} picked={picked.get(templateId)} place={places.get(templateId)} />;
  })}</ul>;
  return <div ref={list} role="region" className={styles.results} aria-label="Search results" onKeyDown={event => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" || event.target instanceof HTMLInputElement) return;
    event.preventDefault();
    move(event.key === "ArrowDown" ? 1 : -1);
  }}>
    {!rows.length ? empty : fresh ? <>
      {recent > 0 && <><h3 className={styles.label}>Recently added</h3>{part(0, recent)}</>}
      {rows.length > recent && <><h3 className={styles.label}>Catalog</h3>{part(recent, rows.length)}</>}
    </> : <><h3 className={styles.label}>{rows.length} {rows.length === 1 ? "result" : "results"}</h3>{part(0, rows.length)}</>}
  </div>;
}
