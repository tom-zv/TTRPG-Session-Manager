import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compilePacks, familyOf, indexInventory } from "./compile.js";
import { scanInventory } from "./inventory.js";
import { families, type BuildPack, type Family, type Inventory } from "./packTypes.js";

export async function loadPacks(args: string[], inventory: Inventory) {
  const { roots } = indexInventory(inventory.candidates);
  const build = (family: Family, buildPack: BuildPack) => {
    const pack = buildPack(inventory.candidates.filter(row => familyOf(roots.get(row.id)!) === family));
    if (pack.family !== family) throw new Error(`Expected ${family}, got ${pack.family}`);
    return pack;
  };

  if (args.length === 1 && args[0] === "--strict") {
    const { registry } = await import("./registry.js");
    const packs = families.flatMap(family => registry[family] ? [build(family, registry[family])] : []);
    return compilePacks(inventory, packs);
  }
  const family = families.find(name => name === args[1]);
  if (args[0] !== "--family" || !family || !(args.length === 2 || (args.length === 4 && args[2] === "--module" && args[3]))) {
    throw new Error("Expected --strict or --family spells|features|items|monsters [--module <path>]");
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
