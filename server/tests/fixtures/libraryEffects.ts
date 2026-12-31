import type { ResultSetHeader } from "mysql2/promise";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { dnd5ePool } from "src/db.js";

/** An effect of the first GM, shared with every campaign there is, so its links are not checked. */
export async function addSharedEffect(preset: EffectPreset) {
  const [{ insertId }] = await dnd5ePool.execute<ResultSetHeader>(
    "INSERT INTO dnd5e.effects (owner_id, preset) SELECT id, ? FROM core.users WHERE is_gm ORDER BY id LIMIT 1", [JSON.stringify(preset)]);
  await dnd5ePool.execute("INSERT INTO dnd5e.effect_campaigns (effect_id, campaign_id) SELECT ?, id FROM core.campaigns", [insertId]);
  return insertId;
}
