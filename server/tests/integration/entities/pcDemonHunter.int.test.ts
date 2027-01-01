import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import type { PcCatalogPage } from "shared/DTO/pcCatalog/types.js";
import type { PcBuildOrigin, PcManualPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { resolveChangePlan } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import type { Preview } from "../../support/pcClassPreview.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcAcquireChoices } from "shared/domain/encounters/dnd5e/pcAcquire/choices.js";
import { storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { asToken } from "../../support/http.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const client = "../../../../client/src/pages/Compendium/components/pcSheet";
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js", () => ({ ChoiceChooser: () => null }));
vi.mock("../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js", () => ({ PendingOptionTag: () => null }));

const branch = "branch.spell-package";
const fragments = (sheet: PcSheet) => sheet.calculated.pools.filter(pool => pool.label === "Soul Fragments");
const approved = { earlyDemonHunter: true };

async function world(throughLevel = 3) {
  const app = await pinnedWorld({ throughLevel,
    classFile: pinnedClasses(["demonhunter", "WoW", "Demon Hunter|WoW"], ["ranger", "XPHB", "Hunter|XPHB"]) });
  const hero = await app.option("class", "Demon Hunter");
  const direct = await app.option("subclass", "Demon Hunter");
  const loan = await app.option("subclass", "Hunter");
  const level = (sheet: PcSheet, n: number, subclass?: PcBuildOrigin) => {
    const plan = app.levelTo(sheet, hero, n);
    plan.build.classes[0].hitDie = 10;
    if (subclass) plan.build.classes[0].subclass = subclass;
    return plan;
  };
  const grant = async (n: number) => {
    await app.command({ kind: "grantLevel", level: n, expected: { play: (await app.read()).revisions.play } }, app.gm.token).expect(200);
    return app.read();
  };
  const refuse = async (save: object, reason?: string) => {
    const before = await app.read();
    const response = await app.save(save, app.owner.token).expect(400);
    expect(await app.read()).toEqual(before);
    if (reason && !JSON.stringify(response.body).includes(reason)) throw new Error(JSON.stringify(response.body));
  };
  const undoLevel = async (fromLevel: number) => {
    const sheet = await app.read();
    const options = (await app.previewOptions()).filter(option => !option.placement?.hidden);
    const { build, entity } = resolveChangePlan(sheet, { kind: "removeLevels", fromLevel }, new Map(options.map(row => [row.id, row])));
    const response = await app.save({ expectedRevision: sheet.revisions.build, build, entity }, app.owner.token);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return app.read();
  };
  const list = async (parentId: number, query = {}) => (await asToken(app.http.get("/api/dnd5e/pc-options")
    .query({ campaignId: app.campaign.id, kind: "subclass", parentId, limit: 1, ...query }), app.owner.token).expect(200)).body as PcCatalogPage;
  const editDescription = (kind: "class" | "subclass") => app.edit(kind === "class" ? hero.id : direct.id,
    { sections: [{ text: "Updated description." }] });
  return { ...app, hero, direct, loan, level, grant, refuse, undoLevel, list, editDescription };
}

describe.skipIf(!existsSync(pinnedData))("Demon Hunter from creation", () => {
  test("the scoped list counts and pages only the direct printing even with the old lender and a custom child", async () => {
    const app = await world();
    await app.create({ kind: "subclass", name: "Demon Hunter", description: "Copy.", parentId: app.hero.id });
    expect(await app.list(app.hero.id)).toMatchObject({ total: 1, rows: [{ id: app.direct.id, parent: { id: app.hero.id } }] });
    expect(await app.list(app.hero.id, { offset: 1 })).toMatchObject({ total: 1, rows: [] });
    expect(await app.list(app.hero.id, { source: "XPHB", q: "Hunter" })).toMatchObject({ total: 0, rows: [] });
    await app.hide(app.direct.id);
    expect(await app.list(app.hero.id)).toMatchObject({ total: 0, rows: [] });
    const copy = await app.create({ kind: "class", name: "Demon Hunter", description: "Custom.",
      references: [{ relation: "mention", optionId: app.loan.parent!.id, grantsSubclass: true }] });
    expect(await app.list(copy.id)).toMatchObject({ total: 1, rows: [{ id: app.loan.id }] });
    await app.save(app.levelTo(await app.read(), copy, 1), app.owner.token).expect(200);
  });

  test("the locked start requires the direct link and permission even with two levels available", async () => {
    const app = await world();
    const sheet = await app.grant(2);
    const direct = pcBuildOrigin(app.direct);
    const start = (subclass?: PcBuildOrigin) => ({ ...app.level(sheet, 1, subclass), ...approved });
    const other = await app.create({ kind: "subclass", name: "Demon Hunter", description: "Copy.", parentId: app.hero.id });
    const ranger = await app.option("class", "Ranger");
    const mismatch = app.levelTo(sheet, ranger, 1);
    mismatch.build.classes[0].subclass = direct;
    await app.refuse(mismatch);
    await app.refuse(start());
    await app.refuse(start({ name: "Demon Hunter", applied: ["effect.ranger=Demon Hunter"] }));
    await app.refuse(start(pcBuildOrigin(other)));
    await app.refuse(start({ ...pcBuildOrigin(app.loan), name: "Demon Hunter" }));
    await app.refuse(start({ ...direct, catalogRevision: 999 }));
    const missing = app.level(sheet, 1, direct);
    await app.refuse(missing, "DM permission");
    await app.refuse({ ...missing, earlyDemonHunter: "yes" });
    await app.refuse({ ...missing, paladinOath: { kind: "earlyHero", approved: true } });
    await app.hide(app.direct.id);
    await app.refuse(start(direct));
    await app.hide(app.direct.id, false);
    const fresh = pcBuildOrigin(await app.detail(app.direct.id));
    await app.refuse({ ...start(fresh), paladinOath: { kind: "earlyHero", approved: true } });
    await app.save(start(fresh), app.owner.token).expect(200);
    const one = await app.read();
    expect(one.build.classes[0]).toMatchObject({ level: 1, subclass: { catalogId: app.direct.id } });
    expect(one.build.levels).toHaveLength(1);
    const change = (subclass?: PcBuildOrigin) => ({ expectedRevision: one.revisions.build,
      build: { ...one.build, classes: [{ ...one.build.classes[0], subclass }] } });
    await app.refuse(change());
    await app.refuse(change(pcBuildOrigin(app.loan)));
    await app.refuse(change(pcBuildOrigin(other)));
    await app.refuse({ ...change(fresh), ...approved });
    await app.refuse(app.level(one, 3));
  });

  test("renaming the Ranger and Hunter imports cannot give either the hero rule", async () => {
    const app = await world();
    const parentId = app.loan.parent!.id;
    for (const id of [parentId, app.loan.id]) await app.edit(id, { name: "Demon Hunter", source: "WoW" });
    const parent = await app.detail(parentId, app.owner.token);
    const child = await app.detail(app.loan.id, app.owner.token);
    expect(await app.list(parentId)).toMatchObject({ total: 1, rows: [{ id: child.id }] });
    await app.save(app.levelTo(await app.read(), parent, 1), app.owner.token).expect(200);
    const one = await app.read();
    expect(one.build.classes[0].origin.applied).not.toContain("effect.ranger=Demon Hunter");
    const choose = app.levelTo(one, parent, 1);
    choose.build.classes[0].subclass = pcBuildOrigin(child);
    await app.save(choose, app.owner.token).expect(200);
  });

  test.each(["class", "subclass"] as const)("editing the %s description keeps the direct list and early permission", async kind => {
    const app = await world();
    await app.editDescription(kind);
    const hero = await app.detail(app.hero.id, app.owner.token);
    const direct = await app.detail(app.direct.id, app.owner.token);
    expect((kind === "class" ? hero : direct).origin).toBe("edited");
    const page = await app.list(hero.id);
    expect(page).toMatchObject({ total: 1, rows: [{ id: direct.id, demonHunter: true, parent: { id: hero.id, demonHunter: true } }] });
    expect(JSON.stringify([page, hero, direct])).not.toContain("demon hunter|wow");
    expect(await app.list(hero.id, { offset: 1 })).toMatchObject({ total: 1, rows: [] });
    const blank = await app.read();
    await app.refuse(app.level(blank, 1));
    await app.refuse({ ...app.level(blank, 1, pcBuildOrigin(app.loan)), ...approved });
    const start = app.level(blank, 1, pcBuildOrigin(direct));
    await app.refuse(start, "DM permission");
    await app.save({ ...start, ...approved }, app.owner.token).expect(200);
    const one = await app.read();
    expect(one.build.classes[0].subclass).toMatchObject({ catalogId: direct.id, choices: [] });
    expect(pcAcquireChoices(direct, { build: one.build, entity: one.entity, classId: ID, characterLevel: 1 })).toEqual([]);
    const forged = { optionId: direct.id, classId: ID, keys: [], selections: [picks(branch, ["spells-named-havoc", "Havoc"])] };
    await app.refuse({ expectedRevision: one.revisions.build, build: one.build, acquire: [forged] }, "level 3");
  });

  test.each(["permission", "grant", "xp", "class edit", "subclass edit"])("%s keeps the kit and fixed link through Update, Undo and retake", async start => {
    const app = await world();
    const options = new Map((await app.previewOptions()).map(row => [row.id, row]));
    const { previewAcquire } = await import(/* @vite-ignore */ `${client}/features/acquireDraft.js`) as {
      previewAcquire: (base: object, items: object[], answers: object, catalog: object) => Preview };

    for (const name of ["Throw Glaive", "Consume Soul", "Fel Rush", "Infernal Strike"]) {
      await app.createSpell(name, false, 1, false, "WoW", ["Ranger"]);
    }
    await app.createSpell("Hunter's Mark", false, 1, false, "XPHB", ["Ranger"]);
    const edit = start === "class edit" ? "class" : start === "subclass edit" ? "subclass" : undefined;
    if (start === "grant" || edit) await app.grant(3);
    if (start === "xp") {
      await app.command({ kind: "setXp", xp: 900, expected: { play: (await app.read()).revisions.play } }).expect(200);
      const blank = await app.read();
      const attempt = app.level(blank, 1, pcBuildOrigin(app.direct));
      attempt.build.advancement = "xp";
      await app.refuse(attempt, "DM permission");
      await app.saved([], { build: { ...blank.build, advancement: "xp" } });
    }
    const advance = async (n: number, column?: string) => {
      const sheet = await app.read();
      const { build, expectedRevision } = app.level(sheet, n, n === 1 ? pcBuildOrigin(app.direct) : undefined);
      const context = { build, entity: sheet.entity, classId: ID, characterLevel: n };
      const choices = pcAcquireChoices(options.get(app.direct.id)!, context);
      expect(choices.map(choice => choice.key)).toEqual(n === 3 ? [branch] : []);
      const items = [app.hero, app.direct].map(row => ({ optionId: row.id, classId: ID }));
      const answers = { ticks: {}, choices: {} as Record<string, object> };
      const preview = () => previewAcquire({ build, previous: sheet.build, entity: sheet.entity }, items, answers, { options, failed: new Set() });
      if (column) {
        const node = preview().nodes.find(row => row.option.id === app.direct.id)!;
        answers.choices[node.id] = { [branch]: { dirty: true, picks: [{ key: "spells-named-" + column.toLowerCase(), label: column }] } };
      }
      const { requests: acquire } = preview();
      const save = { expectedRevision, build, acquire, ...n === 1 && start === "permission" && approved };
      if (n < 3) {
        const forged = { optionId: app.direct.id, classId: ID, keys: [], selections: [picks(branch, ["spells-named-havoc", "Havoc"])] };
        await app.refuse({ ...save, acquire: [...acquire, forged] }, "level 3");
      }
      const response = await app.save(save, app.owner.token);
      if (response.status !== 200) throw new Error(JSON.stringify(response.body));
      const saved = await app.read();
      expect(saved.build.classes[0]).toMatchObject({ level: n, subclass: { catalogId: app.direct.id } });
      expect(saved.build.levels).toHaveLength(n);
      return saved;
    };
    const spells = (sheet: PcSheet) => sheet.calculated.spells.map(row => row.name.toLowerCase()).sort();
    const beforeThree = (sheet: PcSheet) => {
      expect(sheet.build.classes[0].subclass).toMatchObject({ catalogId: app.direct.id, choices: [] });
      expect(sheet.build.features.filter(row => row.category === "subclass")).toEqual([]);
      expect(fragments(sheet)).toEqual([]);
      expect(spells(sheet)).toEqual(["hunter's mark"]);
    };
    const one = await advance(1);
    beforeThree(one);
    const claim = { kind: "startingGear", choices: { firstClass: { optionId: app.hero.id,
      revision: app.hero.revision, choice: "gold", answers: [] } } };
    await app.command({ ...claim, expected: one.revisions }).expect(200);
    if (start === "permission") await app.grant(3);
    const two = await advance(2);
    beforeThree(two);
    const poolId = two.build.pools.find(row => row.resourceKey === "favored-enemy")!.id;
    await app.command({ kind: "spendPool", poolId, amount: 1, expected: two.revisions }).expect(200);
    const third = await advance(3, "Havoc");
    expect(spells(third)).toEqual(["fel rush", "hunter's mark", "throw glaive"]);
    expect(third.build.features.filter(row => row.name === "Soul Fragments")).toHaveLength(1);
    expect(third.build.classes[0].subclass?.choices).toMatchObject([{ key: branch, selections: [{ key: "spells-named-havoc" }] }]);
    expect(fragments(third)).toHaveLength(1);
    const [{ id, capacity }] = fragments(third);
    await app.command({ kind: "spendPool", poolId: id, amount: 1, expected: third.revisions }).expect(200);
    if (edit) {
      await app.editDescription(edit);
      if (edit === "subclass") await app.edit(app.direct.id, { source: "House" });
      for (const row of await app.previewOptions()) options.set(row.id, row);
    }
    await app.command({ kind: "refreshOrigin", originRef: `${edit ?? "subclass"}:${ID}`, expected: { build: third.revisions.build } }).expect(200);
    const updated = (await app.unchanged()).after;
    expect(updated.build.classes[0].origin.applied).toContain("effect.ranger=Demon Hunter");
    expect(fragments(updated)).toMatchObject([{ id, current: capacity - 1 }]);
    if (edit === "subclass") await app.command({ kind: "spendPool", poolId: id, amount: 1, expected: updated.revisions }).expect(200);
    expect(spells(updated)).toEqual(spells(third));
    expect(updated.build.classes[0].subclass?.choices).toEqual(third.build.classes[0].subclass?.choices);
    if (start === "grant") await app.hide(app.direct.id);
    const lowered = await app.undoLevel(3);
    expect(lowered.build.classes[0].subclass?.catalogId).toBe(start === "grant" ? undefined : app.direct.id);
    if (start === "grant") await app.hide(app.direct.id, false);
    const undone = await app.read();
    beforeThree(undone);
    await app.command({ kind: "spendPool", poolId: id, amount: 1, expected: undone.revisions }).expect(409);
    await app.command({ kind: "refreshOrigin", originRef: `subclass:${ID}`, expected: { build: undone.revisions.build } }).expect(200);
    beforeThree(await app.read());
    await app.command({ ...claim, expected: undone.revisions }).expect(409);
    const retaken = await advance(3, start === "xp" ? "Devourer" : "Vengeance");
    expect(spells(retaken)).toEqual(["hunter's mark", "throw glaive", start === "xp" ? "consume soul" : "infernal strike"].sort());
    expect(fragments(retaken)).toHaveLength(1);
    expect(retaken.build.features.filter(row => row.name === "Soul Fragments")).toHaveLength(1);
    for (const sheet of [third, updated, undone, retaken]) {
      expect(sheet.play.startingGear).toEqual({ firstClass: "gold" });
      expect(sheet.play.coins.gp).toBe(150);
      expect(sheet.play.spent[poolId]).toBe(1);
    }
  });

  test("Update of a held fragment counter and undoing and retaking levels preserve spending", async () => {
    const app = await world(17);
    const sheet = await app.grant(17);
    const { build } = app.level(sheet, 17, pcBuildOrigin(app.direct));
    const id = "held-fragments" as PcManualPoolId;
    build.pools.push({ id, resourceKey: "soul-fragments", label: "Soul Fragments", source: pcBuildOrigin(app.hero),
      capacity: 0, recovery: [{ on: "long", kind: "all" }],
      scaling: { kind: "formula", fromClassLevel: 3, by: "proficiency", factor: 0, ability: "wis", minimum: 1, classId: ID } });
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, build, sheet.revisions.build + 1));
    const old = await app.read();
    const [{ capacity }] = fragments(old);
    await app.command({ kind: "spendPool", poolId: id, amount: 1, expected: old.revisions }).expect(200);
    await app.command({ kind: "refreshOrigin", originRef: `class:${ID}`, expected: { build: old.revisions.build } }).expect(200);
    const updated = (await app.unchanged()).after;
    expect(fragments(updated)).toMatchObject([{ id, capacity: capacity + 2, current: capacity + 1 }]);
    let current = await app.undoLevel(13);
    expect(fragments(current)).toMatchObject([{ id, capacity, current: capacity - 1 }]);
    for (let level = 13; level <= 17; level++) {
      await app.save(app.level(current, level), app.owner.token).expect(200);
      current = await app.read();
      expect(current.play.spent[id]).toBe(1);
      expect(fragments(current)).toMatchObject([{ id, capacity: capacity + (level < 17 ? 1 : 2) }]);
    }
  });

  test.each([false, true])("a pre-mark loan survives edits and Update, then leaves at 3 (hidden %s)", async hidden => {
    const app = await world();
    const sheet = await app.grant(3);
    const { build } = app.level(sheet, 3, pcBuildOrigin(app.loan));
    await withTransaction(dnd5ePool, db => storePcBuild(db, app.id, build, sheet.revisions.build + 1));
    const stored = await app.read();
    const held = await app.saved([app.asks(stored, app.hero), app.asks(stored, app.loan)]);
    expect(held.build.features.some(row => row.category === "subclass")).toBe(true);
    const edited = await app.saved([], { build: { ...held.build, story: { ...held.build.story, alignment: "Neutral" } } });
    expect((await app.unchanged()).after).toEqual(edited);
    for (const kind of ["class", "subclass"]) {
      await app.command({ kind: "refreshOrigin", originRef: `${kind}:${ID}`, expected: { build: (await app.read()).revisions.build } }).expect(200);
    }
    if (hidden) await app.hide(app.loan.id);
    const updated = (await app.unchanged()).after;
    expect(updated.build.classes[0].subclass?.name).toBe("Hunter");
    expect(updated.build.classes[0].subclass?.catalogId).toBe(hidden ? undefined : app.loan.id);
    expect(fragments(updated)).toEqual([]);
    expect(updated.build.story.alignment).toBe("Neutral");
    const undone = await app.undoLevel(3);
    expect(undone.build.classes[0].subclass).toBeUndefined();
    expect(undone.build.features.filter(row => row.category === "subclass")).toEqual([]);
    if (hidden) await app.hide(app.loan.id, false);
    await app.refuse(app.level(undone, 3, pcBuildOrigin(await app.detail(app.loan.id))));
    const blank = app.level(undone, 3);
    await app.save(blank, app.owner.token).expect(200);
    const kept = (await app.unchanged()).after;
    expect(kept.build.classes[0].subclass).toBeUndefined();
    await app.command({ kind: "refreshOrigin", originRef: `class:${ID}`, expected: { build: kept.revisions.build } }).expect(200);
    const current = await app.read();
    await app.refuse(app.level(current, 3, pcBuildOrigin(await app.detail(app.loan.id))));
    await app.save(app.level(current, 3, pcBuildOrigin(app.direct)), app.owner.token).expect(200);
    await app.hide(app.hero.id);
    const redacted = (await app.unchanged()).after;
    expect(redacted.build.classes[0].subclass?.catalogId).toBeUndefined();
    await app.refuse({ expectedRevision: redacted.revisions.build, build: {
      ...redacted.build, classes: [{ ...redacted.build.classes[0], subclass: undefined }],
    } });
    const removed = await app.undoLevel(1);
    expect(removed.build.classes).toEqual([]);
  });
});
