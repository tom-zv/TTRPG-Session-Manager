import type { PcDruidCallKind } from "shared/DTO/pcSheets/druid.js";
import type { PcSpell } from "shared/DTO/pcSheets/types.js";
import { druidCalls, druidCastingConcentration } from "shared/domain/encounters/dnd5e/pcDruid/calls.js";
import { druidStrikeKind } from "shared/domain/encounters/dnd5e/pcDruid/warcraft.js";
import type { PcCastChoice } from "../play/CastPopover.js";
import { useCatalogCasting } from "../play/SpellActionPreview.js";
import { usePcSheetAdapter } from "../adapter.js";
import styles from "./Druid.module.css";

export function DruidCallChoice({ call, choice, choose, spell, options, longCast, brief }: {
  call?: PcDruidCallKind; choice: number; choose(next: number): void;
  spell: PcSpell; options: readonly PcCastChoice[]; longCast?: boolean; brief?: boolean;
}) {
  const { sheet } = usePcSheetAdapter();
  const catalog = useCatalogCasting();
  if (sheet.druidCalls?.includes(spell.id) && druidStrikeKind(spell)) {
    return <small>After casting, open Spell rolls on Play.</small>;
  }
  const held = sheet.play.druid?.call;
  if (!call && !held) return null;
  const ends = options.filter(option => call || druidCastingConcentration(spell, option, { longCast, brief, catalog }));
  if (!call && !ends.length) return null;
  const forms = call && druidCalls[call].choices;
  const label = call === "regrowth" ? "Choose target" : call === "tranquility" ? "Choose who gains Resistance"
    : call === "fey" ? "Choose mood" : call === "element" || call === "elemental" ? "Choose element" : "Choose form";
  const how = ends.length === options.length ? "Casting"
    : ends.every(row => row.payment.kind === "ritual") ? "Casting as a Ritual"
    : `Casting at level ${Math.max(...ends.map(row => row.castLevel))} or lower`;
  return <div className={styles.field}>
    {forms && forms.length > 0 && <label className={styles.field}>{label}
      <select value={choice} onChange={event => choose(Number(event.target.value))}>
        {forms.map((name, index) => <option key={name} value={index}>{name}</option>)}
      </select>
    </label>}
    {held && ends.length > 0 && <small>{how} ends {druidCalls[held.kind].name}.</small>}
    {call && <small>Use the spell’s effects on Play after casting.</small>}
  </div>;
}
