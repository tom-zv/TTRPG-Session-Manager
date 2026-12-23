import { describe, expect, test } from "vitest";
import { readActionFacts, type ActionDamage, type ActionFacts } from "./actionFacts.js";

/** The facts as the text prints them: every value is followed back to the words it was read from. */
function read(text: string, name = "Strike") {
  const facts: ActionFacts = readActionFacts({ name, text });
  const words = ({ span }: { span: { start: number; end: number } }) => text.slice(span.start, span.end);
  const damage = (value: ActionDamage) => words(value);
  return {
    ...(facts.attack ? { bonus: facts.attack.bonus, bonusWords: words(facts.attack) } : {}),
    ...(facts.hit ? { hit: damage(facts.hit) } : {}),
    ...(facts.hit?.alternatives.length ? { or: facts.hit.alternatives.map(other => `${damage(other)} | ${other.condition}`) } : {}),
    saves: facts.saves.map(save => `${words(save)} ${save.ability}: ${damage(save.damage)} / ${save.onSuccess}`),
  };
}

const melee = (hit: string) => `Melee Weapon Attack: +6 to hit, reach 5 ft., one target. Hit: ${hit}`;

describe("attacks", () => {
  test("reads the 2014 wording with typed parts", () => {
    const text = "Melee Weapon Attack: +9 to hit, reach 10 ft., one target. Hit: 16 (2d10 + 5) piercing damage plus 7 (2d6) fire damage.";
    expect(readActionFacts({ name: "Bite", text }).hit).toMatchObject({
      parts: [{ type: "piercing", average: 16, dice: "2d10+5" }, { type: "fire", average: 7, dice: "2d6" }],
      alternatives: [],
    });
    expect(read(text)).toEqual({ bonus: 9, bonusWords: "+9", hit: "16 (2d10 + 5) piercing damage plus 7 (2d6) fire damage", saves: [] });
  });

  test("reads the 2024 wording, a flat amount and negative numbers", () => {
    expect(read("Melee Attack Roll: +4, reach 5 ft. Hit: 1 Piercing damage.")).toEqual({ bonus: 4, bonusWords: "+4", hit: "1 Piercing damage", saves: [] });
    const weak = "Ranged Weapon Attack: −1 to hit, range 20/60 ft., one target. Hit: 1 (1d4 − 1) piercing damage.";
    expect(readActionFacts({ name: "Dart", text: weak })).toMatchObject({
      attack: { bonus: -1 },
      hit: { parts: [{ average: 1, dice: "1d4-1" }] },
    });
  });

  test("offers a printed alternative only at its own condition", () => {
    expect(read(melee("7 (1d8 + 3) slashing damage, or 8 (1d10 + 3) slashing damage if used with two hands."))).toMatchObject({
      hit: "7 (1d8 + 3) slashing damage",
      or: ["8 (1d10 + 3) slashing damage | if used with two hands"],
    });
    expect(read("Melee Attack Roll: +5, reach 5 ft. Hit: 14 (2d10 + 3) Piercing damage, or 8 (1d10 + 3) Piercing damage if the swarm is Bloodied. If the target is a Medium or smaller creature in the swarm's space, the target has the Grappled condition (escape DC 13). Until the grapple ends, the target takes 7 (2d6) Necrotic damage at the end of each of its turns."))
      .toMatchObject({ hit: "14 (2d10 + 3) Piercing damage", or: ["8 (1d10 + 3) Piercing damage | if the swarm is Bloodied"] });
  });

  test.each([
    ["an unknown condition", "7 (1d8 + 3) slashing damage, or 8 (1d10 + 3) slashing damage if Sephek uses the weapon with two hands."],
    ["more damage after the alternative", "7 (1d8 + 3) slashing damage, or 8 (1d10 + 3) slashing damage if used with two hands, plus 5 (2d4) cold damage."],
    ["a condition on the first amount", "4 (1d8) piercing damage in bat form, or 7 (2d6) piercing damage in hybrid form."],
  ])("withholds the hit, keeping the bonus, for %s", (_, hit) => {
    expect(read(melee(hit))).toEqual({ bonus: 6, bonusWords: "+6", saves: [] });
  });

  test.each([
    ["a charge (#38)", "Melee Attack Roll: +6, reach 10 ft. Hit: 11 (2d6 + 4) Bludgeoning damage plus 5 (2d4) Radiant damage. If the target is a Huge or smaller creature and the elk moved 20+ feet straight toward it immediately before the hit, the target takes an extra 5 (2d4) Bludgeoning damage and has the Prone condition.", 6],
    ["a creature type (#79)", "Melee Weapon Attack: +10 to hit, reach 5 ft., one target. Hit: 19 (2d12 + 6) slashing damage; if the target is an Aberration, it takes an additional 6 (1d12) slashing damage, and if it is grappling a creature, it must succeed on a DC 15 Strength saving throw or its grapple ends.", 10],
    ["a grapple instead (#96)", "Melee Weapon Attack: +6 to hit, reach 5 ft., one creature. Hit: 8 (2d4 + 3) slashing damage. Instead of dealing damage, Doru can grapple the target (escape DC 13).", 6],
    ["advantage (#97)", "Melee Weapon Attack: +5 to hit, reach 5 ft., one target. Hit: 6 (1d6 + 3) slashing damage plus 5 (2d4) poison damage. If the faerie had advantage on the attack roll, the target takes an additional 3 (1d6) slashing damage.", 5],
    ["spent charges (#101)", "Melee Weapon Attack: +2 to hit, reach 5 ft., one target. Hit: 3 (1d6) bludgeoning damage, or 4 (1d8) bludgeoning damage when used with two hands, and Skylla can expend up to 3 of the staff's charges, dealing an extra 4 (1d8) lightning damage for each expended charge.", 2],
    ["a condition already held (#112)", "Melee or Ranged Attack Roll: +12, reach 5 ft. or range 20/60 ft. Hit: 17 (2d10 + 6) Piercing damage. If the target is a creature, it has the Frightened condition. If the target already has the Frightened condition, it takes an additional 10 (3d6) Psychic damage. Hit or Miss: The fauchard magically returns to the sarrukh's hand immediately after a ranged attack.", 12],
    ["a dash and a condition (Emerald Claw Knight)", "Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Bludgeoning damage—plus 4 (1d8) Necrotic damage if the knight is Bloodied—and the target has Disadvantage on its next attack roll before the start of the knight's next turn.", 5],
    ["a later increase worded without the word damage", melee("7 (1d8 + 3) slashing damage. Against a prone target the total increases by 5."), 6],
    ["a condition with no extra word", melee("7 (1d8 + 3) slashing damage if the knight is Bloodied."), 6],
  ])("offers the bonus alone beside %s", (_, text, bonus) => {
    expect(read(text)).toEqual({ bonus, bonusWords: `+${bonus}`, saves: [] });
  });

  test("keeps the hit when the failed save's damage comes later (Isperia)", () => {
    expect(read("Melee Weapon Attack: +12 to hit, reach 5 ft., one target. Hit: 21 (3d10 + 5) slashing damage. If the target is a creature, it must succeed on a DC 23 Wisdom saving throw or take 14 (4d6) psychic damage after each attack it makes against Isperia before the start of her next turn."))
      .toEqual({ bonus: 12, bonusWords: "+12", hit: "21 (3d10 + 5) slashing damage", saves: [] });
  });

  test.each([
    ["a second bonus", "Melee Weapon Attack: +2 to hit (+4 to hit with shillelagh), reach 5 ft., one target. Hit: 3 (1d6) bludgeoning damage.", { hit: "3 (1d6) bludgeoning damage", saves: [] }],
    ["a worded bonus", "Melee Attack Roll: Bonus equals your spell attack modifier, reach 5 ft. Hit: 1d8 + the spell's level Force damage.", { saves: [] }],
    ["two attacks to choose from", "Melee Weapon Attack: +5 to hit, reach 5 ft., one target. Hit: 4 (1d4 + 2) piercing damage. Or Ranged Weapon Attack: +5 to hit, range 20/60 ft., one target. Hit: 4 (1d4 + 2) piercing damage.", { saves: [] }],
  ])("offers no bonus for %s", (_, text, expected) => {
    expect(read(text)).toEqual(expected);
  });

  test("offers no damage for dice that cannot be rolled", () => {
    expect(read(melee("3 (0d6) fire damage."))).toEqual({ bonus: 6, bonusWords: "+6", saves: [] });
  });

  test("never reads a number out of, or across, a reference", () => {
    expect(read(melee("7 (2d6) {@spell fire damage|XPHB} damage."))).toEqual({ bonus: 6, bonusWords: "+6", saves: [] });
    expect(read(melee("7 (2d6) fire damage, and the target can't be helped by {@spell greater restoration}.")))
      .toMatchObject({ hit: "7 (2d6) fire damage" });
  });

  test("keeps spans true after a reference and between equal DCs", () => {
    expect(read("The lich casts {@spell fireball}. Each creature in a 20-foot radius must succeed on a DC 14 Dexterity saving throw or take 21 (6d6) fire damage. Each creature that is left must succeed on a DC 14 Constitution saving throw or take 7 (2d6) necrotic damage.").saves)
      .toEqual(["DC 14 dex: 21 (6d6) fire damage / none", "DC 14 con: 7 (2d6) necrotic damage / none"]);
  });

  const slash = "Melee Weapon Attack: +5 to hit, reach 5 ft., one target. Hit: 7 (1d8 + 3) slashing damage.";

  test.each([
    "Add 2 if charging.",
    "14 against prone targets.",
    "Against undead this is 14.",
    "Vulnerable creatures take 14.",
    "Halved if the target is behind cover.",
    "Maximum against objects.",
    "Roll two d8 if flanking.",
    "Roll two d8, and reroll ones, when raging.",
    "Max against objects.",
    "Add a d6 if it charged.",
    "Another d8 if flanking.",
    "Roll a second d8 if flanking.",
    "Two more d8 when raging.",
    "Against undead: 14. The target is also knocked prone.",
    "If flanking: 12. The target is pushed 5 feet.",
  ])("withholds the hit, keeping the bonus, beside %j", tail => {
    expect(read(`${slash} ${tail}`)).toEqual({ bonus: 5, bonusWords: "+5", saves: [] });
  });

  test.each([
    `${slash} +2 on a charge.`,
    `${slash} x2 vs objects.`,
    "Melee Weapon Attack: +5 to hit, reach 5 ft., one target. +2 against prone. Hit: 7 (1d8 + 3) slashing damage.",
    "Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Slashing damage. It gets +2 when flanking.",
    `${slash} The orc gains a +2 bonus to AC and attack rolls until its next turn.`,
    `${slash} It has +2 to AC and attacks while flanking.`,
  ])("offers neither bonus nor hit for a changed number in %j", text => {
    expect(read(text)).toEqual({ saves: [] });
  });

  test.each([
    "{@spell The target takes an extra 7 (2d6) fire damage.",
    "{@note Deals double damage to objects.}",
    "The target is {@condition poisoned|XPHB} and takes {@damage 2d6} more.",
    "{@spell Light|XPHB|It takes double}.",
  ])("reads what the sheet shows, so withholds the hit beside %j", tail => {
    expect(read(`${slash} ${tail}`)).toEqual({ bonus: 5, bonusWords: "+5", saves: [] });
  });

  test("withholds the bonus too for unread tag text inside the attack's own clause", () => {
    expect(read("Melee Weapon Attack: +5 to hit, reach 5 ft., one target {@note see below}. Hit: 7 (1d8 + 3) slashing damage."))
      .toEqual({ saves: [] });
  });

  test.each([
    ["an Armor Class bonus", "The knight gains a +2 bonus to AC until its next turn."],
    ["an Armor Class penalty", "The armor takes a −1 penalty to the AC it offers."],
    ["a halved speed", "The target's speed is halved until the end of its next turn."],
  ])("keeps the bonus and the hit beside %s", (_, tail) => {
    expect(read(`${slash} ${tail}`)).toEqual({ bonus: 5, bonusWords: "+5", hit: "7 (1d8 + 3) slashing damage", saves: [] });
  });

  test("stays quick on a long run of \"and\"", () => {
    expect(read(`${slash} It has resistance to ${"and ".repeat(200)}!`)).toMatchObject({ bonus: 5 });
  });

  test("offers nothing on a multiattack", () => {
    expect(read(melee("7 (2d6) fire damage."), "Multiattack")).toEqual({ saves: [] });
  });
});

