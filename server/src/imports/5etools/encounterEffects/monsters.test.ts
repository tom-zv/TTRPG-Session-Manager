import { expect, test } from "vitest";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { compilePacks } from "./compile.js";
import { enumerateInventory } from "./inventory.js";
import { buildPack } from "./monsters.js";

const pack = buildPack([]);

function apply(name: string, variantKey?: string) {
  const preset = pack.effects.find(entry => entry.preset.name === name)?.preset;
  const result = resolveEffectSnapshot(preset, { variantKey, context: { sourceDC: 9 } });
  if (!result.ok) throw new Error(name + JSON.stringify(result.issues));
  return result.value;
}

test("same-name bites stay on their own parent across reorder and an unreviewed rename fails closed", () => {
  const monsters = ["Ankheg", "Couatl"].map(name => ({
    name, source: "XMM", action: [{ name: "Bite" }, { name: name === "Ankheg" ? "Acid Spray {@recharge}" : "Constrict" }],
  }));
  function inventory() {
    return { ...enumerateInventory([{ path: "fixture", data: { monster: monsters } }]),
      ref: "fixture", inputDigest: pack.inputDigest };
  }
  const ids = new Set(inventory().candidates.map(row => row.id));
  const selected = { ...pack, reviews: pack.reviews.filter(row => ids.has(row.candidateId)),
    effects: pack.effects.filter(entry => entry.preset.sources?.some(source => ids.has(source.candidateId))) };
  const before = compilePacks(inventory(), [selected], "monsters");
  expect(before.report.errors).toEqual([]);
  monsters.reverse().forEach(monster => monster.action.reverse());
  const after = compilePacks(inventory(), [selected], "monsters");
  expect(after.report.errors).toEqual([]);
  expect(after.keys).toEqual(before.keys);
  expect(apply("Ankheg — Bite")).toMatchObject({ conditions: [{ name: "grappled" }],
    sources: [{ candidateId: "2024|xmm|monster|ankheg/action/bite" }] });
  expect(apply("Couatl — Bite")).toMatchObject({ conditions: [{ name: "poisoned" }],
    sources: [{ candidateId: "2024|xmm|monster|couatl/action/bite" }] });
  monsters[0].action[1].name = "New Fang";
  expect(compilePacks(inventory(), [selected], "monsters").report.errors.join(" ")).toContain("new%20fang");
});

test("petrification replaces restraint and stops the retry while a drone success grants immunity", () => {
  const ray = "Beholder — Eye Rays — 8: Petrification Ray";
  expect(apply(ray)).toMatchObject({ description: "CON DC 16", conditions: [{ name: "restrained" }],
    saves: [{ dc: 16, ability: "con", anchor: "target", boundary: "end", onFailure: "manual" }] });
  expect(apply(ray, "second-failure")).toMatchObject({ conditions: [{ name: "petrified" }],
    saves: [], duration: { kind: "manual" } });
  expect(apply("Chasme — Drone")).toMatchObject({ duration: { count: 100 }, saves: [{ dc: 12 }] });
  expect(apply("Chasme — Drone", "success-immunity")).toMatchObject({
    duration: { count: 14400 }, saves: [], conditions: [] });
});

test("a dependent grapple and a disappearing whirlwind release different recipients", () => {
  expect(apply("Behir — Constrict").conditions).toEqual([
    { name: "grappled" }, { name: "restrained", dependsOn: "grappled" },
  ]);
  const wind = "Djinni — Create Whirlwind";
  expect(apply(wind)).toMatchObject({ concentration: true, saves: [], conditions: [] });
  expect(apply(wind, "caught")).toMatchObject({ concentration: false,
    saves: [{ dc: 17, ability: "str" }], conditions: [{ name: "restrained" }] });
  expect(apply("Beast of the Sea — Beast's Strike").conditions).toEqual([{ name: "grappled" }]);
  expect(apply("Beast of the Land — Beast's Strike").conditions).toEqual([{ name: "prone" }]);
});

test("Chill separates caster reuse from the embedded spell and the dragon's own breath DC", () => {
  expect(apply("Adult Silver Dragon — Chill")).toMatchObject({ concentration: false, conditions: [],
    duration: { kind: "nextTurn", anchor: "source", boundary: "start" } });
  expect(apply("Adult Silver Dragon — Chill — Hold Monster")).toMatchObject({ concentration: true,
    duration: { count: 10 }, saves: [{ ability: "wis", dc: 19 }], conditions: [{ name: "paralyzed" }] });
  expect(apply("Adult Silver Dragon — Paralyzing Breath", "second-failure")).toMatchObject({
    concentration: false, saves: [{ ability: "con", dc: 20 }], conditions: [{ name: "paralyzed" }] });
  expect(apply("Adult Brass Dragon — Spellcasting — Shapechange").concentration).toBe(false);
});

