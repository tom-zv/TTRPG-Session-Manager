import type { ArmorChange } from "shared/domain/dnd5e/statChange.js";
import { ac } from "./effectRules.js";
import type { ItemEffect, ItemSpellCost, ItemSpellTiming, ItemWielder } from "shared/domain/dnd5e/item.js";

// Key specifics by their originating family, so a base weapon's name or a reprint cannot opt in.
type Passive = Exclude<ItemEffect, { kind: "spell" }>;
type Review = (effect: Passive) => Passive | undefined;
/** `weapon`: the bonus of the item's own attacks. `armor`: the bonus to Armor Class. */
const omit = (...kinds: (Exclude<Passive["kind"], "add"> | "weapon" | "armor" | "save" | "check" | "dc" | "initiative" | "hpMax" | "speed")[]): Review => effect =>
  kinds.includes(effect.kind !== "add" ? effect.kind : effect.to === "ac" ? "armor" : effect.to === "attack" || effect.to === "damage" ? "weapon" : effect.to) ? undefined : effect;
const omitDefense = (mode: Extract<Passive, { kind: "defense" }>["mode"]): Review =>
  effect => effect.kind === "defense" && effect.mode === mode ? undefined : effect;

// Storm Avatar's immunities last one minute. The higher tiers replace dormant Strength.
const stormgirdle = (strength: number): Review => effect =>
  effect.kind === "abilityScore" && effect.ability === "str" ? { ...effect, value: strength } : omitDefense("immune")(effect);

export const reviewedPassives = new Map<string, Review>([
  ["named:stormgirdle (dormant)|egw", stormgirdle(21)],
  ["named:stormgirdle (awakened)|egw", stormgirdle(23)],
  ["named:stormgirdle (exalted)|egw", stormgirdle(25)],
  ["named:netherese ring of protection|pabtso", effect =>
    effect.kind === "add" && effect.to === "save" ? { ...effect, amount: 1 } : effect], // +4 only against dropping or disarm
  // A stone of good luck to its bearer. The GM applies the real penalty in secret, so no line may tell of it.
  ["named:stone of ill luck|tftyp", effect =>
    effect.kind === "add" && (effect.to === "save" || effect.to === "check") ? { ...effect, amount: 1 } : effect],
  ["family:bloodshed blade|bgg", effect => // its field has the least it can be
    effect.kind === "add" && effect.to === "damage" ? { ...effect, amount: { of: "con", atLeast: 1 } } : effect],
  ["named:staff of the spirit aegis|aud", effect =>
    effect.kind === "defense" && effect.mode === "resist" && effect.value !== "necrotic" ? undefined : effect], // Unholy Protection
  ["named:leather golem armor|llk", omit("save")], // magic only
  ["named:statuette of saint markovia|cos", omit("save")], // good carriers
  ["named:rod of alertness|xdmg", omit("save")], // inside activated aura
  ["named:armor of invulnerability|xdmg", omitDefense("immune")], // Metal Shell action
  ["named:baba yaga's mortar and pestle|tce", omit("weapon")], // extended pestle only
  ["named:banner of the krig rune|skt", omit("weapon", "defense")], // transferred ward or activated aura
  ["named:blood spear|cos", omit("weapon")], // Kavan's chosen wielder
  ["named:bloodrage greataxe|bmt", omit("weapon")], // half HP or less
  ["named:book of exalted deeds|xdmg", omit("abilityScore")], // permanent after study
  ["named:deck of many more things|bmt", omit("defense")], // drawn card
  ["named:deck of wonder|bmt", omit("weapon", "save", "defense")], // drawn card
  ["named:donjon's sundering sphere|bmt", omit("weapon")], // fused weapon
  ["named:elemental essence shard (earth)|tce", omit("defense")], // choose one after Metamagic
  ["named:gauntlets of rage|coa", omit("defense")], // furious
  ["named:ghost step tattoo|tce", omit("defense")], // incorporeal
  ["named:glowrune pigment|bgg", omit("defense")], // painted target
  ["named:hammer of runic focus|bmt", omit("weapon")], // inside activated rune
  ["named:maddgoth's helm|wdmm", omit("defense")], // castle grounds
  ["named:moon card|bmt", omit("defense")], // one-minute transformation
  ["named:muroosa balm|egw", omit("defense")], // one hour per application
  ["named:nightbringer|mcv2dc", omit("defense")], // evil alignment and one chosen damage type
  ["named:niko's mace|uthftlh", omit("weapon")], // summoned celestial's spell attacks
  ["named:nimbus coronet|bgg", omit("defense")], // cloud form
  ["named:platinum scarf|ftd", omit("armor", "defense")], // temporary shield's wielder
  ["named:ring of red fury|crcotn", omit("defense")], // Ruidium Rage
  ["named:shield of the uven rune|wdmm", omit("weapon")], // transferred weapon
  ["named:teeth of dahlver-nar|tce", omit("armor", "defense")], // particular implanted tooth
  ["named:the infernal machine of lum the mad|imr", omit("weapon", "defense")], // individual rolls
  ["named:warrior's passkey|bmt", omit("weapon")], // transformed longsword
  ["named:wyrmreaver gauntlets|bgg", omit("defense")], // choose one after resting
  ["family:glimmering moonbow|bmt", omit("defense")], // semi-incorporeal
  ["family:hammer of thunderbolts|xdmg", omit("abilityScore")], // increases another item's bestowed score
]);

