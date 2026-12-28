import type { SqlExecutor } from "src/db.js";

/** Test-only snapshot of the time before the first board owner was recorded. */
export async function forgetPcAuthority(db: SqlExecutor, entityId: number) {
  await db.execute(
    `UPDATE dnd5e.pc_sheets SET bound_encounter_id = NULL, bound_instance_id = NULL, authority_initialized_at = NULL
     WHERE entity_id = ?`, [entityId],
  );
}
