import { asArray, asString, isRecord, titleCase } from "./primitives.js";
import { damageTypeName } from "./item-variants.js";
import { render5eToolsText } from "./text-renderer.js";

/** The text standing for a `statblock` entry: a link and, for an item, the facts the block prints. */
export type EmbeddedStatblock = (entry: Record<string, unknown>) => string | undefined;

const listed = (files: unknown[], ...keys: string[]) => files.flatMap(file => isRecord(file)
  ? keys.flatMap(key => asArray(file[key]).filter(isRecord)) : []);
const uidOf = (value: unknown) => asString(isRecord(value) ? value.uid : value) ?? "";
const sameText = (a: unknown, b: unknown) => asString(a)?.toLowerCase() === asString(b)?.toLowerCase();

function propertyName(files: unknown[], uid: string): string {
  const [code, source = "PHB"] = uid.split("|");
  const property = listed(files, "itemProperty").find(entry => sameText(entry.abbreviation, code) && sameText(entry.source ?? "PHB", source));
  const first = asArray(property?.entries ?? property?.entriesTemplate).find(isRecord);
  return asString(property?.name) ?? asString(first?.name) ?? code;
}

function itemFacts(files: unknown[], item: Record<string, unknown>): string[] {
  const category = asString(item.weaponCategory);
  const range = asString(item.range);
  const type = damageTypeName(item.dmgType);
  const damage = [asString(item.dmg1), type && titleCase(type)].filter(Boolean).join(" ");
  const mastery = asArray(item.mastery).map(value => uidOf(value).split("|")[0]).filter(Boolean);
  return [
    ...(category ? [`${titleCase(category)} ${asString(item.type)?.startsWith("R") ? "ranged" : "melee"} weapon`] : []),
    ...(damage ? [`${damage} damage`] : []),
    ...asArray(item.property).map(value => {
      const name = propertyName(files, uidOf(value));
      return range && name.toLowerCase() === "thrown" ? `${name} (range ${range})` : name;
    }),
    ...(mastery.length ? [`Mastery: ${mastery.join(", ")}`] : []),
  ];
}

export function embeddedStatblocks(itemFiles: unknown[]): EmbeddedStatblock {
  return entry => {
    const tag = asString(entry.tag);
    const name = asString(entry.name);
    const source = asString(entry.source);
    if (!name || !source) return undefined;
    if (tag === "creature") return `Stat block: {@creature ${render5eToolsText(name)}|${source}}`;
    if (tag !== "item") return undefined;
    const item = listed(itemFiles, "item", "baseitem").find(candidate => sameText(candidate.name, name) && sameText(candidate.source, source));
    if (!item) return undefined;
    const facts = itemFacts(itemFiles, item);
    return `{@item ${name}|${source}}${facts.length ? `: ${facts.join(", ")}.` : ""}`;
  };
}
