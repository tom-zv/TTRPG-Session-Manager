import { sheetReactionIssue } from "../pcReactionConditions.js";
import { ARTISAN_TOOLS } from "../pcTools.js";
import type { PcCatalogOptionDetail, PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import { ARMOR_MODELS, ELIXIRS, type ArtificerCopy, type ArtificerState, type Elixir, type Modification } from "shared/DTO/pcSheets/artificer.js";
import type { PcBuild, PcClass, PcFeature, PcInventoryRow, PcOrigin, PcPoolView, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { ItemCategory } from "shared/domain/dnd5e/item.js";

export const TINKER_ITEMS = [
  "Ball Bearings", "Basket", "Bedroll", "Bell", "Blanket", "Block and Tackle", "Glass Bottle", "Bucket", "Caltrops",
  "Candle", "Crowbar", "Flask", "Grappling Hook", "Hunting Trap", "Jug", "Lamp", "Manacles", "Net", "Oil", "Paper",
  "Parchment", "Pole", "Pouch", "Rope", "Sack", "Shovel", "Iron Spikes", "String", "Tinderbox", "Torch", "Vial",
];

export const planName = (name: string) => name.trim().replace(/[’]/g, "'").replace(/\s+/g, " ").toLowerCase();
export const isArmor = (kind?: ItemCategory) => kind === "shield" || !!kind?.endsWith(" armor");
export const isWeapon = (kind?: ItemCategory) => kind === "melee weapon" || kind === "ranged weapon";
export const category = (row: PcInventoryRow) => row.rules?.category ?? row.category;

// Accepted origins include the source and printed name, even if the sheet's display name is customized.
// Only the EFA printing owns these actions. The TCE version has different plans, costs and features.
export const ARTIFICER_MARK = "effect.artificer=";

// XPHB PDF 46, EFA 8, TCE 10 and ERLW 55. Multiclassing requires a different class.
const classBooks = new Set(["EFA", "TCE", "ERLW"]);

export const artificerPrinting = (option: PcCatalogOptionIdentity) => option.kind === "class" && option.name === "Artificer"
  && option.origin === "imported" && classBooks.has(option.source);

export function holdsArtificer({ origin }: PcClass, linked?: PcCatalogOptionIdentity | null) {
  return !!(origin.name === "Artificer" && classBooks.has(origin.book ?? "") && origin.applied?.includes(ARTIFICER_MARK + "printed"))
    || !!(linked && linked.id === origin.catalogId && artificerPrinting(linked));
}

export function artificerMark(option: PcCatalogOptionDetail) {
  const mark = [ARTIFICER_MARK + (option.origin === "imported" ? "printed" : "custom")];
  if (option.kind === "class") return option.name === "Artificer" && classBooks.has(option.source) ? mark : [];
  if (option.kind === "feat" && option.source === "TCE" && option.name === "Artificer Initiate") return mark;
  if (option.source !== "EFA" && option.source !== "RHW") return [];
  if (option.parent?.name !== "Artificer"
    && !["Alchemist", "Artillerist", "Cartographer", "Armorer", "Battle Smith", "Reanimator"].includes(option.parent?.name ?? "")) return [];
  return mark;
}

const official = (origin: PcOrigin | undefined, book: string) => origin?.book === book && !origin.custom
  && !origin.applied?.includes(ARTIFICER_MARK + "custom")
  && (origin.catalogId !== undefined || origin.applied?.includes(ARTIFICER_MARK + "printed"));

/** TCE p. 79. Only the tool chosen with this feat is a focus for other Intelligence spells. */
export function initiateFocus(build: PcBuild) {
  const feat = build.features.find(row => row.category === "feat" && row.source.name === "Artificer Initiate" && official(row.source, "TCE"));
  const picked = feat?.choices.flatMap(choice => choice.selections).find(pick => pick.key.startsWith("tool:"));
  return picked && ARTISAN_TOOLS.find(tool => planName(tool) === planName(picked.label));
}

export function artificerOf(build: Pick<PcBuild, "classes" | "features">) {
  const entry = build.classes.find(row => official(row.origin, "EFA") && row.origin.name === "Artificer");
  if (!entry) return undefined;
  const { id, level, subclass } = entry;
  const specialist = level >= 3 && subclass && official(subclass, subclass.name === "Reanimator" ? "RHW" : "EFA") ? subclass.name : undefined;
  const feature = (name: string) => build.features.find(row => row.classId === id && row.source.name === name
    && (row.level ?? 1) <= level && (official(row.source, "EFA") || (specialist === "Reanimator" && official(row.source, "RHW"))));
  const has = (name: string) => !!feature(name);
  const model = specialist === "Armorer" && has("Arcane Armor") ? ARMOR_MODELS.find(has) : undefined;
  const extraArmor = specialist === "Armorer" && level >= 9 && has("Improved Armorer");
  const limit = level >= 2 && has("Replicate Magic Item") ? 2 + Math.floor((level - 2) / 4) : 0;
  return { id, entry, level, specialist, feature, has, model, extraArmor, limit };
}

export type Artificer = NonNullable<ReturnType<typeof artificerOf>>;

export function artificerState(sheet: PcSheet, owner: Artificer): ArtificerState {
  return sheet.play.artificer?.classId === owner.id ? sheet.play.artificer : { classId: owner.id };
}

export function artificerPool(sheet: PcSheet, owner: Artificer, key: string): PcPoolView | undefined {
  const held = sheet.build.pools.find(pool => pool.resourceKey === key && pool.scaling?.classId === owner.id
    && owner.feature(pool.source.name)?.poolIds?.includes(pool.id));
  return held && sheet.calculated.pools.find(pool => pool.id === held.id);
}

/** A live use must mark the reaction in the same operation as the payment. */
export function flashCommandIssue(sheet: PcSheet) {
  return sheetReactionIssue(sheet) ?? (sheet.context.authority.kind === "persistent" ? undefined
    : "Use Flash of Genius on the live board so your reaction is marked.");
}

/** Build acquires the printed counter without a timing. Keep any timing the player has set. */
export function withFlashTiming(sheet: PcSheet, features: PcFeature[]): PcFeature[] {
  const owner = artificerOf(sheet.build);
  if (!owner || owner.level < 7) return features;
  const flash = owner.feature("Flash of Genius");
  if (!flash || flash.timing || !artificerPool(sheet, owner, "flash-of-genius")) return features;
  return features.map(feature => feature.id === flash.id ? { ...feature, timing: "reaction" } : feature);
}

export function artificerCasting(sheet: PcSheet, owner: Artificer) {
  const int = sheet.calculated.abilities.int.modifier;
  const proficiency = sheet.calculated.proficiency;
  const sources = sheet.build.spellSources.filter(source => source.classId === owner.id && !source.featureId);
  const spell = sheet.calculated.spells.find(row => sources.some(source => source.id === row.sourceId)
    && row.attackOverride === undefined && row.dcOverride === undefined && row.abilityModifier === int);
  return { int, bonus: Math.max(1, int), proficiency, attack: spell?.attack ?? proficiency + int, dc: spell?.dc ?? 8 + proficiency + int };
}

export function isArtificerCopy(value: unknown): value is ArtificerCopy {
  if (!value || typeof value !== "object" || !("kind" in value)) return false;
  if (value.kind === "tinker") return true;
  if (value.kind === "elixir") return "effect" in value && ELIXIRS.some(effect => effect === value.effect);
  return value.kind === "replica" && "plan" in value && typeof value.plan === "string" && value.plan.length > 0
    && "made" in value && Number.isSafeInteger(value.made) && "armor" in value && typeof value.armor === "boolean"
    && "rarity" in value && ["common", "uncommon", "rare", "very rare"].some(rarity => rarity === value.rarity);
}

export const elixirCount = (level: number) => level >= 15 ? 5 : level >= 9 ? 4 : level >= 5 ? 3 : 2;
export const elixirDice = (level: number) => level >= 15 ? 4 : level >= 9 ? 3 : 2;
export function elixirEffect(effect: Elixir, level: number, int: number) {
  const tier = elixirDice(level) - 2;
  switch (effect) {
    case "Healing": return `${tier + 2}d8 ${signed(int)} HP`;
    case "Swiftness": return `+${10 + 5 * tier} ft. Speed for 1 hour`;
    case "Resilience": return `+1 AC for ${["10 minutes", "1 hour", "8 hours"][tier]}`;
    case "Boldness": return `+1d4 to attacks and saves for ${["1 minute", "10 minutes", "1 hour"][tier]}`;
    case "Flight": return `Fly ${10 + 10 * tier} ft. for 10 minutes`;
  }
}

export const signed = (amount: number) => amount >= 0 ? `+${amount}` : String(amount);
export const modCount = (level: number) => level >= 15 ? 3 : level >= 9 ? 2 : level >= 5 ? 1 : 0;
export function modsFit(mods: readonly Modification[], level: number) {
  return mods.length === modCount(level) && new Set(mods).size === mods.length
    && mods.every(mod => level >= 9 || mod === "Arcane Conduit" || mod === "Ferocity");
}

/** Proficiency comes from this attuned object, not from learning to use every copy of the tool. */
export function transformedTool(row: PcInventoryRow, state: ArtificerState) {
  if (!row.copy?.attuned || !row.itemId || row.item?.hidden || !(row.item || row.rules)) return;
  return state.toolForms?.find(entry => entry.rowId === row.rowId && entry.itemId === row.itemId)?.form;
}

export function focusEligible(row: PcInventoryRow, build: PcBuild, owner: Artificer, state: ArtificerState) {
  const kind = category(row);
  const name = planName(row.rules?.name ?? row.name);
  return (row.copy?.artificer?.kind === "replica" && (isWeapon(kind) || kind === "wand"))
    || (owner.specialist === "Battle Smith" && owner.has("Battle Ready") && isWeapon(kind))
    || (owner.specialist === "Artillerist" && row.rowId === state.firearm && owner.has("Arcane Firearm"))
    || (owner.model && row.equipped && row.rowId === state.armor && isArmor(kind))
    || !!transformedTool(row, state)
    || name === "thieves' tools" || name === "tinker's tools"
    || (ARTISAN_TOOLS.some(tool => planName(tool) === name) && build.training.tools.some(tool => planName(tool) === name));
}

export function storageEligible(row: PcInventoryRow, build: PcBuild, owner: Artificer, state: ArtificerState) {
  return isWeapon(category(row)) || !!focusEligible(row, build, owner, state);
}

export function wornArcaneArmor(owner: Artificer, state: ArtificerState, items: readonly PcInventoryRow[]) {
  return owner.has("Arcane Armor") && state.armor && items.find(row => row.rowId === state.armor && row.equipped && category(row)?.endsWith(" armor"));
}

export function firearmEligible(row: PcInventoryRow) {
  const kind = category(row);
  return kind === "rod" || kind === "staff" || kind === "wand" ||
    (kind === "ranged weapon" && row.rules?.weapon?.weaponCategory === "martial");
}
