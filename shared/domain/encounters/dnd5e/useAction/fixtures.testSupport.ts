import type {
  PcBuild, PcClass, PcFeature, PcFeatureId, PcManualPoolId, PcPlayState, PcSheet, PcSpell, PcSpellId, PcSpellSourceId,
} from "../../../../DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { initialPcBuild, initialPcPlayState, projectPcSheet } from "../pcSheet.js";
import { creatureUseEntries } from "./entries.js";
import { pcUseOffer } from "./sheet.js";
import type { UseCreature } from "./creature.js";
import type { UseOptionRecord, UseSpellRecord } from "./source.js";
import type { UseActor, UseBoard, UseIntent, UseParticipant, UsePayment, UseRolls, UseSource } from "./types.js";

// The revised wording as the import writes it (SRD 5.2), rule links included where it writes them.
const spells = {
  eldritchBlast: {
    id: 509, name: "Eldritch Blast", level: 0, range: "120 feet", duration: "Instantaneous", concentration: false,
    description: "You hurl a beam of crackling energy. Make a ranged spell attack against one creature or object in range. On a hit, the target takes 1d10 Force damage.",
    higherLevels: "The spell creates two beams at level 5, three beams at level 11, and four beams at level 17. You can direct the beams at the same target or at different ones. Make a separate attack roll for each beam.",
  },
  scorchingRay: {
    id: 510, name: "Scorching Ray", level: 2, range: "120 feet", duration: "Instantaneous", concentration: false,
    description: "You hurl three fiery rays. You can hurl them at one target within range or at several. Make a ranged spell attack for each ray. On a hit, the target takes 2d6 Fire damage.",
    higherLevels: "You create one additional ray for each spell slot level above 2.",
  },
  fireBolt: {
    id: 503, name: "Fire Bolt", level: 0, range: "120 feet", duration: "Instantaneous", concentration: false,
    description: "You hurl a mote of fire at a creature or an object within range. Make a ranged spell attack against the target. On a hit, the target takes 1d10 Fire damage. A flammable object hit by this spell starts burning if it isn't being worn or carried.",
    higherLevels: "The damage increases by 1d10 when you reach levels 5 (2d10), 11 (3d10), and 17 (4d10).",
  },
  sacredFlame: {
    id: 508, name: "Sacred Flame", level: 0, range: "60 feet", duration: "Instantaneous", concentration: false,
    description: "Flame-like radiance descends on a creature that you can see within range. The target must succeed on a Dexterity saving throw or take 1d8 Radiant damage. The target gains no benefit from Half Cover or Three-Quarters Cover for this save.",
    higherLevels: "The damage increases by 1d8 when you reach levels 5 (2d8), 11 (3d8), and 17 (4d8).",
  },
  massWord: {
    id: 506, name: "Mass Healing Word", level: 3, range: "60 feet", duration: "Instantaneous", concentration: false,
    description: "Up to six creatures of your choice that you can see within range regain Hit Points equal to 2d4 plus your spellcasting ability modifier.",
    higherLevels: "The healing increases by 1d4 for each spell slot level above 3.",
  },
  guidance: {
    id: 113, name: "Guidance", level: 0, range: "Touch", duration: "Concentration, up to 1 minute", concentration: true,
    description: "You touch a willing creature and choose a skill. Until the spell ends, the creature adds 1d4 to any ability check using the chosen skill.",
    higherLevels: undefined,
  },
  energy: {
    id: 114, name: "Protection from Energy", level: 3, range: "Touch", duration: "Concentration, up to 1 hour", concentration: true,
    description: "For the duration, the willing creature you touch has Resistance to one damage type of your choice: Acid, Cold, Fire, Lightning, or Thunder.",
    higherLevels: undefined,
  },
  bless: {
    id: 105, name: "Bless", level: 1, range: "30 feet", duration: "Concentration, up to 1 minute", concentration: true,
    description: "You bless up to three creatures within range. Whenever a target makes an attack roll or a saving throw before the spell ends, the target adds 1d4 to the attack roll or save.",
    higherLevels: "You can target one additional creature for each spell slot level above 1.",
  },
  cure: {
    id: 101, name: "Cure Wounds", level: 1, range: "Touch", duration: "Instantaneous", concentration: false,
    description: "A creature you touch regains a number of {@rule Hit Points|XPHB|term} equal to 2d8 plus your spellcasting ability modifier.",
    higherLevels: "The healing increases by 2d8 for each spell slot level above 1.",
  },
  word: {
    id: 108, name: "Healing Word", level: 1, range: "60 feet", duration: "Instantaneous", concentration: false,
    description: "A creature of your choice that you can see within range regains {@rule Hit Points|XPHB|term} equal to 2d4 plus your spellcasting ability modifier.",
    higherLevels: "The healing increases by 2d4 for each spell slot level above 1.",
  },
  fireball: {
    id: 102, name: "Fireball", level: 3, range: "150 feet", duration: "Instantaneous", concentration: false,
    description: "A bright streak flashes from you to a point you choose within range and then blossoms with a low roar into a fiery explosion. Each creature in a 20-foot-radius Sphere centered on that point makes a Dexterity saving throw, taking 8d6 Fire damage on a failed save or half as much damage on a successful one.\n\nFlammable objects in the area that aren't being worn or carried start burning.",
    higherLevels: "The damage increases by 1d6 for each spell slot level above 3.",
  },
  hands: {
    id: 106, name: "Burning Hands", level: 1, range: "Self (15-foot cone)", duration: "Instantaneous", concentration: false,
    description: "A thin sheet of flames shoots forth from you. Each creature in a 15-foot Cone makes a Dexterity saving throw, taking 3d6 Fire damage on a failed save or half as much damage on a successful one.\n\nFlammable objects in the Cone that aren't being worn or carried start burning.",
    higherLevels: "The damage increases by 1d6 for each spell slot level above 1.",
  },
  bolt: {
    id: 107, name: "Lightning Bolt", level: 3, range: "Self (100-foot line)", duration: "Instantaneous", concentration: false,
    description: "A stroke of lightning forming a 100-foot-long, 5-foot-wide Line blasts out from you in a direction you choose. Each creature in the Line makes a Dexterity saving throw, taking 8d6 Lightning damage on a failed save or half as much damage on a successful one.",
    higherLevels: "The damage increases by 1d6 for each spell slot level above 3.",
  },
  hold: {
    id: 103, name: "Hold Person", level: 2, range: "60 feet", duration: "Concentration, up to 1 minute", concentration: true,
    description: "Choose a Humanoid that you can see within range. The target must succeed on a Wisdom saving throw or have the {@condition Paralyzed|XPHB} condition for the duration. At the end of each of its turns, the target repeats the save, ending the spell on itself on a success.",
    higherLevels: "You can target one additional Humanoid for each spell slot level above 2.",
  },
  destructiveWave: {
    id: 110, name: "Destructive Wave", level: 5, range: "Self (30-foot emanation)", duration: "Instantaneous", concentration: false,
    description: "Stand-in text. The printed wording is not in the SRD.",
    higherLevels: undefined,
  },
  flameStrike: {
    id: 111, name: "Flame Strike", level: 5, range: "60 feet", duration: "Instantaneous", concentration: false,
    description: "A vertical column of brilliant fire roars down from above. Each creature in a 10-foot-radius, 40-foot-high Cylinder centered on a point within range makes a Dexterity saving throw, taking 5d6 Fire damage and 5d6 Radiant damage on a failed save or half as much damage on a successful one.",
    higherLevels: "The Fire damage and the Radiant damage increase by 1d6 for each spell slot level above 5.",
  },
  sunburst: {
    id: 112, name: "Sunburst", level: 8, range: "150 feet", duration: "Instantaneous", concentration: false,
    description: "Brilliant sunlight flashes in a 60-foot-radius Sphere centered on a point you choose within range. Each creature in the Sphere makes a Constitution saving throw. On a failed save, a creature takes 12d6 Radiant damage and has the Blinded condition for 1 minute. On a successful save, it takes half as much damage only.\n\nA creature Blinded by this spell makes another Constitution saving throw at the end of each of its turns, ending the effect on itself on a success.\n\nThis spell dispels Darkness in its area that was created by any spell.",
    higherLevels: undefined,
  },
  animalFriendship: {
    id: 113, name: "Animal Friendship", level: 1, range: "30 feet", duration: "24 hours", concentration: false,
    description: "Target a Beast that you can see within range. The target must succeed on a Wisdom saving throw or have the {@condition Charmed|XPHB} condition for the duration. If you or one of your allies deals damage to the target, the spell ends.",
    higherLevels: "You can target one additional Beast for each spell slot level above 1.",
  },
  banishment: {
    id: 114, name: "Banishment", level: 4, range: "30 feet", duration: "Concentration, up to 1 minute", concentration: true,
    description: "One creature that you can see within range must succeed on a Charisma saving throw or be transported to a harmless demiplane for the duration. While there, the target has the {@condition Incapacitated|XPHB} condition. When the spell ends, the target reappears in the space it left or in the nearest unoccupied space if that space is occupied.\n\nIf the target is an Aberration, a Celestial, an Elemental, a Fey, or a Fiend, the target doesn't return if the spell lasts for 1 minute. The target is instead transported to a random location on a plane (DM's choice) associated with its creature type.",
    higherLevels: "You can target one additional creature for each spell slot level above 4.",
  },
  // Stand-in text for the three healing spells: a test sets the definition's `text` to match.
  heal: {
    id: 118, name: "Heal", level: 6, range: "60 feet", duration: "Instantaneous", concentration: false,
    description: "Stand-in text. Heal one creature.", higherLevels: "Stand-in text.",
  },
  massHeal: {
    id: 119, name: "Mass Heal", level: 9, range: "60 feet", duration: "Instantaneous", concentration: false,
    description: "Stand-in text. Divide healing among creatures.", higherLevels: undefined,
  },
  powerWordHeal: {
    id: 120, name: "Power Word Heal", level: 9, range: "60 feet", duration: "Instantaneous", concentration: false,
    description: "Stand-in text. Heal one creature entirely.", higherLevels: undefined,
  },
  // Stand-in text for the next eight: a test sets the definition's `text` and components to match.
  fortify: {
    id: 121, name: "Power Word Fortify", level: 7, range: "60 feet", duration: "Instantaneous", concentration: false,
    description: "Stand-in text. Divide temporary Hit Points among creatures.", higherLevels: undefined,
  },
  windStrike: {
    id: 122, name: "Steel Wind Strike", level: 5, range: "30 feet", duration: "Instantaneous", concentration: false,
    description: "Stand-in text. Strike several creatures.", higherLevels: undefined,
  },
  orb: {
    id: 123, name: "Chromatic Orb", level: 1, range: "90 feet", duration: "Instantaneous", concentration: false,
    description: "Stand-in text. Hurl an orb of one type.", higherLevels: "Stand-in text.",
  },
  burst: {
    id: 124, name: "Sorcerous Burst", level: 0, range: "120 feet", duration: "Instantaneous", concentration: false,
    description: "Stand-in text. A burst of one type.", higherLevels: "Stand-in text.",
  },
  witchBolt: {
    id: 125, name: "Witch Bolt", level: 1, range: "60 feet", duration: "Concentration, up to 1 minute", concentration: true,
    description: "Stand-in text. A lasting arc.", higherLevels: "Stand-in text.",
  },
  acidArrow: {
    id: 126, name: "Melf's Acid Arrow", level: 2, range: "90 feet", duration: "Instantaneous", concentration: false,
    description: "Stand-in text. A splash of Acid now and later.", higherLevels: "Stand-in text.",
  },
  vampiricTouch: {
    id: 127, name: "Vampiric Touch", level: 3, range: "Self", duration: "Concentration, up to 1 minute", concentration: true,
    description: "Stand-in text. Harm that heals its caster.", higherLevels: "Stand-in text.",
  },
  iceKnife: {
    id: 128, name: "Ice Knife", level: 1, range: "60 feet", duration: "Instantaneous", concentration: false,
    description: "Stand-in text. One attack, then a save by everyone near it.", higherLevels: "Stand-in text.",
  },
  kill: {
    id: 129, name: "Power Word Kill", level: 9, range: "60 feet", duration: "Instantaneous", concentration: false,
    description: "Stand-in text. Ends a creature with few HP and hurts any other.",
  },
  stun: {
    id: 130, name: "Power Word Stun", level: 8, range: "60 feet", duration: "Instantaneous", concentration: false,
    description: "Stand-in text. Holds a creature with few HP and slows any other.",
  },
  vigor: {
    id: 133, name: "Arcane Vigor", level: 2, range: "Self", duration: "Instantaneous", concentration: false,
    description: "Stand-in text. Turns Hit Dice into healing.", higherLevels: "Stand-in text.",
  },
  dance: {
    id: 131, name: "Otto's Irresistible Dance", level: 6, range: "30 feet", duration: "Concentration, up to 1 minute", concentration: true,
    description: "Stand-in text. Makes one creature dance.",
  },
  stone: {
    id: 132, name: "Flesh to Stone", level: 6, range: "60 feet", duration: "Concentration, up to 1 minute", concentration: true,
    description: "Stand-in text. Slowly petrifies one creature.",
  },
  // Stand-in text for the next three: a test sets the definition's `text` to match.
  command: {
    id: 115, name: "Command", level: 1, range: "60 feet", duration: "Instantaneous", concentration: false,
    description: "Stand-in text. Speak one word to a creature.",
    higherLevels: "Stand-in text.",
  },
  calmEmotions: {
    id: 116, name: "Calm Emotions", level: 2, range: "60 feet", duration: "Concentration, up to 1 minute", concentration: true,
    description: "Stand-in text. Settle the Humanoids in an area.",
    higherLevels: undefined,
  },
  dominatePerson: {
    id: 117, name: "Dominate Person", level: 5, range: "60 feet", duration: "Concentration, up to 1 minute", concentration: true,
    description: "Stand-in text. Take control of a Humanoid.",
    higherLevels: "Stand-in text.",
  },
  ray: {
    id: 104, name: "Ray of Sickness", level: 1, range: "60 feet", duration: "Instantaneous", concentration: false,
    description: "You shoot a greenish ray at a creature within range. Make a ranged spell attack against the target. On a hit, the target takes 2d8 Poison damage and has the Poisoned condition until the end of your next turn.",
    higherLevels: "The damage increases by 1d8 for each spell slot level above 1.",
  },
};
export type SpellKey = keyof typeof spells;