test("monster-specific casts preserve prescribed level, exits and the actual Dream participants", () => {
  expect(apply("Succubus — Charm — Dominate Person")).toMatchObject({
    concentration: true, duration: { count: 4800 }, description: expect.stringContaining("DC 15") });
  expect(apply("Vampire — Charm — Charm Person")).toMatchObject({ concentration: false,
    duration: { count: 14400 }, reminders: [{ text: expect.stringMatching(/Friendly to the vampire and accepts its Bite/) }] });
  const hag = "Night Hag — Nightmare Haunting (1/Day; Requires Soul Bag)";
  expect(apply(hag + " — Dream")).toMatchObject({ conditions: [{ name: "incapacitated" }], duration: { count: 4800 } });
  expect(apply(hag + " — Dream", "nightmare")).toMatchObject({ conditions: [], duration: { kind: "manual" } });
  expect(apply(hag).reminders?.[0].text).toContain("maximum HP");
  expect(pack.effects.filter(entry => entry.preset.name.startsWith(hag))).toHaveLength(2);
});

test("Dryad Multiattack uses the same day-long charm and recast exit as Spellcasting", () => {
  for (const action of ["Multiattack", "Spellcasting"]) {
    expect(apply("Dryad — " + action + " — Charm Monster")).toMatchObject({
      duration: { count: 14400 }, concentration: false, description: expect.stringContaining("DC 14"),
      reminders: [{ text: expect.stringMatching(/friendly.*recast.*damage.*knows/i) }],
    });
  }
});

test("Arch-hag actions use Spellcasting while each coven keeps its own save and reuse rule", () => {
  for (const action of ["Malicious Magic", "Spellcasting"]) {
    expect(apply("Arch-hag — " + action + " — Hypnotic Pattern")).toMatchObject({
      description: "Save DC 22", concentration: true, duration: { count: 10 },
    });
  }
  expect(apply("Arch-hag — Tongue Twister")).toMatchObject({
    description: "CON DC 22", duration: { anchor: "target", boundary: "end" }, saves: [],
  });
  for (const [hag, dc] of [["Arch-hag", 19], ["Green Hag", 11]]) {
    expect(apply(hag + " — Coven Magic — Scrying").description).toMatch(new RegExp("DC " + dc + ".*long rest", "i"));
  }
  expect(apply("Adult Blue Dragon — Cloaked Flight — Invisibility").description).toContain("Caster only");
  expect(apply("Adult Blue Dragon — Spellcasting — Invisibility").description).toBe("Save DC 18");
});

test.each([
  ["Behir", "DEX DC 18", 30, 14, "one"],
  ["Kraken", "DEX DC 25", 50, 25, "all"],
  ["Purple Worm", "STR DC 19", 30, 21, "all"],
  ["Remorhaz", "STR DC 19", 30, 15, "all"],
  ["Tarrasque", "STR DC 27", 60, 20, "all"],
] as const)("%s checks the monster's save only after enough damage from inside", (name, save, damage, dc, scope) => {
  const victim = apply(name + " — Swallow");
  expect(victim).toMatchObject({ description: save, saves: [], duration: { kind: "manual" } });
  expect(victim.reminders?.[0].text).toMatch(new RegExp(
    damage + ".*one turn.*turn.end.*" + name + ".*CON DC " + dc + ".*" + scope + ".*prone", "i"));
});

test("toad acid repeats while the frog disgorges a survivor on its next turn", () => {
  const toad = apply("Giant Toad — Swallow");
  expect(toad).toMatchObject({ saves: [], duration: { kind: "manual" } });
  expect(toad.reminders?.[0].text).toMatch(/acid.*end of each.*toad.*bite/i);
  expect(toad.reminders?.[0].text).not.toMatch(/regurgitat|CON DC/i);
  expect(apply("Giant Frog — Swallow")).toMatchObject({
    duration: { kind: "nextTurn", anchor: "source", boundary: "end" },
    reminders: [{ text: expect.stringMatching(/acid.*survivor.*prone/i) }],
  });
});

