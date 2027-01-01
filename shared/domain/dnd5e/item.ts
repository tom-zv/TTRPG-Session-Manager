import type { SpellRef } from "./spell.js";
import { validateItemUses, type ItemUse } from "./itemUse.js";
import {
  DEFENSE_MODES, STAT_CHANGE_LIMITS, validSpeedChange, type SpeedChange, validArmorChange, validHitChange, validHitPointChange, validRollChange, type HitPointChange, type RollChange, WORN_NEEDS, type ArmorBase, type ArmorChange, type ChangeAmount, type DefenseChange, type HitChange,
} from "./statChange.js";
import type { RenameResult } from "./references.js";
import type { WriteIssue, WriteValidation } from "../writeValidation.js";
import type { CompendiumCampaignsInput, CompendiumPlacement, CompendiumVisibilityInput } from "../compendiumScope.js";
import { BUILT_IN_VOCABULARY } from "shared/DTO/dnd5eLibrary/types.js";
import type { PcAbility, PcRestKind } from "shared/DTO/pcSheets/types.js";

// D&D 5e item catalog (dnd5e.items). An item's structured effects reach the sheet of a player
// character who carries it (shared/domain/encounters/dnd5e/pcItemEffects.ts). Nothing else reads them.

/** Catalog roles shared by imported and locally authored items. */
export const ITEM_KINDS = ["concrete", "family", "group"] as const;
export type ItemKind = typeof ITEM_KINDS[number];
/** `edited`: an imported item saved in the app. Re-imports skip it until it is reset or forced. */
export type ItemOrigin = "imported" | "edited" | "homebrew";

/** The built-in `itemCategory` terms. The GM can add terms (shared/DTO/dnd5eLibrary/types.ts). */
export const ITEM_CATEGORIES = [
  "melee weapon", "ranged weapon", "ammunition", "light armor", "medium armor", "heavy armor",
  "shield", "gear", "tool", "mount", "vehicle", "potion", "scroll", "ring", "rod", "staff",
  "wand", "wondrous item", "treasure", "other",
] as const;
export type ItemCategory = string;

/** The built-in `itemRarity` terms. The GM can add terms. */
export const ITEM_RARITIES = [
  "none",
  "common",
  "uncommon",
  "rare",
  "very rare",
  "legendary",
  "artifact",
  "varies",
  "unknown",
  "unknown (magic)",
] as const;
export type ItemRarity = string;

export const ITEM_WEAPON_CATEGORIES = ["simple", "martial"] as const;
export type ItemWeaponCategory = typeof ITEM_WEAPON_CATEGORIES[number];

/** Ordered relationships in dnd5e.item_relations. */
export const ITEM_RELATIONS = ["group_member", "pack_content"] as const;
export type ItemRelation = typeof ITEM_RELATIONS[number];

// Source of items made in the app.
export const OPTIONAL_ITEM_ATTUNEMENT = "Optional";

export const HOMEBREW_ITEM_SOURCE = "homebrew";

// ─── Import identity ──────────────────────────────────────────────────────────

/** A mention of an item: a group member, a base item, or an inline {@item Name|SRC} tag. */
export interface ItemRef {
  name: string;
  source?: string;
}

/** The 5etools UID of a record: lower-case "name|source". */
export const itemUid = (name: string, source: string): string =>
  `${name.trim().toLowerCase()}|${source.trim().toLowerCase()}`;

/** What identifies an imported record across imports. A specific is its family applied to a base item. */
export type ItemImportIdentity =
  | { kind: "named" | "base" | "group" | "family"; uid: string }
  | { kind: "specific"; familyUid: string; baseUid: string };

/**
 * dnd5e.items.import_key: immutable once written, so a rename keeps the row and its id.
 * "named:dagger of venom|dmg", "specific:+1 weapon|dmg>longsword|phb".
 */
export function itemImportKey(identity: ItemImportIdentity): string {
  return identity.kind === "specific"
    ? `specific:${identity.familyUid}>${identity.baseUid}`
    : `${identity.kind}:${identity.uid}`;
}

// ─── Read shapes ──────────────────────────────────────────────────────────────

export interface ItemLink {
  id: number;
  name: string;
  source: string;
}

export interface ItemDamage {
  dice: string;               // '1d8', '2d6', '1'
  type?: string;              // damage type name: 'slashing'
  versatileDice?: string;     // two-handed damage: '1d10'
}

/** What a carried row must be for an effect to apply. */
export const ITEM_EFFECT_REQUIREMENTS = ["equipped", "attuned", "carried"] as const;
export type ItemEffectRequirement = typeof ITEM_EFFECT_REQUIREMENTS[number];

export type ItemSpellCost =
  | { kind: "charges"; amount: number }
  | { kind: "perRest"; uses: number; rest: PcRestKind | "dawn" }
  | { kind: "atWill" };

/** A casting time that an item gives a spell in place of its own. */
export const ITEM_SPELL_TIMINGS = ["action", "bonus action", "reaction"] as const;
export type ItemSpellTiming = typeof ITEM_SPELL_TIMINGS[number];