export const spellRecord = (key: SpellKey, changes: Partial<UseSpellRecord> = {}): UseSpellRecord =>
  ({ ...spells[key], source: "XPHB", origin: "imported", castingTime: key === "word" || key === "massWord" || key === "vigor" ? "1 bonus action" : "1 action", ...changes });

/** The sheet's copy of one spell, as adding it from the Compendium stores it. */
export function sheetSpell(key: SpellKey, id: string, changes: Partial<PcSpell> = {}): PcSpell {
  const { id: spellId, name, source, level, castingTime, range, duration, concentration, description, higherLevels } = spellRecord(key);
  return {
    id: id as PcSpellId, spellId, name, source, level, availability: "alwaysPrepared", magic: { school: "abjuration", castingUnit: "action", damage: [] },
    details: {
      castingTime, range, duration, components: "V, S", ...(concentration && { concentration }),
      paragraphs: description.split("\n\n"), higherLevels: [higherLevels!],
    },
    ...changes,
  };
}

const windText = [
  "You have a limited well of physical and mental stamina that you can draw on. As a {@rule Bonus Action|XPHB|term}, you can use it to regain Hit Points equal to 1d10 plus your Fighter level.",
  "You can use this feature twice. You regain one expended use when you finish a Short Rest, and you regain all expended uses when you finish a Long Rest.",
  "When you reach certain Fighter levels, you gain more uses of this feature, as shown in the Second Wind column of the Fighter Features table.",
];
export const windRecord = (changes: Partial<UseOptionRecord> = {}): UseOptionRecord =>
  ({ id: 21, name: "Second Wind", source: "XPHB", origin: "imported", sections: windText.map(text => ({ text })), ...changes });

