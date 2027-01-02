import type { HitAmount, HitChange } from "shared/domain/dnd5e/statChange.js";

// What the text of an item adds to attack and damage rolls and no field of the source data holds. Each row was read from the
// item's own text. A weapon's plain bonus is not here: it has a field. Keys are import keys, for a family the family's.
//
// An extra is a row when it comes free with a hit. One that is paid for (an action, a Reaction, a charge, a daily use, a slot,
// a Hit Die) is not: `itemHitTexts` names those, or the price would never be paid. A state that was paid for, such as a blade
// set ablaze, is a row with its condition, since every hit in it is free.

/** `requires`: `equipped` holds without attunement on an item that has it. Nobody equips ammunition. */
export type ItemHit = HitChange & { requires?: "equipped" | "carried"; fixed?: true };
type More = Omit<Partial<ItemHit>, "kind" | "to" | "amount">;

const MELEE = ["meleeWeapon", "unarmed", "meleeSpell"] as const, WEAPON = ["meleeWeapon", "rangedWeapon"] as const, SPELL_ATTACK = ["meleeSpell", "rangedSpell"] as const;
const made = (kinds: readonly NonNullable<NonNullable<HitChange["only"]>["with"]>[number][], types?: string[]): More => ({ only: { with: [...kinds], ...(types && { types }) } });
/** Where the text speaks of melee attacks and not of melee weapons. */
const reaching = (...kinds: Parameters<typeof made>[0]): More => ({ only: { ...made(kinds).only, reach: "melee" } });
const THIS = made(["this"]), UNARMED = made(["unarmed"]);

/** "2d6" or a number. */
const amount = (text: string | number): HitAmount => {
  if (typeof text === "number") return text;
  const [count, sides] = text.split("d").map(Number);
  return { count, sides };
};
const damage = (value: HitAmount | string, type?: string | string[], more: More = {}): ItemHit =>
  ({ kind: "add", to: "damage", amount: typeof value === "string" ? amount(value) : value, ...(typeof type === "string" ? { type } : type && { types: type }), ...more });
/** Extra damage of the weapon itself. */
const hit = (value: string | number, type?: string | string[], when?: string): ItemHit => damage(value, type, { ...THIS, ...(when && { when }) });
/** The same number on attack and damage rolls. */
const plus = (value: HitAmount, more: More = THIS): ItemHit[] => (["attack", "damage"] as const).map(to => ({ kind: "add", to, amount: value, ...more }));
/** One bonus to one damage roll of a spell. */
const focus = (...types: string[]) => [damage(1, undefined, { ...made(["spell"], types), when: "on one damage roll of the spell" })];

const DRAGON_BREATH = ["acid", "cold", "fire", "force", "lightning", "necrotic", "poison", "psychic", "radiant", "thunder"], CHROMATIC = ["acid", "cold", "fire", "lightning", "poison"];
/** The weapon has the type of its own dragon, one for good. */
const breath = (value: string): ItemHit => ({ ...hit(value, DRAGON_BREATH), fixed: true });
const UNDEAD = "against an Undead", UNHOLY = "against a Fiend or an Undead", GIANT = "against a Giant", DRAGON = "against a Dragon", GOOD = "against a good creature";
const CRIT = "on a 20", THROWN = "when thrown", ABLAZE = "while ablaze", HALF = "at half your Hit Points or fewer";
const KEPT_HEAD = "on a 20, when it keeps its head";

