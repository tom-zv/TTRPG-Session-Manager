import { useId } from "react";
import type { PcInventoryRow, PcItemSpell, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { pcArmorCastingIssue } from "shared/domain/encounters/dnd5e/pcArmorTraining.js";
import { pcItemRequirement } from "shared/domain/encounters/dnd5e/pcItemEffects.js";
import { castTiming, concentrationWarning } from "shared/domain/encounters/dnd5e/pcConcentration.js";
import { lostWizardSpell } from "shared/domain/encounters/dnd5e/pcWizard/cast.js";
import { castNeedsConcentration, itemSpellLevel } from "shared/domain/encounters/dnd5e/pcCastingTime.js";
import { useCatalogCasting, useSpellCatalogPending } from "../play/SpellActionPreview.js";
import { useReactionBlock } from "../play/ReactionUse.js";
import { itemCastOf } from "shared/domain/encounters/dnd5e/useAction/itemUses.js";
import { UseItemSpellInEncounter } from "../ui/UseInEncounter.js";
import { Button } from "src/components/Button/Button.js";
import { fixedSpellRolls, formatSpellCost } from "../../items/itemFormat.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import { chargeCapacity } from "./gearGroups.js";
import styles from "./GearTab.module.css";

// Use the exact price printed for this row. A direct effect, such as the
// Driftglobe’s light, shares the payment controls but triggers no casting benefits.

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
  const { name, level, cost, poolId } = spell;
  const payment = cost.kind === "perRest" ? poolId && { kind: "perRest" as const, poolId } : cost;
  if (!payment) return undefined;
  return { kind: "castItem", rowId, name, ...(level && { level }), payment, expected: sheet.revisions };
}

const spellLabel = (spell: PcItemSpell) => (spell.level ? `${spell.name} (level ${spell.level})` : spell.name);

/** An item spell, and what its item still needs before it can be cast: being equipped or attuned. */
type ItemSpellEntry = { spell: PcItemSpell; needs?: "equipped" | "attuned" };
/** One item's spells. `rolls` only while some of them count, from the calculated sheet. */
export type ItemSpellGroup = {
  rowId: string;
  item: string;
  directMagic?: NonNullable<PcInventoryRow["rules"]>["directMagic"];
  rolls?: { attack: number; dc: number };
  spells: ItemSpellEntry[];
};

const NEEDS_TEXT = { equipped: "Needs equipping", attuned: "Needs attunement" } as const;

/**
 * Each carried item's spells: the ones that count now (`calculated.itemSpells`), then the ones that
 * wait for the item to be equipped or attuned. A hidden item has no rules, so it lists nothing.
 */
export function itemSpellGroups(sheet: PcSheet, rows: readonly PcInventoryRow[] = sheet.inventory.items): ItemSpellGroup[] {
  return rows.flatMap(row => {
    if (row.rules?.feralGuardian) return []; // Choose the armor's form and pay together on Play.
    const source = sheet.calculated.itemSpells.find(entry => entry.rowId === row.rowId);
    const waiting = (row.rules?.effects ?? []).flatMap((effect): ItemSpellEntry[] => {
      if (effect.kind !== "spell") return [];
      const needs = pcItemRequirement(row, effect);
      if (needs === "carried" || (needs === "equipped" ? row.equipped : row.copy?.attuned)) return [];
      const { name, spellId, source: book, level, saveDc, attackBonus, timing, noConcentration, note, cost } = effect;
      return [{ needs, spell: {
        name, ...(spellId !== undefined ? { spellId } : {}), ...(book ? { source: book } : {}), ...(level ? { level } : {}),
        ...(saveDc !== undefined ? { saveDc } : {}), ...(attackBonus !== undefined ? { attackBonus } : {}),
        ...(timing && { timing }), ...(noConcentration && { noConcentration }), ...(note && { note }), cost,
      } }];
    });
    const spells = [...(source?.spells.map(spell => ({ spell })) ?? []), ...waiting];
    return spells.length > 0
      ? [{ rowId: row.rowId, item: row.name, spells, directMagic: row.rules?.directMagic,
        ...(source && !row.rules?.directMagic ? { rolls: { attack: source.attack, dc: source.dc } } : {}) }]
      : [];
  });
}

/**
 * The character's own numbers for a group. A number every spell replaces with the item's is left
 * out, and one that only some replace holds "unless noted" on their lines.
 */
function characterRolls({ rolls, spells }: ItemSpellGroup): string | undefined {
  if (!rolls) return undefined;
  const attack = spells.some(({ spell }) => spell.attackBonus === undefined);
  const dc = spells.some(({ spell }) => spell.saveDc === undefined);
  const shown = [...(attack ? [`attack ${signed(rolls.attack)}`] : []), ...(dc ? [`save DC ${rolls.dc}`] : [])];
  if (shown.length === 0) return undefined;
  const replaced = spells.some(({ spell }) => (attack && spell.attackBonus !== undefined) || (dc && spell.saveDc !== undefined));
  return `${shown.join(", ")}${replaced ? " unless noted" : ""}`;
}

