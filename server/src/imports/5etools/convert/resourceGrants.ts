import type { PcCatalogMetadata, PcCatalogResource } from "shared/DTO/pcCatalog/types.js";
import { isRecord } from "./primitives.js";

const proficiency: PcCatalogResource["capacity"] = { kind: "formula", by: "proficiency", factor: 1 };
const once: PcCatalogResource["capacity"] = { kind: "fixed", amount: 1 };

function counter(key: string, label: string, capacity: PcCatalogResource["capacity"]): PcCatalogResource {
  return { key, label, capacity, recovery: [{ on: "long", kind: "all" }] };
}

/** Only the reviewed printing owns a counter. Repeated lineage text and later upgrades grant nothing. */
export function resourceGrants(key: string, metadata: PcCatalogMetadata): void {
  switch (key) {
    case "class:wizard|phb":
    case "class:wizard|xphb":
      metadata.arcaneRecovery = true;
      break;
    case "classFeature:arcane recovery|wizard|phb|1|phb":
    case "classFeature:arcane recovery|wizard|xphb|1|xphb":
      metadata.consumes = [{ resourceKey: "arcane-recovery", amount: 1 }];
      break;
    case "feat:lucky|phb":
    case "feat:lucky|xphb":
      metadata.resources = [counter("luck-points", "Luck Points", key === "feat:lucky|phb" ? { kind: "fixed", amount: 3 } : proficiency)];
      break;
    case "classFeature:uncanny metabolism|monk|xphb|2|xphb":
      metadata.resources = [counter("uncanny-metabolism", "Uncanny Metabolism", once)];
      break;
    case "subclassFeature:portent|wizard|phb|divination|phb|2|phb":
    case "subclassFeature:portent|wizard|xphb|diviner|xphb|3|xphb":
      metadata.resources = [counter("portent", "Portent", {
        kind: "table", by: "classLevel", table: [0, key.includes("|divination|") ? 2 : 0, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3],
      })];
      break;
    case "subclassFeature:dreadnaught|artificer|efa|armorer|efa|3|efa":
      metadata.resources = [counter("giant-stature", "Giant Stature", {
        kind: "formula", by: "classLevel", factor: 0, ability: "int", minimum: 1,
      })];
      break;
    case "species:dragonborn|phb":
      metadata.resources = [{ ...counter("breath-weapon", "Breath Weapon", once), recovery: [{ on: "short", kind: "all" }, { on: "long", kind: "all" }] }];
      break;
    case "species:dragonborn|xphb":
    case "species:dragonborn (chromatic)|ftd":
    case "species:dragonborn (gem)|ftd":
    case "species:dragonborn (metallic)|ftd":
      metadata.resources = [counter("breath-weapon", "Breath Weapon", proficiency)];
      break;
    case "species:goliath|xphb":
      metadata.resources = [
        counter("giant-ancestry", "Giant Ancestry", proficiency),
        counter("large-form", "Large Form", { kind: "table", by: "characterLevel", table: [0, 0, 0, 0, 1] }),
      ];
  }
}

const aliases = new Map([
  ["rage", "rages"], ["ki", "ki points"], ["ki point", "ki points"], ["focus point", "focus points"],
  ["sorcery point", "sorcery points"], ["psi point", "psi points"], ["superiority die", "superiority dice"],
  ["psionic energy die", "psionic energy dice"], ["soul fragment", "soul fragments"], ["arcane shot", "arcane shots"],
]);

/** An optional feature can have several possible classes. Only a common, unique key is portable between them. */
export function consumption(raw: unknown, resources: PcCatalogResource[], unsupported: (message: string) => void): PcCatalogMetadata["consumes"] {
  if (!isRecord(raw) || typeof raw.name !== "string" || !raw.name.trim()) {
    unsupported("Unnamed resource consumption stays manual.");
    return undefined;
  }
  const name = raw.name.trim().toLowerCase();
  const amount = raw.amount === undefined ? 1 : raw.amount;
  if (raw.amountMin !== undefined || raw.amountMax !== undefined || typeof amount !== "number" || !Number.isInteger(amount) || amount < 1 || amount > 100) {
    unsupported(`Variable or unsupported cost for "${raw.name}" stays manual.`);
    return undefined;
  }
  const matches = resources.filter(resource => {
    const label = resource.label.toLowerCase();
    return label === name || aliases.get(name) === label || aliases.get(label) === name;
  });
  const keys = new Set(matches.map(resource => resource.key));
  if (keys.size !== 1) {
    unsupported(`${keys.size ? "Ambiguous" : "Unresolved"} resource "${raw.name}" stays manual.`);
    return undefined;
  }
  return [{ resourceKey: matches[0].key, amount }];
}
