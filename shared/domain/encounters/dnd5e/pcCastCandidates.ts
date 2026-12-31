import type { PcCastingPayment, PcSheet, PcSpellView } from "../../../DTO/pcSheets/types.js";
import { pcTelekinesisDie } from "./pcFighterResources.js";
import { naturalRecoveryCast } from "./pcDruid/spells.js";

/** A bound spell can only use the pool resolved for this grant. */
export function castPoolId(spell: PcSpellView) {
  return spell.binding ? spell.rights?.poolId : spell.freeUsePoolId;
}

/** Every way that could pay for a spell, in display order. The sheet's planner decides which of them do. */
export function castCandidates(sheet: PcSheet, spell: PcSpellView): { payment: PcCastingPayment; label: string }[] {
  const { pools } = sheet.calculated;
  const poolId = castPoolId(spell);
  const natural = naturalRecoveryCast(sheet.build, spell);
  const psi = pcTelekinesisDie(sheet, spell);
  return [
    { payment: { kind: "atWill" }, label: spell.binding?.kind === "chain" ? "Magic action, no slot" : "At will" },
    { payment: { kind: "ritual" }, label: "Ritual, no slot" },
    ...(psi ? [{ payment: { kind: "resource", poolId: psi } as const, label: "Psionic Energy Die" }] : []),
    ...(natural ? [{ payment: { kind: "freeUse", poolId: natural } as const, label: "Natural Recovery" }] : []),
    ...(poolId ? [{ payment: { kind: spell.binding?.kind === "resource" ? "resource" : "freeUse", poolId } as const, label: "Free use" }] : []),
    // A feat's own slot, Spellcasting slots by level, then Pact Magic: display order only; eligibility comes from the planner.
    ...[...pools.filter(pool => pool.slotFor), ...pools.filter(pool => pool.kind === "slot"), ...pools.filter(pool => pool.kind === "pact")]
      .map(pool => ({ payment: { kind: "slot", poolId: pool.id } as const, label: pool.label })),
  ];
}