describe("saves", () => {
  test("reads half on a success in the 2014 wording", () => {
    const text = "The wyrm exhales fire in a 30-foot cone. Each creature in that area must make a DC 17 Dexterity saving throw, taking 42 (12d6) fire damage on a failed save, or half as much damage on a successful one.";
    expect(readActionFacts({ name: "Fire Breath", text }).saves).toMatchObject([
      { ability: "dex", dc: 17, onSuccess: "half", damage: { parts: [{ type: "fire", average: 42, dice: "12d6" }] } },
    ]);
    expect(read(text).saves).toEqual(["DC 17 dex: 42 (12d6) fire damage / half"]);
  });

  test.each([
    ["half in the 2024 wording", "Constitution Saving Throw: DC 13, each creature in a 15-foot Emanation originating from the shambler. Failure: 14 (4d6) Poison damage. Success: Half damage.", "DC 13 con: 14 (4d6) Poison damage / half"],
    ["nothing in the 2024 wording", "Dexterity Saving Throw: DC 16, each creature in a 10-foot Emanation originating from the target. Failure: 10 (3d6) Thunder damage.", "DC 16 dex: 10 (3d6) Thunder damage / none"],
    ["nothing after or take", "Each creature within 10 feet must succeed on a DC 19 Constitution saving throw or take 10 (3d6) thunder damage and have the incapacitated condition until the end of its next turn.", "DC 19 con: 10 (3d6) thunder damage / none"],
    ["half in the sentence after (Force Wave)", "Each creature he chooses within a 30-foot-radius sphere centered on himself must succeed on a DC 17 Constitution saving throw or take 35 (10d6) force damage and be knocked prone. A creature that succeeds on the saving throw takes half as much damage and isn't knocked prone.", "DC 17 con: 35 (10d6) force damage / half"],
    ["a success that keeps a condition off (draconian breath)", "Each creature in that area must make a DC 14 Constitution saving throw. On a failed save, the creature takes 21 (6d6) poison damage and gains 1 level of exhaustion. On a successful save, the creature takes half as much damage, doesn't gain exhaustion, and is immune to all draconians' Noxious Breath for 24 hours.", "DC 14 con: 21 (6d6) poison damage / half"],
  ])("reads %s", (_, text, save) => {
    expect(read(text)).toEqual({ saves: [save] });
  });

  const classic = "Each creature in a 20-foot cone must succeed on a DC 14 Dexterity saving throw or take 21 (6d6) fire damage.";
  const failed = "Each creature in a 20-foot cone must make a DC 14 Dexterity saving throw, taking 21 (6d6) fire damage on a failed save.";
  const modern = "Dexterity Saving Throw: DC 14, each creature in a 20-foot Cone. Failure: 21 (6d6) Fire damage.";

  test.each([
    ...["Half on a save.", "Halved on a save.", "A successful save halves it.", "Creatures that save take 10.", "On a save: 10. The target is not pushed."].map(tail => `${classic} ${tail}`),
    ...["Save for half.", "It is halved on a successful save.", "A creature that saves takes half.", "Success: 10. The target is not pushed."].map(tail => `${failed} ${tail}`),
    ...["Half on a success.", "Success halves.", "On a save: 10. The target is not pushed."].map(tail => `${modern} ${tail}`),
  ])("offers no save beside unlisted success wording: %j", text => {
    expect(read(text).saves).toEqual([]);
  });

  test("keeps a save beside speed wording (Wing Attack)", () => {
    expect(read("Each creature within 15 feet of the greatwyrm must succeed on a DC 26 Dexterity saving throw or take 17 (2d6 + 10) bludgeoning damage and be knocked prone. The greatwyrm can then fly up to half its flying speed.").saves)
      .toEqual(["DC 26 dex: 17 (2d6 + 10) bludgeoning damage / none"]);
    expect(read(`${classic} A creature that fails has its speed halved. Its speed is halved until its next turn.`).saves)
      .toEqual(["DC 14 dex: 21 (6d6) fire damage / none"]);
  });

  test.each([
    ["Gastric Bloat", "Ranged Attack Roll: +11, range 120 ft. Hit: 39 (6d12) Acid damage, and the target gains 1 Exhaustion level. If the target dies from Exhaustion, it explodes, creating the following effect: Dexterity Saving Throw: DC 19, each creature in a 10-foot Emanation originating from the dead creature. Failure: 33 (6d10) Acid damage. Success: Half damage."],
    ["Kinetic Bomb", "If it reaches the ground, it explodes, creating the following effect. Dexterity Saving Throw: DC 20, each creature of Valanar's choice in a 60-foot-radius Sphere centered on the bomb. Failure: 42 (12d6) Force damage. Success: Half damage only."],
  ])("offers no 2024 save that a condition leads to (%s)", (_, text) => {
    expect(read(text).saves).toEqual([]);
  });

  test("keeps a 2024 save made on entering or ending a turn in an area", () => {
    expect(read("Whenever the swarm enters a creature's space or a creature enters the swarm or ends its turn there, that creature is subjected to the following effect (a creature makes this save only once per turn). Constitution Saving Throw: DC 13. Failure: 3 (1d6) Necrotic damage.").saves)
      .toEqual(["DC 13 con: 3 (1d6) Necrotic damage / none"]);
  });

  test("offers a rider save apart from the hit, including after Hit or Miss", () => {
    const bite = "Melee Weapon Attack: +5 to hit, reach 5 ft., one creature. Hit: 7 (1d8 + 3) piercing damage, and the target must make a DC 11 Constitution saving throw, taking 9 (2d8) poison damage on a failed save, or half as much damage on a successful one.";
    expect(read(bite)).toEqual({ bonus: 5, bonusWords: "+5", hit: "7 (1d8 + 3) piercing damage", saves: ["DC 11 con: 9 (2d8) poison damage / half"] });
    expect(read("Ranged Attack Roll: +10, range 120 ft. Hit: 15 (2d8 + 6) Bludgeoning damage. Hit or Miss: Earth explodes from the target's space, creating the following effect. Dexterity Saving Throw: DC 16, each creature in a 10-foot Emanation originating from and including the target. Failure: 10 (3d6) Thunder damage."))
      .toEqual({ bonus: 10, bonusWords: "+10", hit: "15 (2d8 + 6) Bludgeoning damage", saves: ["DC 16 dex: 10 (3d6) Thunder damage / none"] });
  });

  test("binds each repeated DC to its own ray", () => {
    const rays = "1: Charm Ray. Wisdom Saving Throw: DC 16. Failure: 13 (3d8) Psychic damage, and the target has the Charmed condition for 1 hour or until it takes damage. Success: Half damage only.\n2: Paralyzing Ray. Constitution Saving Throw: DC 16. Failure: The target has the Paralyzed condition and repeats the save at the end of each of its turns, ending the effect on itself on a success.\n3: Death Ray. Dexterity Saving Throw: DC 16. Failure: 55 (10d10) Necrotic damage. Success: Half damage.";
    expect(read(rays).saves).toEqual([
      "DC 16 wis: 13 (3d8) Psychic damage / half",
      "DC 16 dex: 55 (10d10) Necrotic damage / half",
    ]);
    expect(read("First Roar. Wisdom Saving Throw: DC 20, each enemy in a 500-foot Emanation originating from the sphinx. Failure: The target has the Frightened condition for 1 minute.\nThird Roar. Constitution Saving Throw: DC 20, each enemy in a 500-foot Emanation originating from the sphinx. Failure: 44 (8d10) Thunder damage, and the target has the Prone condition. Success: Half damage only.").saves)
      .toEqual(["DC 20 con: 44 (8d10) Thunder damage / half"]);
  });

  test.each([
    ["damage at a later turn (Sanguine Tentacles)", "Any creature entering that area for the first time on a turn or starting its turn there must succeed on a DC 13 Dexterity saving throw or be restrained by the tentacles. A creature that starts its turn restrained by the tentacles takes 10 (3d6) bludgeoning damage. A creature restrained by the tentacles can use its action to make either a DC 13 Strength (Athletics) check or a DC 13 Dexterity (Acrobatics) check, ending the restrained condition on itself on a success."],
    ["unknown words after the damage", "The target must succeed on a DC 23 Wisdom saving throw or take 14 (4d6) psychic damage after each attack it makes."],
    ["a success worded unexpectedly", "The target must succeed on a DC 15 Constitution saving throw or take 14 (4d6) poison damage. On a successful save, the target takes a quarter of that damage."],
    ["a choice of ability", "Each creature must succeed on a DC 15 Strength or Dexterity saving throw or take 14 (4d6) fire damage."],
    ["a conditional save", "If the target is a Large or smaller creature, it must succeed on a DC 15 Strength saving throw or take 14 (4d6) bludgeoning damage."],
    ["a save repeated later", "At the start of each of its turns, the target must make a DC 15 Constitution saving throw, taking 14 (4d6) poison damage on a failed save."],
    ["extra damage elsewhere", "Each creature must succeed on a DC 15 Dexterity saving throw or take 14 (4d6) fire damage. A creature that is prone takes an extra 7 (2d6) fire damage."],
  ])("offers no save for %s", (_, text) => {
    expect(read(text)).toEqual({ saves: [] });
  });
});

