import { useId, useState, type ClipboardEvent, type ReactNode } from "react";
import { Button } from "src/components/Button/Button.js";
import { ComboboxInput } from "src/components/FormControls/ComboboxInput.js";
import { commitParse, fail, type FieldParse } from "../../sheetEditor/fieldSpec.js";
import { LiveInput } from "../../sheetEditor/live/LiveField.js";
import type { OptionDraft, OptionModes } from "./model/optionDraft.js";
import { FACTOR_SUGGESTIONS, parseFactor } from "./model/fractions.js";
import { parseWhole, type Lens } from "./model/optionFields.js";
import { formulaTable, pastedCells, pasteCells, setCell, TABLE_LEVELS, type CellCodec, type TableEdit } from "./model/progressionTable.js";
import { useOptionEdit } from "./OptionEditContext.js";
import { UNLIMITED_USES } from "../../pcSheet/play/counterText.js";
import styles from "./OptionEditor.module.css";

type Holder<T> = { table: T[] | undefined };

/**
 * A value per level, 1 to 20. A cell takes one value or a pasted row, column or list, which fills
 * from that cell on and is refused whole when it does not fit. Cells past the table's end show the
 * value those levels keep.
 */
export function ProgressionTableInput<T>({ id, label, lens, codec, required = false, unlimitedFrom, fill }: {
  id: string; label: string;
  /** Where the table is. It reads a holder, so an absent table and a removed parent differ. */
  lens: Lens<Holder<T>>;
  codec: CellCodec<T>;
  /** The table cannot be emptied. */
  required?: boolean;
  /** From this level on there is no value to type: the stored ones stay, out of sight. */
  unlimitedFrom?: number;
  /** Ways to fill the whole table, as one undoable change. */
  fill?: (apply: (table: T[]) => void) => ReactNode;
}) {
  const edit = useOptionEdit();
  const [error, setError] = useState<string>();
  const errorId = useId();
  const table = lens.get(edit.draft, edit.modes)?.table;
  const change = (next: (current: T[] | undefined) => TableEdit<T>, draft: OptionDraft, modes: OptionModes): FieldParse<OptionDraft, OptionModes> => {
    const holder = lens.get(draft, modes);
    if (!holder) return fail("This entry was removed.");
    const result = next(holder.table);
    if (!result.ok) return fail(result.message);
    if (required && !result.table) return fail("Enter at least the level 1 value.");
    return { ok: true, patch: lens.set({ table: result.table }, draft, modes) };
  };
  const commit = (next: (current: T[] | undefined) => TableEdit<T>) => {
    if (edit.claim()) setError(commitParse(edit, change(next, edit.draft, edit.modes)));
  };
  const paste = (event: ClipboardEvent) => {
    const cells = pastedCells(event.clipboardData.getData("text"));
    const level = Number((event.target as HTMLElement).closest<HTMLElement>("[data-level]")?.dataset.level);
    // One value is an ordinary paste into the cell's text.
    if (cells.length < 2 || !level) return;
    event.preventDefault();
    commit(current => pasteCells(current, level - 1, cells, codec));
  };
  const last = table?.at(-1);
  return (
    <div className={styles.table} role="group" aria-label={label} aria-describedby={error ? errorId : undefined}>
      <span className={styles.tableLabel}>{label}</span>
      <div className={styles.cells} onPasteCapture={paste}>
        {Array.from({ length: TABLE_LEVELS }, (_, index) => (
          <span key={index} className={styles.cell} data-level={index + 1}>
            <span className={styles.cellLevel} aria-hidden="true">{index + 1}</span>
            {unlimitedFrom !== undefined && index + 1 >= unlimitedFrom ? (
              <input className={styles.unlimited} size={1} value={UNLIMITED_USES} aria-label={`${label}, level ${index + 1}`} disabled />
            ) : (
              <LiveInput<OptionDraft, OptionModes>
                id={`${id}.${index}`}
                alsoTargets={index === 0 ? [id] : undefined}
                label={`${label}, level ${index + 1}`}
                read={(draft, modes) => {
                  const holder = lens.get(draft, modes);
                  const entry = holder?.table?.[index];
                  return holder && (entry === undefined ? "" : codec.format(entry));
                }}
                parse={(text, draft, modes) => {
                  const cells = pastedCells(text);
                  return change(current => cells.length > 1 ? pasteCells(current, index, cells, codec) : setCell(current, index, text, codec), draft, modes);
                }}
                onApplied={() => setError(undefined)}
                placeholder={last === undefined ? "–" : codec.format(last)}
              />
            )}
          </span>
        ))}
      </div>
      {error && <p id={errorId} role="alert" className={styles.error}>{error}</p>}
      {fill && <div className={styles.fill}>{fill(next => commit(() => ({ ok: true, table: next })))}</div>}
    </div>
  );
}

/** "Fill from formula": level × factor + bonus, at least a minimum, written into the 20 cells. */
export function FormulaFill({ label, onFill }: { /** The table's name. */ label: string; onFill: (table: number[]) => void }) {
  const [open, setOpen] = useState(false);
  const [factor, setFactor] = useState("½");
  const [plus, setPlus] = useState("0");
  const [minimum, setMinimum] = useState("0");
  const [error, setError] = useState<string>();
  const ids = { factor: useId(), plus: useId(), minimum: useId() };
  if (!open) return <Button size="sm" aria-label={`Fill ${label} from formula`} onClick={() => setOpen(true)}>Fill from formula</Button>;
  const apply = () => {
    const multiplier = parseFactor(factor);
    const bonus = parseWhole(plus.trim() || "0", -100, 100);
    const least = parseWhole(minimum.trim() || "0", 0, 100);
    if (multiplier === undefined || multiplier > 100) setError("Enter a factor such as ½ or 2.");
    else if (typeof bonus !== "number") setError(bonus.error);
    else if (typeof least !== "number") setError(least.error);
    else {
      onFill(formulaTable(multiplier, bonus, least));
      setError(undefined);
      setOpen(false);
    }
  };
  return (
    <div className={styles.formula} role="group" aria-label={`${label} formula`}>
      <label htmlFor={ids.factor}>Level ×</label>
      <ComboboxInput id={ids.factor} value={factor} onChange={setFactor} options={FACTOR_SUGGESTIONS} className={styles.small} />
      <label htmlFor={ids.plus}>plus</label>
      <input id={ids.plus} className={styles.small} value={plus} onChange={event => setPlus(event.target.value)} />
      <label htmlFor={ids.minimum}>at least</label>
      <input id={ids.minimum} className={styles.small} inputMode="numeric" value={minimum} onChange={event => setMinimum(event.target.value)} />
      <Button size="sm" onClick={apply}>Fill 20 levels</Button>
      <Button size="sm" variant="ghost" onClick={() => { setOpen(false); setError(undefined); }}>Close</Button>
      {error && <p role="alert" className={styles.error}>{error}</p>}
    </div>
  );
}
