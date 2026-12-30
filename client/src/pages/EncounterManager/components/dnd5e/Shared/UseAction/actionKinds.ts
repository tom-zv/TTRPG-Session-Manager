import { PARALYZING_TENTACLES, spellDefinition } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import type { UseDefinitionKey, UseEntry, UseResolution, UseTableFact } from "shared/domain/encounters/dnd5e/useAction/types.js";

export const needsSlot = ({ source, definition }: UseEntry) =>
  source.kind === "pcSpell" && (!definition || spellDefinition(definition.key)?.level !== 0);

/** Which answers a definition asks for. */
export function actionKind(key: UseDefinitionKey): UseResolution["kind"] {
  if (key === PARALYZING_TENTACLES.key) return "save";
  if (key === "xmm/printed-attack") return "attack";
  return spellDefinition(key)?.resolution.kind ?? "heal";
}

export function concentrates(key: UseDefinitionKey) {
  const resolution = spellDefinition(key)?.resolution;
  return !!resolution && resolution.kind !== "heal" && !!resolution.lasting?.concentration;
}

export const actionName = (key: UseDefinitionKey) =>
  spellDefinition(key)?.name ?? (key === PARALYZING_TENTACLES.key ? PARALYZING_TENTACLES.name : "Action");

/** How long it lasts and when it is checked again, for the table to read before it commits. */
const LASTING: Partial<Record<UseDefinitionKey, string>> = {
  "xphb/blindness-deafness": "Up to 1 minute, no concentration. Each affected target repeats the CON save at the end of each of its turns. A success ends it for that target.",
  "xphb/hold-person": "Concentration, up to 1 minute. Each affected target is Paralyzed and repeats the Wisdom save at the end of each of its turns.",
  "xphb/ray-of-sickness": "A hit leaves the target Poisoned until the end of the caster’s next turn. No second save.",
  "xmm/carrion-crawler/paralyzing-tentacles": "A failure leaves the target Poisoned, and Paralyzed while Poisoned. It repeats the save at the end of each of its turns and succeeds after 1 minute.",
  "xphb/bless": "Concentration, up to 1 minute.",
};
export const lastingNote = (key: UseDefinitionKey) => LASTING[key];

const FACTS: Record<UseTableFact, string> = {
  touch: "touch", range: "range", sight: "sight", area: "who is in the area", humanoid: "that each is a Humanoid", beast: "that each is a Beast",
};
export const tableFacts = (facts: readonly UseTableFact[]) =>
  facts.length ? `Check at the table: ${facts.map(fact => FACTS[fact]).join(", ")}.` : undefined;

/** What a preview says of a target that takes a lasting effect with no condition to name. */
export function affectedLabel(key: UseDefinitionKey, name: string) {
  switch (key) {
    case "xphb/guiding-bolt": return "Advantage on next attack against target";
    case "xphb/shocking-grasp": return "No Opportunity Attacks";
    case "xphb/witch-bolt":
    case "xphb/vampiric-touch": return "Concentration starts";
    case "xphb/melfs-acid-arrow": return "More Acid at the end of its next turn";
    case "xphb/arms-of-hadar": return "No Reactions";
    case "xphb/blade-ward": return "−1d4 on incoming attack rolls";
    case "xphb/bless": return `+1d4 from ${name}`;
    case "xphb/ray-of-frost": return "Speed −10 ft";
    case "xphb/starry-wisp": return "Dim Light · No Invisible benefits";
    case "xphb/synaptic-static": return "−1d6 on attacks, checks and concentration saves";
    case "xphb/mind-spike": return "Location known to the caster";
    case "xphb/faerie-fire": return "Outlined · No Invisible benefits";
    case "xphb/slow": return "Slowed";
    case "xphb/confusion": return "Confused";
    case "xphb/banishment": return "Banished";
    case "xphb/protection-from-poison": return "Protected against poison";
    case "xphb/invisibility":
    case "xphb/greater-invisibility": return "Invisible";
    case "xphb/mind-blank": return "Immune to Psychic damage and Charmed";
    case "xphb/freedom-of-movement": return "Moves freely";
    case "xphb/death-ward": return "Warded once at 0 HP";
    case "xphb/gaseous-form": return "Gaseous Form";
    case "xphb/mage-armor": return "Base AC 13 + Dex";
    case "xphb/chill-touch": return "Can’t regain HP";
    case "xphb/vicious-mockery": return "Disadvantage on next attack";
    default: return `Affected by ${name}`;
  }
}

/** The same for a target that saved, where a success leaves something too. */
export function passedLabel(key: UseDefinitionKey, name: string) {
  switch (key) {
    case "xphb/ottos-irresistible-dance": return "Dances until the end of its next turn";
    case "xphb/flesh-to-stone": return "Speed 0 until the start of the caster’s next turn";
    default: return `Affected by ${name}`;
  }
}

export const conditionList = (conditions: readonly string[]) =>
  conditions.map(name => name[0].toUpperCase() + name.slice(1)).join(" and ");
