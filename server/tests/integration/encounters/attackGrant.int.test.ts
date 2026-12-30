import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { board, mira, participant, sheetIntent, sheetSpell } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import { parseUseIntent } from "shared/domain/encounters/dnd5e/useAction/intent.js";
import { reviewUse } from "shared/domain/encounters/dnd5e/useAction/review.js";
import { bindPcUse, pcUseOffer } from "shared/domain/encounters/dnd5e/useAction/sheet.js";
import { dnd5ePool } from "src/db.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { evidenceFor } from "src/services/encounters/dnd5e/prepareActionUse.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

const file = join(pinnedData, "optionalfeatures.json");

test.skipIf(!existsSync(file))("the printed Warlock invocation adds Charisma once per selected beam, even on a critical", async () => {
  const { optionalfeature } = JSON.parse(readFileSync(file, "utf8")) as { optionalfeature: { name: string; source: string }[] };
  const { spell } = JSON.parse(readFileSync(join(pinnedData, "spells/spells-xphb.json"), "utf8")) as { spell: { name: string }[] };
  const world = await pinnedWorld({
    classFile: pinnedClasses(["warlock", "XPHB"]), throughLevel: 5,
    optionalFeatures: optionalfeature.filter(entry => entry.name === "Agonizing Blast" && entry.source === "XPHB"),
  });
  const warlock = await world.option("class", "Warlock");
  const invocation = await world.option("optionalFeature", "Agonizing Blast");
  const { results } = await import5eToolsSpells(spell.filter(entry => ["Eldritch Blast", "Scorching Ray"].includes(entry.name)), {
    classLookup: name => name === "Eldritch Blast" ? ["Warlock"] : ["Sorcerer", "Wizard"],
  });
  const spellId = results.find(x => x.name === "Eldritch Blast")?.spellId;
  const rayId = results.find(x => x.name === "Scorching Ray")?.spellId;
  if (!spellId || !rayId) throw new Error("Missing printed spell.");
  await world.onList(spellId, warlock.id);
  const level = world.levelTo(await world.read(), warlock, 5);
  level.build.classes[0].origin = pcBuildOrigin(warlock);
  await world.save(level).expect(200);
  const before = await world.read();
  const classId = before.build.classes[0].id;
  const beam = sheetSpell("eldritchBlast", "beam", { spellId, availability: "learned",
    magic: { school: "evocation", castingUnit: "action", damage: ["force"] } });
  const ray = sheetSpell("scorchingRay", "ray", { spellId: rayId });
  const known = { id: "known", origin: pcBuildOrigin(warlock), ability: "cha", classId, spells: [beam, ray] };
  await world.save({ expectedRevision: before.revisions.build, build: { ...before.build, spellSources: [...before.build.spellSources, known] } }).expect(200);
  const question = warlock.choices.find(choice => choice.kind === "optionalFeature" && choice.level === 2)!;
  const choice = invocation.choices.find(choice => choice.kind === "spell")!;
  const answer = [picks(question.key, ["new", invocation.name, { catalogId: invocation.id }])];
  const keys = world.asks(await world.read(), warlock, answer).keys.filter(key => key.includes(`:choice.${question.key}.`));
  const sheet = await world.saved([
    { optionId: warlock.id, classId, selections: answer, keys },
    { optionId: invocation.id, classId, selections: [picks(choice.key, ["new", beam.name, { spellId }])], keys: [] },
  ]);
  const learned = sheet.calculated.spells.find(spell => spell.spellId === spellId)!;
  const source = { kind: "pcSpell", sourceId: learned.sourceId, spellId: learned.id } as const;
  sheet.calculated.abilities.cha.modifier = 3;
  expect(pcUseOffer(sheet, { ...source, spellId: ray.id }, { from: "sheet" })).toMatchObject({ definition: { key: "xphb/scorching-ray" } });
  const db = await dnd5ePool.getConnection();
  try {
    const evidence = await evidenceFor(db, { campaignId: world.campaign.id, userId: world.owner.user.id, isGm: false }, sheet, source);
    const bound = bindPcUse(sheet, source, { kind: "none" }, evidence);
    expect(bound).toMatchObject({ ok: true, use: { resolution: { count: 2, agonizing: { roll: { text: "1d10+3" }, critical: { text: "2d10+3" } } } } });
    expect(bindPcUse(sheet, source, { kind: "none" }, { from: "sheet" })).toMatchObject({ ok: true, use: { fingerprint: bound.ok && bound.use.fingerprint } });
    sheet.context.authority = mira().context.authority;
    const target = participant(2);
    const gm = board("gm", [target], {}, { templateId: sheet.entity.templateId });
    function check(first: number, second: number, useBonus: boolean) {
      const intent = sheetIntent(sheet, source, { kind: "none" }, { kind: "attacks", attacks: [
        { instanceId: 2, grade: "hit", damage: first },
        { instanceId: 2, grade: "critical", agonizing: useBonus, damage: second },
      ] }, [target]);
      intent.actor = { instanceId: 1, templateId: sheet.entity.templateId };
      expect(parseUseIntent(intent)).toMatchObject({ ok: true, value: intent });
      return reviewUse(intent, { kind: "pc", sheet, evidence }, gm);
    }
    expect(check(13, 2, false)).toMatchObject({ preview: { status: "ready" } });
    expect(check(13, 2, true)).toMatchObject({ preview: { status: "blocked" } });
    sheet.calculated.abilities.cha.modifier = -1;
    expect(check(10, 1, true)).toMatchObject({ preview: { status: "ready" } });
    sheet.build.features.find(entry => entry.source.catalogId === invocation.id)!.choices[0].selections[0].spellId = spellId + 1;
    expect(check(10, 1, true)).toMatchObject({ preview: { status: "blocked" } });
  } finally { db.release(); }
});