export const feature = (id: string, name: string, text: string, changes: Partial<PcFeature> = {}): PcFeature =>
  ({ id: id as PcFeatureId, name, source: { name }, category: "subclass", choices: [], paragraphs: [text], ...changes });

export const CLERIC = "cleric-list" as PcSpellSourceId;
export const WIZARD = "wizard-list" as PcSpellSourceId;
export const WIND = "wind" as PcFeatureId;
export const WIND_USES = "wind-uses" as PcManualPoolId;
export const PC = { instanceId: 1, templateId: 7 };

/** Mira: Cleric 5 (Wisdom +3), Wizard 1 (Intelligence +1) and Fighter 3, in the fight as instance 1. */
export function mira({ build: change, spent = {}, commands = ["cast", "spendPool"], instanceId = PC.instanceId }: {
  build?: (build: PcBuild) => void; spent?: PcPlayState["spent"]; commands?: PcSheet["context"]["capabilities"]["commands"]; instanceId?: number;
} = {}): PcSheet {
  const entity: DnD5eEntityDetails = {
    templateId: PC.templateId, name: "Mira", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 40, ac: 16,
    abilityScores: { str: 12, dex: 12, con: 12, int: 12, wis: 16, cha: 10 },
    speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
  };
  const klass = (name: string, catalogId: number, level: number, spellcasting: PcClass["spellcasting"]): PcClass =>
    ({ id: name.toLowerCase() as PcClass["id"], origin: { name, book: "XPHB", catalogId, choices: [] }, level, hitDie: 8, spellcasting });
  const build = initialPcBuild(entity);
  const fighter = klass("Fighter", 11, 3, "none");
  build.classes.push(klass("Cleric", 12, 5, "full"), klass("Wizard", 13, 1, "full"), fighter);
  build.spellSources.push(
    { id: CLERIC, origin: { name: "Cleric" }, classId: "cleric" as PcClass["id"], ability: "wis",
      spells: [sheetSpell("cure", "cure"), sheetSpell("fireball", "fireball"), sheetSpell("hold", "hold"), sheetSpell("ray", "ray"), sheetSpell("bless", "bless")] },
    { id: WIZARD, origin: { name: "Wizard" }, classId: "wizard" as PcClass["id"], ability: "int", spells: [sheetSpell("cure", "cure-2")] },
  );
  build.features.push({
    id: WIND, name: "Second Wind", source: { name: "Second Wind", book: "XPHB", catalogId: 21 }, category: "class", level: 1,
    classId: fighter.id, choices: [], paragraphs: windText, poolIds: [WIND_USES],
  });
  build.pools.push({
    id: WIND_USES, label: "Second Wind", capacity: 0, resourceKey: "second-wind", source: { name: "Fighter", book: "XPHB", catalogId: 11 },
    scaling: { kind: "fixed", amount: 2, classId: fighter.id }, recovery: [{ on: "long", kind: "all" }],
  });
  change?.(build);
  const vitals = { currentHp: 20, maxHp: 40, tempHp: 0, conditions: [], exhaustion: 0 };
  return {
    ...projectPcSheet({
      entity, build, play: { ...initialPcPlayState(), spent }, revisions: { build: 4, play: 9 },
      context: {
        campaignId: 3, capabilities: { editBuild: true, commands, liveActions: true },
        authority: {
          kind: "live", encounterId: 5, instanceId, operationVersion: 1, vitals,
          combat: { conditions: [], deathSaveSuccesses: 0, deathSaveFailures: 0, reactionUsed: false, isConcentrating: false },
        },
      },
    }),
    featureCatalog: { 21: { kind: "classFeature", origin: "imported" } },
  };
}

