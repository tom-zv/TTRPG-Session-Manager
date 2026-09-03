import type { PcInventoryRow, PcItemSpell, PcItemSpellSource, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { formatSpellCost } from "../../items/itemFormat.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import { chargeCapacity } from "./gearGroups.js";
import styles from "./GearTab.module.css";

// The spells a carried item lets the character cast, with what each cast costs. Casting pays the
// item's price: charges from the row (`spendCharge`), or one of the spell's uses per rest (`spendPool`).
// The spell itself is played from the table; the sheet only counts what it cost.

const signed = (value: number) => (value < 0 ? `−${Math.abs(value)}` : `+${value}`);

/** Charges left on the row, or uses left in the spell's pool; undefined at will or when it is gone. */
function remaining(sheet: PcSheet, rowId: string, spell: PcItemSpell): { current: number; capacity: number } | undefined {
  if (spell.cost.kind === "charges") {
    const row = sheet.inventory.items.find(item => item.rowId === rowId);
    if (!row) return undefined;
    const capacity = chargeCapacity(row);
    return { current: row.copy?.charges?.current ?? capacity, capacity };
  }
  if (spell.cost.kind === "perRest") {
    const pool = sheet.calculated.pools.find(entry => entry.id === spell.poolId);
    return pool && { current: pool.current, capacity: pool.capacity };
  }
  return undefined;
}

function castCommand(sheet: PcSheet, rowId: string, spell: PcItemSpell): PcSheetCommand | undefined {
  if (spell.cost.kind === "charges") {
    return { kind: "spendCharge", rowId, amount: spell.cost.amount, expected: { inventory: sheet.inventory.revision } };
  }
  if (spell.cost.kind === "perRest" && spell.poolId) {
    return { kind: "spendPool", poolId: spell.poolId, amount: 1, expected: { build: sheet.revisions.build, play: sheet.revisions.play } };
  }
  return undefined;
}

const spellLabel = (spell: PcItemSpell) => (spell.level ? `${spell.name} (level ${spell.level})` : spell.name);

function ItemSpellRow({ source, spell }: { source: PcItemSpellSource; spell: PcItemSpell }) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const left = remaining(sheet, source.rowId, spell);
  const cost = spell.cost;
  const price = cost.kind === "charges" ? cost.amount : 1;
  const kind = cost.kind === "charges" ? "spendCharge" : "spendPool";
  const castable = cost.kind !== "atWill" && canRun(context, kind);
  const unit = cost.kind === "charges" ? "charges" : "uses";
  const describe = (next: PcSheet) => {
    const now = remaining(next, source.rowId, spell);
    return now ? `${spell.name} from ${source.item}: ${now.current} of ${now.capacity} ${unit} left.` : `${source.item} is no longer available.`;
  };
  return (
    <li className={styles.itemSpell}>
      <span className={styles.itemSpellName}>{spellLabel(spell)}</span>
      <span className={styles.muted}>
        {formatSpellCost(cost)}
        {left && cost.kind === "perRest" && ` · ${left.current} / ${left.capacity} left`}
      </span>
      {castable && (
        <Button
          size="sm"
          variant="ghost"
          className={styles.castButton}
          disabled={command.blocked || left === undefined || left.current < price}
          aria-label={`Cast ${spell.name} from ${source.item}`}
          onClick={() => {
            const build = (from: PcSheet) => castCommand(from, source.rowId, spell);
            const first = build(sheet);
            if (first) void command.submit(first, { rebuild: build, describe: next => `Cast ${spell.name}. ${describe(next)}`, current: describe });
          }}
        >
          Cast
        </Button>
      )}
      <CommandNote command={command} />
    </li>
  );
}

/**
 * One item's spells. `showItem` names the item above them, for a list outside its row (the Spells tab).
 */
export function ItemSpellList({ source, showItem = false }: { source: PcItemSpellSource; showItem?: boolean }) {
  return (
    <section className={styles.itemSpells} aria-label={`Spells from ${source.item}`}>
      <p className={styles.itemSpellsHeading}>
        {showItem ? <strong>{source.item}</strong> : "Spells"}
        <span className={styles.muted}> · attack {signed(source.attack)}, save DC {source.dc}</span>
      </p>
      <ul className={styles.itemSpellRows}>
        {source.spells.map(spell => <ItemSpellRow key={`${spell.name}|${spell.poolId ?? spell.cost.kind}`} source={source} spell={spell} />)}
      </ul>
    </section>
  );
}

/** The row's spells, when the item's spells count now. */
export function RowItemSpells({ row }: { row: PcInventoryRow }) {
  const { sheet } = usePcSheetAdapter();
  const source = sheet.calculated.itemSpells.find(entry => entry.rowId === row.rowId);
  return source && source.spells.length > 0 ? <ItemSpellList source={source} /> : null;
}
