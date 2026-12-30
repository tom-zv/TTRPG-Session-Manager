import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import { spellRiders } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { SpellRider } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { turnToken } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { druidFixture } from "shared/domain/encounters/dnd5e/pcDruid/fixture.testSupport.js";
import { SPELL_DEFINITIONS } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import type { UseMember } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { storePcBuild, storePcPlay } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { damage, encounterRequest } from "../../fixtures/encounters.js";
import { CAPTAIN, LIN, ORIN, reactionTable } from "../../fixtures/reactionTable.js";
import { withRider } from "../../fixtures/spellRiders.js";
import { asToken } from "../../support/http.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { emitWithAck } from "../../support/socket.js";

type Table = Awaited<ReturnType<typeof reactionTable>>;
type Rider = [name: SpellRider, source?: number, target?: number];

async function resume(t: Table, ...riders: Rider[]) {
  let state = await t.stored();
  for (const rider of riders) state = withRider(state, ...rider);
  encounterEngineManager.discardEngine(t.encounterId);
  await snapshots.saveSnapshot(t.encounterId, state);
  return t.join(t.gm);
}

test.each(["manual", "Shield", "override"])("Arms of Hadar survives reload and cannot be restored across a later reaction (%s)", async mode => {
  const t = await reactionTable();
  const mark = (used: boolean) => ({ type: "setReactionUsed", values: { targetId: LIN, used } } as const);
  if (mode === "override") await t.send(mark(true));
  const gm = await resume(t, ["armsOfHadar"]);
  const player = await t.join(t.mira);
  const before = await t.standing();
  const spend = async () => mode === "manual"
    ? emitWithAck(gm.socket, "encounter:request", encounterRequest([mark(true)], {
      encounterId: t.encounterId, baseVersion: (await t.stored()).version,
    }))
    : t.use(player);
  expect(await spend()).toMatchObject({ success: false, error: expect.stringMatching(/reaction/i) });
  expect(await t.standing()).toEqual(before);
  const [app] = spellRiders(gm.state.effects, LIN, "armsOfHadar");
  await gm.send({ type: "effect", values: { type: "remove", applicationId: app.id, revision: app.revision } });
  const removed = gm.operations.at(-1)!.operationId;
  expect(await spend()).toEqual({ success: true });
  expect(await t.standing()).toMatchObject({ slots: mode === "manual" ? 2 : 1, spent: true });
  expect((await t.entries(t.gm)).find(row => row.operationId === removed)?.correction).toMatchObject({ ok: false, reason: "dependency" });
});

test("a blocked Land's Aid leaves Wild Shape available and undoing the removal cannot put the block under a later heal", async () => {
  const t = await reactionTable();
  const original = await t.sheet();
  const { build, play } = druidFixture(5, "land");
  await withTransaction(dnd5ePool, async db => {
    await storePcBuild(db, t.lin, build, original.revisions.build + 1);
    await storePcPlay(db, t.lin, play, { play: original.revisions.play + 1, carry: 0 });
  });
  await t.send(damage(LIN, 6));
  const gm = await resume(t, ["chillTouch"]);
  const player = await t.join(t.mira);
  const before = await t.sheet();
  const heal = () => emitWithAck(player.socket, "encounter:request", encounterRequest([{ type: "useDruid", values: {
    targetId: LIN, command: { kind: "druid", action: { kind: "landAid", healing: 4 }, expected: before.revisions },
  } }], { encounterId: t.encounterId, baseVersion: gm.state.version }));
  expect(await heal()).toMatchObject({ success: false });
  expect((await t.sheet()).revisions).toEqual(before.revisions);
  const [app] = spellRiders(gm.state.effects, LIN, "chillTouch");
  await gm.send({ type: "effect", values: { type: "remove", applicationId: app.id, revision: app.revision } });
  const removed = gm.operations.at(-1)!.operationId;
  expect(await heal()).toEqual({ success: true });
  const after = await t.sheet();
  expect(after.vitals.currentHp).toBe(before.vitals.currentHp + 4);
  expect(after.play.spent).toMatchObject({ "wild-shape": 1 });
  expect((await t.entries(t.gm)).find(row => row.operationId === removed)?.correction).toMatchObject({ ok: false, reason: "dependency" });
});

const spells = join(pinnedData, "spells/spells-xphb.json");

async function caster(name: string, ...riders: Rider[]) {
  const t = await reactionTable();
  const definition = SPELL_DEFINITIONS.find(row => row.name === name)!;
  const { spell } = JSON.parse(readFileSync(spells, "utf8")) as { spell: { name: string }[] };
  const { results: [{ spellId }] } = await import5eToolsSpells(spell.filter(row => row.name === name));
  await t.save(build => ({
    classes: [{ ...build.classes[0], level: 5 }],
    levels: [1, 2, 3, 4, 5].map(level => ({ level, classId: "wizard", spells: [] })),
    spellSources: [{ ...build.spellSources[0], spells: [{ id: "spell", name, source: "XPHB", level: definition.level, spellId, availability: "alwaysPrepared" }] }],
  }));
  const gm = await resume(t, ...riders);
  await t.advance();
  await gm.waitForVersion((await t.stored()).version);
  const { runId } = JSON.parse(await t.historyText(t.gm)) as EncounterHistory;
  const [profile] = await getCombatProfiles([t.lin]);
  const [grant] = (await t.sheet()).calculated.spells;
  const base = {
    version: 1, turn: turnToken(rosterState(gm.state), runId!)!, actor: { instanceId: LIN, templateId: t.lin },
    source: { kind: "pcSpell", sourceId: grant.sourceId, spellId: grant.id },
    definition: { key: definition.key, revision: definition.revision }, fingerprint: definition.text,
  } as const;
  return { t, gm, base, controllerRevision: profile.controllerRevision };
}

