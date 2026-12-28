import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcEligibilityPage, PcEligibilityPick } from "shared/DTO/pcCatalog/eligibility.js";
import type { PcBuild, PcFeatureChoice, PcSheet } from "shared/DTO/pcSheets/types.js";
import { FIGHTER_MARK } from "shared/domain/encounters/dnd5e/pcClassPrintings.js";
import { FIGHTER_USE_MARK } from "shared/domain/encounters/dnd5e/pcFighterResources.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { asToken } from "../../support/http.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const records = <T,>(file: string, field: string, taken: (row: T) => boolean): T[] =>
  (JSON.parse(readFileSync(join(pinnedData, file), "utf8")) as Record<string, T[]>)[field].filter(taken);
type Row = { name: string; source: string; featureType?: string[] };
const UNAVAILABLE = "The option is not available.";

async function world(subclass: "Battle Master" | "Champion") {
  const app = await pinnedWorld({
    // The PHB Champion on the 2024 class is a copy of the record on the 2014 one.
    classFile: pinnedClasses(["fighter", "XPHB", "Battle Master|XPHB", "Champion|PHB"], ["fighter", "PHB", "Champion|PHB"]),
    optionalFeatures: records<Row>("optionalfeatures.json", "optionalfeature", row =>
      !!row.featureType?.includes("MV:B") && row.source !== "WoW" || ["Archery", "Defense"].includes(row.name) && row.source === "PHB"),
    feats: records<Row>("feats.json", "feat", row => ["Archery", "Defense"].includes(row.name) && row.source === "XPHB"
      || row.name === "Martial Adept" && row.source === "PHB"),
  });
  const listed = async (kind: "class" | "subclass" | "feat" | "optionalFeature", name: string, source: string) => {
    const { body } = await asToken(app.http.get(`/api/dnd5e/pc-options?campaignId=${app.campaign.id}&kind=${kind}&limit=100`), app.gm.token).expect(200);
    const rows = (body.rows as { id: number; name: string; source: string }[]).filter(row => row.name === name && row.source === source);
    return Promise.all(rows.map(row => app.detail(row.id)));
  };
  const [fighter] = await listed("class", "Fighter", "XPHB");
  const taken = (await listed("subclass", subclass, subclass === "Champion" ? "PHB" : "XPHB")).find(row => row.parent?.source === "XPHB")!;
  const find = async (kind: "feat" | "optionalFeature", name: string, source: string) => (await listed(kind, name, source))[0];
  const choiceOf = (option: PcCatalogOptionDetail, family: string, level: number) => option.choices.find(choice =>
    "filter" in choice && "families" in choice.filter && choice.filter.families.includes(family) && (choice.level ?? level) === level)!.key;
  const answer = (key: string, ...targets: PcCatalogOptionDetail[]): PcFeatureChoice =>
    picks(key, ...targets.map((target): [string, string, { catalogId: number }] => [`new-${target.id}`, target.name, { catalogId: target.id }]));
  /** The save a level-up sends: the Fighter (and from 3 the subclass) at `level`, with these answers. */
  const at = (sheet: PcSheet, level: number, own: PcFeatureChoice[] = [], sub: PcFeatureChoice[] = []) => {
    const held = sheet.build.classes.find(entry => entry.id === ID);
    const entry = { ...held ?? { id: ID, hitDie: 10, origin: { name: fighter.name, catalogId: fighter.id, choices: [] } }, level,
      ...(level >= 3 ? { subclass: held?.subclass ?? { name: taken.name, catalogId: taken.id, choices: [] } } : {}) };
    const build: PcBuild = { ...sheet.build, startingClassId: ID, classes: [entry],
      levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId: ID, spells: [] })) };
    const pending = { build, entity: sheet.entity };
    return { build, acquire: [app.asks(pending, fighter, own), ...(level >= 3 ? [app.asks(pending, taken, sub)] : [])] };
  };
  const save = async (level: number, own?: PcFeatureChoice[], sub?: PcFeatureChoice[]) => {
    const next = at(await app.read(), level, own, sub);
    return app.saved(next.acquire, { build: next.build });
  };
  const refused = async (level: number, own?: PcFeatureChoice[], sub?: PcFeatureChoice[]) => {
    const next = at(await app.read(), level, own, sub);
    return app.refused(next.acquire, { build: next.build });
  };
  const offered = async (level: number, key: string, picked: PcEligibilityPick[], held: { id: number; name: string }[] = [], ids?: number[]) => {
    const { body } = await asToken(app.http.post(`/api/dnd5e/pc-options/eligible?campaignId=${app.campaign.id}`), app.owner.token).send({
      classes: [{ id: ID, level, catalogId: fighter.id, ...(level >= 3 ? { subclassId: taken.id } : {}) }],
      choice: { owner: `subclass:${ID}`, optionId: taken.id, key }, picks: picked, ...(held.length ? { held } : {}), ...(ids ? { ids, includeUnmet: true } : {}), limit: 100,
    }).expect(200);
    return (body as PcEligibilityPage).rows.map(row => `${row.name} ${row.source}`);
  };
  return { app, fighter, taken, find, choiceOf, answer, save, refused, offered };
}