export const creature = (actions: [name: string, description: string, actionType?: string][], changes: Partial<UseCreature> = {}): UseCreature => ({
  templateId: 50, name: "Sentry", role: "creature", source: "XMM", imported: true, locallyEdited: false, origin: "imported", traits: [],
  actions: actions.map(([name, description, actionType = "action"]) => ({ name, description, actionType })), ...changes,
});

export const TENTACLES = "Constitution Saving Throw: DC 12, one creature the carrion crawler can see within 10 feet. Failure: The target has the Poisoned condition and repeats the save at the end of each of its turns, ending the effect on itself on a success. After 1 minute, it succeeds automatically. While Poisoned, the target has the Paralyzed condition.";
export const crawler = (text = TENTACLES, changes: Partial<UseCreature> = {}) =>
  creature([["Paralyzing Tentacles", text]], { name: "Carrion Crawler", ...changes });

const turn = { runId: "run", turnGeneration: 3, slotId: "actor:1" } as const;
export const participant = (instanceId: number, changes: Partial<UseParticipant> = {}): UseParticipant =>
  ({ instanceId, templateId: 100 + instanceId, inGrave: false, affiliation: "enemy", ...changes });

export function board(seat: UseBoard["seat"], others: UseParticipant[] = [], changes: Partial<UseBoard> = {}, actor: Partial<UseActor> = {}): UseBoard {
  const own: UseActor = { ...PC, inGrave: false, affiliation: "party", currentHp: 20, tempHp: 0, conditions: [], ...actor };
  return { seat, turn, actor: own, ownTurn: true, participants: [own, ...others], ...changes };
}

const blank = { version: 1, turn, actor: PC } as const;

/** The draft a client makes from the sheet's offer. */
export function sheetIntent(sheet: PcSheet, source: Exclude<UseSource, { kind: "creatureAction" }>, payment: UsePayment, rolls: UseRolls, targets: UseParticipant[] = []): UseIntent {
  const offer = pcUseOffer(sheet, source, { from: "sheet" });
  if ("code" in offer) throw new Error(offer.message);
  return { ...blank, definition: offer.definition, fingerprint: offer.fingerprint, source, payment, rolls, targets: targets.map(({ instanceId, templateId }) => ({ instanceId, templateId })) };
}

export function creatureIntent(from: UseCreature, rolls: UseRolls, targets: UseParticipant[], actor = { instanceId: 1, templateId: from.templateId }): UseIntent {
  const [entry] = creatureUseEntries(from);
  if (!entry.definition || !entry.fingerprint) throw new Error("The action is manual.");
  return { ...blank, actor, definition: entry.definition, fingerprint: entry.fingerprint, source: entry.source, payment: { kind: "none" }, rolls,
    targets: targets.map(({ instanceId, templateId }) => ({ instanceId, templateId })) };
}