const ROWS: Record<string, ItemHit[]> = {
  // ── Every hit ──
  "family:vicious weapon|xdmg": [hit("2d6")],
  "family:frost brand|xdmg": [hit("1d6", "cold")],
  "family:ruidium weapon|crcotn": [hit("2d6", "psychic")],
  "family:sword of wounding|xdmg": [hit("2d6", "necrotic")],
  "family:life-sapping blade|aud": [hit("2d4", "necrotic")],
  "family:crystal blade|ftd": [hit("1d8", "radiant")],
  "family:stirring dragon's wrath weapon|ftd": [breath("1d6")],
  "family:wakened dragon's wrath weapon|ftd": [breath("2d6")],
  "family:ascendant dragon's wrath weapon|ftd": [breath("3d6")],
  "family:dragon wing bow|ftd": [breath("1d6")],
  "family:bow of conflagration|bmt": [hit("1d6", "fire")],
  "family:glimmering moonbow|bmt": [hit("1d6", "radiant")],
  "named:adze of annam|bgg": [hit("3d12", "force")],
  "named:akmon, hammer of purphoros|mot": [hit("3d10", "fire")],
  "named:bloodvenom blade|icc": [hit("2d6", "poison")],
  "named:dekella, bident of thassa|mot": [hit("2d10", "cold")],
  "named:devotee's censer|tce": [hit("1d8", "radiant")],
  "named:doomhammer|wow": [hit("1d8", "lightning")],
  "named:drown|pota": [hit("1d8", "cold")],
  "named:dyrrn's tentacle whip|erlw": [hit("1d6", "psychic")],
  "named:fate cutter shears|bmt": [hit("1d6", "force")],
  "named:flail of tiamat|ftd": [hit("5d4", CHROMATIC)],
  "named:frostmourne|wow": [hit("2d12", "cold")],
  "named:grave reaper|au": [hit("2d8", "necrotic")],
  "named:ironfang|pota": [hit("1d8", "thunder")],
  "named:khrusor, spear of heliod|mot": [hit("2d8", "radiant")],
  "named:lash of immolation|bgg": [hit("1d6", "fire")],
  "named:lute of thunderous thumping|xdmg": [hit("2d8", "thunder")],
  "named:mastix, whip of erebos|mot": [hit("2d8", "necrotic")],
  "named:nightbringer|mcv2dc": [hit("4d4", "radiant")],
  "named:ruin's wake (dormant)|egw": [hit("1d8", "piercing")],
  "named:ruin's wake (awakened)|egw": [hit("2d8", "piercing")],
  "named:ruin's wake (exalted)|egw": [hit("2d8", "piercing")],
  "named:serpent's fang|cm": [hit("1d10", "poison")],
  "named:shadowmourne|icc": [hit("1d12", "necrotic")],
  "named:shalamayne|wow": [hit("2d12", "force")],
  "named:spider staff|pabtso": [hit("1d6", "poison")],
  "named:staff of the forgotten one|toa": [hit("3d6", "necrotic")],
  "named:sulfuras, hand of ragnaros|wow": [hit("1d10", "fire")],
  "named:sun staff|bmt": [hit("1d8", "fire")],
  "named:tinderstrike|pota": [hit("2d6", "fire")],
  "named:wand of orcus|xdmg": [hit("2d12", "necrotic")],
  "named:windvane|pota": [hit("1d6", "lightning")],
  "named:witchlight vane|wbtw": [hit("1d8", "radiant")],

  // ── Every hit, and more against some ──
  "named:ashbringer|wow": [hit("1d10", "fire"), hit("2d10", "fire", UNDEAD)],
  "named:ashbringer (true state)|wow": [hit("1d10", "fire"), hit("2d10", "fire", UNDEAD)],
  "named:corrupted ashbringer|wow": [hit("1d10", "fire"), hit("2d10", "fire", UNDEAD)],
  "named:dragontooth dagger|rot": [hit("1d6", "acid"), hit("1d6", "acid", "against enemies of the Cult of the Dragon"), ...plus(1, { ...THIS, when: "against enemies of the Cult of the Dragon" })],
  // Attuned it has a second +1 and a second die.
  "named:hazirawn|hotdq": [{ ...hit("1d6", "necrotic"), requires: "equipped" }, hit("1d6", "necrotic")],
  "named:thunderous greatclub|xdmg": [hit("1d8", "thunder"), hit("2d8", "thunder", "against an object nobody wears or carries")],

  // ── A kind of target ──
  "family:giant slayer|xdmg": [hit("2d6", undefined, GIANT)],
  "family:dragon slayer|xdmg": [hit("3d6", undefined, DRAGON)],
  "family:corpse slayer|egw": [hit("1d8", undefined, UNDEAD)],
  "family:dragonlance|ftd": [hit("3d6", "force", DRAGON)],
  "family:holy avenger|xdmg": [hit("2d10", "radiant", UNHOLY)],
  "family:executioner's axe|xdmg": [hit("2d6", "slashing", "against a Humanoid")],
  "named:azuredge|wdh": [hit("2d6", "radiant", UNHOLY)],
  "named:bloodaxe|egw": [hit("1d6", "necrotic", "not against a Construct or an Undead")],
  "named:dawnbringer|oota": [hit("1d8", "radiant", UNDEAD)],
  "named:dragon thighbone club|skt": [hit("2d8", "bludgeoning", DRAGON)],
  "named:duskcrusher|egw": [hit("1d8", "radiant", UNDEAD)],
  "named:flayer slayer|pabtso": [hit("1d12", "slashing", "against an Aberration")],
  "named:gurt's greataxe|skt": [hit("2d12", "slashing", "against a human")],
  "named:light's vengeance|icc": [hit("2d10", "radiant", UNDEAD)],
  "named:lightbringer|pabtso": [hit("1d6", "radiant", `${UNDEAD}, while it glows`)],
  "named:mace of disruption|xdmg": [hit("2d6", "radiant", UNHOLY)],
  "named:macuahuitl|tftyp": [hit("2d6", undefined, "against a Plant")],
  "named:nepenthe|vrgr": [hit("2d10", "radiant", UNHOLY)],
  "named:ranseur of torture|coa": [hit("1d10", "necrotic", GOOD), hit("1d10", "piercing", "against a wounded creature")],
  "named:ruby rod of asmodeus|coa": [hit("2d12", "necrotic", GOOD)],
  "named:ruinblade|imr": [hit("1d8", "force", UNDEAD)],
  "named:saint markovia's thighbone|cos": [hit("2d6", "radiant", UNHOLY)],
  "named:scourge of shadow|coa": [hit("4d4", "necrotic", GOOD)],
  "named:sun blade|xdmg": [hit("1d8", "radiant", UNDEAD)],
  "named:sunsword|cos": [hit("1d8", "radiant", UNDEAD)],
  "named:sword of kas|xdmg": [hit("2d10", "slashing", UNDEAD)],
  "named:twin blades of azzinoth|wow": [hit("2d8", "psychic", "against a Fiend")],
  "named:waythe|tftyp": [hit("2d6", "slashing", GIANT)],
  "named:woodcutter's axe|wbtw": [hit("2d6", "slashing", "against a plant or a wooden object")],
  "named:wrought-iron tower|coa": [hit("3d6", "fire", GOOD)],
  "named:yester hill axe|cos": [hit("1d8", "slashing", "against a plant")],
  "family:oathbow|xdmg": [hit("3d6", "piercing", "against your sworn enemy")],

  // ── How it is wielded, and by whom ──
  "named:axe of the dwarvish lords|xdmg": [hit("1d8", "force", THROWN), hit("1d8", "force", `${THROWN} ${GIANT}`), hit(20, "slashing", CRIT)],
  "named:dwarven thrower|xdmg": [hit("1d8", "force", THROWN), hit("1d8", "force", `${THROWN} ${GIANT}`)],
  "named:elven thrower|bgg": [hit("1d8", undefined, THROWN), hit("1d8", undefined, `${THROWN} ${GIANT}`)],
  "named:whelm|xdmg": [hit("1d8", "force", THROWN), hit("3d8", "force", `${THROWN} against a Construct, an Elemental or a Giant`)],
  "named:javelin of backbiting|tftyp": [hit("1d6", undefined, THROWN)],
  "named:spear of backbiting|tftyp": [hit("1d6", undefined, THROWN)],
  "family:stygian spear|coa": [hit("1d6", undefined, THROWN), hit("2d6", "poison", "against the ally that a 1 turned it on")],
  "named:red wizard blade|hat-lmi": [hit("3d12", "necrotic", "with a melee attack")],
  "named:sword of zariel|bgdia": [hit("2d8", "radiant", "in one hand"), hit("3d10", "radiant", "in two hands")],
  "named:blood spear|cos": plus(2, { ...THIS, when: "for the wielder that Kavan chose" }),
  "family:mind blade|vgm": [hit("2d6", "psychic", "for its intended wielder")],
  "named:mind lash|vgm": [hit("2d4", "psychic", "for an illithid")],
  "family:bow of melodies|bmt": [
    { kind: "add", to: "attack", amount: 1, ...THIS, when: "Melody of Precision, proficient in Performance" },
    { kind: "add", to: "attack", amount: 1, ...THIS, when: "Melody of Precision, with Expertise in it" },
    damage({ of: "cha" }, "thunder", { ...THIS, when: "Melody of Reverberation" }),
  ],
  "family:moonblade|xdmg": [hit("1d6", "force", "for each time it has that rune")],
  "named:rakdos riteknife|ggr": [hit("1d4", "necrotic", "for each soul in it")],
  "family:gambler's blade|llk": plus({ ask: "the bonus you chose for it" }),

  // ── On a 20 ──
  "family:vicious +1 weapon|ai": [hit(7, undefined, CRIT)],
  "family:sword of life stealing|xdmg": [hit(15, "necrotic", `${CRIT}, not against a Construct or an Undead`)],
  "family:sword of sharpness|xdmg": [hit(14, "slashing", CRIT)],
  "family:vorpal sword|xdmg": [hit(30, "slashing", KEPT_HEAD)],
  "family:silvered weapon|xdmg": [damage({ ask: "one more weapon die" }, undefined, { ...THIS, when: "on a Critical Hit against a shape-shifted creature" })],
  "named:blade of avernus|bgdia": [hit("6d8", "slashing", KEPT_HEAD)],
  "named:fane-eater|bgdia": [hit("2d8", "necrotic", CRIT)],
  "named:mace of smiting|xdmg": [hit(7, "bludgeoning", CRIT), hit(7, "bludgeoning", `${CRIT} against a Construct`), ...plus(2, { ...THIS, when: "against a Construct" })],
  "named:snicker-snack|wbtw": [hit("6d8", "slashing", KEPT_HEAD)],
  "named:staff of the ivory claw|egw": [damage("3d6", "radiant", { ...made(SPELL_ATTACK), when: "on a Critical Hit" })],
  "named:tearulai|wdmm": [hit(14, "slashing", CRIT)],
  "named:wave|xdmg": [hit(21, "necrotic", CRIT)],

  // ── While it is switched on ──
  "family:flame tongue|xdmg": [hit("2d6", "fire", ABLAZE)],
  "family:starshot crossbow|bmt": [hit("2d8", "fire", "while Flames lasts")],
  "named:flame tongue shortsword of greed|tftyp": [hit("2d6", "fire", ABLAZE)],
  "named:mace of the black crown (dormant)|egw": [hit("1d6", "fire", ABLAZE)],
  "named:mace of the black crown (awakened)|egw": [hit("2d6", "fire", ABLAZE)],
  "named:mace of the black crown (exalted)|egw": [hit("3d6", "fire", ABLAZE)],
  "named:shadowfang|wow": [hit("2d6", "necrotic", "while transformed")],
  "named:rod of lordly might|xdmg": [hit("2d6", "fire", "as a flaming sword")],
  "named:hammer of runic focus|bmt": plus(3, { ...THIS, when: "inside its rune" }),
  "named:bloodrage greataxe|bmt": plus(2, { ...THIS, when: HALF }),
  "named:grovelthrash (dormant)|egw": [hit("2d6", "bludgeoning", "if you take 1d6 Psychic damage")],
  "named:grovelthrash (awakened)|egw": [hit("2d6", "bludgeoning", "if you take 1d6 Psychic damage")],
  "named:grovelthrash (exalted)|egw": [hit("2d6", "bludgeoning", "if you take 1d6 Psychic damage"), hit("2d6", "bludgeoning", "below half your Hit Points")],

  // ── A weapon it turns into or sits on, which Gear does not show as one ──
  "named:baba yaga's mortar and pestle|tce": plus(3, { ...made(["meleeWeapon"]), when: "with the pestle as a quarterstaff" }),
  "named:donjon's sundering sphere|bmt": plus(1, { ...made(["meleeWeapon"]), when: "with the weapon it is attached to" }),
  "named:infiltrator's key (awakened)|egw": plus(1, { ...made(WEAPON), when: "with the key as a dagger" }),
  "named:infiltrator's key (exalted)|egw": plus(1, { ...made(WEAPON), when: "with the key as a dagger" }),
  "named:platinum scarf|ftd": [damage("2d4", "radiant", { ...made(WEAPON), when: "with its hammer against a chromatic dragon" })],
  "named:warrior's passkey|bmt": plus(1, { ...made(["meleeWeapon"]), when: "with the key as a longsword" }),

  // ── Ammunition ──
  ...Object.fromEntries([1, 2, 3].map(bonus => [`family:+${bonus} ammunition|xdmg`, plus(bonus, { ...made(["rangedWeapon"]), when: "fired with it", requires: "carried" })])),
  "named:sling bullets of althemone|mot": [
    ...plus(2, { ...made(["rangedWeapon"]), when: "fired with one", requires: "carried" }),
    damage("2d8", "lightning", { ...made(["rangedWeapon"]), when: "with a bullet of Fulguration", requires: "carried" }),
    damage("1d10", "force", { ...made(["rangedWeapon"]), when: "with a Stunning bullet", requires: "carried" }),
  ],

  // ── Every attack of whoever wears or holds it ──
  ...Object.fromEntries([1, 2, 3].map(bonus => [`named:+${bonus} wraps of unarmed power|xdmg`, plus(bonus, UNARMED)])),
  "family:demon armor|xdmg": plus(1, UNARMED),
  "named:insignia of claws|hotdq": [...plus(1, UNARMED), ...plus(1, { ...made(["meleeWeapon"]), when: "with a natural weapon" })],
  "named:eldritch claw tattoo|tce": [...plus(1, UNARMED), damage("1d6", "force", { ...reaching("meleeWeapon", "unarmed"), when: "during Eldritch Maul" })],
  "named:gloves of soul catching|cm": [damage("2d10", "force", UNARMED)],
  "named:wyrmreaver gauntlets|bgg": [damage("1d6", "force", UNARMED)],
  ...Object.fromEntries(["", "unmatched ", "greater ", "endless "].flatMap(rank => [
    [`named:ashen band of ${rank}might|icc`, [damage(1, undefined, reaching("meleeWeapon"))]],
    [`named:ashen band of ${rank}vengeance|icc`, [damage(2, undefined, made(["rangedWeapon"]))]],
  ])),
  "named:bracers of archery|xdmg": [damage(2, undefined, { ...made(["rangedWeapon"]), when: "with a Longbow or Shortbow" })],
  "named:gauntlets of flaming fury|bgdia": [damage("1d6", "fire", { ...made(["meleeWeapon"]), when: "while the weapon in hand is aflame" })],
  "named:helm of brilliance|xdmg": [damage("1d6", "fire", { ...made(WEAPON), when: "while the weapon blazes" })],
  "named:hand of vecna|xdmg": [damage("2d8", "cold", { ...reaching("meleeWeapon", "meleeSpell"), when: "with the hand or a weapon it holds" })],
  "named:white dragon mask|rotos": [damage("1d8", "cold", { ...reaching(...MELEE), when: HALF })],
  ...Object.fromEntries([["dormant", 1], ["awakened", 2], ["exalted", 3]].map(([state, bonus]) =>
    [`named:hide of the feral guardian (${state})|egw`, plus(Number(bonus), { ...reaching(...MELEE), when: "in another shape" })])),
  "named:cape of enlargement|pabtso": [damage({ of: "proficiency" }, undefined, { ...made([...WEAPON, "unarmed"]), when: "while enlarged" })],
  "named:moon card|bmt": [damage("1d6", "force", { ...made([...WEAPON, "unarmed"]), when: "while transformed" })],
  "named:ring of red fury|crcotn": [damage({ of: "proficiency" }, undefined, { when: "on a hit during Ruidium Rage" })],
  "named:talarith|bam": [damage("1d6", "force", { ...made(WEAPON), when: "worn by a reigar" })],
  "named:mythallar cloak|nf": [damage("1d4", "radiant", { when: "on a hit, once on each of your turns" })],
  "named:spindle of fate|bmt": [damage("1d6", undefined, { when: "against the creature you doomed, once a turn" })],
  "named:tiny abomination in a jar|icc": [damage(2, undefined, { when: "for each Mote of Anger" })],

  // ── Spells ──
  "named:accounting and valuation of all things|coa": [{ kind: "add", to: "attack", amount: 3, ...made(SPELL_ATTACK) }],
  "named:amulet of the inferno|coa": [{ kind: "add", to: "attack", amount: 3, ...made(SPELL_ATTACK) }],
  "named:infernal amulet|coa": [{ kind: "add", to: "attack", amount: 2, ...made(SPELL_ATTACK) }],
  "named:ashen band of endless destruction|icc": [damage(3, undefined, { ...made(["spell"]), when: "on one damage roll of each spell" })],
  "named:outer essence shard (evil)|tce": [damage("3d6", "necrotic", { ...made(["spell"]), when: "to one creature, with Metamagic on the spell" })],
  ...Object.fromEntries(["stirring", "wakened", "ascendant"].map(state =>
    [`named:${state} dragon-touched focus|ftd`, [damage("1d6", undefined, { ...made(["spell"], CHROMATIC), when: "from a chromatic hoard, on one damage roll of a spell cast with a slot" })]])),
  "family:imbued wood (fernian ash)|erlw": focus("fire"),
  "family:imbued wood (irian rosewood)|erlw": focus("radiant"),
  "family:imbued wood (kythrian manchineel)|erlw": focus("acid", "poison"),
  "family:imbued wood (lamannian oak)|erlw": focus("lightning", "thunder"),
  "family:imbued wood (mabaran ebony)|erlw": focus("necrotic"),
  "family:imbued wood (risian pine)|erlw": focus("cold"),
  "family:imbued wood (shavarran birch)|erlw": focus("force"),
  "family:imbued wood (xorian wenge)|erlw": focus("psychic"),
};
export const itemHits: ReadonlyMap<string, readonly ItemHit[]> = new Map(Object.entries(ROWS));