test.skipIf(!existsSync(spells))("a blocked second target leaves both Mass Healing Word recipients and the slot unchanged", async () => {
  const { t, gm, base, controllerRevision } = await caster("Mass Healing Word", ["chillTouch"]);
  await gm.send([damage(LIN, 8), damage(ORIN, 8)]);
  const before = await t.stored();
  const sheet = await t.sheet();
  const values: UseActionRequest = { useId: crypto.randomUUID(), controllerRevision, intent: {
    ...base, payment: { kind: "slot", poolId: "slot:3", marked: false }, rolls: { kind: "heal", total: 6 },
    targets: [{ instanceId: ORIN, templateId: t.orin }, base.actor],
  } };
  const event = { type: "useAction", values } as const;
  expect(await emitWithAck(gm.socket, "encounter:request", encounterRequest([event], {
    encounterId: t.encounterId, baseVersion: before.version,
  }))).toMatchObject({ success: false });
  expect(await t.stored()).toEqual(before);
  expect((await t.sheet()).revisions).toEqual(sheet.revisions);
  const [app] = spellRiders(before.effects, LIN, "chillTouch");
  await gm.send({ type: "effect", values: { type: "remove", applicationId: app.id, revision: app.revision } });
  await gm.send(event);
  expect((await t.sheet()).play.spent).toMatchObject({ "slot:3": 1 });
});

test.skipIf(!existsSync(spells)).each(["miss", "hit", "beams"])("Mockery and both Guiding Bolts are spent together (%s), including Undo and Redo", async grade => {
  const { t, gm, base, controllerRevision } = await caster(grade === "beams" ? "Eldritch Blast" : "Fire Bolt",
    ["viciousMockery"], ["guidingBolt", CAPTAIN, ORIN], ["guidingBolt", LIN, ORIN]);
  await gm.send({ type: "damage", values: { targetId: ORIN, amount: 1, source: { kind: "combatant", instanceId: LIN } } });
  const waiting = ({ effects }: typeof gm.state) =>
    [spellRiders(effects, LIN, "viciousMockery").length, spellRiders(effects, ORIN, "guidingBolt").length];
  expect(waiting(await t.stored())).toEqual([1, 2]);
  const attack = (again = false) => {
    // A later attack against someone else still depended on Mockery being spent.
    const target = again ? base.actor : { instanceId: ORIN, templateId: t.orin };
    const miss = { instanceId: target.instanceId, grade: "miss" } as const;
    const values: UseActionRequest = {
      useId: crypto.randomUUID(), controllerRevision,
      intent: { ...base, payment: { kind: "none" },
        targets: [target],
        rolls: grade === "beams" ? { kind: "attacks", attacks: [miss, miss] }
          : grade === "hit" && !again ? { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [7] } }
          : { kind: "attack", grade: "miss" } },
      ...(grade === "beams" && { attackDefenses: [] }),
      ...(grade === "hit" && !again && { defenses: { targetId: ORIN, status: "known", defenses: [] } }),
    };
    return gm.send({ type: "useAction", values });
  };
  await attack();
  expect(waiting(await t.stored())).toEqual([0, 0]);
  const spent = gm.operations.at(-1)!.operationId;
  const correction = async () => (await t.entries(t.gm, { undone: "show" })).find(row => row.operationId === spent)?.correction;
  for (const expected of [[1, 2], [0, 0]]) {
    const step = await correction();
    if (!step?.ok) throw new Error(JSON.stringify(step));
    expect(await t.correct(gm, step.preview)).toEqual({ success: true });
    await gm.waitForVersion(step.preview.version + 1);
    expect(waiting(await t.stored())).toEqual(expected);
    expect(waiting(gm.state)).toEqual(expected);
  }
  await attack(true);
  expect(await correction()).toMatchObject({ ok: false, reason: "dependency" });
});

