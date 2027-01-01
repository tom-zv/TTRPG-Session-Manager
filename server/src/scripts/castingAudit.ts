/** Compare stored sheet numbers on either side of removing implicit casting by name. */
import mysql from "mysql2/promise";
import type { PcCalculatedSheet, PcClass, PcRulesClass } from "shared/DTO/pcSheets/types.js";
import { calculatePcSheet, initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { readEntity } from "../api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { dnd5eEntityDbToDomain } from "../api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { readRowsWithRules } from "../api/compendium/entities/dnd5e/dnd5eInventoryModel.js";
import { readPcSheetRow, storedCharacterIds } from "../api/pcSheets/pcSheetModel.js";
import { dbConfig } from "../config/server-config.js";
import { withReadSnapshot } from "../db.js";

// Express the old defaults as explicit overrides so the comparison also works after removal.
const names: PcRulesClass[] = ["bard", "cleric", "druid", "fighter", "paladin", "ranger", "rogue", "sorcerer", "warlock", "wizard"];
function before(entry: PcClass): PcClass {
  if (entry.rules) return entry;
  const rulesClass = entry.rulesClass ?? names.find(name => name === entry.origin.name.trim().toLowerCase()) ?? "custom";
  const sub = entry.subclass?.name.trim().toLowerCase();
  const third = (rulesClass === "fighter" && sub === "eldritch knight") || (rulesClass === "rogue" && sub === "arcane trickster");
  return { ...entry, rulesClass, ...(third && !entry.spellcasting && { spellcasting: "third" }) };
}

function after(entry: PcClass): PcClass {
  if (entry.rules) return entry;
  return { ...entry, rulesClass: entry.rulesClass ?? "custom", subclass: entry.subclass && { ...entry.subclass, name: "" } };
}

function numbers(sheet: PcCalculatedSheet) {
  const values = new Map<string, number | undefined>();
  for (const pool of sheet.pools) {
    if (pool.kind === "slot") values.set(`slots L${pool.slotLevel}`, pool.capacity);
    if (pool.kind === "pact") values.set(`pact ${pool.classId} L${pool.slotLevel}`, pool.capacity);
    if (pool.kind === "arcaneRecovery") values.set(`Arcane Recovery ${pool.classId}`, pool.capacity);
  }
  for (const source of sheet.spellPreparation) values.set(`prepare ${source.sourceId}`, source.limit);
  return values;
}

const [host, address] = process.argv.slice(2);
const port = Number(address);
if (!host || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Supply a MySQL host and port.");
console.log(`Reading dnd5e.pc_sheets and core.entities on ${host}:${port} (read only)`);
const pool = mysql.createPool({ user: dbConfig.user, password: dbConfig.password, host, port, database: "dnd5e",
  allowPublicKeyRetrieval: ["localhost", "127.0.0.1", "::1"].includes(host) });
try {
  await withReadSnapshot(pool, async connection => {
    let changed = 0;
    const ids = await storedCharacterIds(connection);
    for (const id of ids) {
      const { build, play } = await readPcSheetRow(connection, id);
      if (!build || build.classes.every(entry => entry.rules)) continue;
      const row = await readEntity(connection, id);
      if (!row) throw new Error(`Missing character #${id}`);
      const entity = dnd5eEntityDbToDomain(row);
      const items = await readRowsWithRules(connection, id, { isGm: true, campaignId: null });
      const calculate = (map: typeof before) => numbers(calculatePcSheet(entity, { ...build, classes: build.classes.map(map) }, play ?? initialPcPlayState(), items));
      const old = calculate(before);
      const next = calculate(after);
      const changes: string[] = [];
      for (const key of new Set([...old.keys(), ...next.keys()])) {
        const value = (values: typeof old) => values.has(key) ? values.get(key) ?? "uncapped" : 0;
        if (value(old) !== value(next)) changes.push(`${key} ${value(old)} → ${value(next)}`);
      }
      if (!changes.length) continue;
      changed++;
      const classes = build.classes.filter(entry => {
        const was = before(entry);
        return was.rulesClass !== after(entry).rulesClass || was.spellcasting !== entry.spellcasting;
      }).map(entry => [entry.origin.name, entry.subclass?.name].filter(Boolean).join(" / "));
      console.log(`#${id} ${JSON.stringify(entity.name)} · ${changes.join(", ")} · Review ${JSON.stringify(classes)}. Use Features → Update if available or Build → Change to select the Compendium class and subclass. Save and recheck.`);
    }
    console.log(`${changed} affected of ${ids.length} stored builds.`);
  });
} finally {
  await pool.end();
}
