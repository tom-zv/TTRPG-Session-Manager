import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { FiChevronDown, FiChevronUp } from "react-icons/fi";
import type { Affiliation } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Glyph } from "src/pages/Compendium/components/entities/art/Glyph.js";
import { iconName } from "src/pages/Compendium/components/entities/art/Glyph.js";
import { IconPicker } from "src/pages/Compendium/components/entities/art/IconPicker.js";
import { shownScore } from "../../turnText.js";
import { parseScore } from "../../parseScore.js";
import { rating, sourceText } from "./browse.js";
import {
  canRollHp, canRollScore, fixedHp, HP_LIMIT, isPc, methodOf, sharesTurn, totalAt, turnsIn, type CopyLabels, type Entry, type Method,
} from "./draft.js";
import { Quantity } from "./Quantity.js";
import type { Arrival } from "./reading.js";
import styles from "./Picker.module.css";

export type Tool = "names" | "split";
export interface GroupChoice { id: number; name: string; reserve: boolean }

interface Props {
  entry: Entry;
  open: boolean;
  tool?: Tool;
  live: boolean;
  disabled: boolean;
  room: number;
  problem?: string;
  arrival?: Arrival;
  /** Existing shared turns these copies could join. */
  groups: readonly GroupChoice[];
  /** What a join does to that turn. */
  joined?: readonly string[];
  /** The priority, where this entry may have it. */
  insert?: { on: boolean; label: string; set: (on: boolean) => void };
  /** The way to a character that is already here. */
  find?: ReactNode;
  toggle: () => void;
  setTool: (tool?: Tool) => void;
  edit: (change: Partial<Entry>) => void;
  label: (copy: number, change: CopyLabels) => void;
  setCount: (count: number) => void;
  split: (count: number, reserve: boolean) => void;
}

const SIDES: readonly [Affiliation, string][] = [["enemy", "Enemy"], ["ally", "Ally"], ["neutral", "Neutral"], ["party", "Party"]];
const METHODS: readonly [Method, string][] = [["blank", "Blank"], ["roll", "Roll"], ["enter", "Enter"]];
const spot = (live: boolean) => live ? "In combat" : "Opening roster";
const turns = (count: number) => count === 1 ? "1 turn" : `${count} turns`;

function Summary({ entry, live, group }: { entry: Entry; live: boolean; group?: string }) {
  const { template, reserve, hidden, hp, count } = entry;
  const method = methodOf(entry, live);
  const typed = parseScore(totalAt(entry, 0));
  const customized = entry.labels.slice(0, count).filter(copy => copy?.publicName?.trim() || copy?.privateLabel?.trim()).length;
  return <p className={styles.lineText}><span data-place={reserve ? "reserve" : "active"}>{reserve ? "Reserves" : spot(live)}</span>{[
    "", SIDES.find(([side]) => side === entry.side)![1], hidden && (reserve ? "Deploy hidden" : "Hidden"),
    isPc(entry) ? "Carried HP" : hp === "roll" ? "Rolled HP" : `${hp === "fixed" ? fixedHp(entry) ?? "…" : template.hp} HP`,
    group ? `Joins ${group}` : sharesTurn(entry) ? "Shared turn" : turns(count),
    method === "roll" ? "Roll initiative" : method === "enter" && (turnsIn(entry) > 1 ? "Manual initiative" : `Initiative ${typed.ok && typed.value !== null ? shownScore(typed.value) : "…"}`),
    customized > 0 && `${customized} customized`,
  ].filter(part => part !== false).join(" · ")}</p>;
}

/** One entry of the picks: folded to a line, or open with its options. */
export function PickEntry(props: Props) {
  const { entry, open, live, disabled, room, problem, groups, toggle, setCount } = props;
  const { template, count } = entry;
  const id = `entry-${entry.id}`;
  const place = entry.reserve ? "Reserves" : spot(live);
  return <section className={styles.entry} data-open={open || undefined} data-side={entry.side} data-entry={entry.id} aria-label={`${template.name} · ${place}`}>
    <div className={styles.entryHead}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={toggle}>
        <span className={styles.glyph} aria-hidden="true"><Glyph iconKey={template.iconKey} /></span>
        <span className={styles.identity}><strong>{template.name}</strong><small>{sourceText(template)} · {rating(template)}</small></span>
        <span className={styles.arrow} aria-hidden="true">{open ? <FiChevronUp /> : <FiChevronDown />}</span>
      </button>
      {isPc(entry) ? <span className={styles.qty}><button type="button" className={styles.duplicate} disabled={disabled} onClick={() => setCount(0)}>Unpick</button></span>
        : <Quantity name={`${template.name} · ${sourceText(template)} · ${place}`} value={count} max={count + room} disabled={disabled} change={setCount} />}
    </div>
    <div id={id}>{open ? <Options {...props} /> : <Summary entry={entry} live={live} group={groups.find(group => group.id === entry.join)?.name} />}</div>
    {problem && <p role="alert" className={styles.problem}>{problem}</p>}
    {props.find}
  </section>;
}