test("Animal Spirit benefits the lord on either result while Hunger requires a failed area save", () => {
  for (const name of ["Animal Lord; Forager — Animal Spirit", "Animal Lord — Animal Spirit — Fortify (Forager Only)"]) {
    expect(apply(name)).toMatchObject({ saves: [], reminders: [{ text: expect.stringMatching(/either.*lord.*20/i) }] });
  }
  const hunger = "Gnoll Demoniac — Hunger of Yeenoghu";
  expect(apply(hunger)).toMatchObject({ concentration: true, description: expect.stringContaining("DEX DC 14") });
  expect(apply(hunger, "temporary-hp")).toMatchObject({ saves: [], concentration: false,
    duration: { kind: "manual" }, reminders: [{ text: expect.stringMatching(/fail.*gnoll.*see.*10/i) }] });
});

test("Bolster shares only advantage and a qualifying Bite benefits the sovereign", () => {
  expect(apply("Empyrean — Bolster").reminders?.[0].text).toMatch(/empyrean alone.*10/i);
  expect(apply("Empyrean — Bolster", "bolster").reminders?.[0].text).toMatch(/allies.*30.*advantage/i);
  expect(apply("Lizardfolk Sovereign — Bite").reminders?.[0].text).toMatch(/construct.*undead.*sovereign.*damage dealt/i);
});

const says = (name: string, variantKey?: string) =>
  apply(name, variantKey).reminders?.map(reminder => reminder.text).join(" ") ?? "";

test("a creature cast drops slot advice and states the targets its fixed level allows", () => {
  expect(says("Archmage — Spellcasting — Invisibility")).not.toMatch(/slot|add one recipient/i);
  expect(says("Spirit Naga — Spellcasting — Hold Person")).toMatch(/Targets up to 2 creatures/);
  expect(says("Bandit Deceiver — Spellcasting — Hold Person")).toMatch(/Targets up to 3 creatures/);
  expect(apply("Green Hag — Spellcasting — Invisibility").description).toMatch(/leaves no tracks/);
  expect(apply("Lamia — Spellcasting — Disguise Self").description).toMatch(/Large or Medium biped/);
  const casts = pack.effects.filter(entry => entry.key.includes("-cast-"));
  const texts = casts.flatMap(({ preset }) => [preset, ...(preset.variants ?? []).map(variant => variant.rules)]
    .flatMap(rules => rules.reminders?.map(reminder => reminder.text) ?? []));
  expect(texts.filter(text => !text || /slot/i.test(text))).toEqual([]);
});

test.each([
  ["Pit Fiend — Bite", undefined, /No HP regain.*21 \(6d6\) Poison at the start of each/],
  ["Horned Devil — Infernal Tail", undefined, /already wounded.*10 \(3d6\).*spell that restores HP.*DC 17/],
  ["Adult Gold Dragon — Weakening Breath", undefined, /Skip creatures already affected/],
  ["Purple Worm — Swallow", undefined, /Up to three swallowed/],
  ["Water Elemental — Whelm", undefined, /One Large or two Medium or smaller/],
  ["Clay Golem — Slam", undefined, /Acid damage taken/],
  ["Vampire Spawn — Bite", undefined, /Necrotic damage taken.*vampire regains/],
  ["Mummy — Rotting Fist", undefined, /Long Rest does not restore maximum HP.*10 \(3d6\)/],
  ["Beholder — Eye Rays", undefined, /reroll a repeat/],
  ["Werewolf — Shape-Shift", undefined, /Large hybrid or Medium wolf.*Only size changes/],
  ["Death Dog — Bite", undefined, /success ends it.*5 \(1d10\)/],
  ["Lich — Spirit Jar", undefined, /1d10 days.*lair/],
  ["Elemental Cataclysm — Cataclysmic Event — 3: Raging Storm", undefined, /DEX DC 23.*half on success/],
  ["Hydra — Multiple Heads", "burned", /no new heads/],
] as const)("%s says what the printed action requires", (name, variant, expected) => {
  expect(says(name, variant)).toMatch(expected);
});

test("timed revivals and recoveries use the printed time, rolled ones stay manual", () => {
  expect(apply("Flameskull — Undead Restoration").duration).toMatchObject({ kind: "rounds", count: 600 });
  expect(apply("Revenant — Undead Restoration").duration).toMatchObject({ kind: "rounds", count: 14400 });
  expect(apply("Guardian Naga — Celestial Restoration").duration.kind).toBe("manual");
  expect(apply("Vampire — Misty Escape", "recovery")).toMatchObject({
    duration: { kind: "rounds", count: 600 }, conditions: [{ name: "paralyzed" }] });
});