function ItemSpellRow({ group, entry: { spell, needs } }: { group: ItemSpellGroup; entry: ItemSpellEntry }) {
  const { sheet, context, reactions } = usePcSheetAdapter();
  const command = useCommand();
  const reasonId = useId();
  const left = needs ? undefined : remaining(sheet, group.rowId, spell);
  const cost = spell.cost;
  const price = cost.kind === "charges" ? cost.amount : 1;
  const catalog = useCatalogCasting();
  const direct = group.directMagic;
  const verb = direct ? "Use" : "Cast";
  const castable = canRun(context, "castItem") && !(direct && cost.kind === "atWill");
  const level = itemSpellLevel(spell, catalog);
  const cast = castCommand(sheet, group.rowId, spell);
  const inEncounter = needs ? undefined : itemCastOf(group, spell);
  const spends = cast && castTiming(sheet, cast, { catalog })?.spends;
  const used = spends && reactions?.use ? reactions.used(spends) : undefined;
  // In a fight the cast waits for its time, or it would leave no mark. One that nobody knows is cast without.
  const pending = useSpellCatalogPending() && !!reactions?.use && !direct && !spends;
  const reactionIssue = useReactionBlock(spends === "reaction");
  const ends = !direct && !spell.noConcentration && castNeedsConcentration(spell, { payment: { kind: "item" }, castLevel: level ?? 0 }, { catalog })
    && concentrationWarning(sheet);
  const warning = [used, ends].filter(Boolean).join(" · ");
  const blocked = !direct && pcArmorCastingIssue(sheet.calculated);
  const unit = cost.kind === "charges" ? "charges" : "uses";
  const reason = needs ? NEEDS_TEXT[needs]
    : blocked ? "Untrained armor prevents casting"
    : !direct && lostWizardSpell(sheet, spell) ? "One with the Word · spell temporarily lost"
    : castable && left !== undefined && left.current < price ? (cost.kind === "charges" ? "Not enough charges left" : "No uses left")
      : reactionIssue ?? (pending && castable ? "Checking this spell’s casting time…" : undefined);
  const describe = (next: PcSheet) => {
    if (cost.kind === "atWill") return "At will.";
    const now = remaining(next, group.rowId, spell);
    return now ? `${spell.name} from ${group.item}: ${now.current} of ${now.capacity} ${unit} left.` : `${group.item} is no longer available.`;
  };
  return (
    <li className={styles.itemSpell} data-waiting={needs ? true : undefined}>
      <span className={styles.itemSpellName}>{spellLabel(spell)}</span>
      <span className={styles.muted}>
        {[...fixedSpellRolls(spell), formatSpellCost(cost)].join(" · ")}
        {left && cost.kind === "perRest" && ` · ${left.current} / ${left.capacity} left`}
      </span>
      {(reason || warning) && <span id={reasonId} className={styles.itemSpellReason}>{reason ?? warning}</span>}
      {castable && (
        <Button
          size="sm"
          variant="ghost"
          className={styles.castButton}
          disabled={!!reason || command.blocked || (cost.kind !== "atWill" && left === undefined)}
          aria-label={`${verb} ${spell.name} from ${group.item}`}
          aria-describedby={reason || warning ? reasonId : undefined}
          onClick={() => {
            const build = (from: PcSheet) => castCommand(from, group.rowId, spell);
            const first = build(sheet);
            if (first) void command.submit(first, { rebuild: build, describe: next => `${direct ? "Used" : "Cast"} ${spell.name}. ${describe(next)}`, current: describe });
          }}
        >
          {verb}
        </Button>
      )}
      {inEncounter && <UseItemSpellInEncounter cast={inEncounter} />}
      {spell.note && <span className={styles.itemSpellReason}>{spell.note}</span>}
      <CommandNote command={command} />
    </li>
  );
}

/**
 * One item's spells. `showItem` names the item above them, for a list outside its row (the Spells tab).
 */
export function ItemSpellList({ group, showItem = false }: { group: ItemSpellGroup; showItem?: boolean }) {
  const rolls = characterRolls(group);
  const label = group.directMagic ? "Effects" : "Spells";
  return (
    <section className={styles.itemSpells} aria-label={`${label} from ${group.item}`}>
      <p className={styles.itemSpellsHeading}>
        {showItem ? <strong>{group.item}</strong> : label}
        {group.directMagic === "driftglobe" && <span className={styles.muted}> · Command within 60 ft.</span>}
        {group.directMagic === "etherealArmor" && <span className={styles.muted}> · Command word while worn</span>}
        {rolls && <span className={styles.muted}> · {rolls}</span>}
      </p>
      <ul className={styles.itemSpellRows}>
        {/* One item can list a spell twice (at two levels, or with two costs). */}
        {group.spells.map((entry, index) => <ItemSpellRow key={`${index}:${entry.spell.name}`} group={group} entry={entry} />)}
      </ul>
    </section>
  );
}

/** The row's spells: those that count now, and those waiting for the row to be equipped or attuned. */
export function RowItemSpells({ row }: { row: PcInventoryRow }) {
  const { sheet } = usePcSheetAdapter();
  const [group] = itemSpellGroups(sheet, [row]);
  return group ? <ItemSpellList group={group} /> : null;
}