type ItemEffectRule =
  /** A base without `needs` is armor itself. One with it is not (Robe of the Archmagi). */
  | ArmorChange
  | HitChange
  | RollChange
  /** On whoever wears it. Without `current`: the sheet books it with the other Hit Points that the character owns. */
  | HitPointChange
  /** `max`: a bonus raises the score no higher than this. */
  | { kind: "abilityScore"; ability: PcAbility; mode: "set" | "bonus"; value: number; max?: number }
  | DefenseChange
  | SpeedChange
  /**
   * `level`: the item casts the spell at this level instead of its own. `saveDc` and `attackBonus`: the
   * item's own numbers for the spell, instead of the character's. `noConcentration`: the item keeps the spell going by itself. `timing`: the item's own casting time.
   * `note`: what this item changes about the spell, for the table.
   */
  | {
    kind: "spell"; spellId?: number; name: string; source?: string; level?: number;
    saveDc?: number; attackBonus?: number; timing?: ItemSpellTiming; noConcentration?: true; note?: string; cost: ItemSpellCost;
  };

export const ITEM_WIELDER_ALIGNMENTS = ["good", "evil"] as const;
export type ItemWielderAlignment = typeof ITEM_WIELDER_ALIGNMENTS[number];

/** Who an effect works for: a character with a level in one of `classes` whose alignment holds the word `alignment`. */
export interface ItemWielder { classes: string[]; alignment: ItemWielderAlignment }

/** `requires` defaults to `attuned` on an item that requires attunement, else to `equipped`. */
export type ItemEffect = ItemEffectRule & { requires?: ItemEffectRequirement; wielder?: ItemWielder };
export type ItemEffectKind = ItemEffect["kind"];
export const ITEM_EFFECT_KINDS = [
  "add", "base", "atLeast", "abilityScore", "defense", "gives", "times", "atMost", "spell",
] as const satisfies readonly ItemEffectKind[];

/** When an item's charges come back, and how many. Without `amount` all of them do. */
export interface ItemRecharge {
  on: PcRestKind | "dawn";
  amount?: number | { count: number; sides: number; plus: number };
}

// A daily item has always passed its dusk or midnight once the next dawn comes, so all three are one.
const RECHARGE_TIMES: Readonly<Record<string, ItemRecharge["on"]>> = {
  dawn: "dawn", dusk: "dawn", midnight: "dawn", restShort: "short", restLong: "long",
};

/** The stored recharge text as a rule; undefined when the app cannot apply it ("special", prose amounts). */
export function itemRecharge({ recharge, rechargeAmount }: Pick<ItemDetails, "recharge" | "rechargeAmount">): ItemRecharge | undefined {
  const on = recharge !== undefined && Object.hasOwn(RECHARGE_TIMES, recharge) ? RECHARGE_TIMES[recharge] : undefined;
  if (!on) return undefined;
  const text = rechargeAmount?.trim().toLowerCase() ?? "";
  if (text === "" || text === "all") return { on };
  if (/^\d{1,4}$/.test(text)) return { on, amount: Number(text) };
  const dice = /^(\d{0,2})d(\d{1,3})(?:\s*([+-])\s*(\d{1,3}))?$/.exec(text);
  if (!dice || Number(dice[2]) === 0) return undefined;
  return { on, amount: { count: Number(dice[1] || 1), sides: Number(dice[2]), plus: Number(dice[4] ?? 0) * (dice[3] === "-" ? -1 : 1) } };
}

/**
 * Normalized details for display and authoring.
 */
export interface ItemDetails {
  description?: string;       // rich text, see shared/domain/dnd5e/richText.ts
  wondrous?: boolean;
  weaponCategory?: ItemWeaponCategory;
  damage?: ItemDamage;
  range?: string;             // normal/long in feet: '80/320'
  properties?: string[];      // property display names
  mastery?: string[];         // mastery display names
  armorClass?: number;
  strength?: number;          // heavy armor: Strength score required
  stealthDisadvantage?: boolean;
  bonusWeapon?: string;       // '+1'
  bonusAc?: string;
  charges?: number | string;  // fixed initial count or formula, e.g. 1d6 + 1
  recharge?: string;          // 'dawn', 'restLong'
  rechargeAmount?: string;    // '1d6 + 4'; itemRecharge reads both as a rule
  spells?: SpellRef[];        // spells the item lets its wielder cast, matched by name + source
  /** What the item does on a character sheet. A PUT without it keeps the stored effects; [] removes them. */
  effects?: ItemEffect[];
  /**
   * What it lets whoever carries it do in a fight. A specific without its own has those of its family. A PUT without it
   * keeps the stored uses; [] removes them.
   */
  uses?: ItemUse[];
}

/** JSON persisted in dnd5e.items.details. Project normalized fields for API responses. */
export interface StoredItemDetails extends ItemDetails {
  upstream?: Record<string, unknown>;
}

/**
 * GM-only state; player responses never carry it. Visibility is as the read's campaign sees it
 * (see shared/domain/compendiumScope.ts), or the library defaults for a read without a campaign.
 */
export interface ItemVisibility {
  hidden: boolean;            // the item's own visibility
  hiddenByFamily: boolean;    // a generated specific whose family is hidden
  campaignIds?: number[];     // a listed item's campaigns, ascending; absent for an every-campaign item
}