test.skipIf(!existsSync(spells)).each(["Fire Bolt", "Eldritch Blast"])(
  "only a later attack against the marked target blocks restoring Guiding Bolt (%s)", async name => {
    const { t, gm, base, controllerRevision } = await caster(name, ["guidingBolt", CAPTAIN, ORIN]);
    const miss = (instanceId: number) => ({ instanceId, grade: "miss" as const });
    const attack = (target: UseMember) => {
      const beams = name === "Eldritch Blast";
      const targets = beams && target.instanceId !== LIN ? [base.actor, target] : [target];
      const values: UseActionRequest = {
        useId: crypto.randomUUID(), controllerRevision, ...(beams && { attackDefenses: [] }),
        intent: { ...base, payment: { kind: "none" }, targets,
          rolls: beams ? { kind: "attacks", attacks: [miss(LIN), miss(target.instanceId)] }
            : { kind: "attack", grade: "miss" } },
      };
      return gm.send({ type: "useAction", values });
    };
    const orin = { instanceId: ORIN, templateId: t.orin };
    await attack(orin);
    const spent = gm.operations.at(-1)!.operationId;
    const correction = async () => (await t.entries(t.gm)).find(row => row.operationId === spent)?.correction;
    await attack(base.actor);
    expect(await correction()).toMatchObject({ ok: true });
    await attack(orin);
    expect(await correction()).toMatchObject({ ok: false, reason: "dependency" });
  });

test.skipIf(!existsSync(spells))("rays spend Guiding Bolt in attack order, including a self miss and a repeated target", async () => {
  const { t, gm, base, controllerRevision } = await caster("Scorching Ray",
    ["guidingBolt", CAPTAIN, LIN], ["guidingBolt", LIN, ORIN], ["guidingBolt", ORIN, CAPTAIN]);
  const orin = { targetId: ORIN, status: "known" as const, defenses: [] };
  const values: UseActionRequest = {
    useId: crypto.randomUUID(), controllerRevision, attackDefenses: [orin, orin],
    intent: { ...base, payment: { kind: "slot", poolId: "slot:2", marked: false },
      targets: [base.actor, { instanceId: ORIN, templateId: t.orin }],
      rolls: { kind: "attacks", attacks: [
        { instanceId: ORIN, grade: "critical", damage: 7 },
        { instanceId: LIN, grade: "miss" },
        { instanceId: ORIN, grade: "hit", damage: 4 },
      ] } },
  };
  await gm.send({ type: "useAction", values });
  const events = gm.operations.at(-1)!.appliedEvents;
  expect(events).toMatchObject([
    { type: "effectChange", values: { affectedIds: [ORIN] } },
    { type: "damage", values: { targetId: ORIN, amount: 7 } },
    { type: "effectChange", values: { affectedIds: [LIN] } },
    { type: "damage", values: { targetId: ORIN, amount: 4 } },
  ]);
  const { effects } = await t.stored();
  expect(spellRiders(effects, CAPTAIN, "guidingBolt")).toHaveLength(1);
});

test.skipIf(!existsSync(spells))("an immune target spends Guiding Bolt even when the hit deals no damage", async () => {
  const { t, gm, base, controllerRevision } = await caster("Fire Bolt", ["guidingBolt", ORIN, CAPTAIN]);
  await asToken(t.http.put(`/api/dnd5e/entities/${t.captain}?campaignId=${t.campaign.id}`), t.gm.token)
    .send({ data: { immunities: [{ damageType: "fire" }] } }).expect(200);
  const values: UseActionRequest = {
    useId: crypto.randomUUID(), controllerRevision,
    defenses: { targetId: CAPTAIN, status: "known", defenses: [{ kind: "immunity", damageType: "fire" }] },
    intent: { ...base, payment: { kind: "none" }, targets: [{ instanceId: CAPTAIN, templateId: t.captain }],
      rolls: { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [7] } } },
  };
  await gm.send({ type: "useAction", values });
  const state = await t.stored();
  expect(state.entityStates[CAPTAIN].currentHp).toBe(30);
  expect(spellRiders(state.effects, CAPTAIN, "guidingBolt")).toHaveLength(0);
});

test("a blocked Cosmic Omen rolls back its class payment until the Druid's turn starts", async () => {
  const t = await reactionTable();
  const original = await t.sheet();
  const { build, play } = druidFixture(6, "stars", { known: [] });
  play.druid!.omen = "woe";
  await withTransaction(dnd5ePool, async db => {
    await storePcBuild(db, t.lin, build, original.revisions.build + 1);
    await storePcPlay(db, t.lin, play, { play: original.revisions.play + 1, carry: 0 });
  });
  await resume(t, ["armsOfHadar"]);
  const player = await t.join(t.mira);
  const before = await t.sheet();
  const use = async () => emitWithAck(player.socket, "encounter:request", encounterRequest([{ type: "useDruid", values: {
    targetId: LIN, command: { kind: "druid", action: { kind: "omen" }, expected: (await t.sheet()).revisions },
  } }], { encounterId: t.encounterId, baseVersion: (await t.stored()).version }));
  expect(await use()).toMatchObject({ success: false, error: expect.stringMatching(/reaction/i) });
  expect((await t.sheet()).revisions).toEqual(before.revisions);
  expect((await t.stored()).entityStates[LIN].reactionUsed).toBe(false);
  await t.advance();
  expect(await use()).toEqual({ success: true });
  expect((await t.sheet()).play.spent).toMatchObject({ "cosmic-omen": 1 });
  expect((await t.stored()).entityStates[LIN].reactionUsed).toBe(true);
});
