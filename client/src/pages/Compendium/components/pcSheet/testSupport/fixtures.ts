// Synthetic PC sheets for component tests and local harnesses. Derived values come from step 01's
// projection (`projectPcSheet`), never from hand-written totals. Step 09 appends; 10 and 11 import.
import type {
  PcAttackId, PcBuild, PcClassId, PcConditionId, PcFeatureId, PcManualPoolId, PcPlayState, PcSheet, PcSheetCommandKind,
  PcSheetContext, PcSpellId, PcSpellSourceId, PcArmorId,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { initialPcPlayState, projectPcSheet, type PcSheetInput } from "shared/domain/encounters/dnd5e/pcSheet.js";

export const ALL_PC_COMMANDS: PcSheetCommandKind[] = [
  "setHp", "setPrepared", "spendPool", "restorePool", "correctPool", "cast", "rest",
  "setTempHp", "setConditions", "setExhaustion", "setInspiration", "setXp", "addCoin", "spendCoin",
  "consumeItem", "spendCharge", "setCharges", "endAttunement", "attune", "refreshOrigin",
];

const LIVE_BLOCKED: PcSheetCommandKind[] = ["setHp", "setTempHp", "setConditions", "setExhaustion", "rest"];

export const persistentContext = (patch: Partial<PcSheetContext["capabilities"]> = {}): PcSheetContext => ({
  campaignId: 1,
  authority: { kind: "persistent" },
  capabilities: { editBuild: true, commands: [...ALL_PC_COMMANDS], liveActions: false, ...patch },
});

/** A viewer who may read but not change anything. */
export const readOnlyContext = (): PcSheetContext => persistentContext({ editBuild: false, commands: [] });

/** A GM's context: every player command, and granting levels (`contextFor` gives `grantLevel` to a GM only). */
export const gmContext = (patch: Partial<PcSheetContext["capabilities"]> = {}): PcSheetContext =>
  persistentContext({ commands: [...ALL_PC_COMMANDS, "grantLevel"], ...patch });

/** Rebuilds a sheet from its stored parts, e.g. after a test changes the build or play state. */
export function reprojectSheet(sheet: PcSheet, patch: Partial<Omit<PcSheetInput, "entity">> & { entity?: DnD5eEntityDetails } = {}): PcSheet {
  return projectPcSheet({
    entity: sheet.entity,
    build: sheet.build,
    play: sheet.play,
    currentHp: sheet.context.authority.kind === "persistent" ? sheet.vitals.currentHp : undefined,
    inventory: sheet.inventory.items,
    revisions: sheet.revisions,
    context: sheet.context,
    ...patch,
  });
}

/**
 * A build whose Origin has nothing left to choose (D17): a background and a species from a book (neither typed nor
 * linked, so they ask nothing more), and Common with two languages. For tests that count what the levels leave open.
 */
export const withFinishedOrigin = (build: PcBuild): PcBuild => ({
  ...build, background: { name: "Sage", book: "XPHB" }, species: { name: "Elf", book: "XPHB" },
  training: { ...build.training, languages: ["Common", "Elvish", "Draconic"] },
});

/** The sheet with levels granted up to `level`: a level is available when it is above the total. */
export const withGrantedLevel = (sheet: PcSheet, level: number): PcSheet =>
  reprojectSheet(sheet, { play: { ...sheet.play, grantedLevel: level } });

const classId = (value: string) => value as PcClassId;
const featureId = (value: string) => value as PcFeatureId;
const attackId = (value: string) => value as PcAttackId;
const sourceId = (value: string) => value as PcSpellSourceId;
const spellId = (value: string) => value as PcSpellId;
const poolId = (value: string) => value as PcManualPoolId;

export const NERIS_IDS = {
  wizard: classId("wizard"),
  warlock: classId("warlock"),
  wizardSource: sourceId("wizard-spells"),
  warlockSource: sourceId("warlock-spells"),
  initiateSource: sourceId("magic-initiate-spells"),
  fireBolt: spellId("fire-bolt"),
  burningHands: spellId("burning-hands"),
  shield: spellId("shield"),
  mistyStep: spellId("misty-step"),
  detectMagic: spellId("detect-magic"),
  eldritchBlast: spellId("eldritch-blast"),
  hex: spellId("hex"),
  findFamiliar: spellId("find-familiar"),
  magicalCunningPool: poolId("magical-cunning"),
  initiatePool: poolId("magic-initiate"),
  magicalCunning: featureId("magical-cunning"),
  magicInitiate: featureId("magic-initiate-wizard"),
  arcaneRecovery: featureId("arcane-recovery"),
} as const;

const nerisEntity: DnD5eEntityDetails = {
  templateId: 101,
  name: "Neris Voss",
  createdAt: "2026-01-01T00:00:00.000Z",
  role: "pc",
  ac: 12,
  hp: 40,
  speeds: { walk: 30 },
  size: "medium",
  alignment: "Neutral Good",
  abilityScores: { str: 8, dex: 14, con: 14, int: 18, wis: 12, cha: 14 },
  senses: ["Darkvision 60 ft", "Devil's Sight 120 ft"],
  languages: ["Common", "Elvish", "Draconic"],
  traits: [{ name: "Ink-Stained Familiar", description: "A legacy note: Neris's familiar leaves inky pawprints on every page it crosses." }],
  source: "homebrew",
  imported: false,
  locallyEdited: true,
};

const N = NERIS_IDS;

const nerisBuild: PcBuild = {
  version: 1,
  startingClassId: N.wizard,
  classes: [
    { id: N.wizard, origin: { name: "Wizard" }, subclass: { name: "Evoker" }, level: 4, hitDie: 6, rulesClass: "wizard" },
    { id: N.warlock, origin: { name: "Warlock" }, level: 2, hitDie: 8, rulesClass: "warlock" },
  ],
  species: { name: "Elf" },
  lineage: "High Elf",
  background: { name: "Sage" },
  advancement: "xp",
  training: {
    armor: [],
    weapons: ["Simple weapons"],
    tools: ["Calligrapher's Supplies"],
    languages: ["Common", "Elvish", "Draconic"],
  },
  story: {
    alignment: "Neutral Good",
    appearance: "Ink on her fingers, silver threads braided through dark hair.",
    personality: "Asks one more question than is polite.",
    backstory: "Apprenticed to the archive at Lirendel.\n\nMade a pact to read a book that should not exist.",
  },
  features: [
    {
      id: N.arcaneRecovery, name: "Arcane Recovery", source: { name: "Wizard" }, category: "class", level: 1, choices: [],
      paragraphs: ["After a short rest, recover expended Spellcasting slots with a combined level of up to half your Wizard level, rounded up. Once per long rest."],
      poolIds: [`arcane-recovery:${N.wizard}`],
    },
    {
      id: featureId("potent-cantrip"), name: "Potent Cantrip", source: { name: "Evoker" }, category: "subclass", level: 3, choices: [],
      paragraphs: ["Damaging cantrips deal half damage on a miss or a successful save."],
    },
    {
      id: N.magicalCunning, name: "Magical Cunning", source: { name: "Warlock" }, category: "class", level: 2, choices: [],
      timing: "other", actionLabel: "1-minute rite",
      paragraphs: ["Perform a 1-minute rite to regain half your expended Pact Magic slots, rounded up. Once per long rest."],
      poolIds: [N.magicalCunningPool],
    },
    {
      id: featureId("eldritch-invocations"), name: "Eldritch Invocations", source: { name: "Warlock" }, category: "class", level: 1,
      choices: [{ key: "invocations", selections: [
        { key: "devils-sight", label: "Devil's Sight" },
        { key: "eldritch-mind", label: "Eldritch Mind" },
      ] }],
      paragraphs: ["You gain eldritch invocations of your choice."],
    },
    {
      id: featureId("elven-lineage"), name: "Elven Lineage", source: { name: "Elf" }, category: "species", choices: [],
      paragraphs: ["High Elf: you know Prestidigitation, and your lineage spells use Intelligence."],
    },
    {
      id: featureId("fey-ancestry"), name: "Fey Ancestry", source: { name: "Elf" }, category: "species", choices: [],
      paragraphs: ["You have Advantage on saving throws you make to avoid or end the Charmed condition."],
    },
    {
      id: N.magicInitiate, name: "Magic Initiate (Wizard)", source: { name: "Sage" }, category: "feat", choices: [
        { key: "spell", selections: [{ key: "find-familiar", label: "Find Familiar" }] },
      ],
      paragraphs: ["Granted by Sage. You learn two Wizard cantrips and one level 1 Wizard spell, which you can cast once without a slot per long rest. Intelligence is your spellcasting ability for them."],
      poolIds: [N.initiatePool],
    },
    {
      id: featureId("skill-expert"), name: "Skill Expert", source: { name: "Feat" }, category: "feat", level: 4, choices: [],
      paragraphs: ["Intelligence +1, Stealth proficiency, Arcana Expertise."],
    },
  ],
  spellSources: [
    {
      id: N.wizardSource, origin: { name: "Wizard" }, classId: N.wizard, ability: "int", ritualFromSpellbook: true,
      spells: [
        { id: N.fireBolt, name: "Fire Bolt", level: 0, availability: "learned" },
        { id: N.shield, name: "Shield", level: 1, availability: "preparable", inSpellbook: true },
        { id: N.burningHands, name: "Burning Hands", level: 1, availability: "preparable", inSpellbook: true },
        { id: N.detectMagic, name: "Detect Magic", level: 1, availability: "preparable", inSpellbook: true, ritual: true },
        { id: N.mistyStep, name: "Misty Step", level: 2, availability: "preparable", inSpellbook: true },
      ],
    },
    {
      id: N.warlockSource, origin: { name: "Warlock" }, classId: N.warlock, ability: "cha",
      spells: [
        { id: N.eldritchBlast, name: "Eldritch Blast", level: 0, availability: "learned" },
        { id: N.hex, name: "Hex", level: 1, availability: "learned" },
      ],
    },
    {
      id: N.initiateSource, origin: { name: "Magic Initiate (Wizard)" }, featureId: N.magicInitiate, ability: "int",
      spells: [{ id: N.findFamiliar, name: "Find Familiar", level: 1, availability: "alwaysPrepared", withSlot: true, freeUsePoolId: N.initiatePool, ritual: true }],
    },
  ],
  pools: [
    { id: N.magicalCunningPool, label: "Magical Cunning", capacity: 1, source: { name: "Warlock" }, recovery: [{ on: "long", kind: "all" }] },
    { id: N.initiatePool, label: "Magic Initiate free cast", capacity: 1, source: { name: "Sage" }, recovery: [{ on: "long", kind: "all" }] },
  ],
  attacks: [
    {
      id: attackId("attack-fire-bolt"), name: "Fire Bolt", timing: "action",
      roll: { kind: "spell", sourceId: N.wizardSource, spellId: N.fireBolt, roll: "attack" },
      damage: [{ type: "fire", dice: { count: 1, sides: 10, cantripScaling: "dice" } }], range: "120 ft",
    },
    {
      id: attackId("attack-eldritch-blast"), name: "Eldritch Blast", timing: "action",
      roll: { kind: "spell", sourceId: N.warlockSource, spellId: N.eldritchBlast, roll: "attack" },
      damage: [{ type: "force", dice: { count: 1, sides: 10, cantripScaling: "beams" } }], range: "120 ft",
    },
    {
      id: attackId("attack-dagger"), name: "Dagger", timing: "action",
      roll: { kind: "attack", ability: "dex", proficient: true },
      damage: [{ type: "piercing", dice: { count: 1, sides: 4 }, ability: "dex" }],
      range: "Melee 5 ft or 20/60 ft", mastery: "Nick", properties: ["Finesse", "Light", "Thrown"],
    },
    {
      id: attackId("attack-burning-hands"), name: "Burning Hands", timing: "action",
      roll: { kind: "spell", sourceId: N.wizardSource, spellId: N.burningHands, roll: "save" },
      damage: [{ type: "fire", dice: { count: 3, sides: 6 } }], range: "15-ft cone",
    },
  ],
  skills: {
    arcana: { rank: "expertise" },
    history: { rank: "proficient" },
    investigation: { rank: "proficient" },
    insight: { rank: "proficient" },
    stealth: { rank: "proficient" },
  },
  saves: { int: { rank: "proficient" }, wis: { rank: "proficient" } },
  armor: {
    options: [{ id: "mage-armor" as PcArmorId, label: "Mage Armor", base: 13, ability: "dex" }],
    selectedId: "mage-armor" as PcArmorId,
  },
};

const nerisPlay: PcPlayState = {
  ...initialPcPlayState(),
  xp: 14_000,
  inspired: true,
  tempHp: 4,
  preparedSpellIds: [N.shield, N.burningHands, N.detectMagic, N.mistyStep],
  spent: { "slot:1": 1, "slot:2": 2, [`pact:${N.warlock}`]: 1, [N.magicalCunningPool]: 1 },
  coins: { cp: 12, sp: 30, ep: 2, gp: 48, pp: 1 },
};

/** The prototype character: Wizard 4 / Warlock 2, 29/40 HP + 4 temp, slots L1 3/4, L2 1/3, Pact 1/2. */
export const nerisVoss: PcSheet = projectPcSheet({
  entity: nerisEntity,
  build: nerisBuild,
  play: nerisPlay,
  currentHp: 29,
  revisions: { build: 3, play: 12, inventory: 2 },
  context: persistentContext(),
});

/** Neris while her first copy is bound to a running encounter the viewer can see. */
export const BOUND_ENCOUNTER_NAME = "Ambush at the ford";
export const boundNeris: PcSheet = projectPcSheet({
  entity: nerisEntity,
  build: nerisBuild,
  play: { ...nerisPlay, exhaustion: 1, conditions: [{ id: "blessed" as PcConditionId, name: "Blessed", expiresOn: "long" }] },
  revisions: { build: 3, play: 12, inventory: 2 },
  context: {
    campaignId: 1,
    authority: {
      kind: "live", encounterId: 7, instanceId: 3, operationVersion: 41,
      vitals: { currentHp: 22, maxHp: 40, tempHp: 0, exhaustion: 1, conditions: [{ id: "blessed" as PcConditionId, name: "Blessed", expiresOn: "long" }] },
      combat: {
        conditions: [{ name: "Prone", duration: null, startedOnRound: 2 }],
        deathSaveSuccesses: 0, deathSaveFailures: 0, reactionUsed: true, isConcentrating: true,
      },
    },
    capabilities: { editBuild: true, commands: ALL_PC_COMMANDS.filter(kind => !LIVE_BLOCKED.includes(kind)), liveActions: true },
  },
});

/** A PC saved before structured sheets: no extension, defaults projected by step 01. */
export const legacyPc: PcSheet = projectPcSheet({
  entity: {
    templateId: 102,
    name: "Old Bram",
    createdAt: "2025-03-01T00:00:00.000Z",
    role: "pc",
    ac: 16,
    hp: 31,
    speeds: { walk: 25, swim: 25 },
    size: "medium",
    alignment: "Lawful Neutral",
    abilityScores: { str: 16, dex: 10, con: 15, int: 9, wis: 13, cha: 11 },
    skills: { athletics: "+5", perception: "+3", "Smithing lore": "+4" },
    saves: { str: "+5", con: "+4" },
    passivePerception: 13,
    resistances: [{ damageType: "poison" }, { damageType: "fire", conditionNote: "while wearing the ember cloak" }],
    traits: [{ name: "Dwarven Resilience", description: "Advantage on saves against poison." }],
    actions: [{ name: "Warhammer", description: "Melee Weapon Attack: +5 to hit, 1d8 + 3 bludgeoning.", actionType: "action" }],
    source: "homebrew",
    imported: false,
    locallyEdited: true,
  },
  currentHp: 31,
  context: persistentContext(),
});

/** A Wizard 1 with no features, spells or pools beyond the class defaults. */
export const emptyCaster: PcSheet = projectPcSheet({
  entity: {
    templateId: 103,
    name: "Tamsin Reed",
    createdAt: "2026-02-01T00:00:00.000Z",
    role: "pc",
    ac: 11,
    hp: 7,
    speeds: { walk: 30 },
    size: "small",
    alignment: "",
    abilityScores: { str: 9, dex: 12, con: 13, int: 16, wis: 11, cha: 10 },
    source: "homebrew",
    imported: false,
    locallyEdited: true,
  },
  build: {
    version: 1,
    classes: [{ id: classId("wizard"), origin: { name: "Wizard" }, level: 1, hitDie: 6, rulesClass: "wizard" }],
    advancement: "milestone",
    training: { armor: [], weapons: [], tools: [], languages: [] },
    story: {},
    features: [],
    spellSources: [],
    pools: [],
    attacks: [],
    skills: {},
    saves: {},
    armor: { options: [] },
  },
  currentHp: 7,
  context: persistentContext(),
});

// ---- Step 09: spell-heavy, gear-heavy and attunement-full sheets, catalog-linked features. ----

const itemRow = (rowId: string, name: string, quantity: number, extra: Partial<PcSheet["inventory"]["items"][number]> = {}) =>
  ({ rowId, name, quantity, ...extra });

/** Neris with two more Wizard spells and a Wizard preparation limit of 4, already reached. */
export const SPELL_HEAVY_IDS = {
  magicMissile: spellId("magic-missile"),
  sleep: spellId("sleep"),
} as const;

export const spellHeavyNeris: PcSheet = reprojectSheet(nerisVoss, {
  build: {
    ...nerisBuild,
    spellSources: nerisBuild.spellSources.map(source => source.id !== N.wizardSource ? source : {
      ...source,
      preparedLimit: 4,
      spells: [
        ...source.spells,
        { id: SPELL_HEAVY_IDS.magicMissile, name: "Magic Missile", level: 1, availability: "preparable", inSpellbook: true },
        {
          id: SPELL_HEAVY_IDS.sleep, name: "Sleep", level: 1, availability: "preparable", inSpellbook: true,
          details: { castingTime: "1 action", range: "60 feet", duration: "1 minute", concentration: true, components: "V, S, M", materialCost: "a pinch of sand", paragraphs: ["Creatures in a 5-foot sphere fall into a magical slumber."] },
        },
      ],
    }),
  },
});

export const GEAR_IDS = {
  goldIdol: "r-gold-idol",
  goldPouch: "r-gold-pouch",
  potion: "r-potion",
  wand: "r-wand",
  cloak: "r-cloak",
  ring: "r-ring",
  amulet: "r-amulet",
  bracers: "r-bracers",
} as const;

const gearRows = [
  itemRow(GEAR_IDS.goldIdol, "Gold idol", 1, { notes: "Worth a great deal to the right collector." }),
  itemRow(GEAR_IDS.goldPouch, "Pouch of gold coins", 20),
  itemRow(GEAR_IDS.potion, "Potion of Healing", 3),
  itemRow(GEAR_IDS.wand, "Wand of Magic Missiles", 1, { copy: { charges: { current: 5, max: 7 } } }),
  itemRow(GEAR_IDS.cloak, "Cloak of Protection", 1, { copy: { attuned: true, customAttunement: { identity: GEAR_IDS.cloak } } }),
  itemRow(GEAR_IDS.ring, "Ring of Warmth", 1, { copy: { attuned: true, customAttunement: { identity: GEAR_IDS.ring } } }),
  itemRow(GEAR_IDS.bracers, "Bracers of Archery", 1, { copy: { customAttunement: { identity: GEAR_IDS.bracers } } }),
];

/** Purse CP 12, SP 8, EP 0, GP 74, PP 2 (9,492 cp); a coin row, a gold idol, charges and two attuned items. */
export const gearHeavyNeris: PcSheet = reprojectSheet(nerisVoss, {
  play: { ...nerisPlay, coins: { cp: 12, sp: 8, ep: 0, gp: 74, pp: 2 } },
  inventory: gearRows,
});

/** As gear-heavy, with a third attuned item, so every attunement slot is filled. */
export const attunementFullNeris: PcSheet = reprojectSheet(gearHeavyNeris, {
  inventory: [
    ...gearRows,
    itemRow(GEAR_IDS.amulet, "Amulet of Health", 1, { copy: { attuned: true, customAttunement: { identity: GEAR_IDS.amulet } } }),
  ],
});

export const CATALOG_FEATURE_IDS = {
  acolyte: featureId("acolyte-feature"),
  shadowPact: featureId("shadow-pact"),
  arcaneStudies: featureId("arcane-studies"),
} as const;

/**
 * Neris with a feature linked to catalog option 12 (Acolyte, XPHB) and one whose catalog link the
 * viewer can no longer see (book kept, `catalogId` dropped by the server).
 */
export const catalogNeris: PcSheet = reprojectSheet(nerisVoss, {
  build: {
    ...nerisBuild,
    features: [
      ...nerisBuild.features,
      {
        id: CATALOG_FEATURE_IDS.acolyte, name: "Acolyte", category: "background",
        source: { name: "Acolyte", book: "XPHB", page: 178, catalogId: 12 },
        choices: [{ key: "abilities", distribution: [2, 1], selections: [
          { key: "wis", label: "Wisdom", weight: 2 },
          { key: "int", label: "Intelligence", weight: 1 },
        ] }],
        paragraphs: ["You devoted yourself to service in a temple."],
      },
      {
        id: CATALOG_FEATURE_IDS.shadowPact, name: "Shadow Pact", category: "feat",
        source: { name: "Shadow Pact", book: "homebrew" },
        choices: [],
        paragraphs: ["Once per long rest, step into dim light and reappear in another within 30 feet."],
      },
    ],
  },
});

/**
 * Neris holding catalog option 61 (Arcane Studies) with server-keyed picks, as step 05 stores them:
 * one tradition, two spells, and an answer whose definition the catalog no longer has.
 */
export const heldPicksNeris: PcSheet = reprojectSheet(nerisVoss, {
  build: {
    ...nerisBuild,
    features: [
      ...nerisBuild.features,
      {
        id: CATALOG_FEATURE_IDS.arcaneStudies, name: "Arcane Studies", category: "feat",
        source: { name: "Arcane Studies", book: "XPHB", catalogId: 61 },
        choices: [
          { key: "traditions", selections: [{ key: "pick-1", label: "Magic Initiate (Cleric)", paragraphs: ["Acquired Cleric text."], catalogId: 22 }] },
          { key: "spells", selections: [
            { key: "pick-1", label: "Fire Bolt", paragraphs: ["Acquired Fire Bolt text."], spellId: 102 },
            { key: "pick-2", label: "Eldritch Blast", paragraphs: ["Acquired Eldritch Blast text."], spellId: 101 },
          ] },
          { key: "retired", selections: [{ key: "manual", label: "An answer to a choice the catalog dropped" }] },
        ],
        paragraphs: ["Study two traditions and two spells."],
      },
    ],
  },
});