export interface ItemGmState extends ItemVisibility {
  /** Every-campaign items: the library default, which `hidden` differs from only through an override. */
  libraryHidden?: boolean;
  /** Every-campaign items read in a campaign: that campaign overrides the library default. */
  overridden?: true;
  locallyEdited: boolean;
  importKey?: string;         // absent for homebrew
  importRevision?: string;
  /** The item this one was duplicated from. */
  derivedFromId?: number;
}

/** Index row: what the browser lists, sorts and filters by. */
export interface ItemSummary {
  id: number;
  kind: ItemKind;
  origin: ItemOrigin;
  name: string;
  source: string;
  category?: ItemCategory;
  rarity: ItemRarity;
  requiresAttunement: boolean;
  attunementNote?: string;    // 'by a wizard' or 'Optional'
  valueCp?: number;
  weightLb?: number;
  aliases: string[];
  family?: ItemLink;          // specifics: the variant family
  base?: ItemLink;            // specifics: the base printing; named items: their base item
  gm?: ItemVisibility;
}

/** One line of the Compendium's item list. The server filters and searches it, so it holds only what a line shows. */
export type ItemRow = Pick<ItemSummary, "id" | "kind" | "origin" | "name" | "source" | "category" | "rarity" | "family" | "base" | "gm">;

export interface Item extends Omit<ItemSummary, "gm"> {
  page?: number;
  details: ItemDetails;
  gm?: ItemGmState;
}

// ─── Index and resolution ─────────────────────────────────────────────────────

/** dnd5e.items.id is a signed INT. */
export const ITEM_ID_MAX = 2_147_483_647;

export const ITEM_LIST_LIMITS = { defaultLimit: 50, maxLimit: 100, query: 128 } as const;

/**
 * GET /api/dnd5e/items. Generated specifics are left out unless `specifics` is true or `q` is given,
 * so the default browse lists named items, base gear, groups and families; `specifics: false`
 * leaves them out even from a search. Results sort by name, then source, then id.
 * Without `limit` every match from `offset` is returned; the item picker pages with it.
 * Enumerated filters use repeated keys or comma-separated values (`rarities=rare,very rare`).
 * Each `sources` parameter carries one URL-encoded literal source, including any commas
 * (`sources=Coast%2C%20Vol%201&sources=PHB`). A flag is `true` or `false`.
 * GET /api/dnd5e/items/rows takes the same parameters and answers with ItemRow lines.
 */
export interface ItemListParams {
  campaignId?: number;        // the campaign read in; players must give it (also on detail, members and resolve)
  q?: string;                 // name or alias contains, case-insensitive
  kinds?: ItemKind[];
  categories?: ItemCategory[];
  origins?: ItemOrigin[];
  rarities?: ItemRarity[];
  sources?: string[];
  attunement?: boolean;
  specifics?: boolean;
  offset?: number;
  limit?: number;
}

/** Filter choices among the items this viewer can see. */
export interface ItemFacets {
  kinds: ItemKind[];
  categories: ItemCategory[];
  origins: ItemOrigin[];
  rarities: ItemRarity[];
  sources: string[];
}

export interface ItemListResult<Row = ItemSummary> {
  items: Row[];
  total: number;
  offset: number;
  limit: number | null;       // null: no limit was asked for
  facets: ItemFacets;
}

/**
 * GET /api/dnd5e/items/:id/members: the related items an item page lists, one page at a time.
 * A family lists its generated specifics by name; a group its members and a pack its contents, in
 * upstream order. Only items the viewer can see are listed or counted; unresolved references are
 * left out.
 */
export type ItemMemberRelation = "specific" | ItemRelation;

export interface ItemMember {
  item: ItemSummary;
  quantity?: number;          // pack contents
}

export interface ItemMembersResult {
  relation: ItemMemberRelation | null;  // null: the item has no members (a plain concrete item)
  members: ItemMember[];
  total: number;
  offset: number;
  limit: number;
}

export const ITEM_RESOLVE_LIMIT = 100;

/** POST /api/dnd5e/items/resolve. */
/** PUT /items/:id and POST /items/:id/reset. `renamed`: the name or source changed. */
export interface ItemWriteResult {
  item: Item;
  renamed?: RenameResult;
}

export interface ItemResolveRequest {
  refs: ItemRef[];
}

/**
 * One result per requested ref, in request order. A ref matches by name (case-insensitive,
 * accent-sensitive), then by alias, among the items the viewer can see; a given source must match.
 * Hidden, deleted, missing and ambiguous refs are all `null`.
 */
export interface ItemResolveResult {
  results: { ref: ItemRef; item: ItemSummary | null }[];
}

export type ItemResolveValidation = { ok: true; value: ItemResolveRequest } | { ok: false; errors: string[] };