describe.skipIf(!existsSync(pinnedData))("a Fighter takes no maneuver or style twice", () => {
  test("a maneuver is one in any printing, saved repeats stay, and another provider is left alone", async () => {
    const { app, taken, find, choiceOf, answer, save, refused, offered } = await world("Battle Master");
    const maneuver = (name: string, source = "XPHB") => find("optionalFeature", name, source);
    const [parry, riposte, ambush, trip, rally, oldParry, grapple] = await Promise.all([maneuver("Parry"), maneuver("Riposte"), maneuver("Ambush"),
      maneuver("Trip Attack"), maneuver("Rally"), maneuver("Parry", "PHB"), maneuver("Grappling Strike", "TCE")]);
    const three = choiceOf(taken, "MV:B", 3), seven = choiceOf(taken, "MV:B", 7);
    await save(1);
    await save(2);
    expect(await refused(3, [], [answer(three, parry, oldParry, riposte)])).toContain(UNAVAILABLE);
    const { build: acquired } = await save(3, [], [answer(three, parry, riposte, ambush)]);
    expect(acquired.classes[0].origin.applied).toContain(FIGHTER_MARK + "XPHB");
    expect(acquired.features.flatMap(({ source }) => source.applied ?? []).some(mark => mark.startsWith(FIGHTER_USE_MARK))).toBe(true);

    for (const next of [parry, oldParry]) expect(await refused(7, [], [answer(seven, next, trip)])).toContain(UNAVAILABLE);
    const rows = await offered(7, seven, [{ owner: `subclass:${ID}`, optionId: taken.id, key: three, targetId: parry.id }]);
    expect(rows).not.toContain("Parry XPHB");
    expect(rows).not.toContain("Parry PHB");
    expect(rows).toContain("Grappling Strike TCE");

    // Replacing a held maneuver with another, and taking the released one again at the new award.
    await save(7, [], [answer(three, rally, riposte, ambush), answer(seven, parry, trip)]);

    // A pair saved before stays through an unrelated save, and either side can be changed.
    const sheet = await app.read();
    const pair: PcBuild = { ...sheet.build, classes: sheet.build.classes.map(entry => ({ ...entry, subclass: { ...entry.subclass!,
      choices: entry.subclass!.choices!.map(choice => choice.key === seven ? answer(seven, oldParry, riposte) : choice) } })) };
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, pair, sheet.revisions.build + 1));
    await app.unchanged();
    // The held rows of a saved pair are still read, each with its book.
    const own = [oldParry, riposte].map(target => ({ owner: `subclass:${ID}` as const, optionId: taken.id, key: seven, targetId: target.id }));
    expect(await offered(7, seven, [{ owner: `subclass:${ID}`, optionId: taken.id, key: three, targetId: parry.id }, ...own], [], [oldParry.id])).toEqual(["Parry PHB"]);
    const changed = await app.read();
    const build: PcBuild = { ...changed.build, classes: changed.build.classes.map(entry => ({ ...entry, subclass: { ...entry.subclass!,
      choices: entry.subclass!.choices!.map(choice => choice.key === seven ? answer(seven, oldParry, grapple) : choice) } })) };
    await app.saved([], { build });

    // Martial Adept has its own dice and its own picks.
    const adept = await find("feat", "Martial Adept", "PHB");
    const before = await app.read();
    const key = adept.choices.find(choice => "filter" in choice && "families" in choice.filter && choice.filter.families.includes("MV:B"))!.key;
    await app.saved([app.asks(before, adept, [answer(key, rally, riposte)])]);
  });

  test("a Fighting Style already held is not taken again from another list", async () => {
    const { app, fighter, taken, find, choiceOf, answer, save, refused, offered } = await world("Champion");
    const [archery, oldArchery, oldDefense] = await Promise.all([find("feat", "Archery", "XPHB"),
      find("optionalFeature", "Archery", "PHB"), find("optionalFeature", "Defense", "PHB")]);
    const own = choiceOf(fighter, "FS", 1), extra = choiceOf(taken, "FS:F", 10);
    await save(1, [answer(own, archery)]);
    for (let level = 2; level < 10; level++) await save(level);

    expect(await refused(10, [], [answer(extra, oldArchery)])).toContain(UNAVAILABLE);
    const held = (await app.read()).build.features.flatMap(({ source }) => source.catalogId === undefined ? []
      : [{ id: source.catalogId, name: source.name }]);
    const rows = await offered(10, extra, [], held);
    expect(rows).not.toContain("Archery PHB");
    expect(rows).toContain("Defense PHB");
    await save(10, [], [answer(extra, oldDefense)]);
  });
});
