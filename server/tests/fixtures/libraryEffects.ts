import type { ResultSetHeader } from "mysql2/promise";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { dnd5ePool } from "src/db.js";

/** A library effect without a maker, which everybody at every table can read. No route makes one. */
export async function addUnownedEffect(preset: EffectPreset) {
  const [{ insertId }] = await dnd5ePool.execute<ResultSetHeader>("INSERT INTO dnd5e.effects (preset) VALUES (?)", [JSON.stringify(preset)]);
  return insertId;
}
