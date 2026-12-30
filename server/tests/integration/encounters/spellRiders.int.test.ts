import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import { spellRiders } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { turnToken } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { druidFixture } from "shared/domain/encounters/dnd5e/pcDruid/fixture.testSupport.js";
import { SPELL_DEFINITIONS } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { storePcBuild, storePcPlay } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { damage, encounterRequest } from "../../fixtures/encounters.js";
import { LIN, ORIN, reactionTable } from "../../fixtures/reactionTable.js";
import { withRider } from "../../fixtures/spellRiders.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { emitWithAck } from "../../support/socket.js";

type Table = Awaited<ReturnType<typeof reactionTable>>;

async function resume(t: Table, name: "chillTouch" | "viciousMockery") {
  const state = withRider(await t.stored(), name);
  encounterEngineManager.discardEngine(t.encounterId);
  await snapshots.saveSnapshot(t.encounterId, state);
  return t.join(t.gm);
}

test("a blocked Land's Aid leaves Wild Shape available and undoing the removal cannot put the block under a later heal", async () => {
  const t = await reactionTable();
  const original = await t.sheet();
  const { build, play } = druidFixture(5, "land");
  await withTransaction(dnd5ePool, async db => {
    await storePcBuild(db, t.lin, build, original.revisions.build + 1);
    await storePcPlay(db, t.lin, play, { play: original.revisions.play + 1, carry: 0 });
  });
  await t.send(damage(LIN, 6));
  const gm = await resume(t, "chillTouch");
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

async function caster(name: string, rider: "chillTouch" | "viciousMockery") {
  const t = await reactionTable();
  const definition = SPELL_DEFINITIONS.find(row => row.name === name)!;
  const { spell } = JSON.parse(readFileSync(spells, "utf8")) as { spell: { name: string }[] };
  const { results: [{ spellId }] } = await import5eToolsSpells(spell.filter(row => row.name === name));
  await t.save(build => ({
    classes: [{ ...build.classes[0], level: 5 }],
    levels: [1, 2, 3, 4, 5].map(level => ({ level, classId: "wizard", spells: [] })),
    spellSources: [{ ...build.spellSources[0], spells: [{ id: "spell", name, source: "XPHB", level: definition.level, spellId, availability: "alwaysPrepared" }] }],
  }));
  const gm = await resume(t, rider);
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
  const { t, gm, base, controllerRevision } = await caster("Mass Healing Word", "chillTouch");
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

test.skipIf(!existsSync(spells)).each(["miss", "hit", "beams"])("Mockery is spent on the first recorded attack (%s), with its own Undo and Redo", async grade => {
  const { t, gm, base, controllerRevision } = await caster(grade === "beams" ? "Eldritch Blast" : "Fire Bolt", "viciousMockery");
  await gm.send({ type: "damage", values: { targetId: ORIN, amount: 1, source: { kind: "combatant", instanceId: LIN } } });
  const waiting = async () => spellRiders((await t.stored()).effects, LIN, "viciousMockery").length;
  expect(await waiting()).toBe(1);
  const miss = { instanceId: ORIN, grade: "miss" } as const;
  const attack = (again = false) => {
    const values: UseActionRequest = {
      useId: crypto.randomUUID(), controllerRevision,
      intent: { ...base, payment: { kind: "none" },
        targets: [{ instanceId: ORIN, templateId: t.orin }],
        rolls: grade === "beams" ? { kind: "attacks", attacks: [miss, miss] }
          : grade === "hit" && !again ? { kind: "attack", grade: "hit", damage: { by: "rolled", totals: [7] } }
          : { kind: "attack", grade: "miss" } },
      ...(grade === "beams" && { attackDefenses: [] }),
      ...(grade === "hit" && !again && { defenses: { targetId: ORIN, status: "known", defenses: [] } }),
    };
    return gm.send({ type: "useAction", values });
  };
  await attack();
  expect(await waiting()).toBe(0);
  const spent = gm.operations.at(-1)!.operationId;
  const correction = async () => (await t.entries(t.gm, { undone: "show" })).find(row => row.operationId === spent)?.correction;
  for (const expected of [1, 0]) {
    const step = await correction();
    if (!step?.ok) throw new Error(JSON.stringify(step));
    expect(await t.correct(gm, step.preview)).toEqual({ success: true });
    await gm.waitForVersion(step.preview.version + 1);
    expect(await waiting()).toBe(expected);
    expect(spellRiders(gm.state.effects, LIN, "viciousMockery")).toHaveLength(expected);
  }
  await attack(true);
  expect(await correction()).toMatchObject({ ok: false, reason: "dependency" });
});
