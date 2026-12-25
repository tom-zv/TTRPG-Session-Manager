import type { RowDataPacket } from "mysql2";
import type { SqlExecutor } from "src/db.js";

async function findCatalog(db: SqlExecutor, provider: string): Promise<unknown> {
  const [rows] = await db.execute<RowDataPacket[]>("SELECT content FROM core.agent_catalogs WHERE provider = ?", [provider]);
  return rows[0]?.content ?? null;
}

async function putCatalog(db: SqlExecutor, provider: string, content: string): Promise<void> {
  await db.execute(
    "INSERT INTO core.agent_catalogs (provider, content, updated_at) VALUES (?, ?, NOW(3)) ON DUPLICATE KEY UPDATE content = VALUES(content), updated_at = NOW(3)",
    [provider, content]);
}

export default { findCatalog, putCatalog };
