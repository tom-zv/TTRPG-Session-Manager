import type { EffectPreset } from "shared/DTO/effects/types.js";
import { spellEffectPreset } from "shared/domain/dnd5e/spellEffect.js";
import { needsConcentration } from "../convert/spell-converter.js";
import { spellCastOf } from "../convert/spellRules.js";
import type { Candidate } from "./inventory.js";

/** What a revised spell leaves when something casts it at a set level, its own when omitted. Nothing when it leaves no effect. */
export type CastSpell = (name: string, castLevel?: number) => EffectPreset | undefined;

/** The reason a pack gives for a spell that leaves no effect. */
export const LEAVES_NOTHING = "The spell leaves no effect.";

/** Reads each spell from its own record, as the spell import does. */
export function castSpells(candidates: readonly Candidate[]): CastSpell {
  const records = new Map(candidates.filter(row => row.origin === "spell" && row.source === "XPHB")
    .map(({ name, record }) => [name.toLowerCase(), record]));
  return (name, castLevel) => {
    const record = records.get(name.toLowerCase());
    if (!record) throw new Error("Unknown XPHB spell " + name);
    return spellEffectPreset({
      name: String(record.name), level: Number(record.level), concentration: needsConcentration(record), cast: spellCastOf(record),
    }, { castLevel });
  };
}