for (const tier of ["dormant", "awakened", "exalted"]) {
  // Transformed melee attacks and dagger form only (the dormant key has no dagger form).
  reviewedPassives.set(`named:hide of the feral guardian (${tier})|egw`, omit("weapon"));
  reviewedPassives.set(`named:infiltrator's key (${tier})|egw`, omit("weapon"));
}

const MAJESTY: ArmorChange = { kind: "add", to: "ac", amount: { of: "cha" }, needs: "noArmor" };
/** Defenses that only the text gives. */
export const textDefenses: ReadonlyMap<string, readonly ItemEffect[]> = new Map([
  ["named:the codicil of white|idrotf", [{ kind: "defense", mode: "resist", value: "cold", requires: "carried" }]],
]);

/** Armor Class that only the text of an item gives, or says when it counts. */
export const textArmor: ReadonlyMap<string, ArmorChange> = new Map([
  ["named:black dragon mask|hotdq", MAJESTY],
  ...["blue", "green", "red", "white"].map((color): [string, ArmorChange] => [`named:${color} dragon mask|rotos`, MAJESTY]),
  ["named:mask of the dragon queen|rot", MAJESTY],
  ["named:badge of the watch|wdh", ac(2, { needs: "noShield" })],
  ["named:arrow-catching shield|dmg", ac(2, { when: "against ranged attacks" })],
  ["named:arrow-catching shield|xdmg", ac(2, { when: "against ranged attacks" })],
  ["named:true-ice shards (dagger)|coa", ac(3, { when: "with the dagger in the other hand" })],
  ["named:tasha's creeping keelboat|ditlcot", ac(1, { when: "on the boat" })],
  ["named:flying chariot|mot", ac(1, { when: "riding or pulling it" })],
  ["group:ashen bands of courage|icc", ac(1, { when: "at Rare or higher" })],
]);

/**
 * Upstream marks these as consumables because they break with their last charge. Until then they work for whoever carries
 * them.
 */
export const lastingConsumables: ReadonlySet<string> = new Set([
  "named:scarab of protection|xdmg", "named:talisman of pure good|xdmg", "named:talisman of ultimate evil|xdmg",
  "named:talisman of pure good|dmg", "named:talisman of ultimate evil|dmg",
  "named:candle of invocation|xdmg", "named:chime of opening|xdmg", "named:necklace of fireballs|xdmg", "named:ring of three wishes|xdmg",
]);

const HOLY: ItemWielder["classes"] = ["Cleric", "Paladin"];

/** Items whose bonuses work only for the wielder the book names (DMG p207); the 2024 printings name none. */
export const limitedWielders: ReadonlyMap<string, ItemWielder> = new Map([
  ["named:talisman of pure good|dmg", { classes: HOLY, alignment: "good" }],
  ["named:talisman of ultimate evil|dmg", { classes: HOLY, alignment: "evil" }],
]);

/**
 * Items whose fixed speeds hold for as long as they are worn or held, by family for their variants.
 * Upstream lists a speed the same way when it needs an action, a charge, a drawn card or a god's favor,
 * so only read records are here.
 */
export const wornSpeeds: ReadonlySet<string> = new Set([
  "named:boots of striding and springing|xdmg",
  "named:claws of the umber hulk|pota",
  "named:cloak of the manta ray|xdmg",
  "named:helm of underwater action|gos",
  "named:peregrine mask|ggr",
  "named:ring of swimming|xdmg",
  "family:aquatic wave-swept weapon|au",
  "family:ascendant wave-swept weapon|au",
]);

