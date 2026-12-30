import type { PcAbility, PcBuild, PcFeature } from "../../../../DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "../entity.js";
import type { SpellDefinition } from "./definitions.js";
import { useWords } from "./source.js";

/**
 * Features that change or add to a reviewed use, found in their own words. A sheet keeps their text and not their effect,
 * so this errs toward naming one too many: the use then goes to the existing tools rather than to a wrong amount.
 */

/** Mentions and table rows only name spells. The reviewed spell keeps its name. */
const plain = (text: string) => useWords(text.replace(/^\|.*$/gm, " ")
  .replace(/\{@spell ([^|{}]*)[^{}]*\}/gi, (_, name: string) => /^(?:mass )?(?:cure wounds|healing word)$/i.test(name.trim()) ? name.trim() : "§")
  .replace(/\bspell slots?\b|\bspell attacks?\b|\bMark of Healing\b/gi, " "));
const sentences = (text: string) => plain(text).split(/(?<=[.!?])\s+/);

const HEALS = /\b(?:restor(?:e|es|ed|ing)|regains?|heals?|healing)\b/i;
const HEALED = /\bhit points\b|\bheals? (?:a|an|you|the|each|one)\b|\bhealing\b/i;

/** The name alone says nothing about healing, so a feature that only grants the spell is not read as changing it. */
const HEALING_SPELL = /\b(?:Mass )?(?:Healing Word|Cure Wounds)\b/gi;

function changesHealingSpell(sentence: string, name: string) {
  const rest = sentence.replace(HEALING_SPELL, "§");
  return HEALS.test(rest) && HEALED.test(rest) && /\byour?\b/i.test(rest) && /\bspells?\b/i.test(rest)
    || /\bhealing roll\b|\broll\b[^.]*\brestore hit points\b/i.test(rest)
    || /\bcast\b[^.]*\bAbjuration\b/i.test(rest)
    || sentence.match(HEALING_SPELL)?.some(spell => spell.toLowerCase() === name.toLowerCase()) === true
      && /\b(?:rolls?|dice|die|additional|extra)\b/i.test(sentence);
}

/** Rerolling a die leaves a total the same dice can give, which is what the table enters. */
const keepsRange = (sentence: string) => /\breroll\b/i.test(sentence);

const texts = (feature: PcFeature) => [
  ...feature.paragraphs, ...feature.sourceParagraphs ?? [],
  ...feature.choices.flatMap(choice => choice.selections.flatMap(pick => pick.paragraphs ?? [])),
];
const named = (build: PcBuild, test: (sentence: string) => boolean, except?: PcFeature) => [...new Set(build.features
  .filter(feature => feature !== except && texts(feature).some(text => sentences(text).some(test)))
  .map(feature => feature.name))];

/** Features that change what a healing spell restores or does beside it. */
export const healingFeatures = (build: PcBuild, name: string) => named(build, sentence => changesHealingSpell(sentence, name) && !keepsRange(sentence));

/** Grave can change casting time or range. Jolt to Life and Defy Death can add healing or damage. */
export function stabilizationChanges(build: PcBuild) {
  return build.classes.some(row => /^(?:Grave(?: Domain)?|Reanimator)$/i.test(row.subclass?.name.trim() ?? "")) ||
    build.features.some(feature => /^(?:Circle of Mortality|Jolt to Life|Defy Death)$/i.test(feature.source.name.trim()) ||
      texts(feature).some(text => /\bspare the dying\b/i.test(useWords(text))));
}

/** A free grant, slot recovery or a different target set needs its own resolution. */
export function slotCastChanges(build: PcBuild, { key, level, resolution, ordinaryClass, checksCast }: SpellDefinition) {
  const buff = ordinaryClass && level > 0 && (resolution.kind === "buff" || resolution.kind === "tempHp" && !!resolution.lasting);
  if (!buff && !checksCast) return false;
  if (build.classes.some(row => row.origin.name === "Sorcerer" && /^Wild Magic(?: Sorcery)?$/i.test(row.subclass?.name.trim() ?? ""))) return true;
  return build.features.some(feature => {
    const name = feature.source.name.trim();
    if (/^(?:Wild Magic Surge|Tides of Chaos)$/i.test(name)) return true;
    if (level <= 4 && /^(?:Boon of )?Spell Recall$/i.test(name)) return true;
    if (/^xphb\/(?:mind-spike|true-seeing|comprehend-languages|speak-with-animals|detect-magic|detect-evil-and-good|detect-poison-and-disease|telepathy)$/.test(key) && /^Expert Divination$/i.test(name)) return true;
    if (key === "xphb/see-invisibility") return /^(?:Expert Divination|The Third Eye|Mark of Detection)$/i.test(name);
    if (key === "xphb/water-breathing" && /^Gift of the Depths$/i.test(name)) return true;
    return (key === "xphb/expeditious-retreat" || key === "xphb/water-breathing" || key === "xphb/water-walk" || key === "xphb/slow"
      || key === "xphb/blink" || key === "xphb/disintegrate" || key === "xphb/flesh-to-stone" || key === "xphb/gaseous-form" || key === "xphb/enhance-ability" || key === "xphb/stoneskin" || key === "xphb/alter-self" || key === "xphb/divine-favor")
      && /^(?:Empowered Transmutation|Transmutation Adept)$/i.test(name);
  });
}