function Options({ entry, tool, live, disabled, arrival, groups, joined, insert, setTool, edit, label, split }: Props) {
  const { template, count, reserve } = entry;
  const pc = isPc(entry);
  const shared = sharesTurn(entry);
  const own = turnsIn(entry);
  const method = methodOf(entry, live);
  const joins = entry.join !== undefined;
  const hpField = useRef<HTMLInputElement>(null);
  const scoreField = useRef<HTMLInputElement>(null);
  const single = method === "enter" && own === 1;
  const setTotal = (turn: number, text: string) => {
    if (entry.shared) return edit({ sharedTotal: text });
    const totals = Array.from({ length: Math.max(entry.totals.length, turn + 1) }, (_, index) => entry.totals[index] ?? "");
    totals[turn] = text;
    edit({ totals });
  };
  const scoreInput = (turn: number, name: string) => {
    const parsed = parseScore(totalAt(entry, turn));
    return <input ref={turn ? undefined : scoreField} type="text" inputMode="decimal" autoComplete="off" className={styles.field} aria-label={name} disabled={disabled}
      value={totalAt(entry, turn)} aria-invalid={!parsed.ok || undefined} onChange={event => setTotal(turn, event.target.value)} />;
  };
  // A field that a choice brings up is where the GM types next.
  const wasFixed = useRef(entry.hp === "fixed"), wasSingle = useRef(single);
  useEffect(() => {
    if (entry.hp === "fixed" && !wasFixed.current) hpField.current?.select();
    if (single && !wasSingle.current) scoreField.current?.focus();
    wasFixed.current = entry.hp === "fixed";
    wasSingle.current = single;
  }, [entry.hp, single]);
  const note = [!pc && entry.hp === "roll" && `${template.hpFormula} per copy`,
    method === "roll" && (!live || reserve) && (shared ? "Roll once for this group" : own === 1 ? "Roll once" : "Roll once per turn")].filter(Boolean).join(" · ");

  return <>
    <div className={styles.setup}>
      <label>Placement<select value={reserve ? "reserve" : "active"} disabled={disabled || joins} title={joins ? "Follows the shared turn it joins" : undefined}
        onChange={event => edit({ reserve: event.target.value === "reserve" })}>
        <option value="active">{spot(live)}</option><option value="reserve">Reserves</option>
      </select></label>
      <label>Side<select value={entry.side} disabled={disabled} onChange={event => edit({ side: event.target.value as Affiliation })}>
        {SIDES.map(([side, text]) => <option key={side} value={side}>{text}</option>)}
      </select></label>
      <label className={styles.check}><input type="checkbox" checked={entry.hidden} disabled={disabled} onChange={event => edit({ hidden: event.target.checked })} />
        {reserve ? "Deploy hidden" : "Hide from players"}</label>
      {pc ? <div className={styles.static}>Carried HP</div> : <label>HP<span className={styles.hpinput}>
        <select value={entry.hp} disabled={disabled} onChange={event => edit({ hp: event.target.value as Entry["hp"] })}>
          <option value="average">Average · {template.hp}</option>
          <option value="roll" disabled={!canRollHp(entry)}>Roll each</option>
          <option value="fixed">Fixed</option>
        </select>
        {entry.hp === "fixed" && <input ref={hpField} type="text" inputMode="numeric" autoComplete="off" className={styles.field} aria-label={`Fixed HP for ${template.name}`}
          title={`1 to ${HP_LIMIT}`} disabled={disabled} value={entry.fixed} aria-invalid={fixedHp(entry) === null || undefined} onChange={event => edit({ fixed: event.target.value })} />}
      </span></label>}
      {count === 1 && !groups.length && !joins ? <div className={styles.static}>{pc ? "One turn per PC" : "One turn"}</div>
        : <label>Turns<select value={joins ? entry.join : shared ? "shared" : "own"} disabled={disabled} onChange={event => {
          const { value } = event.target;
          const group = groups.find(other => String(other.id) === value);
          edit(group ? { join: group.id, reserve: group.reserve } : { join: undefined, shared: value === "shared" });
        }}>
          <option value="own">{count === 1 ? "One turn" : "Independent"}</option>
          {count > 1 && <option value="shared">One shared turn</option>}
          {groups.map(group => <option key={group.id} value={group.id}>Join {group.name}{group.reserve ? " · Reserves" : ""}</option>)}
          {joins && !groups.some(group => group.id === entry.join) && <option value={entry.join}>Turn unavailable</option>}
        </select></label>}
      {pc ? <div className={styles.static}>Roll at the table</div> : joins ? <div className={styles.static}>Keeps that initiative</div>
        : <label>Initiative<span className={styles.manualPair}>
          <select value={method} disabled={disabled} onChange={event => edit({ method: event.target.value as Method })}>
            {METHODS.map(([value, text]) => <option key={value} value={value} disabled={value === "roll" && !canRollScore(entry)}>{text}</option>)}
          </select>
          {single && scoreInput(0, "Initiative total")}
        </span></label>}
    </div>
    {method === "enter" && !single && <div className={styles.manual}>{Array.from({ length: own }, (_, turn) =>
      <label key={turn}>#{turn + 1}{scoreInput(turn, `Initiative total #${turn + 1}`)}</label>)}</div>}
    {note && <p className={styles.sub}>{note}</p>}
    {joined?.map(text => <p key={text} className={styles.sub}>{text}</p>)}
    {arrival?.title && <div className={styles.arrival} data-insert={insert?.on || undefined}>
      <div aria-live="polite"><strong>{arrival.title}</strong><small>{arrival.why}</small></div>
      {insert && <label><input type="checkbox" checked={insert.on} disabled={disabled} onChange={event => insert.set(event.target.checked)} /> {insert.label}</label>}
    </div>}
    <div className={styles.rowTools}>
      <button type="button" className={styles.link} data-tool="names" aria-expanded={tool === "names"} onClick={() => setTool(tool === "names" ? undefined : "names")}>Names &amp; labels</button>
      {count > 1 && <button type="button" className={styles.link} data-tool="split" aria-expanded={tool === "split"} disabled={disabled}
        onClick={() => setTool(tool === "split" ? undefined : "split")}>Split off…</button>}
      <span className={styles.sub}>{joins ? "Joins a turn" : turns(own)}</span>
    </div>
    {tool === "names" && Array.from({ length: count }, (_, copy) =>
      <CopyNames key={copy} copy={copy} labels={entry.labels[copy] ?? {}} pc={pc} disabled={disabled} change={change => label(copy, change)} />)}
    {tool === "split" && count > 1 && <SplitOff {...{ count, reserve, live, disabled }} keeps={entry.shared && method === "enter"} cancel={() => setTool(undefined)} split={split} />}
  </>;
}

function CopyNames({ copy, labels, pc, disabled, change }: { copy: number; labels: CopyLabels; pc: boolean; disabled: boolean; change: (labels: CopyLabels) => void }) {
  const [choosing, setChoosing] = useState(false);
  const art = useId();
  const disguised = !pc && !!labels.publicName?.trim();
  return <>
    <div className={styles.detail}>
      <b>#{copy + 1}</b>
      <label>Public name<input type="text" className={styles.field} maxLength={PC_LIMITS.label} placeholder="Automatic" disabled={disabled}
        value={labels.publicName ?? ""} onChange={event => change({ publicName: event.target.value })} /></label>
      <label>GM-only label<input type="text" className={styles.field} maxLength={PC_LIMITS.label} placeholder="Optional" disabled={disabled}
        value={labels.privateLabel ?? ""} onChange={event => change({ privateLabel: event.target.value })} /></label>
    </div>
    {disguised && <div className={styles.disguise}>
      <span>Disguised for players</span>
      <button type="button" className={styles.link} aria-expanded={choosing} aria-controls={art} disabled={disabled} onClick={() => setChoosing(!choosing)}>
        <Glyph iconKey={labels.icon} /> Player icon · {iconName(labels.icon)}</button>
      {choosing && <div id={art}><IconPicker compact value={labels.icon} onChange={icon => change({ icon: icon ?? undefined })} /></div>}
    </div>}
  </>;
}

function SplitOff({ count, reserve, live, keeps, disabled, cancel, split }: {
  count: number; reserve: boolean; live: boolean;
  /** The entry keeps a typed total that the new one does not take. */
  keeps: boolean;
  disabled: boolean; cancel: () => void; split: (count: number, reserve: boolean) => void;
}) {
  const [text, setText] = useState("1");
  const [target, setTarget] = useState(!reserve);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.select(); }, []);
  const moving = Number(text);
  const valid = /^[1-9]\d*$/.test(text) && moving < count;
  const apply = () => valid ? split(moving, target) : field.current?.focus();
  return <>
    <div className={styles.splitbox}>
      Move <input ref={field} type="text" inputMode="numeric" autoComplete="off" className={styles.field} aria-label="Copies to split off" title={`1 to ${count - 1}`} disabled={disabled}
        value={text} aria-invalid={!valid || undefined} onChange={event => setText(event.target.value)}
        onKeyDown={event => { if (event.key === "Enter") apply(); }} /> of {count} to
      <select aria-label="Placement of the new entry" value={target ? "reserve" : "active"} disabled={disabled} onChange={event => setTarget(event.target.value === "reserve")}>
        <option value="active">{spot(live)}</option><option value="reserve">Reserves</option>
      </select>
      <button type="button" className={styles.quiet} disabled={disabled || !valid} onClick={apply}>Split off</button>
      <button type="button" className={styles.link} onClick={cancel}>Cancel</button>
    </div>
    <p className={styles.sub}>{valid ? "Moves the last copies with their labels. Each entry gets its own turn settings." : `Leave at least one copy in each entry: 1 to ${count - 1}.`}
      {valid && keeps ? " Enter a new total for the second group." : ""}</p>
  </>;
}