// ─── Spells ───────────────────────────────────────────────────────────────────

/**
 * What the book prints about an item's spells and the upstream rules fields leave out or get wrong.
 * Spells are named in lower case. Everything else about them stays as upstream has it.
 */
export interface SpellReview {
  /** Not the wearer's to cast. The names stay in the item's `spells` and its text. */
  omit?: "all" | readonly string[];
  /** These spells share one use, which becomes the item's single charge. */
  sharedUse?: { recharge: "dawn" | "restLong"; spells: readonly string[] };
  cost?: Readonly<Record<string, ItemSpellCost>>;
  level?: Readonly<Record<string, number>>;
  /** A number printed for the spell, only where the spell rolls against it. */
  saveDc?: Readonly<Record<string, number>>;
  attackBonus?: Readonly<Record<string, number>>;
  /** The item keeps every one of these going by itself. */
  noConcentration?: readonly string[];
}

type SpellEffect = Extract<ItemEffect, { kind: "spell" }>;
const casts = (cost: ItemSpellCost, names: readonly string[], numbers: Pick<SpellEffect, "level" | "saveDc" | "attackBonus" | "noConcentration"> = {}): SpellEffect[] =>
  names.map(name => ({ kind: "spell", name, source: "XPHB", ...numbers, cost }));
const atWill: ItemSpellCost = { kind: "atWill" }, daily: ItemSpellCost = { kind: "perRest", uses: 1, rest: "dawn" };
const oneCharge: ItemSpellCost = { kind: "charges", amount: 1 };

/** Spells that upstream names without a price, or not at all. A price that no counter keeps is in `spellNotes`. */
export const addedSpells: ReadonlyMap<string, readonly SpellEffect[]> = new Map([
  ["named:amulet of the planes|xdmg", casts(atWill, ["plane shift"])],
  ["named:axe of the dwarvish lords|xdmg", casts(atWill, ["teleport"])],
  ["named:chime of opening|xdmg", casts(oneCharge, ["knock"])],
  ["named:crystal ball|xdmg", casts(atWill, ["scrying"], { saveDc: 17 })],
  ["named:crystal ball of mind reading|xdmg", [...casts(atWill, ["scrying"], { saveDc: 17 }), ...casts(atWill, ["detect thoughts"], { saveDc: 17, noConcentration: true })]],
  ["named:crystal ball of true seeing|xdmg", casts(atWill, ["scrying"], { saveDc: 17 })],
  ["named:cube of summoning|xdmg", casts(oneCharge, ["summon aberration", "summon beast", "summon construct", "summon dragon", "summon elemental", "summon fey"],
    { level: 5, saveDc: 17, attackBonus: 9, noConcentration: true })],
  ["named:cubic gate|xdmg", casts(oneCharge, ["gate", "plane shift"])],
  ["named:figurine of wondrous power, silver raven|xdmg", casts(atWill, ["animal messenger"])],
  ["named:helm of brilliance|xdmg", [...casts(atWill, ["fireball", "prismatic spray", "wall of fire"], { saveDc: 18 }), ...casts(atWill, ["daylight"])]],
  ["named:necklace of fireballs|xdmg", casts(oneCharge, ["fireball"], { level: 3, saveDc: 15 })],
  ["named:necklace of prayer beads|xdmg", [...casts(daily, ["bless", "greater restoration", "guardian of faith", "shining smite", "wind walk"]), ...casts(daily, ["cure wounds"], { level: 2 })]],
  ["named:wave|xdmg", casts(daily, ["globe of invulnerability"], { level: 9 })],
]);

const noted = (note: string, ...spells: string[]) => Object.fromEntries(spells.map(spell => [spell, note]));
const HAND = "Then use Hand compulsion.", LEVEL_NINE = "Naming only Fiends: at level 9, and the Fiend saves with Disadvantage.", BEAD = "Only with its bead.";