export function validateItemResolveRequest(input: unknown): ItemResolveValidation {
  if (!isRecord(input) || !Array.isArray(input.refs)) return { ok: false, errors: ["refs must be a list of item references."] };
  if (input.refs.length > ITEM_RESOLVE_LIMIT) return { ok: false, errors: [`Resolve at most ${ITEM_RESOLVE_LIMIT} references at a time.`] };
  const errors: string[] = [];
  const refs = input.refs.flatMap((ref: unknown, index): ItemRef[] => {
    const name = isRecord(ref) && typeof ref.name === "string" ? ref.name.trim() : "";
    const source = isRecord(ref) ? ref.source : undefined;
    if (!name || name.length > ITEM_LIMITS.name) {
      errors.push(`Reference ${index + 1} needs a name of at most ${ITEM_LIMITS.name} characters.`);
      return [];
    }
    if (source === undefined || source === null || source === "") return [{ name }];
    if (typeof source !== "string" || !source.trim() || source.trim().length > ITEM_LIMITS.source) {
      errors.push(`Reference ${index + 1} needs a source of at most ${ITEM_LIMITS.source} characters.`);
      return [];
    }
    return [{ name, source: source.trim() }];
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { refs } };
}

// ─── GM input ─────────────────────────────────────────────────────────────────

/**
 * What POST and PUT /api/dnd5e/items accept: the form's full snapshot. Import identity is not input;
 * a created item is homebrew (concrete unless `kind` says otherwise) and an edited item keeps its
 * role and identity. Editing an imported item saves in place and marks it edited.
 */
export interface ItemInput {
  name: string;
  source: string;
  page?: number;
  category?: ItemCategory;
  rarity: ItemRarity;
  requiresAttunement: boolean;
  attunementNote?: string;
  valueCp?: number;
  weightLb?: number;
  aliases: string[];
  baseItemId?: number;
  details: ItemDetails;
}

/**
 * POST /api/dnd5e/items: the form's snapshot and where the new item lives. A homebrew family or group
 * is created with `kind`; it is in every campaign (`placement.campaignIds` null) and has no base item.
 */
export interface ItemCreateRequest extends ItemInput {
  kind?: ItemKind;
  placement: CompendiumPlacement;
}

/**
 * POST /api/dnd5e/items/:id/duplicate (GM): a homebrew copy with `derivedFromId`, hidden, listed for
 * the read's campaign (a family or group is in every campaign). `name` defaults to "<name> (copy)" and
 * `source` to 'homebrew'. Aliases are not copied, so name and alias resolution stay unambiguous; a
 * duplicated group keeps its members and a duplicated family starts without members.
 */
export interface ItemDuplicateInput {
  name?: string;
  source?: string;
}

/**
 * The POST /api/dnd5e/items/:id/duplicate body: the short form above, or (recognised by its
 * `placement`) a full ItemCreateRequest, validated as POST /items validates it. A full input makes the
 * item POST /items would make from it, plus `derivedFromId` :id and, where it says nothing of uses, those
 * the original has from its family; nothing else comes from the original.
 * This is how a "Duplicate as homebrew" draft is saved.
 */
export type ItemDuplicateRequest = ItemDuplicateInput | ItemCreateRequest;

/** GET /api/dnd5e/items/:id/official (GM): the upstream version as the PUT body takes it. */
export interface ItemOfficialResult {
  official: ItemInput;
}

/**
 * PUT /api/dnd5e/items/:id/relations (GM). The full ordered member list: of a family, the homebrew
 * concrete items that belong to it (generated specifics are the importer's and stay); of a group, its
 * members. Members are live concrete items; family members must be homebrew and in every campaign.
 */
export interface ItemRelationsInput {
  memberIds: number[];
}

export const ITEM_RELATION_MEMBER_LIMIT = 500;

/** PUT /api/dnd5e/items/:id/visibility (GM); see CompendiumVisibilityInput. */
export type ItemVisibilityInput = CompendiumVisibilityInput;

/** PUT /api/dnd5e/items/:id/campaigns (GM); see CompendiumCampaignsInput. Only concrete items that are not generated specifics. */
export type ItemCampaignsInput = CompendiumCampaignsInput;

/** Its answer: the item as the read's campaign sees it, or null once that campaign no longer has it. */
export interface ItemCampaignsResult {
  item: Item | null;
}

// Field limits, matching dnd5e.items, item_aliases and the DECIMAL columns.
export const ITEM_LIMITS = {
  name: 255,
  source: 32,
  attunementNote: 255,
  alias: 255,
  aliases: 50,
  page: 65535,
  valueCp: 99_999_999_999.9999,
  weightLb: 99_999_999.9999,
  decimals: 4,
  description: 65535,
  shortText: 64,
  list: 50,
  effects: 100,
  bonus: 30,
  saveDc: 40,
  spellUses: 99,
  spellNote: 300,
  armorClass: 99,
  strength: 30,
  charges: 9999,
} as const;

/** Canonical key stored with each alias for case-insensitive, accent-sensitive uniqueness. */
export const itemAliasKey = (alias: string): string => alias.trim().toLowerCase().normalize("NFC");

export type ItemValidation = WriteValidation<ItemInput>;

/**
 * The terms an item is checked against: the GM-extensible lists. The server passes the stored
 * vocabulary; without it the built-in terms apply.
 */
export interface ItemVocabulary {
  itemCategory: readonly string[];
  itemRarity: readonly string[];
  itemProperty: readonly string[];
  damageType: readonly string[];
  /** Built-in terms when left out. */
  condition?: readonly string[];
}

export const BUILT_IN_ITEM_VOCABULARY: ItemVocabulary = {
  itemCategory: BUILT_IN_VOCABULARY.itemCategory,
  itemRarity: BUILT_IN_VOCABULARY.itemRarity,
  itemProperty: BUILT_IN_VOCABULARY.itemProperty,
  damageType: BUILT_IN_VOCABULARY.damageType,
  condition: BUILT_IN_VOCABULARY.condition,
};

export type ItemRelationsValidation = { ok: true; value: ItemRelationsInput } | { ok: false; error: string };

export function validateItemRelationsInput(input: unknown): ItemRelationsValidation {
  if (!isRecord(input) || !Array.isArray(input.memberIds)) return { ok: false, error: "memberIds must be a list of item IDs." };
  const ids = input.memberIds as unknown[];
  if (ids.length > ITEM_RELATION_MEMBER_LIMIT) return { ok: false, error: `At most ${ITEM_RELATION_MEMBER_LIMIT} members.` };
  if (!ids.every(id => typeof id === "number" && Number.isInteger(id) && id >= 1 && id <= ITEM_ID_MAX)) {
    return { ok: false, error: "memberIds must be a list of item IDs." };
  }
  if (new Set(ids).size !== ids.length) return { ok: false, error: "A member can be listed once." };
  return { ok: true, value: { memberIds: ids as number[] } };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isAbsent = (value: unknown) => value === undefined || value === null || value === "";

/**
 * Validates a GM-authored item and returns it normalized: text trimmed, blank optional fields
 * dropped, and only known fields kept, so a client echoing `upstream` or other stored data cannot
 * write it. Otherwise lists every problem as a message for the user.
 */
export function validateItemInput(input: unknown, vocabulary: ItemVocabulary = BUILT_IN_ITEM_VOCABULARY): ItemValidation {
  if (!isRecord(input)) return { ok: false, issues: [{ path: "", message: "The item must be an object." }] };
  const issues: WriteIssue[] = [];
  const issue = (path: string, message: string) => issues.push({ path, message });

  const text = (source: Record<string, unknown>, key: string, label: string, max: number, required: boolean, prefix = "") => {
    const value = source[key];
    if (isAbsent(value)) {
      if (required) issue(prefix + key, `${label} is required.`);
      return undefined;
    }
    if (typeof value !== "string") {
      issue(prefix + key, `${label} must be text.`);
      return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      if (required) issue(prefix + key, `${label} is required.`);
      return undefined;
    }
    if (trimmed.length > max) issue(prefix + key, `${label} can be at most ${max} characters.`);
    return trimmed;
  };
  const whole = (source: Record<string, unknown>, key: string, label: string, min: number, max: number, prefix = "") => {
    const value = source[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
      issue(prefix + key, `${label} must be a whole number from ${min} to ${max}.`);
      return undefined;
    }
    return value;
  };
  const decimal = (key: string, label: string, max: number) => {
    const value = input[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max
      || Number(value.toFixed(ITEM_LIMITS.decimals)) !== value) {
      issue(key, `${label} must be a number from 0 to ${max} with at most ${ITEM_LIMITS.decimals} decimal places.`);
      return undefined;
    }
    return value;
  };
  const flag = (source: Record<string, unknown>, key: string, label: string, required: boolean, prefix = "") => {
    const value = source[key];
    if (value === undefined && !required) return undefined;
    if (typeof value !== "boolean") {
      issue(prefix + key, `${label} must be true or false.`);
      return undefined;
    }
    return value;
  };
  const names = (source: Record<string, unknown>, key: string, label: string, max: number, count: number, required: boolean, prefix = "") => {
    const value = source[key];
    if (value === undefined && !required) return undefined;
    const path = prefix + key;
    if (!Array.isArray(value)) {
      issue(path, `${label} must be a list of names.`);
      return undefined;
    }
    const invalid = value.findIndex((item, index) => index in value && (typeof item !== "string" || !item.trim()));
    if (invalid !== -1) {
      issue(`${path}.${invalid}`, `${label} must be a list of names.`);
      return undefined;
    }
    const trimmed = (value as string[]).map(item => item.trim());
    if (trimmed.length > count) issue(path, `${label} can hold at most ${count} entries.`);
    const tooLong = trimmed.findIndex(item => item !== undefined && item.length > max);
    if (tooLong !== -1) issue(`${path}.${tooLong}`, `${label} can be at most ${max} characters each.`);
    const seen = new Set<string>();
    for (const [index, alias] of trimmed.map(itemAliasKey).entries()) {
      if (seen.has(alias)) {
        issue(`${path}.${index}`, `${label} must not repeat.`);
        break;
      }
      seen.add(alias);
    }
    return trimmed;
  };

  const name = text(input, "name", "Name", ITEM_LIMITS.name, true);
  const source = text(input, "source", "Source", ITEM_LIMITS.source, true);
  const page = whole(input, "page", "Page", 1, ITEM_LIMITS.page);
  // A term matches its code regardless of case (the vocabulary column's collation) and is stored as its code.
  const term = (terms: readonly string[], value: unknown) =>
    typeof value === "string" ? terms.find(code => code.toLowerCase() === value.trim().toLowerCase()) : undefined;
  const categoryInput = input.category;
  const category = term(vocabulary.itemCategory, categoryInput);
  if (!isAbsent(categoryInput) && category === undefined) issue("category", "Choose an item category.");
  const rarity = term(vocabulary.itemRarity, input.rarity);
  if (!rarity) issue("rarity", "Choose a rarity.");
  const requiresAttunement = flag(input, "requiresAttunement", "Requires attunement", true);
  const note = text(input, "attunementNote", "Attunement note", ITEM_LIMITS.attunementNote, false);
  const optional = note?.toLowerCase() === OPTIONAL_ITEM_ATTUNEMENT.toLowerCase();
  const attunementNote = optional ? OPTIONAL_ITEM_ATTUNEMENT : note;
  if (requiresAttunement === false && note !== undefined && !optional) issue("attunementNote", "An attunement note needs Requires attunement.");
  if (requiresAttunement === true && optional) issue("attunementNote", "Optional attunement cannot be required.");
  const valueCp = decimal("valueCp", "Value", ITEM_LIMITS.valueCp);
  const weightLb = decimal("weightLb", "Weight", ITEM_LIMITS.weightLb);
  const aliases = names(input, "aliases", "Aliases", ITEM_LIMITS.alias, ITEM_LIMITS.aliases, true);
  const baseItemId = whole(input, "baseItemId", "Base item", 1, ITEM_ID_MAX);

  const required = (entry: Record<string, unknown>, key: string, label: string, min: number, max: number, prefix: string) => {
    if (entry[key] === undefined || entry[key] === null) issue(prefix + key, `${label} is required.`);
    return whole(entry, key, label, min, max, prefix);
  };
  const choice = <T extends string>(entry: Record<string, unknown>, key: string, label: string, allowed: readonly T[], prefix: string): T | undefined => {
    const value = allowed.find(candidate => candidate === entry[key]);
    if (value === undefined) issue(prefix + key, `${label} must be one of: ${allowed.join(", ")}.`);
    return value;
  };
  const readCost = (value: unknown, prefix: string): ItemSpellCost | undefined => {
    if (!isRecord(value)) {
      issue(prefix.slice(0, -1), "Choose what casting the spell costs.");
      return undefined;
    }
    const kind = choice(value, "kind", "Cost", ["charges", "perRest", "atWill"], prefix);
    if (kind === "charges") {
      const amount = required(value, "amount", "Charges", 1, ITEM_LIMITS.charges, prefix);
      return amount === undefined ? undefined : { kind, amount };
    }
    if (kind === "perRest") {
      const uses = required(value, "uses", "Uses", 1, ITEM_LIMITS.spellUses, prefix);
      const rest = choice(value, "rest", "Recovery", ["short", "long", "dawn"], prefix);
      return uses === undefined || rest === undefined ? undefined : { kind, uses, rest };
    }
    return kind && { kind };
  };
  // Undefined after an issue.
  const readRule = (entry: Record<string, unknown>, prefix: string): ItemEffectRule | undefined => {
    const bonusLimit = ITEM_LIMITS.bonus;
    const needs = () => isAbsent(entry.needs) ? undefined : choice(entry, "needs", "What must be worn", WORN_NEEDS, prefix);
    const armorChange = (row: ArmorChange, path: string) => {
      const change = dropUndefined(row);
      if (validArmorChange(change)) return change;
      issue(path, "This is no change of Armor Class.");
      return undefined;
    };
    const kind = choice(entry, "kind", "Effect", ITEM_EFFECT_KINDS, prefix);
    if (entry.to === "speed" || kind === "gives" || kind === "times" || kind === "atMost") {
      const row = { ...entry };
      delete row.requires;
      delete row.wielder;
      if (validSpeedChange(row) && !(row.kind === "add" && typeof row.amount !== "number") && !((row.kind === "atMost" || row.kind === "times") && row.while)) return row;
      issue(prefix + "amount", "Choose a movement and a valid speed in feet.");
      return undefined;
    }
    switch (kind) {
      case undefined:
        return undefined;
      case "add": {
        const to = choice(entry, "to", "What it changes", ["ac", "attack", "damage", "save", "check", "dc", "initiative", "hpMax"], prefix);
        if (to === "hpMax") {
          const amount = typeof entry.amount === "object" && entry.amount !== null ? entry.amount : required(entry, "amount", "Hit Points", 1, STAT_CHANGE_LIMITS.hitPoints, prefix);
          const change = { kind, to, amount };
          if (validHitPointChange(change) && !(typeof change.amount === "object" && !("of" in change.amount))) return change;
          if (amount !== undefined) issue(`${prefix}amount`, "This is no change of the Hit Point maximum.");
          return undefined;
        }
        if (to === "save" || to === "check" || to === "dc" || to === "initiative") {
          const { only, group, reach, positive, rule } = entry;
          const amount = typeof entry.amount === "object" && entry.amount !== null ? entry.amount : required(entry, "amount", "Bonus", -bonusLimit, bonusLimit, prefix);
          const change = dropUndefined({ kind, to, amount, only, group, reach, positive, rule, when: text(entry, "when", "Condition", STAT_CHANGE_LIMITS.text, false, prefix) });
          if (validRollChange(change)) return change;
          if (amount !== undefined) issue(`${prefix}amount`, "Expected a change to a roll or DC.");
          return undefined;
        }
        if (to === "attack" || to === "damage") {
          const { type, types, only, of } = entry;
          const amount = typeof entry.amount === "object" && entry.amount !== null ? entry.amount : required(entry, "amount", "Bonus", -bonusLimit, bonusLimit, prefix);
          const change = dropUndefined({ kind, to, amount, type, types, only, when: text(entry, "when", "Condition", STAT_CHANGE_LIMITS.text, false, prefix), of });
          if (amount !== undefined && !validHitChange(change)) issue(`${prefix}amount`, "This is no change of an attack or its damage.");
          return validHitChange(change) ? change : undefined;
        }
        const amount = typeof entry.amount === "object" && entry.amount !== null ? entry.amount as ChangeAmount
          : required(entry, "amount", "Armor Class bonus", -bonusLimit, bonusLimit, prefix);
        const when = text(entry, "when", "Condition", STAT_CHANGE_LIMITS.text, false, prefix);
        return amount === undefined ? undefined : armorChange({ kind, to: "ac", amount, needs: needs(), when, group: entry.group as "cover" | undefined }, `${prefix}amount`);
      }
      case "base": {
        choice(entry, "to", "What it changes", ["ac"], prefix);
        const base = required(entry, "base", "Armor Class", 0, ITEM_LIMITS.armorClass, prefix);
        const dexCap = whole(entry, "dexCap", "Maximum Dexterity bonus", 1, bonusLimit, prefix);
        return base === undefined ? undefined : armorChange({ kind, to: "ac", base, abilities: entry.abilities as ArmorBase["abilities"], dexCap, needs: needs() }, `${prefix}abilities`);
      }
      case "atLeast": {
        choice(entry, "to", "What it changes", ["ac"], prefix);
        const amount = required(entry, "amount", "Armor Class", 1, ITEM_LIMITS.armorClass, prefix);
        return amount === undefined ? undefined : { kind, to: "ac", amount };
      }
      case "abilityScore": {
        const ability = choice(entry, "ability", "Ability", ["str", "dex", "con", "int", "wis", "cha"], prefix);
        const mode = choice(entry, "mode", "Ability score effect", ["set", "bonus"], prefix);
        const value = required(entry, "value", "Ability score", mode === "bonus" ? -bonusLimit : 1, bonusLimit, prefix);
        const max = mode === "bonus" ? whole(entry, "max", "Maximum score", 1, bonusLimit, prefix) : undefined;
        return ability && mode && value !== undefined ? dropUndefined({ kind, ability, mode, value, max }) : undefined;
      }
      case "defense": {
        const mode = choice(entry, "mode", "Defense", DEFENSE_MODES, prefix);
        const condition = mode === "conditionImmune";
        const value = term(condition ? vocabulary.condition ?? BUILT_IN_VOCABULARY.condition : vocabulary.damageType, entry.value);
        if (value === undefined) issue(`${prefix}value`, condition ? "Choose a condition." : "Choose a damage type.");
        return mode && value !== undefined ? { kind, mode, value } : undefined;
      }
      case "spell": {
        const spellId = whole(entry, "spellId", "Spell ID", 1, ITEM_ID_MAX, prefix);
        const spellName = text(entry, "name", "Spell", ITEM_LIMITS.name, true, prefix);
        const spellSource = text(entry, "source", "Spell source", ITEM_LIMITS.source, false, prefix);
        const level = whole(entry, "level", "Cast level", 1, 9, prefix);
        const saveDc = whole(entry, "saveDc", "Save DC", 1, ITEM_LIMITS.saveDc, prefix);
        const attackBonus = whole(entry, "attackBonus", "Spell attack bonus", -bonusLimit, bonusLimit, prefix);
        const timing = isAbsent(entry.timing) ? undefined : choice(entry, "timing", "Casting time", ITEM_SPELL_TIMINGS, prefix);
        const noConcentration = flag(entry, "noConcentration", "No Concentration", false, prefix) || undefined;
        const spellNote = text(entry, "note", "Note", ITEM_LIMITS.spellNote, false, prefix);
        const cost = readCost(entry.cost, `${prefix}cost.`);
        return spellName && cost
          ? dropUndefined({ kind, spellId, name: spellName, source: spellSource, level, saveDc, attackBonus, timing, noConcentration, note: spellNote, cost }) : undefined;
      }
    }
  };
  const readWielder = (value: unknown, prefix: string): ItemWielder | undefined => {
    if (!isRecord(value)) {
      issue(prefix.slice(0, -1), "Say who the effect works for.");
      return undefined;
    }
    const classes = names(value, "classes", "Classes", ITEM_LIMITS.shortText, ITEM_LIMITS.list, true, prefix);
    if (classes?.length === 0) issue(`${prefix}classes`, "Name at least one class.");
    const alignment = choice(value, "alignment", "Alignment", ITEM_WIELDER_ALIGNMENTS, prefix);
    return classes?.length && alignment ? { classes, alignment } : undefined;
  };
  const readEffect = (entry: Record<string, unknown>, prefix: string): ItemEffect | undefined => {
    const rule = readRule(entry, prefix);
    const requires = isAbsent(entry.requires) ? undefined : choice(entry, "requires", "Requires", ITEM_EFFECT_REQUIREMENTS, prefix);
    const wielder = isAbsent(entry.wielder) ? undefined : readWielder(entry.wielder, `${prefix}wielder.`);
    if ((!isAbsent(entry.requires) && !requires) || (!isAbsent(entry.wielder) && !wielder)) return undefined;
    return rule && { ...rule, ...(requires ? { requires } : {}), ...(wielder ? { wielder } : {}) };
  };

  const details: ItemDetails = {};
  const raw = input.details;
  if (!isRecord(raw)) {
    issue("details", "Details must be an object.");
  } else {
    const prefix = "details.";
    const short = (key: string, label: string) => text(raw, key, label, ITEM_LIMITS.shortText, false, prefix);
    details.description = text(raw, "description", "Description", ITEM_LIMITS.description, false, prefix);
    details.wondrous = flag(raw, "wondrous", "Wondrous", false, prefix);
    if (raw.weaponCategory !== undefined) {
      if ((ITEM_WEAPON_CATEGORIES as readonly unknown[]).includes(raw.weaponCategory)) {
        details.weaponCategory = raw.weaponCategory as ItemWeaponCategory;
      } else issue("details.weaponCategory", "Weapon category must be simple or martial.");
    }
    if (raw.damage !== undefined) {
      if (!isRecord(raw.damage)) issue("details.damage", "Damage must be an object.");
      else {
        const dice = text(raw.damage, "dice", "Damage dice", ITEM_LIMITS.shortText, true, "details.damage.");
        const typeText = text(raw.damage, "type", "Damage type", ITEM_LIMITS.shortText, false, "details.damage.");
        const damageType = typeText === undefined ? undefined : term(vocabulary.damageType, typeText);
        if (typeText !== undefined && damageType === undefined) issue("details.damage.type", "Choose a damage type.");
        const versatileDice = text(raw.damage, "versatileDice", "Versatile damage", ITEM_LIMITS.shortText, false, "details.damage.");
        if (dice) details.damage = dropUndefined({ dice, type: damageType, versatileDice });
      }
    }
    details.range = short("range", "Range");
    const properties = names(raw, "properties", "Properties", ITEM_LIMITS.shortText, ITEM_LIMITS.list, false, prefix);
    details.properties = properties?.map((property, index) => {
      // A property may carry a short qualifier: "Two-Handed (unless mounted)".
      const qualifier = /^(.+?)(\s*\(.+\))$/.exec(property);
      const base = qualifier ? term(vocabulary.itemProperty, qualifier[1]) : undefined;
      const known = term(vocabulary.itemProperty, property) ?? (base && qualifier ? `${base}${qualifier[2]}` : undefined);
      if (known === undefined) issue(`details.properties.${index}`, `${property} is not an item property.`);
      return known ?? property;
    });
    details.mastery = names(raw, "mastery", "Mastery", ITEM_LIMITS.shortText, ITEM_LIMITS.list, false, prefix);
    details.armorClass = whole(raw, "armorClass", "Armor class", 0, ITEM_LIMITS.armorClass, prefix);
    details.strength = whole(raw, "strength", "Strength requirement", 1, ITEM_LIMITS.strength, prefix);
    details.stealthDisadvantage = flag(raw, "stealthDisadvantage", "Stealth disadvantage", false, prefix);
    details.bonusWeapon = short("bonusWeapon", "Weapon bonus");
    details.bonusAc = short("bonusAc", "AC bonus");
    details.charges = typeof raw.charges === "string"
      ? short("charges", "Charges formula")
      : whole(raw, "charges", "Charges", 0, ITEM_LIMITS.charges, prefix);
    details.recharge = short("recharge", "Recharge");
    details.rechargeAmount = short("rechargeAmount", "Recharge amount");
    if (raw.spells !== undefined) {
      if (!Array.isArray(raw.spells) || raw.spells.length > ITEM_LIMITS.list) {
        issue("details.spells", `Spells must be a list of at most ${ITEM_LIMITS.list} spells.`);
      } else {
        details.spells = raw.spells.flatMap((spell: unknown, index) => {
          if (!isRecord(spell)) {
            issue(`details.spells.${index}`, `Spell ${index + 1} must name a spell.`);
            return [];
          }
          const spellName = text(spell, "name", `Spell ${index + 1}`, ITEM_LIMITS.name, true, `details.spells.${index}.`);
          const spellSource = text(spell, "source", `Spell ${index + 1} source`, ITEM_LIMITS.source, false, `details.spells.${index}.`);
          return spellName ? [spellSource ? { name: spellName, source: spellSource } : { name: spellName }] : [];
        });
      }
    }
    if (raw.effects !== undefined) {
      if (!Array.isArray(raw.effects) || raw.effects.length > ITEM_LIMITS.effects) {
        issue("details.effects", `Effects must be a list of at most ${ITEM_LIMITS.effects} effects.`);
      } else {
        details.effects = raw.effects.flatMap((entry: unknown, index): ItemEffect[] => {
          const path = `details.effects.${index}`;
          if (!isRecord(entry)) {
            issue(path, `Effect ${index + 1} must be an object.`);
            return [];
          }
          const effect = readEffect(entry, `${path}.`);
          return effect ? [effect] : [];
        });
      }
    }
    if (raw.uses !== undefined) {
      const uses = validateItemUses(raw.uses, "details.uses");
      if (uses.ok) details.uses = uses.value;
      else issues.push(...uses.issues);
    }
  }

  if (issues.length > 0 || !name || !source || !rarity || requiresAttunement === undefined || !aliases) {
    return { ok: false, issues };
  }
  return {
    ok: true,
    value: dropUndefined({
      name, source, page, category, rarity, requiresAttunement, attunementNote, valueCp, weightLb, aliases, baseItemId,
      details: dropUndefined(details),
    }),
  };
}

function dropUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}
