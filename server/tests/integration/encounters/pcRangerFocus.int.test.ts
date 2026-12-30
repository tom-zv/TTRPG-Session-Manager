import { existsSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { EncounterHistory, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PcClassId, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { currentSlot, turnToken } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { creature, creatureIntent } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import { addEntity } from "../../fixtures/encounters.js";
import { createPlayer } from "../../support/factories.js";
import { asToken } from "../../support/http.js";
import { hunt, mark, rebuild, slot, type Cast } from "../../support/markedHunt.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";

type Hunt = Awaited<ReturnType<typeof hunt>>;

/** A board on which the caster, instance 0, has marked the goblin and can take many hits. */
async function marked(app: Hunt, older = false) {
  const t = await app.table();
  const gm = (event: DnD5eEncounterEvent | DnD5eEncounterEvent[]) => t.board.send(event);
  await gm({ type: "setHp", values: { targetId: 0, hp: 100 } });
  const { calculated, revisions } = await app.read();
  const spell = calculated.spells.find(row => row.id === "older");
  const command: Cast = older && spell ? { kind: "cast", sourceId: spell.sourceId, spellId: spell.id, payment: slot(1), expected: revisions } : await t.free();
  expect(await t.cast(command)).toEqual({ success: true });
  const checks = async () => ((await t.effects())?.pending ?? []).filter(row => row.instanceId === 0 && row.reason === "concentration");
  const hit = (amount = 4, targetId = 0) => gm({ type: "damage", values: { targetId, amount } });
  const preview = async (token = app.gm.token) => (await asToken(app.http.get(`/api/dnd5e/encounters/${t.encounterId}/damage-preview`), token)
    .query({ campaignId: app.campaign.id, sourceId: t.goblin, targetIds: "0" }).expect(200)).body as DamagePreview;
  const review = async (amount: number) => {
    const { encounterId, runId, source, recipients: [{ recipient, facts }] } = await preview();
    await gm({ type: "reviewDamage", values: { encounterId, runId, source: source!, actionSource: { kind: "combatant", instanceId: t.goblin },
      mode: "resolved", amount, expression: String(amount), recipients: [{ recipient, facts, share: "full" }] } as DamageRequest });
  };
  return { ...t, gm, checks, hit, preview, review };
}

describe.skipIf(!existsSync(pinnedData))("damage on a Ranger who holds Hunter's Mark", () => {
  test.each([[12, true], [13, false]] as const)("a level %i Ranger is asked: %s to keep the mark, whichever way the damage comes", async (level, asks) => {
    const app = await hunt({ level, master: "ranger" });
    await app.command({ kind: "primalBeast", action: { type: "summon", damage: "piercing" }, expected: (await app.read()).revisions }).expect(200);
    const beast = (await app.read()).play.primalBeast!;
    const t = await marked(app);
    const text = "Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Slashing damage.";
    const { results: [{ entityId }] } = await import5eToolsEntities([{ name: "Captain", source: "XMM", hp: { average: 30, formula: "4d8 + 12" },
      action: [{ name: "Longsword", entries: [text] }] }]);
    await t.gm(addEntity(entityId!));
    const captain = (await t.stored()).nextInstanceId - 1;
    // Its turn comes first, because a check that is due holds up the turn.
    while (!currentSlot(rosterState(await t.stored()))!.memberIds.includes(captain)) await t.advance();
    const marks = await t.marks();
    let due = 0;
    const after = async (added: number) => {
      due += asks ? added : 0;
      expect(await t.checks()).toHaveLength(due);
      expect(await t.marks()).toEqual(marks);
      expect((await t.stored()).entityStates[0].isConcentrating).toBe(true);
    };
    await t.hit();
    await after(1);
    // Absorbed by temporary HP.
    await t.gm({ type: "setTempHp", values: { targetId: 0, tempHp: 10 } });
    await t.hit(6);
    await after(1);
    // Each hit of one request on its own, and another creature's in between.
    await t.gm([{ type: "damage", values: { targetId: 0, amount: 30 } }, { type: "heal", values: { targetId: t.goblin, amount: 1 } },
      { type: "damage", values: { targetId: 0, amount: 1 } }]);
    await after(2);
    await t.review(5);
    await after(1);

    // The GM's reviewed attack of a creature, applied and taken back.
    const { runId } = (await asToken(app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history`), app.gm.token).query({ mine: 0 }).expect(200)).body as EncounterHistory;
    const [profile] = await getCombatProfiles([entityId!]);
    const intent = creatureIntent(creature([["Longsword", text]], { name: "Captain", templateId: entityId! }),
      { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [7] } }, []);
    expect(await t.send([{ type: "useAction", values: { useId: crypto.randomUUID(), controllerRevision: profile.controllerRevision,
      intent: { ...intent, turn: turnToken(rosterState(await t.stored()), runId!)!, actor: { instanceId: captain, templateId: entityId! },
        targets: [{ instanceId: 0, templateId: app.id }] }, defenses: { status: "known", targetId: 0, defenses: [] } } }], undefined, true)).toEqual({ success: true });
    expect(await t.checks()).toHaveLength(due + (asks ? 1 : 0));
    const hit = await app.read();
    expect(hit.play.primalBeast?.hp).toBe(beast.hp);
    await app.command({ kind: "primalBeast", action: { type: "damage", stamp: beast.stamp, amount: 3 }, expected: hit.revisions }).expect(200);
    await t.refused(async () => t.send([{ type: "useBeast", values: { targetId: captain, command: {
      kind: "primalBeast", action: { type: "reaction", stamp: beast.stamp }, expected: (await app.read()).revisions,
    } } }], undefined, true));
    await t.correct(true);
    expect((await app.read()).play.primalBeast?.hp).toBe(beast.hp - 3);
    expect(await t.checks()).toHaveLength(due);
    expect(await t.marks()).toEqual(marks);

    // What the GM reads before Apply says the same. Someone who may not read the sheet gets no hint of the feature.
    const other = await createPlayer();
    await campaignService.addMember(app.campaign.id, other.user.id);
    const goblin = (await t.stored()).entityStates.find(row => row.instanceId === t.goblin)!.templateId;
    await asToken(app.http.put(`/api/dnd5e/entities/${goblin}/controllers`), app.gm.token).send({ userIds: [other.user.id] }).expect(200);
    expect((await t.preview(other.token)).recipients).toEqual([{ recipient: { instanceId: 0, templateId: app.id }, facts: { targetId: 0, status: "settled" } }]);
    expect((await t.preview()).recipients[0].keepsConcentration).toBe(asks ? undefined : true);
    expect(JSON.stringify(await t.stored())).not.toMatch(/keepsConcentration|Relentless/);
  });

  test("the protected mark still ends at 0 HP, when incapacitated, by choice and with any other focus in its place", async () => {
    const app = await hunt({ level: 13 });
    const t = await marked(app);
    const [first] = await t.marks();
    await t.hit(500);
    expect(await t.marks()).toEqual([]);
    await t.correct(true);
    expect(await t.marks()).toEqual([first]);
    await t.gm({ type: "effect", values: { type: "apply", source: t.goblin, preset: { name: "Stun", conditions: [{ name: "stunned" }] }, targets: [{ instanceId: 0 }] } });
    expect(await t.marks()).toMatchObject([{ snapshot: { name: "Stun" } }]);
    await t.correct(true);
    await t.gm({ type: "effect", values: { type: "endConcentration", instanceId: 0 } });
    expect(await t.marks()).toEqual([]);
    await t.correct(true);
    expect(await t.marks()).toEqual([first]);
    expect(await t.checks()).toEqual([]);

    // The GM's own effect of the same name is no mark that the Ranger cast.
    await t.gm({ type: "effect", values: { type: "apply", source: 0, preset: { name: mark, concentration: true }, concentration: "replace",
      replaces: await t.held(), targets: [{ instanceId: t.ogre }] } as never });
    await t.hit();
    expect(await t.checks()).toHaveLength(1);
    expect((await t.preview()).recipients[0].keepsConcentration).toBeUndefined();
    // Cast again, the mark is protected, and the namesake's check went with the namesake.
    expect(await t.cast(await t.free())).toEqual({ success: true });
    await t.hit();
    expect(await t.checks()).toEqual([]);
  });

  test("the older printing is protected too, also on the quarry it moved to and after the GM edits it", async () => {
    const app = await hunt({ level: 13 });
    await app.hold({ id: "older", name: "My quarry", spellId: app.printing(mark, "PHB") });
    const t = await marked(app, true);
    expect(await t.marks()).toMatchObject([{ cast: { printing: "older" } }]);
    await t.hit(50, t.goblin);
    while (currentSlot(rosterState(await t.stored()))!.memberIds.includes(0)) await t.advance();
    while (!currentSlot(rosterState(await t.stored()))!.memberIds.includes(0)) await t.advance();
    const [{ id }] = await t.marks();
    expect(await t.send([{ type: "moveMark", values: { targetId: 0, applicationId: id, quarryId: t.ogre } }])).toEqual({ success: true });
    await t.hit();
    const [moved] = await t.marks();
    await t.gm({ type: "effect", values: { type: "edit", applicationId: id, revision: moved.revision, overrides: { reminders: [] } } });
    await t.hit();
    expect(await t.checks()).toEqual([]);
    expect(await t.marks()).toMatchObject([{ id, recipients: [{ instanceId: t.ogre }] }]);
  });

  test("Undo, Rewind and Redo of a hit keep the mark, and a check from before level 13 stays due", async () => {
    const app = await hunt({ level: 13 });
    const full = (await app.read()).build;
    // Before the level: the same character without it.
    await rebuild(app.id, build => {
      build.classes[0].level = 12;
      build.features = build.features.filter(row => row.name !== "Relentless Hunter");
    });
    const t = await marked(app);
    await t.hit();
    const early = await t.checks();
    expect(early).toHaveLength(1);
    await rebuild(app.id, build => { Object.assign(build, { classes: full.classes, features: full.features }); });
    const marks = await t.marks();
    await t.hit();
    const anchor = (await t.history(true))[0].operationId;
    await t.hit(3);
    expect([await t.checks(), await t.marks()]).toEqual([early, marks]);
    await t.correct(true);
    await t.correct(true);
    expect([await t.checks(), await t.marks()]).toEqual([early, marks]);
    for (const kind of ["rewind", "redo"] as const) {
      const { body } = await asToken(app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${anchor}/rewind-preview`), app.gm.token).query({ kind }).expect(200);
      const review = body as RewindPreview;
      if (!review.ok) throw new Error(JSON.stringify(review));
      expect(await t.send([{ type: "history", values: review.preview }], review.preview.version, true)).toEqual({ success: true });
      expect([await t.checks(), await t.marks()]).toEqual([early, marks]);
    }
    // The old check is still a real one.
    await t.gm({ type: "effect", values: { type: "resolve", pendingId: early[0].id, revision: early[0].revision, outcome: "failure" } });
    expect(await t.marks()).toEqual([]);
  });

  test.each(["Hunter", "Demon Hunter"] as const)("a %s of Azeroth is protected by the same feature under any name, and at 20 the mark says 1d10", async klass => {
    const app = await hunt({ klass, level: 20 });
    // The GM renames the record. The character keeps what it took.
    await app.edit((await app.option("classFeature", "Relentless Hunter", 13)).id, { name: "Stubborn Hunter" });
    const t = await marked(app);
    await t.hit();
    expect(await t.checks()).toEqual([]);
    expect(JSON.stringify((await t.marks())[0].snapshot.reminders)).toContain("1d10 Force");
  });

  test("13 character levels with 12 as a Ranger, and a hand-made feature of that name, protect nothing", async () => {
    const app = await hunt({ level: 12 });
    await rebuild(app.id, build => {
      const second = "second" as PcClassId;
      build.classes.push({ ...build.classes[0], id: second, origin: { name: "Fighter", choices: [] }, level: 8, subclass: undefined });
      build.features.push({ ...build.features[0], id: "typed" as PcFeatureId, name: "Relentless Hunter", classId: build.classes[0].id,
        source: { name: "Relentless Hunter" }, level: 13, choices: [], poolIds: [] });
    });
    const t = await marked(app);
    await t.hit();
    expect(await t.checks()).toHaveLength(1);
    expect(JSON.stringify((await t.marks())[0].snapshot.reminders)).toContain("1d6 Force");
  });
});