test.each([
  ["aboleth/legendary/lash", /referenced action/],
  ["pirate%20captain/reaction/riposte", /referenced action/],
  ["shadow/bonus/shadow%20stealth", /Hide check.*Invisible/],
  ["ochre%20jelly/reaction/split", /two creatures one size smaller.*half/],
] as const)("%s is left out with a reason that says where its result goes", (path, reason) => {
  const review = pack.reviews.find(row => row.candidateId === "2024|xmm|monster|" + path);
  expect(review?.outcomes).toEqual([{ key: "base", excluded: expect.stringMatching(reason) }]);
});

test.each([
  ["Adult Black Dragon — Spellcasting — Melf's Acid Arrow", /3d4 Acid at the end/],
  ["Ancient Black Dragon — Multiattack — Melf's Acid Arrow", /4d4 Acid at the end/],
  ["Cultist Hierophant — Spellcasting — Jallarzi's Storm of Radiance", /4d10 Radiant plus 4d10 Thunder, half/],
  ["Death Slaad — Spellcasting — Cloudkill", /6d8 Poison, half/],
  ["Gray Slaad — Spellcasting — Cloudkill", /5d8 Poison, half/],
  ["Efreeti — Spellcasting — Wall of Fire", /takes 8d8 Fire\./],
  ["Ice Devil — Ice Wall — Wall of Ice", /7d6 Cold, half/],
  ["Mummy Lord — Spellcasting — Insect Plague", /6d10 Piercing, half/],
  ["Barlgura — Spellcasting — Phantasmal Killer", /deals 6d10 Psychic\./],
  ["Priest — Spellcasting — Spirit Guardians", /3d8 Radiant \(Necrotic if you are evil\), half/],
  ["Vampire Umbral Lord — Hunger of Hadar — Hunger of Hadar", /2d6 Cold.*2d6 Acid\. One of the two deals 2d6 more\./],
  ["Dracolich — Spellcasting — Create Undead", /24 hours, 5 Ghouls, or 2 Ghasts or Wights\. A Bonus Action/],
  ["Ancient Black Dragon — Spellcasting — Create Undead", /24 hours, 3 Ghouls\. A Bonus Action/],
  ["Lich — Spellcasting — Animate Dead", /up to four before their 24 hours end\. A Bonus Action/],
  ["Archpriest — Divine Aid (3/Day) — Bless", /Up to three creatures\.$/],
  ["Ghost — Etherealness — Etherealness", /^Check occupied spaces on return\.$/],
  ["Djinni — Spellcasting — Creation", /adamantine or mithral 1 minute\.$/],
  ["Glabrezu — Spellcasting — Confusion", /act freely\.$/],
  ["Ancient Black Dragon — Spellcasting — Vitriolic Sphere", /5d4 Acid at the end of this turn\.$/],
])("%s settles the spell's scaling at its casting level", (name, expected) => {
  expect(says(name)).toMatch(expected);
});

test("creature endings and escapes keep their printed rules", () => {
  expect(says("Kuo-toa — Sticky Net (1/Day)")).toMatch(/within 5 feet.*DC 10 Strength \(Athletics\).*AC 10, HP 5/);
  expect(says("Kuo-toa — Sticky Shield")).toMatch(/can't be used.*even after letting go.*DC 11 Strength \(Athletics\)/);
  expect(says("Ettercap — Web Strand")).toMatch(/AC 10, HP 5.*Bludgeoning, Poison and Psychic/);
  expect(says("Giant Spider — Web")).toMatch(/AC 10, HP 5.*immune to Poison and Psychic/);
  expect(says("Vampire — Shape-Shift", "mist")).toMatch(/Not in sunlight or running water\. Medium cloud, worn items transform/);
  expect(says("Night Hag — Nightmare Haunting (1/Day; Requires Soul Bag)"))
    .toMatch(/Only if Dream kills the target.*Resistance to all damage.*releases every soul/);
  expect(apply("Vampire — Charm — Charm Person").reminders?.[0].text).toMatch(/accepts its Bite.*damage the target, except with the Bite.*doesn't know/);
  expect(apply("Couatl — Spellcasting — Shapechange").reminders?.[0].text)
    .toMatch(/Beast or Humanoid only.*No temporary HP.*Keep HP.*Magic action/);
});
