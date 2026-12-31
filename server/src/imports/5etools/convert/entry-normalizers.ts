import type { EntityActionDB, EntityTraitDB } from "src/api/compendium/entities/dnd5e/types.js";
import type { FiveEToolsMonster } from "./types.js";
import { asArray, asString, fitField, isRecord, titleCase } from "./primitives.js";
import { render5eToolsText, renderEntry, renderEntryBlocks, renderEntryList, type RenderOptions } from "./text-renderer.js";
import { walkStrings } from "./copy.js";
import { ENTITY_LIMITS } from "shared/domain/encounters/dnd5e/entityValidation.js";

const NAME_LENGTH = ENTITY_LIMITS.entryName;

export function normalizeActions(monster: FiveEToolsMonster, traits: EntityTraitDB[], text: RenderOptions, warnings: string[]): EntityActionDB[] {
  // `heading` is the section's title in the book and on the card. It names text that belongs to the
  // whole section: a limit on reactions, when mythic actions unlock, a lair's intro and list.
  const actionSections: Array<{ field: string; actionType: string; heading: string }> = [
    { field: "action", actionType: "action", heading: "Actions" },
    { field: "bonus", actionType: "bonus action", heading: "Bonus Actions" },
    { field: "reaction", actionType: "reaction", heading: "Reactions" },
    { field: "legendary", actionType: "legendary", heading: "Legendary Actions" },
    { field: "mythic", actionType: "mythic", heading: "Mythic Actions" },
  ];

  const actions: EntityActionDB[] = [];
  const add = (name: string, description: string, actionType: string) => {
    actions.push({ name, description, action_type: actionType, sort_order: actions.length });
  };
  for (const { field, actionType, heading } of actionSections) {
    // The legendary header is a field of its own.
    const header = field === "legendary" ? "" : sectionHeader(monster, field, traits, text);
    if (header) add(heading, header, actionType);
    for (const entry of normalizeNamedEntries(monster[field], field, text, warnings)) {
      add(entry.name || heading, entry.description, actionType);
    }
  }

  const encounter = renderBlocks(monster.mythicEncounter, text, warnings);
  if (encounter) {
    const title = `${render5eToolsText(asString(monster.name) ?? "This Creature")} as a Mythic Encounter`;
    add(fitField(title, NAME_LENGTH, "mythic encounter name", warnings), encounter, "mythic");
  }
  for (const [field, actionType, heading] of [["lairActions", "lair", "Lair Actions"], ["regionalEffects", "regional", "Regional Effects"]]) {
    const rules = renderBlocks(monster[field], text, warnings);
    if (rules) add(heading, rules, actionType);
  }
  return actions;
}

// `reactionHeader` and `reactionNote` stand under the section's title, before its entries.
function sectionHeader(monster: FiveEToolsMonster, field: string, traits: EntityTraitDB[], text: RenderOptions): string {
  return [monster[`${field}Header`], monster[`${field}Note`]]
    .flatMap(value => renderEntryList(value, text))
    .filter(line => !traits.some(trait => trait.description.includes(line)))
    .join("\n");
}

/** Each variant box as a trait: its paragraphs, lists and tables in printed order. */
export function normalizeVariants(value: unknown, text: RenderOptions, warnings: string[]): Array<Pick<EntityTraitDB, "name" | "description">> {
  return asArray(value).filter(isRecord).map(box => ({
    name: fitField(`Variant: ${render5eToolsText(asString(box.name) ?? "Untitled")}`, NAME_LENGTH, "variant name", warnings),
    description: renderBlocks(box.entries, text, warnings),
  }));
}

// Wrappers that only group what they hold, under names the block renderer does not know.
const WRAPPERS = new Set(["variant", "variantInner", "variantSub", "insetReadaloud"]);

/**
 * Entries as rich text blocks, for the boxes and group texts that hold lists and tables. The stat
 * block card prints an entry as running text, so the bold marks of a lead-in would show as asterisks:
 * the lead-in stays, without them.
 */
function renderBlocks(value: unknown, text: RenderOptions, warnings: string[]): string {
  return renderEntryBlocks(asArray(unwrap(value)), { text, label: {}, warnings, complete: true })
    .replace(/^(- )?\*\*(.+?)\*\*/gm, "$1$2");
}

function unwrap(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(unwrap);
  if (!isRecord(value)) return value;
  const entry = Object.fromEntries(Object.entries(value).map(([key, child]) => [key, unwrap(child)]));
  return typeof entry.type === "string" && WRAPPERS.has(entry.type) ? { ...entry, type: "entries" } : entry;
}

// Upstream writes a summon's damage for its own dice roller: "{@damage 1d8 + 3 + summonSpellLevel}",
// or an expression with the printed dice behind a pipe, "{@damage (summonSpellLevel - 4)d4 + 3|1d4 + 3}".
const SPELL_LEVEL_DICE = /\{@(damage|dice) ([^{}|]*\bsummonSpellLevel\b[^{}|]*)(?:\|([^{}|]*))?\}/g;

/** The creature with the words the book prints in place of upstream's variable names. */
export function withPrintedDice(monster: FiveEToolsMonster): FiveEToolsMonster {
  return walkStrings(monster, text => text.replace(SPELL_LEVEL_DICE, (_match, tag: string, dice: string, printed?: string) =>
    `{@${tag} ${printed || dice.replaceAll("summonSpellLevel", "the spell's level")}}`)) as FiveEToolsMonster;
}

export function normalizeNamedEntries(value: unknown, fieldName: string, text: RenderOptions, warnings: string[]): EntityTraitDB[] {
  return asArray(value).map((entry, index) => {
    if (isRecord(entry)) {
      return {
        name: fitField(render5eToolsText(asString(entry.name) ?? titleCase(fieldName)), NAME_LENGTH, `${fieldName} name`, warnings),
        description: renderEntryList(entry.entries ?? entry.entry, text).join("\n"),
        sort_order: index,
      };
    }

    return {
      name: fitField(titleCase(fieldName), NAME_LENGTH, `${fieldName} name`, warnings),
      description: renderEntry(entry, text),
      sort_order: index,
    };
  }).filter(entry => entry.description.length > 0 || entry.name.length > 0);
}

const NUMBERS: Readonly<Record<string, number>> = { two: 2, three: 3, four: 4, five: 5 };

/** "Can take up to three reactions per round", wherever the stat block says it. A reaction on every turn is no number. */
export function printedReactions({ traits = [], actions = [] }: { traits?: EntityTraitDB[]; actions?: EntityActionDB[] }): { reactions?: number } {
  const [, number] = /\bcan take (?:up to )?(two|three|four|five) reactions per round\b/i.exec([...traits, ...actions].map(row => row.description).join("\n")) ?? [];
  return number ? { reactions: NUMBERS[number.toLowerCase()] } : {};
}
