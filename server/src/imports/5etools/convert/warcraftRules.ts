import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import type { WarcraftRule } from "shared/DTO/pcSheets/warcraft.js";

const rules = new Map<string, WarcraftRule>([
  ["class:druid|xphb", "druid"], ["class:druid|wow", "azerothDruid"],
  ["feat:clearcasting|wow", "clearcasting"], ["feat:fingers of frost|wow", "frost"], ["feat:hot streak|wow", "streak"],
]);

export function warcraftRules(key: string, metadata: PcCatalogMetadata) {
  const rule = rules.get(key) ?? (/^class:[^|]+\|wow$/.test(key) ? "azerothClass" : undefined);
  if (rule) metadata.warcraftRule = rule;
}