/** What an item changes about a spell it casts and no number says, in our own short words. */
export const spellNotes: ReadonlyMap<string, Readonly<Record<string, string>>> = new Map([
  ["named:amulet of the planes|xdmg", noted("First a DC 15 Intelligence (Arcana) check. On a failure you and all within 15 feet land somewhere at random.", "plane shift")],
  ["named:axe of the dwarvish lords|xdmg", noted("Touch it to worked dwarven stone. Once in 3 days.", "teleport")],
  ["named:boots of levitation|xdmg", noted("Only on yourself.", "levitate")],
  ["named:cape of the mountebank|xdmg", noted("Smoke Lightly Obscures the space you left until the end of your next turn.", "dimension door")],
  ["named:chime of opening|xdmg", noted("Breaks after its tenth use.", "knock")],
  ["named:cloak of arachnida|xdmg", noted("Fills twice its normal area.", "web")],
  ["named:cloak of the bat|xdmg", noted("Only on yourself in Dim Light or Darkness, into a Bat. You keep your Intelligence, Wisdom and Charisma.", "polymorph")],
  ["named:crystal ball of mind reading|xdmg", noted("On creatures you see within 30 feet of the sensor of a running Scrying. Ends with it.", "detect thoughts")],
  ["named:crystal ball of telepathy|xdmg", { ...noted("You speak telepathically with creatures you see within 30 feet of the sensor.", "scrying"),
    ...noted("On a creature you see within 30 feet of the sensor of a running Scrying. Ends with it.", "suggestion") }],
  ["named:cube of summoning|xdmg", noted("Roll a d6 for the spell: 1 Aberration, 2 Beast, 3 Construct, 4 Dragon, 5 Elemental, 6 Fey.",
    "summon aberration", "summon beast", "summon construct", "summon dragon", "summon elemental", "summon fey")],
  ["named:cubic gate|xdmg", noted("Only to the plane of the side you press.", "gate", "plane shift")],
  ["named:demonomicon of iggwilv|xdmg", noted(LEVEL_NINE, "magic circle", "planar binding")],
  ["named:eyes of charming|xdmg", noted("Each further charge, up to three, adds a level and a target.", "charm person")],
  ["named:figurine of wondrous power, silver raven|xdmg", noted("While it is a raven, which carries the message.", "animal messenger")],
  ["named:hag eye|xdmg", noted("Only on yourself.", "darkvision")],
  ["named:hand of vecna|xdmg", noted(HAND, "finger of death", "sleep", "slow", "teleport")],
  ["named:hat of disguise|xdmg", noted("Ends at once when the hat comes off.", "disguise self")],
  ["named:helm of brilliance|xdmg", { ...noted("Uses up one opal.", "daylight"), ...noted("Uses up one fire opal.", "fireball"), ...noted("Uses up one diamond.", "prismatic spray"), ...noted("Uses up one ruby.", "wall of fire") }],
  ["named:instrument of the bards, canaith mandolin|xdmg", noted("Only Lightning.", "protection from energy")],
  ["named:instrument of the bards, doss lute|xdmg", noted("Only Fire.", "protection from energy")],
  ["named:necklace of fireballs|xdmg", noted("Throws one bead up to 60 feet. Each further bead adds 1d6, up to 12d6, and takes another charge.", "fireball")],
  ["named:necklace of prayer beads|xdmg", noted(BEAD, "bless", "cure wounds", "greater restoration", "guardian of faith", "shining smite", "wind walk")],
  ["named:ring of animal influence|xdmg", noted("Only Beasts.", "fear")],
  ["named:ring of jumping|xdmg", noted("Only on yourself.", "jump")],
  ["named:ring of water walking|xdmg", noted("Only on yourself.", "water walk")],
  ["named:sending stones|xdmg", noted("Only to the bearer of the other stone. Without one there is no casting.", "sending")],
  ["named:trident of fish command|xdmg", noted("Only a Beast with a Swim Speed.", "dominate beast")],
  ["named:wand of fear|xdmg", { ...noted("Only Flee or Grovel.", "command"), ...noted("A 60-foot Cone.", "fear") }],
  ["named:wave|xdmg", noted("Only a Beast with a Swim Speed.", "dominate beast")],
  ["named:wind fan|xdmg", noted("Each use after the first before dawn adds 20 percent that the fan tears and nothing happens.", "gust of wind")],
]);

const bonus = (...spells: string[]): Readonly<Record<string, ItemSpellTiming>> => Object.fromEntries(spells.map(spell => [spell, "bonus action"]));

