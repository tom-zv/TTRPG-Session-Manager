import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsItems } from 'src/imports/5etools/5eToolsItemImportService.js';
import { buildItemImportPlan } from 'src/imports/5etools/convert/item-converter.js';
import { pinnedData } from './pinnedPcCatalog.js';

/** Exercise the actual item keys and copied state records, including their separate effects. */
export async function pinnedDruidGear(pick: (record: { name: string; source: string }) => boolean) {
  const file = JSON.parse(readFileSync(join(pinnedData, 'items.json'), 'utf8')) as { item: { name: string; source: string }[] };
  const base = JSON.parse(readFileSync(join(pinnedData, 'items-base.json'), 'utf8')) as Record<string, unknown>;
  const plan = buildItemImportPlan({
    items: { item: file.item.filter(pick), itemGroup: [] }, base: { ...base, baseitem: [] }, variants: { magicvariant: [] },
  });
  if (plan.failures.length) throw new Error(JSON.stringify(plan.failures));
  await import5eToolsItems(plan, { revision: 'pinned' });
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id, name FROM dnd5e.items WHERE import_key IS NOT NULL');
  return rows.map(row => ({ itemId: row.id as number, name: row.name as string, quantity: 1, equipped: true }));
}
