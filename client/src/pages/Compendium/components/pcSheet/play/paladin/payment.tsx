import { useState } from "react";
import type { PcCastingPayment, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { druidSpellBlock } from "shared/domain/encounters/dnd5e/pcDruid/spells.js";
import { useArtificerCast } from "../../artificer/Casting.js";
import type { Controls } from "./controls.js";
import styles from "./Paladin.module.css";

function paymentKey(spell: PcSpellView, payment: PcCastingPayment) {
  return [spell.id, payment.kind, "poolId" in payment ? payment.poolId : ""].join(":");
}

/** Keep the selected cost by identity. A spent free use must never silently become a slot. */
export function usePayment({ sheet, castChoices, state }: Controls, spell?: PcSpellView, swift = false) {
  const tools = useArtificerCast(sheet, spell);
  // Price the spell alone. Commit previews the whole action, including any alternative timing or shared Attack.
  const pricing = state.turn ? { ...sheet, play: { ...sheet.play, paladin: { ...state, turn: undefined } } } : sheet;
  const options = spell ? castChoices(pricing, spell.sourceId, spell.id).filter(({ payment }) =>
    swift ? payment.kind !== "ritual" : payment.kind === "freeUse" || payment.kind === "slot") : [];
  const [selected, choose] = useState(() => spell && options[0] ? paymentKey(spell, options[0].payment) : "");
  if (!spell) return { picker: <p>The spell must be prepared on this Paladin’s list.</p> };
  if (!options.length && sheet.play.druid?.shape && druidSpellBlock(sheet, spell)) {
    return { picker: <p>Your current form prevents casting this copy of {spell.name}.</p> };
  }
  if (!options.length) return { picker: <p>No eligible slot or free use remains.</p> };
  const key = selected;
  const option = options.find(entry => paymentKey(spell, entry.payment) === key);
  const picker = <label className={styles.field}>Pay for {spell.name}
    <select value={option ? key : ""} onChange={event => choose(event.target.value)}>
      {!option && <option value="">Choose another payment</option>}
      {options.map(({ payment, castLevel, remaining, label: price }) => {
        const id = paymentKey(spell, payment);
        const pool = "poolId" in payment && sheet.calculated.pools.find(entry => entry.id === payment.poolId);
        const label = payment.kind === "freeUse" ? "Free use" : payment.kind !== "slot" ? price : pool && pool.kind === "pact" ? "Pact Magic" : "Spell slot";
        return <option key={id} value={id}>{label} · Level {castLevel}{remaining && ` · ${remaining}`}</option>;
      })}
    </select>
  </label>;
  const cast = option && { sourceId: spell.sourceId, spellId: spell.id, payment: option.payment,
    ...tools && { artificer: { ...tools.input, revision: sheet.inventory.revision } } };
  return { cast, picker: <>{picker}{tools?.control}</>, rank: option?.castLevel };
}