/** The casting time an item prints in place of the spell's. */
export const spellTimings: ReadonlyMap<string, Readonly<Record<string, ItemSpellTiming>>> = new Map([
  ["named:blackstaff|wdh", bonus("dispel magic")],
  ["named:breastplate of balance|bmt", bonus("lesser restoration")],
  ["named:luminous war pick|pabtso", bonus("daylight")],
  ["named:necklace of prayer beads|xdmg", bonus("bless", "cure wounds", "greater restoration", "guardian of faith", "shining smite", "wind walk")],
  ["named:orb of the stein rune|skt", bonus("meld into stone")],
  ["named:pennant of the vind rune|skt", bonus("levitate")],
  ["named:radiance|cm", bonus("enhance ability")],
  ["named:ruby rod of asmodeus|coa", { "lesser restoration": "reaction", "greater restoration": "reaction" }],
  ["named:shadow's edge|icc", bonus("blight", "cone of cold", "evard's black tentacles")],
  ["named:watchful helm|cm", bonus("see invisibility")],
  ["family:armor of weightlessness|bmt", bonus("jump", "levitate")],
  ["family:weapon of throne's command|bmt", bonus("command", "zone of truth", "banishment", "compulsion", "dominate person")],
]);

const each = (value: number, spells: string[]) => Object.fromEntries(spells.map(spell => [spell, value]));
const dc = (saveDc: number, ...spells: string[]): SpellReview => ({ saveDc: each(saveDc, spells) });
const hit = (attackBonus: number, ...spells: string[]): SpellReview => ({ attackBonus: each(attackBonus, spells) });
const level = (levels: Record<string, number>): SpellReview => ({ level: levels });
const sharedUse = (recharge: "dawn" | "restLong", ...spells: string[]): SpellReview => ({ sharedUse: { recharge, spells } });
const omitSpells = (...spells: string[]): SpellReview => ({ omit: spells.length > 0 ? spells : "all" });