/** A slotted Necromancy cast can heal another creature or trigger a surge. */
export function falseLifeChanges(build: PcBuild) {
  return build.classes.some(row => /^(?:Necromancer|Wild Magic(?: Sorcery)?)$/i.test(row.subclass?.name.trim() ?? "")) ||
    build.features.some(feature => /^(?:Necromancy Spellbook|Undead Vitality|Necromancy Adept|Wild Magic Surge|Tides of Chaos|Fiendish Vigor)$/i.test(feature.source.name.trim()) ||
      texts(feature).some(text => /\bcast\b[^.]*\b(?:Necromancy|False Life)\b|\b(?:additional|extra|more) temporary hit points\b/i.test(useWords(text))));
}

/** A feature that names the spell or adds to temporary HP changes what Armor of Agathys leaves. */
export const agathysChanges = (build: PcBuild) => build.features.some(feature => texts(feature).some(text =>
  /\bcast\b[^.]*\bArmor of Agathys\b|\b(?:additional|extra|more) temporary hit points\b/i.test(useWords(text))));

/** An Abjuration spell can also raise a ward, even when cast through another class. */
export function restorationChanges(build: PcBuild) {
  return build.classes.some(row => /^(?:Abjurer|School of Abjuration|Abjuration)$/i.test(row.subclass?.name.trim() ?? "")) ||
    build.features.some(feature => /^(?:Arcane Ward|Abjuration Adept|Protective Ward)$/i.test(feature.source.name.trim()) ||
      texts(feature).some(text => /\bcast\b[^.]*\bAbjuration\b|\bwhen(?:ever)? you cast (?:the )?Lesser Restoration\b/i.test(useWords(text))));
}

/** Features that add something for others or a move when Second Wind heals. Its own healing stays the same. */
export const secondWindFeatures = (build: PcBuild, wind: PcFeature) =>
  named(build, sentence => /\bwhen(?:ever)? you (?:use|activate) your Second Wind\b/i.test(sentence), wind);

const TYPES = /\b(?:acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)\b/i;
const SCHOOLS = /\b(?:abjuration|conjuration|divination|enchantment|evocation|illusion|necromancy|transmutation)\b/i;
const CHANGES = /\b(?:add|bonus|additional|extra|increases?|maximum damage|treat|ignores?|replace|change)\b/i;

