// Synthetic PC sheets for component tests and local harnesses. Derived values come from step 01's
// projection (`projectPcSheet`), never from hand-written totals. Step 09 appends; 10 and 11 import.
import type {
  PcBuild, PcClassId, PcConditionId, PcGrantId, PcManualPoolId, PcPlayState, PcSheet, PcSheetCommandKind,
  PcSheetContext, PcSpellGrantId, PcSpellSourceId, PcArmorId,
} from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { initialPcPlayState, projectPcSheet, type PcSheetInput } from "shared/domain/encounters/dnd5e/pcSheet.js";

export const ALL_PC_COMMANDS: PcSheetCommandKind[] = [
  "setHp", "setPrepared", "spendPool", "restorePool", "correctPool", "cast", "rest",
  "setTempHp", "setConditions", "setExhaustion", "setInspiration", "setXp", "addCoin", "spendCoin",
  "transferCoin", "consumeItem", "spendCharge", "setCharges", "equip", "endAttunement", "attune",
];

const LIVE_BLOCKED: PcSheetCommandKind[] = ["setHp", "setTempHp", "setConditions", "setExhaustion", "rest"];

export const persistentContext = (patch: Partial<PcSheetContext["capabilities"]> = {}): PcSheetContext => ({
  campaignId: 1,
  authority: { kind: "persistent" },
  capabilities: { editBuild: true, commands: [...ALL_PC_COMMANDS], liveActions: false, ...patch },
});

/** A viewer who may read but not change anything. */
export const readOnlyContext = (): PcSheetContext => persistentContext({ editBuild: false, commands: [] });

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

const classId = (value: string) => value as PcClassId;
const grantId = (value: string) => value as PcGrantId;
const sourceId = (value: string) => value as PcSpellSourceId;
const spellId = (value: string) => value as PcSpellGrantId;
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
  magicalCunning: grantId("magical-cunning"),
  magicInitiate: grantId("magic-initiate-wizard"),
  arcaneRecovery: grantId("arcane-recovery"),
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
      id: grantId("potent-cantrip"), name: "Potent Cantrip", source: { name: "Evoker" }, category: "subclass", level: 3, choices: [],
      paragraphs: ["Damaging cantrips deal half damage on a miss or a successful save."],
    },
    {
      id: N.magicalCunning, name: "Magical Cunning", source: { name: "Warlock" }, category: "class", level: 2, choices: [],
      timing: "other", actionLabel: "1-minute rite",
      paragraphs: ["Perform a 1-minute rite to regain half your expended Pact Magic slots, rounded up. Once per long rest."],
      poolIds: [N.magicalCunningPool],
    },
    {
      id: grantId("eldritch-invocations"), name: "Eldritch Invocations", source: { name: "Warlock" }, category: "class", level: 1,
      choices: [{ key: "invocations", selections: [
        { key: "devils-sight", label: "Devil's Sight" },
        { key: "eldritch-mind", label: "Eldritch Mind" },
      ] }],
      paragraphs: ["You gain eldritch invocations of your choice."],
    },
    {
      id: grantId("elven-lineage"), name: "Elven Lineage", source: { name: "Elf" }, category: "species", choices: [],
      paragraphs: ["High Elf: you know Prestidigitation, and your lineage spells use Intelligence."],
    },
    {
      id: grantId("fey-ancestry"), name: "Fey Ancestry", source: { name: "Elf" }, category: "species", choices: [],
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
      id: grantId("skill-expert"), name: "Skill Expert", source: { name: "Feat" }, category: "feat", level: 4, choices: [],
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
      id: N.initiateSource, origin: { name: "Magic Initiate (Wizard)" }, grantId: N.magicInitiate, ability: "int",
      spells: [{ id: N.findFamiliar, name: "Find Familiar", level: 1, availability: "alwaysPrepared", withSlot: true, freeUsePoolId: N.initiatePool, ritual: true }],
    },
  ],
  pools: [
    { id: N.magicalCunningPool, label: "Magical Cunning", capacity: 1, source: { name: "Warlock" }, recovery: [{ on: "long", kind: "all" }] },
    { id: N.initiatePool, label: "Magic Initiate free cast", capacity: 1, source: { name: "Sage" }, recovery: [{ on: "long", kind: "all" }] },
  ],
  attacks: [
    {
      id: grantId("attack-fire-bolt"), name: "Fire Bolt", timing: "action",
      roll: { kind: "spell", sourceId: N.wizardSource, spellId: N.fireBolt, roll: "attack" },
      damage: [{ type: "fire", dice: { count: 1, sides: 10, cantripScaling: "dice" } }], range: "120 ft",
    },
    {
      id: grantId("attack-eldritch-blast"), name: "Eldritch Blast", timing: "action",
      roll: { kind: "spell", sourceId: N.warlockSource, spellId: N.eldritchBlast, roll: "attack" },
      damage: [{ type: "force", dice: { count: 1, sides: 10, cantripScaling: "beams" } }], range: "120 ft",
    },
    {
      id: grantId("attack-dagger"), name: "Dagger", timing: "action",
      roll: { kind: "attack", ability: "dex", proficient: true },
      damage: [{ type: "piercing", dice: { count: 1, sides: 4 }, ability: "dex" }],
      range: "Melee 5 ft or 20/60 ft", mastery: "Nick", properties: ["Finesse", "Light", "Thrown"],
    },
    {
      id: grantId("attack-burning-hands"), name: "Burning Hands", timing: "action",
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

/** A Wizard 1 with no grants, spells or pools beyond the class defaults. */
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