export const reviewedSpells = new Map<string, SpellReview>([
  // Random results
  ["named:wand of wonder|xdmg", omitSpells()],
  ["named:gnomeregan engineering device|wow", omitSpells()],
  ["named:failed experiment wand|ai", omitSpells()],
  // The item casts for itself.
  ["named:blackrazor|xdmg", omitSpells()],
  ["named:docent|erlw", omitSpells()],
  ["named:murgaxor's orb|scc", omitSpells()],
  ["named:professor orb|wdmm", omitSpells()],
  ["named:professor skant|idrotf", omitSpells()],
  // Two of the six, by the dragon's family
  ["named:wakened dragon-touched focus|ftd", omitSpells()],
  ["named:ascendant dragon-touched focus|ftd", omitSpells()],
  ["named:teeth of dahlver-nar|tce", omitSpells()], // one tooth of twenty
  ["named:the infernal machine of lum the mad|imr", omitSpells("wish")], // once a month

  ["named:adze of annam|bgg", sharedUse("dawn", "fabricate", "move earth")],
  ["named:black crystal tablet|wdmm", sharedUse("dawn", "eyebite", "gate")],
  ["named:whisper jar|ai", sharedUse("dawn", "detect evil and good", "detect magic", "detect poison and disease", "find traps", "identify", "locate animals or plants")],
  ["named:staff of the rooted hills|bgg", { ...sharedUse("dawn", "hold person", "speak with plants"), ...dc(12, "hold person") }],
  ["named:wheel of stars|ai", { ...sharedUse("dawn", "fly", "levitate"), ...dc(15, "levitate") }],
  ...["named:true-ice shards (dagger)|coa", "named:true-ice shards (rapier)|coa", "group:true-ice shards|coa"].map((key): [string, SpellReview] =>
    [key, { ...sharedUse("restLong", "find the path", "scrying"), ...dc(20, "detect thoughts", "scrying") }]),

  // One charge per spell level. The player spends the rest by hand.
  ["named:staff of healing|xdmg", { cost: { "cure wounds": { kind: "charges", amount: 1 } } }],
  ["named:ironfang|pota", { ...dc(17, "shatter", "dominate monster"), cost: { shatter: { kind: "charges", amount: 1 } } }],
  ["named:helm of telepathy|xdmg", { ...dc(13, "detect thoughts", "suggestion"), cost: { "detect thoughts": { kind: "perRest", uses: 1, rest: "dawn" } } }],

  ["named:azorius guild signet|ggr", dc(13, "ensnaring strike")],
  ["named:cloak of arachnida|xdmg", dc(13, "web")],
  ["named:dimir guild signet|ggr", dc(13, "disguise self")],
  ["named:eyes of charming|xdmg", dc(13, "charm person")],
  ["named:golgari guild signet|ggr", dc(13, "entangle")],
  ["named:gruul guild signet|ggr", dc(13, "compelled duel")],
  ["named:gurt's greataxe|skt", dc(13, "heat metal")],
  ["named:iggwilv's horn|ditlcot", dc(13, "arms of hadar", "gust of wind", "web")],
  ["named:martialist's quarterstaff|au", dc(13, "searing smite")],
  ["named:masque charm|scc", dc(13, "disguise self")],
  ["named:masquerade tattoo|tce", dc(13, "disguise self")],
  ["named:medallion of thoughts|xdmg", dc(13, "detect thoughts")],
  ["named:orzhov guild signet|ggr", dc(13, "command")],
  ["named:rakdos guild signet|ggr", dc(13, "hellish rebuke")],
  ["named:ring of animal influence|xdmg", dc(13, "animal friendship", "fear")],
  ["named:ring of candor|aud", dc(13, "zone of truth")],
  ["named:selesnya guild signet|ggr", dc(13, "charm person")],
  ["named:siren song lyre|mot", dc(13, "animal friendship", "charm person", "enthrall", "suggestion")],
  ["named:the bloody end (dormant)|egw", dc(13, "charm person", "dominate person", "fear")],
  ["named:wand of entangle|tftyp", dc(13, "entangle")],
  ["named:wand of web|xdmg", dc(13, "web")],
  ["named:wind fan|xdmg", dc(13, "gust of wind")],
  ["named:mistral mantle|bgg", dc(14, "sleet storm")],
  ["named:stonebreaker's breastplate|bgg", dc(14, "wall of stone")],
  ["family:feywrought armor|bmt", dc(15, "compulsion")],
  ["family:gloomwrought armor|bmt", dc(15, "calm emotions")],
  ["family:thayan sword|aud", dc(15, "searing smite", "thunderous smite", "wrathful smite")],
  ["family:zephyr armor|bgg", dc(15, "wind wall")],
  ["named:arcanist's bestiary|au", dc(15, "charm monster")],
  ["named:blade of broken mirrors (awakened)|egw", dc(15, "hallucinatory terrain", "major image", "phantasmal killer")],
  ["named:bookmark|toa", dc(15, "compulsion")],
  ["named:card sharp's deck|bmt", { ...dc(15, "spray of cards"), ...level({ "spray of cards": 3 }) }],
  ["named:crown of the wrath bringer|bgg", dc(15, "fear")],
  ["named:dissuader|au", dc(15, "calm emotions")],
  ["named:duskcrusher|egw", dc(15, "sunbeam")],
  ["named:earworm|erlw", dc(15, "dissonant whispers", "detect thoughts")],
  ["named:far gear|ai", dc(15, "bane")],
  ["named:rogue's mantle|bmt", dc(15, "antagonize")],
  ["named:ruinblade|imr", dc(15, "blight")],
  ["named:silken spite (awakened)|egw", dc(15, "cloudkill", "levitate", "web")],
  ["named:spider staff|pabtso", dc(15, "web")],
  ["named:the bloody end (awakened)|egw", dc(15, "charm person", "dominate person", "fear")],
  ["named:tidecaller trident|bmt", dc(15, "control water", "tsunami")],
  ["named:tloques' berserker battleaxe|tftyp", dc(15, "burning hands", "gust of wind")],
  ["named:trident of fish command|xdmg", dc(15, "dominate beast")],
  ["named:ventilating lungs|erlw", dc(15, "gust of wind")],
  ["named:verminshroud (awakened)|egw", dc(15, "insect plague")],
  ["named:verminshroud (exalted)|egw", dc(15, "insect plague")],
  ["named:voting kit|ai", dc(15, "charm person")],
  ["named:wand of enthralling|aud", dc(15, "enthrall")],
  ["named:wand of fear|xdmg", dc(15, "command", "fear")],
  ["named:wand of fireballs|xdmg", dc(15, "fireball")],
  ["named:wand of lightning bolts|xdmg", dc(15, "lightning bolt")],
  ["named:wand of polymorph|xdmg", dc(15, "polymorph")],
  ["named:wand of slumber|au", dc(15, "sleep")],
  ["named:wand of winter|hotdq", { ...dc(15, "sleet storm", "ice storm"), ...hit(5, "ray of frost") }],
  ["family:weapon of throne's command|bmt", dc(16, "command", "zone of truth", "banishment", "compulsion", "dominate person")],
  ["group:shard solitaire|kftgv", dc(16, "fireball", "banishment", "blight", "ice storm", "finger of death", "fire storm", "prismatic spray")],
  ["named:belashyrra's beholder crown|erlw", dc(16, "charm person", "hold person", "ray of enfeeblement", "fear", "slow", "disintegrate", "flesh to stone", "finger of death")],
  ["named:blast scepter|wdmm", dc(16, "thunderwave")],
  ["named:rod of hellish flames|bmt", { ...dc(16, "hellish rebuke"), ...level({ "hellish rebuke": 4 }) }],
  ["named:shard solitaire (black sapphire)|kftgv", dc(16, "banishment", "blight", "finger of death")],
  ["named:shard solitaire (diamond)|kftgv", dc(16, "banishment", "ice storm")],
  ["named:shard solitaire (jacinth)|kftgv", dc(16, "fireball", "banishment", "fire storm")],
  ["named:shard solitaire (rainbow pearl)|kftgv", dc(16, "banishment", "prismatic spray")],
  ["named:shard solitaire (ruby)|kftgv", dc(16, "banishment")],
  ["named:bellows of strangulation|au", dc(17, "cloudkill")],
  ["named:blade of broken mirrors (exalted)|egw", dc(17, "hallucinatory terrain", "major image", "phantasmal killer")],
  ["named:bridle of capturing|imr", dc(17, "dominate beast")],
  ["named:crystal ball of ominous portent|aud", dc(17, "scrying")],
  ["named:crystal ball of telepathy|xdmg", { ...dc(17, "scrying", "suggestion"), noConcentration: ["suggestion"] }],
  ["named:cube of force|xdmg", dc(17, "otiluke's resilient sphere")],
  ["named:drown|pota", dc(17, "dominate monster")],
  ["named:grave reaper|au", dc(17, "spirit lantern")],
  ["named:grovelthrash (exalted)|egw", dc(17, "earthquake")],
  ["named:jester card|bmt", dc(17, "otto's irresistible dance")],
  ["named:lucent destroyer|bgg", dc(17, "sunbeam")],
  ["named:orrery of the wanderer|ai", dc(17, "plane shift")],
  ["named:ring of winter|toa", dc(17, "sleet storm", "spike growth", "cone of cold", "ice storm", "wall of ice", "flesh to stone", "otiluke's freezing sphere")],
  ["named:rod of the sleepwalker|wow", dc(17, "dominate monster")],
  ["named:ruin card|bmt", dc(17, "disintegrate")],
  ["named:shard of the ise rune|skt", dc(17, "sleet storm")],
  ["named:shield of the uven rune|wdmm", dc(17, "bane")],
  ["named:silken spite (exalted)|egw", dc(17, "cloudkill", "levitate", "web")],
  ["named:skull card|bmt", { ...dc(17, "spirit of death"), ...hit(9, "spirit of death"), ...level({ "spirit of death": 6 }) }],
  ["named:sun card|bmt", dc(17, "sunbeam")],
  ["named:the bloody end (exalted)|egw", dc(17, "charm person", "dominate person", "fear")],
  ["named:throne card|bmt", dc(17, "command")],
  ["named:tinderstrike|pota", dc(17, "dominate monster")],
  ["named:wand of binding|xdmg", dc(17, "hold person", "hold monster")],
  ["named:windvane|pota", dc(17, "dominate monster")],
  ["group:eye and hand of vecna|xdmg", dc(18, "crown of madness", "sleep", "slow", "disintegrate", "eyebite", "dominate monster", "finger of death")],
  ["named:akmon, hammer of purphoros|mot", dc(18, "heat metal", "shatter")],
  ["named:amethyst lodestone|ftd", dc(18, "reverse gravity")],
  ["named:book of vile darkness (variant)|kftgv", dc(18, "dominate monster")],
  ["named:book of vile darkness|xdmg", dc(18, "circle of death", "dominate monster", "finger of death")],
  ["named:crook of rao|tce", dc(18, "banishment")],
  ["named:ephixis, bow of nylea|mot", dc(18, "ice storm", "wall of thorns")],
  ["named:eye of vecna|xdmg", dc(18, "crown of madness", "disintegrate", "eyebite", "dominate monster")],
  ["named:hand of vecna|xdmg", dc(18, "sleep", "slow", "finger of death")],
  ["named:helm of domination|wow", dc(18, "dream")],
  ["named:khrusor, spear of heliod|mot", dc(18, "sunbeam")],
  ["named:life-staff of the web lair|wow", dc(18, "web")],
  ["named:longbow of the healing hearth|bgg", dc(18, "guardian of faith")],
  ["named:luba's tarokka of souls|tce", dc(18, "scrying")],
  ["named:orb of damara|fraif", { ...dc(18, "disguise self", "hold person", "summon dragon"), ...hit(10, "summon dragon") }],
  ["named:orb of dragonkind|xdmg", dc(18, "scrying")],
  ["named:queen ehlissa's marvelous nightingale|au", dc(18, "calm emotions", "slow", "compulsion", "delayed blast fireball", "prismatic spray", "counterspell")],
  ["named:ring of elemental command (air)|xdmg", dc(18, "wind wall", "gust of wind", "chain lightning")],
  ["named:ring of elemental command (earth)|xdmg", dc(18, "wall of stone", "earthquake")],
  ["named:ring of elemental command (fire)|xdmg", dc(18, "burning hands", "fireball", "wall of fire", "fire storm")],
  ["named:ring of elemental command (water)|xdmg", dc(18, "ice storm", "wall of ice", "tsunami")],
  ["named:rod of seven parts|veor", dc(18, "reverse gravity")],
  ["named:spirit-binding censer|aud", dc(18, "banishment")],
  ["named:sulfuras, hand of ragnaros|wow", dc(18, "incendiary cloud")],
  ["named:sword of kas|xdmg", dc(18, "call lightning", "divine word", "finger of death")],
  ["named:topaz annihilator|ftd", dc(18, "disintegrate")],
  ["named:wand of orcus|xdmg", dc(18, "blight", "circle of death", "finger of death")],
  ["named:harp of gilded plenty|bgg", dc(19, "calm emotions")],
  ["named:ring of maddening whispers|icc", { ...dc(19, "dominate monster"), ...level({ "dominate monster": 9 }) }],
  ["named:shadow's edge|icc", dc(19, "blight", "cone of cold", "evard's black tentacles")],
  ["named:sundial of eternal dusk|icc", dc(19, "toll the dead", "fear", "hunger of hadar", "summon undead", "evard's black tentacles", "phantasmal killer")],
  ["named:wyrmskull throne|skt", dc(19, "lightning bolt")],
  ["named:chime of exile|veor", dc(20, "banishment")],
  ["named:demonomicon of iggwilv|xdmg", dc(20, "tasha's hideous laughter", "magic circle", "planar binding", "magic jar", "summon fiend")],
  ["named:helm of perfect potential|bgg", dc(20, "call lightning", "wall of fire", "tsunami")],
  ["named:wave|xdmg", dc(20, "dominate beast")],
  ["named:helm of devil command|bgdia", dc(21, "dominate monster")],
  ["named:shield of the hidden lord|bgdia", dc(21, "fireball", "wall of fire")],
  ["named:bigby's beneficent bracelet|bgg", hit(13, "bigby's hand")],
  ["named:circlet of blasting|xdmg", hit(5, "scorching ray")],
  ["named:niko's mace|uthftlh", hit(9, "summon celestial")],
  ["named:instrument of the bards, anstruth harp|xdmg", level({ "cure wounds": 5 })],
  ["named:instrument of the bards, canaith mandolin|xdmg", level({ "cure wounds": 3 })],
  ["named:invincible's reins|icc", level({ "find steed": 5 })],
  ["named:staff of power|xdmg", level({ "fireball": 5, "lightning bolt": 5 })],
  ["named:staff of the magi|xdmg", level({ "fireball": 7, "lightning bolt": 7 })],
]);

/** An upstream spell effect as the book prints it, or undefined when it is not the wearer's to cast. */
export function reviewSpell(review: SpellReview, effect: Extract<ItemEffect, { kind: "spell" }>): ItemEffect | undefined {
  const { cost: upstreamCost, level: upstreamLevel, ...spell } = effect;
  const name = effect.name.toLowerCase();
  if (review.omit === "all" || review.omit?.includes(name)) return undefined;
  const castLevel = review.level?.[name] ?? upstreamLevel;
  const saveDc = review.saveDc?.[name];
  const attackBonus = review.attackBonus?.[name];
  const noConcentration = review.noConcentration?.includes(name);
  return {
    ...spell,
    ...(castLevel !== undefined ? { level: castLevel } : {}),
    ...(saveDc !== undefined ? { saveDc } : {}),
    ...(attackBonus !== undefined ? { attackBonus } : {}),
    ...(noConcentration ? { noConcentration } : {}),
    cost: review.sharedUse?.spells.includes(name) ? { kind: "charges", amount: 1 } : review.cost?.[name] ?? upstreamCost,
  };
}
