import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { castSpells } from "./castSpells.js";
import { compilePacks, familyOf, indexInventory } from "./compile.js";
import { scanInventory } from "./inventory.js";
import { families, type BuildPack, type Family, type Inventory } from "./packTypes.js";

export async function loadPacks(args: string[], inventory: Inventory) {
  const { roots } = indexInventory(inventory.candidates);
  const castSpell = castSpells(inventory.candidates);
  const build = (family: Family, buildPack: BuildPack) => {
    const pack = buildPack(inventory.candidates.filter(row => familyOf(roots.get(row.id)!) === family), castSpell);
    if (pack.family !== family) throw new Error(`Expected ${family}, got ${pack.family}`);
    return pack;
  };

  if (args.length === 1 && args[0] === "--strict") {
    const { registry, reviewed, coreRef, coreIdDigest, unavailableGroups } = await import("./registry.js");
    const packs = families.map(family => build(family, registry[family]));
    const compiled = compilePacks(inventory, packs);
    const { report } = compiled;
    if (report.ref !== coreRef) report.errors.push(`Unexpected core reference: ${report.ref}`);
    if (report.idDigest !== coreIdDigest) report.errors.push(`Candidate identity drift: ${report.idDigest}`);
    if (!isDeepStrictEqual(report.missingSources, unavailableGroups)) {
      report.errors.push("Unavailable core sources changed");
    }
    for (const { family, revision, candidates, effects, mapped, exclusions } of report.families) {
      const actual = { revision, candidates, effects, mapped, excluded: exclusions.length };
      if (!isDeepStrictEqual(actual, reviewed[family])) {
        report.errors.push(`${family}: expected reviewed partition ${JSON.stringify(reviewed[family])}`);
      }
    }
    return compiled;
  }
  const family = families.find(name => name === args[1]);
  if (args[0] !== "--family" || !family || !(args.length === 2 || (args.length === 4 && args[2] === "--module" && args[3]))) {
    throw new Error("Expected --strict or --family features|items|monsters [--module <path>]");
  }
  // Each family can ship before its siblings exist. Never import the aggregate here.
  const path = args[3] ? resolve(args[3]) : `./${family}.js`;
  const { buildPack } = await import(path) as { buildPack: BuildPack };
  return compilePacks(inventory, [build(family, buildPack)], family);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { report } = await loadPacks(process.argv.slice(2), await scanInventory());
    console.log(JSON.stringify(report, null, 2));
    if (report.errors.length) process.exitCode = 1;
  } catch (error) {
    console.error(String(error));
    process.exitCode = 1;
  }
}