describe("mentions an import wrote", () => {
  test("read as their words, with every span in the text as given", () => {
    const text = "Melee {@rule Attack|XPHB|action}: +6, reach 5 ft. {@condition prone|XPHB|Prone} or not, Hit: 7 (2d6) fire damage.";
    const plain = "Melee Attack: +6, reach 5 ft. Prone or not, Hit: 7 (2d6) fire damage.";
    expect(read(plain)).toMatchObject({ bonus: 6, hit: "7 (2d6) fire damage" });
    expect(read(text)).toEqual(read(plain));

    const save = "{@rule Dexterity|XPHB|skill} Saving Throw: DC 15, each creature in a 30-foot {@rule Cone [Area of Effect]|XPHB|term|Cone}. Failure: 21 (6d6) Fire damage, and the target has the {@condition prone|XPHB|Prone} condition. Success: Half damage.";
    expect(read(save).saves).toEqual(["DC 15 dex: 21 (6d6) Fire damage / half"]);
  });

  test("of a creature read as its words too", () => {
    const text = "Melee Attack: +6, reach 5 ft. {@creature Wolf|XMM|Wolves} or not, Hit: 7 (2d6) fire damage.";
    const plain = "Melee Attack: +6, reach 5 ft. Wolves or not, Hit: 7 (2d6) fire damage.";
    expect(read(plain)).toMatchObject({ bonus: 6, hit: "7 (2d6) fire damage" });
    expect(read(text)).toEqual(read(plain));
    const save = (target: string) => read(`Constitution Saving Throw: DC 13, each ${target} in a 15-foot Emanation. Failure: 14 (4d6) Poison damage. Success: Half damage.`).saves;
    expect(save("wolf")).toHaveLength(1);
    expect(save("{@creature Wolf|XMM|wolf}")).toEqual(save("wolf"));
  });

  test("leave words that could change the damage in the reader's sight", () => {
    expect(read(melee("7 (2d6) fire damage. The target takes {@rule extra damage|XPHB|term} later."))).toEqual({ bonus: 6, bonusWords: "+6", saves: [] });
  });
});