/** Items whose text speaks of more damage or a bonus to these rolls and that have no row for it. */
export const itemHitTexts: Readonly<Record<string, readonly string[]>> = {
  "Paid for each time: its use says it": [
    "named:baba yaga's pestle|tce", "named:blackstaff|wdh", "named:blood amulet|au", "named:blood fury tattoo|tce", "named:crown of the wrath bringer|bgg",
    "named:devlin's staff of striking|toa", "named:eldritch staff|wbtw", "named:fulminating treatise|tce", "named:gauntlets of rage|coa", "named:hunter's coat|egw",
    "named:obviator's lenses|ai", "named:rogue card|bmt", "named:staff of striking|xdmg", "named:staff of thunder and lightning|xdmg", "named:staff of withering|xdmg",
  ],
  "Used up, drunk or put on a weapon: its use says it": ["family:ammunition of slaying|xdmg", "named:basic poison|xphb", "named:blasting powder|egw", "named:oil|xphb", "named:potion of pugilism|xdmg"],
  "For everybody in a place": ["named:banner of the krig rune|skt"],
  "Only for the weapon that takes its magic, which ends the item": ["named:opal of the ild rune|skt"],
  "One of many random gifts": ["named:deck of wonder|bmt", "named:teeth of dahlver-nar|tce", "named:the infernal machine of lum the mad|imr"],
};
