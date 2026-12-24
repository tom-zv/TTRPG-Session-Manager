import type { ItemEffect, ItemSpellCost, ItemWielder } from "shared/domain/dnd5e/item.js";

// Key specifics by their originating family, so a base weapon's name or a reprint cannot opt in.
type Passive = Exclude<ItemEffect, { kind: "spell" }>;
type Review = (effect: Passive) => Passive | undefined;
const omit = (...kinds: Passive["kind"][]): Review => effect => kinds.includes(effect.kind) ? undefined : effect;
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
    effect.kind === "saves" ? { ...effect, bonus: 1 } : effect], // +4 only against dropping or disarm
  ["named:staff of the spirit aegis|aud", effect =>
    effect.kind === "defense" && effect.mode === "resist" && effect.value !== "necrotic" ? undefined : effect], // Unholy Protection
  ["named:leather golem armor|llk", omit("saves")], // magic only
  ["named:statuette of saint markovia|cos", omit("saves")], // good carriers
  ["named:rod of alertness|xdmg", omit("saves")], // inside activated aura
  ["named:armor of invulnerability|xdmg", omitDefense("immune")], // Metal Shell action
  ["named:baba yaga's mortar and pestle|tce", omit("attack")], // extended pestle only
  ["named:banner of the krig rune|skt", omit("attack", "defense")], // transferred ward or activated aura
  ["named:blood spear|cos", omit("attack")], // Kavan's chosen wielder
  ["named:bloodrage greataxe|bmt", omit("attack")], // half HP or less
  ["named:book of exalted deeds|xdmg", omit("abilityScore")], // permanent after study
  ["named:deck of many more things|bmt", omit("defense")], // drawn card
  ["named:deck of wonder|bmt", omit("attack", "saves", "defense")], // drawn card
  ["named:donjon's sundering sphere|bmt", omit("attack")], // fused weapon
  ["named:elemental essence shard (earth)|tce", omit("defense")], // choose one after Metamagic
  ["named:gauntlets of rage|coa", omit("defense")], // furious
  ["named:ghost step tattoo|tce", omit("defense")], // incorporeal
  ["named:glowrune pigment|bgg", omit("defense")], // painted target
  ["named:hammer of runic focus|bmt", omit("attack")], // inside activated rune
  ["named:maddgoth's helm|wdmm", omit("defense")], // castle grounds
  ["named:moon card|bmt", omit("defense")], // one-minute transformation
  ["named:muroosa balm|egw", omit("defense")], // one hour per application
  ["named:nightbringer|mcv2dc", omit("defense")], // evil alignment and one chosen damage type
  ["named:niko's mace|uthftlh", omit("attack")], // summoned celestial's spell attacks
  ["named:nimbus coronet|bgg", omit("defense")], // cloud form
  ["named:platinum scarf|ftd", omit("armorClass", "defense")], // temporary shield's wielder
  ["named:ring of red fury|crcotn", omit("defense")], // Ruidium Rage
  ["named:shield of the uven rune|wdmm", omit("attack")], // transferred weapon
  ["named:teeth of dahlver-nar|tce", omit("armorClass", "defense")], // particular implanted tooth
  ["named:the infernal machine of lum the mad|imr", omit("attack", "defense")], // individual rolls
  ["named:warrior's passkey|bmt", omit("attack")], // transformed longsword
  ["named:wyrmreaver gauntlets|bgg", omit("defense")], // choose one after resting
  ["family:glimmering moonbow|bmt", omit("defense")], // semi-incorporeal
  ["family:hammer of thunderbolts|xdmg", omit("abilityScore")], // increases another item's bestowed score
]);

for (const tier of ["dormant", "awakened", "exalted"]) {
  // Transformed melee attacks and dagger form only (the dormant key has no dagger form).
  reviewedPassives.set(`named:hide of the feral guardian (${tier})|egw`, omit("attack"));
  reviewedPassives.set(`named:infiltrator's key (${tier})|egw`, omit("attack"));
}

/**
 * Upstream marks these as consumables because they break with their last charge. Until then they work for whoever carries
 * them.
 */
export const lastingConsumables: ReadonlySet<string> = new Set([
  "named:scarab of protection|xdmg", "named:talisman of pure good|xdmg", "named:talisman of ultimate evil|xdmg",
  "named:talisman of pure good|dmg", "named:talisman of ultimate evil|dmg",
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
}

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
  ["named:crystal ball of telepathy|xdmg", dc(17, "scrying", "suggestion")],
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
  return {
    ...spell,
    ...(castLevel !== undefined ? { level: castLevel } : {}),
    ...(saveDc !== undefined ? { saveDc } : {}),
    ...(attackBonus !== undefined ? { attackBonus } : {}),
    cost: review.sharedUse?.spells.includes(name) ? { kind: "charges", amount: 1 } : review.cost?.[name] ?? upstreamCost,
  };
}
