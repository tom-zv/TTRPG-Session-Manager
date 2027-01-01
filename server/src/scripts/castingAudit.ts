/** Compare stored sheet numbers on either side of removing implicit casting by name. */
import mysql from "mysql2/promise";
import type { PcBuild, PcCalculatedSheet, PcClass, PcRulesClass } from "shared/DTO/pcSheets/types.js";
import { keepsSpellbook, pcClassSpellSources } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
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

function losesBookGrants(build: PcBuild, entry: PcClass) {
  if (entry.origin.name.trim().toLowerCase() !== "wizard") return false;
  const sources = pcClassSpellSources(build, entry);
  return sources.length ? sources.some(source => !keepsSpellbook(entry, source)) : !keepsSpellbook(entry);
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

// A spell can override its source. Compare each spell, then collapse identical changes per source.
function differences(old: PcCalculatedSheet, next: PcCalculatedSheet) {
  const changes = new Set<string>();
  const previous = numbers(old);
  const current = numbers(next);
  for (const key of new Set([...previous.keys(), ...current.keys()])) {
    const value = (values: typeof previous) => values.has(key) ? values.get(key) ?? "uncapped" : 0;
    if (value(previous) !== value(current)) changes.add(`${key} ${value(previous)} → ${value(current)}`);
  }
  const spells = new Map(old.spells.map(spell => [spell.id, spell]));
  for (const spell of next.spells) {
    const was = spells.get(spell.id);
    for (const field of ["dc", "attack"] as const) {
      if (was?.[field] === spell[field]) continue;
      const label = field === "dc" ? "save DC" : "spell attack";
      changes.add(`${label} ${spell.sourceId} ${was?.[field] ?? "none"} → ${spell[field] ?? "none"}`);
    }
  }
  return changes;
}

function repairs(build: PcBuild, changes: Set<string>) {
  const typed: string[] = [];
  const linked: string[] = [];
  const steps: string[] = [];
  for (const entry of build.classes) {
    const was = before(entry);
    const book = losesBookGrants(build, entry);
    if (book) changes.add(`book grants ${entry.origin.name} yes → no`);
    const subclass = was.spellcasting !== entry.spellcasting;
    const byName = was.rulesClass !== (entry.rulesClass ?? "custom") && was.rulesClass !== "fighter" && was.rulesClass !== "rogue";
    if (!entry.rules && (subclass || byName)) {
      const origin = subclass && entry.subclass ? entry.subclass : entry.origin;
      const names = origin.catalogId === undefined ? typed : linked;
      names.push(origin.name);
    } else if (book) {
      steps.push(`${entry.origin.name}: ask the GM to check the spellbook rules before the next grant`);
    }
  }
  if (typed.length) steps.push(`${typed.join(", ")}: Build → Custom choices → Link to a Compendium entry…`);
  if (linked.length) steps.push(`${linked.join(", ")}: Features → Update (Review update). If unavailable, ask the GM to check visibility and rules`);
  return steps.join(". ");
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
    let unreadable = 0;
    const ids = await storedCharacterIds(connection);
    for (const id of ids) {
      try {
        const { build, play } = await readPcSheetRow(connection, id);
        if (!build) continue;
        if (!Array.isArray(build.classes)) throw new Error("missing classes");
        if (!Array.isArray(build.spellSources)) throw new Error("missing spell sources");
        const row = await readEntity(connection, id);
        if (!row) throw new Error("missing character");
        const entity = dnd5eEntityDbToDomain(row);
        const items = await readRowsWithRules(connection, id, { isGm: true, campaignId: null });
        const calculate = (classes: PcClass[]) => calculatePcSheet(entity, { ...build, classes }, play ?? initialPcPlayState(), items);
        const changes = differences(calculate(build.classes.map(before)), calculate(build.classes));
        const advice = repairs(build, changes);
        // A third caster below level 3 has no number to lose yet, but loses the later ones.
        if (!changes.size && !advice) continue;
        changed++;
        console.log(`#${id} ${JSON.stringify(entity.name)} · ${[...changes].join(", ") || "no number changes yet"} · ${advice}. Save and recheck.`);
      } catch (error) {
        unreadable++;
        const reason = error instanceof Error ? error.message.split("\n")[0].slice(0, 120) : "invalid character data";
        console.log(`#${id} could not be read: ${reason}`);
      }
    }
    console.log(`${changed} affected of ${ids.length} stored builds, ${unreadable} unreadable. Checked spell slots, pact slots, preparation limits, Arcane Recovery, save DCs, spell attacks and future spellbook grants.`);
    if (unreadable) process.exitCode = 1;
  });
} finally {
  await pool.end();
}
