import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { familyName } from "../../pcSheet/features/familyNames.js";

export type OptionFact = { label: string; value: string };

/** A choice in words, without its label. */
export function choiceSummary(choice: PcCatalogChoice): string {
  switch (choice.kind) {
    case "ability":
    case "skill":
    case "proficiency":
      return `Choose ${choice.count} of ${choice.values.map(value => value.label).join(", ")}`;
    case "expertise":
      return `Expertise in ${choice.count} of ${choice.values.map(value => value.label).join(", ")} you are proficient in`;
    case "weightedAbility":
      return `Increase ${choice.values.map(value => value.label).join(", ")} by ${choice.distributions.map(entry => entry.map(weight => `+${weight}`).join("/")).join(" or ")}`;
    case "lineage":
    case "variant":
    case "catalog":
      return `Choose ${choice.count}: ${choice.options.map(option => option.name).join(", ") || "none visible"}`;
    case "feat":
    case "optionalFeature":
      return choice.kind === "feat" && !choice.filter.families.length ? `Choose ${choice.count} of any feat`
        : `Choose ${choice.count} from ${[...new Set(choice.filter.families.map(familyName))].join(", ")}`;
    case "spell":
      return `Choose ${choice.count} spell${choice.count === 1 ? "" : "s"}${choice.filter.levels ? ` of level ${choice.filter.levels.join(", ")}` : ""}${choice.filter.classes ? ` from the ${choice.filter.classes.join(", ")} list` : ""}`;
    case "manual":
      return choice.text;
  }
}

/** A class's multiclass training is asked for separately from its starting training, under the same words. */
export const choiceLabel = (choice: PcCatalogChoice) => "context" in choice && choice.context === "multiclass" ? `${choice.label} (multiclassing)` : choice.label;

export const ABILITY_WORDS: Record<string, string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};

/** The facts a player compares options by, read from the option's rules: a class's Hit Die, saves and so on. */
export function keyFacts({ metadata }: PcCatalogOptionDetail): OptionFact[] {
  const upper = (values: readonly string[]) => values.map(value => value.toUpperCase()).join(", ");
  const facts: OptionFact[] = [];
  if (metadata.hitDie) facts.push({ label: "Hit Die", value: `${metadata.hitDie.count === 1 ? "" : metadata.hitDie.count}d${metadata.hitDie.faces}` });
  if (metadata.primaryAbilities?.length) facts.push({ label: "Primary ability", value: upper(metadata.primaryAbilities) });
  if (metadata.savingThrows?.length) facts.push({ label: "Saving throws", value: upper(metadata.savingThrows) });
  const casting = metadata.spellcasting?.progression === "none" ? undefined : metadata.spellcasting?.ability ?? metadata.spellcastingAbility;
  if (casting) facts.push({ label: "Spellcasting", value: casting.toUpperCase() });
  if (metadata.subclassEntryLevel !== undefined) facts.push({ label: "Subclass", value: `Level ${metadata.subclassEntryLevel}` });
  const increases = (metadata.abilityIncreases ?? []).flatMap(({ ability, amount }) => {
    const name = ABILITY_WORDS[ability.trim().toLowerCase().slice(0, 3)];
    return name && amount !== 0 ? [`${name} ${amount > 0 ? "+" : "−"}${Math.abs(amount)}`] : [];
  });
  if (increases.length > 0) facts.push({ label: "Ability increase", value: increases.join(", ") });
  if (metadata.sizes?.length) facts.push({ label: "Size", value: metadata.sizes.join(" or ") });
  const speeds = Object.entries(metadata.speeds ?? {}).filter(([mode]) => !Object.hasOwn(metadata.speedBranches ?? {}, mode));
  if (speeds.length > 0) facts.push({ label: "Speed", value: speeds.map(([mode, feet]) => `${mode === "walk" ? "" : `${mode} `}${feet} ft.`).join(", ") });
  return facts;
}