/** Whether it changes what a spell of this damage type and school deals. Naming only other types or schools leaves it alone. */
function changesDamageSpell(sentence: string, type: RegExp, school: RegExp) {
  if (!/\bdamage\b/i.test(sentence) || TYPES.test(sentence) && !type.test(sentence) || SCHOOLS.test(sentence) && !school.test(sentence)) return false;
  if (/\byour?\b[^.]*\bspells?\b|\bspells?\b[^.]*\byour?\b|\bspell's damage\b/i.test(sentence) && CHANGES.test(sentence)) return true;
  // Alchemical Savant and Poisoner.
  if (/\bdamage roll that deals\b/i.test(sentence) && CHANGES.test(sentence)) return true;
  // Elemental Adept's second half, and Hexblade's Curse, which raises any damage roll.
  return /\btreat any 1\b/i.test(sentence)
    || /\bbonus to (?:your )?damage rolls?\b/i.test(sentence) && !/\b(?:weapons?|attacks?|melee|ranged|strength)\b/i.test(sentence);
}

/** Sculpt Spells and Careful Spell: a chosen creature that saves takes nothing. */
const sparesOnSave = (sentence: string) => /\bspells?\b/i.test(sentence) && /\btakes? no damage\b/i.test(sentence);

/** Genie's Wrath and the like add to any attack that hits, a spell's included and whatever the added type. */
const raisesAnyHit = (sentence: string, melee: boolean) => /\byou\b[^.]*\bhits?\b/i.test(sentence) && /\battack\b/i.test(sentence) && /\bdamage\b/i.test(sentence)
  && /\b(?:add|bonus|additional|extra)\b/i.test(sentence.replace(/\bproficiency bonus\b/gi, " "))
  && !/\b(?:weapons?|unarmed|strength|superiority|wild shape)\b/i.test(sentence)
  && !(melee ? /\branged\b/i : /\bmelee\b/i).test(sentence);

const DAMAGE_TYPES = {
  bludgeoning: /\bbludgeoning\b/i, cold: /\bcold\b/i, piercing: /\bpiercing\b/i, psychic: /\bpsychic\b/i,
  acid: /\bacid\b/i, radiant: /\bradiant\b/i, poison: /\bpoison\b/i,
  fire: /\bfire\b/i, force: /\bforce\b/i, lightning: /\blightning\b/i, thunder: /\bthunder\b/i, necrotic: /\bnecrotic\b/i,
};

/** Include separate riders even if the feature never names the spell or changes its damage roll. */
function damageRiders(build: PcBuild, type: keyof typeof DAMAGE_TYPES, changes: string[]) {
  for (const { name, source } of build.features) {
    const storm = (type === "lightning" || type === "thunder") && /\b(?:Destructive Wrath|Heart of the Storm)\b/i.test(name);
    const push = type === "lightning" && /\bThunderbolt Strike\b/i.test(name);
    const fire = type === "fire" && /\bHeart of Fire\b/i.test(name);
    const ignoresResistance = type === "necrotic" && /\bInescapable Destruction\b/i.test(name);
    const savant = (type === "acid" || type === "fire" || type === "poison" || type === "necrotic" && source.book !== "EFA") && /\bAlchemical Savant\b/i.test(name);
    if ((storm || push || fire || ignoresResistance || savant || /\bGrim Harvest\b/i.test(name)) && !changes.includes(name)) changes.push(name);
  }
  return changes;
}

/** Use the matching school and distinguish an attack rider from a change to a save. */
export function damageFeatures(build: PcBuild, type: keyof typeof DAMAGE_TYPES, { resolution, level, ...definition }: SpellDefinition) {
  const both = resolution.kind === "attackSave";
  const attack = both || resolution.kind === "attack" || resolution.kind === "attacks";
  const melee = attack && !both && !!resolution.melee;
  const cantrip = level === 0;
  // The damage type alone cannot distinguish Arms of Hadar from Inflict Wounds.
  const school = definition.school ? new RegExp(`\\b${definition.school}\\b`, "i")
    : type === "piercing" ? /\btransmutation\b/i : type === "psychic" ? /\benchantment\b/i
    : type === "necrotic" || type === "poison" ? /\bnecromancy\b/i : /\bevocation\b/i;
  const changes = named(build, sentence => {
    const rider = attack && raisesAnyHit(sentence, melee) || (both || !attack) && sparesOnSave(sentence);
    const changesCantrip = cantrip && /\bcantrips?\b/i.test(sentence) && /\bdamage\b/i.test(sentence)
      && (CHANGES.test(sentence) || /\b(?:half|also deal)\b/i.test(sentence));
    return (rider || changesCantrip || changesDamageSpell(sentence, DAMAGE_TYPES[type], school)) && !keepsRange(sentence);
  });
  // An optional rider can be described in a separate sentence from the cantrip that triggers it.
  if (cantrip) {
    for (const { name, source } of build.features) {
      const potent = /^(?:Potent Cantrip|Potent Spellcasting)$/i.test(name);
      const legacyStrike = source.book === "TCE" && name === "Blessed Strikes";
      if ((potent || legacyStrike) && !changes.includes(name)) changes.push(name);
    }
  }
  return damageRiders(build, type, changes);
}

/** Evasion, Avoidance and the like, in a stat block's words or a sheet's. */
const changesHalf = (sentence: string) => /\bsav(?:e|es|ing throws?)\b/i.test(sentence)
  && /\bhalf(?: the| as much)? damage\b/i.test(sentence) && /\bno damage\b/i.test(sentence) && !/\bspells?\b/i.test(sentence);
const EVASION = /^(?:leading )?evasion$/i;

/**
 * What a target has that changes the damage it takes from a save for half. A pass or a fail alone cannot say the result,
 * so such a target goes to the existing damage tools. For the GM only: a stat block's traits are private.
 */
export function halfDamageTraits({ traits = [] }: Pick<DnD5eEntityDetails, "traits">, ability: PcAbility, build?: PcBuild): string[] {
  const applies = (name: string, paragraphs: string[]) => {
    if (EVASION.test(name.trim())) return ability === "dex";
    if (/^(?:spell )?avoidance$/i.test(name.trim())) return true;
    return paragraphs.some(text => sentences(text).some(sentence => changesHalf(sentence)
      && (ability === "dex" || !/\bdexterity\b/i.test(sentence))));
  };
  const own = traits.filter(({ name, description }) => applies(name, [description])).map(row => row.name);
  for (const feature of build?.features ?? []) {
    if (applies(feature.name, texts(feature))) own.push(feature.name);
  }
  return [...new Set(own)];
}

/** A list of possible types still needs the GM's ruling. */
export function matchesType(creatureType: string | null | undefined, wanted: string): "yes" | "no" | "unknown" {
  const type = creatureType?.trim();
  if (!type || /\bor\b|[,/]/i.test(type)) return "unknown";
  if (type.toLowerCase() === wanted.toLowerCase()) return "yes";
  return new RegExp(`\\b${wanted}s?\\b`, "i").test(type) ? "unknown" : "no";
}
