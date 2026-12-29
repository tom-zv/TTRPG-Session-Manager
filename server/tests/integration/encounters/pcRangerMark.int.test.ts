import { existsSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import type { RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool } from "src/db.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import { createPlayer } from "../../support/factories.js";
import { asToken } from "../../support/http.js";
import { applied, darken, holdSpells, hunt, mark, pool, rebuild, slot, spent, type Cast } from "../../support/markedHunt.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { sourceId, wizardBeasts, wizardWorld } from "../../support/wizard.js";
import { wizardEncounter } from "../../support/wizardEncounter.js";

describe.skipIf(!existsSync(pinnedData))("Hunter's Mark from the bound sheet", () => {
  test("the free use and slots of rank 1, 3 and 5 mark the quarry for 1, 8 and 24 hours, each with one payment", async () => {
    const app = await hunt();
    const t = await app.table();
    expect((await app.read()).huntersMarks).toMatchObject([{ printing: "revised" }]);
    expect(await t.cast(await t.free())).toEqual({ success: true });
    expect(await t.marks()).toMatchObject([applied(t.goblin)]);
    expect(spent(await app.read())).toEqual([["Favored Enemy", 1]]);
    const paid: [string, number][] = [];
    for (const [rank, minutes] of [[1, 60], [2, 60], [3, 480], [4, 480], [5, 1440]] as const) {
      // A new casting takes the place of the last one, on another creature or the same.
      expect(await t.cast(await t.paying(rank), rank % 2 ? t.ogre : t.goblin)).toEqual({ success: true });
      const now = await t.marks();
      expect(now).toHaveLength(1);
      expect(now).toMatchObject([applied(rank % 2 ? t.ogre : t.goblin, minutes)]);
      paid.push([pool(await app.read(), `slot:${rank}`).label, 1]);
    }
    const sheet = await app.read();
    expect(spent(sheet)).toHaveLength(6);
    expect(spent(sheet)).toEqual(expect.arrayContaining([["Favored Enemy", 1], ...paid]));
    expect((await t.stored()).entityStates[0].isConcentrating).toBe(true);
  });

  test.each(["Hunter", "Demon Hunter"] as const)("a %s of Azeroth marks with the same award", async klass => {
    const app = await hunt({ klass, level: 1 });
    const t = await app.table();
    expect(await t.cast(await t.free())).toEqual({ success: true });
    expect(await t.marks()).toMatchObject([applied(t.goblin)]);
    expect(spent(await app.read())).toEqual([["Favored Enemy", 1]]);
  });

  test("other copies count by their catalog link: the older printing and a renamed one, never a namesake", async () => {
    const app = await hunt();
    const homebrew = await app.createSpell(mark, false, 1, false, "IRONVALE", ["Ranger"]);
    await app.hold({ id: "older", name: "My quarry", spellId: app.printing(mark, "PHB") },
      { id: "namesake", name: mark, spellId: homebrew }, { id: "typed", name: mark });
    const t = await app.table();
    expect((await app.read()).huntersMarks?.map(row => row.printing)).toEqual(["revised", "older"]);
    const copy = async (id: string, rank = 1): Promise<Cast> => {
      const { calculated, revisions } = await app.read();
      const spell = calculated.spells.find(row => row.id === id)!;
      return { kind: "cast", sourceId: spell.sourceId, spellId: spell.id, payment: slot(rank), expected: revisions };
    };
    expect(await t.cast(await copy("older", 3))).toEqual({ success: true });
    expect(await t.marks()).toMatchObject([applied(t.goblin, 480, "older")]);
    // The typed one reads its rules from the catalog by name, so it takes concentration. The namesake is instantaneous.
    for (const [id, status] of [["namesake", 200], ["typed", 409]] as const) {
      await t.refused(async () => t.cast(await copy(id)), "Only Hunter's Mark takes a quarry.");
      const { version } = await t.stored();
      await app.command(await copy(id)).expect(status);
      expect((await t.stored()).version).toBe(version);
    }
  });

  test("a wrong, hidden, reserved, buried or stale quarry, a stale sheet and a second copy spend nothing", async () => {
    const app = await hunt({ second: true });
    const t = await app.table();
    const { version } = await t.stored();
    await t.board.send({ type: "setHidden", values: { targetId: t.ogre, hidden: true } });
    const command = await t.free();
    for (const quarryId of [0, 99, t.ogre]) await t.refused(() => t.cast(command, quarryId), "Not authorized");
    await t.refused(() => t.cast(command, t.goblin, {}, version), "Review the current board");
    await t.refused(() => t.cast(command, t.goblin, { targetId: 1 }));
    await t.refused(() => t.cast({ ...command, expected: { ...command.expected, play: command.expected.play + 1 } }));
    await t.refused(() => t.cast({ ...command, payment: { kind: "freeUse", poolId: "slot:1" as never } }));
    await t.refused(() => t.cast(command, null, { replaces: { source: 0, manual: false, applications: [] } }), "Concentration changed");
    // The marker is the server's own. No request can name it.
    for (const forged of [{ cast: { name: "huntersMark", printing: "revised" } }, { origin: { id: 1, revision: 1 } }]) {
      await t.refused(() => t.send([{ type: "effect", values: { type: "apply", source: 0, preset: { name: mark, concentration: true },
        targets: [{ instanceId: t.goblin }], ...forged } as never }]), "Invalid DnD5e event");
    }
    const waiting = (await t.stored()).nextInstanceId;
    await t.board.send({ type: "roster", values: { expectedVersion: (await t.stored()).version,
      command: { type: "add", templateId: await app.creature("Wolf"), inReserve: true } } });
    await t.refused(() => t.cast(command, waiting), "Not authorized");
    await t.board.send({ type: "moveToGrave", values: { targetId: t.goblin } });
    await t.refused(() => t.cast(command), "Not authorized");
    expect(spent(await app.read())).toEqual([]);
  });

  test("a repeated request pays once, and a player who lost control pays nothing", async () => {
    const app = await hunt();
    const t = await app.table();
    const command = await t.free();
    const { version } = await t.stored();
    expect(await t.cast(command, t.goblin, {}, version)).toEqual({ success: true });
    await t.refused(() => t.cast(command, t.goblin, {}, version), "Review the current board");
    await t.refused(() => t.cast(command));
    expect(spent(await app.read())).toEqual([["Favored Enemy", 1]]);
    await asToken(app.http.put(`/api/dnd5e/entities/${app.id}/controllers`), app.gm.token).send({ userIds: [] }).expect(200);
    const row = await readPcSheetRow(dnd5ePool, app.id);
    const now = await t.stored();
    expect(await t.cast({ ...command, expected: { build: row.buildRevision, play: row.playRevision } })).toMatchObject({ success: false });
    expect(await t.stored()).toEqual(now);
    expect(await readPcSheetRow(dnd5ePool, app.id)).toEqual(row);
  });

  test("any other sheet is sent to the encounter, and a quarry off the board is paid for without a mark", async () => {
    const app = await hunt();
    const before = await app.read();
    expect(before.huntersMarks).toBeUndefined(); // Away from a fight the cast is an ordinary one.
    const t = await app.table();
    const command = await t.free();
    const { version } = await t.stored();
    const sheet = await app.read();
    const answer = await app.command(command).expect(409);
    expect(answer.body).toMatchObject({ reason: "liveAuthority", message: expect.stringMatching(/My Sheet/) as string });
    expect(await app.read()).toEqual(sheet);
    await t.refused(() => t.apply(command));
    await app.command({ ...command, noQuarry: true }).expect(200);
    expect(spent(await app.read())).toEqual([["Favored Enemy", 1]]);
    expect((await t.stored()).version).toBe(version);
    expect(await t.marks()).toEqual([]);
    // The two ways to say who is marked cannot be mixed.
    await t.refused(async () => t.cast({ ...await t.free(), noQuarry: true }), "Invalid DnD5e event");
  });

  test("the player consents to what ends: a GM's effect, a manual mark, and never one that took its place", async () => {
    const app = await hunt();
    const t = await app.table();
    const preset = { name: mark, concentration: true };
    await t.board.send({ type: "effect", values: { type: "apply", source: 0, preset, targets: [{ instanceId: t.ogre }] } });
    const seen = await t.held();
    expect(await t.marks()).toMatchObject([{ snapshot: { name: mark } }]);
    expect((await t.marks())[0].cast).toBeUndefined();
    const command = await t.free();
    await t.refused(() => t.cast(command, t.goblin, { replaces: undefined }), "Concentration changed");
    // A namesake from the GM is no paid mark, so another spell does not end it here.
    await t.refused(() => t.cast(command, null), /mark to replace|Invalid/);
    await t.board.send({ type: "effect", values: { type: "apply", source: 0, preset: { name: "Bane", concentration: true },
      concentration: "replace", replaces: seen, targets: [{ instanceId: t.goblin }] } });
    await t.refused(() => t.cast(command, t.goblin, { replaces: seen }), "Concentration changed");
    expect(await t.cast(command)).toEqual({ success: true });
    expect(await t.marks()).toMatchObject([applied(t.goblin)]);
    // Undo brings the replaced effect back with the use.
    await t.correct();
    expect(await t.marks()).toMatchObject([{ snapshot: { name: "Bane" }, recipients: [{ instanceId: t.goblin }] }]);
    expect(spent(await app.read())).toEqual([]);
  });

  test("a focus kept on the sheet ends with the cast and returns with its Undo", async () => {
    const app = await hunt({ level: 5 });
    await rebuild(app.id, darken);
    const t = await app.table();
    await app.command({ kind: "monk", action: "darkness", option: "cast", expected: (await app.read()).revisions }).expect(200);
    const focus = (await app.read()).play.monk?.effects;
    expect(focus).toMatchObject([{ key: "darkness" }]);
    expect(await t.cast(await t.free())).toEqual({ success: true });
    expect((await app.read()).play.monk?.effects).toEqual([]);
    await t.correct();
    expect((await app.read()).play.monk?.effects).toEqual(focus);
    expect(await t.marks()).toEqual([]);
    await t.correct();
    expect((await app.read()).play.monk?.effects).toEqual([]);
    expect(await t.marks()).toMatchObject([applied(t.goblin)]);
  });

  test("a Wizard in a form cannot cast it, and once out of the form marks from another source", async () => {
    const app = await wizardWorld(["Polymorph", mark], ["Transmuter", "AU"], [mark]);
    const { Wolf } = await wizardBeasts();
    await app.start(10);
    await rebuild(app.id, build => { holdSpells(build, { id: "mark", name: mark, spellId: app.ids[mark] }); });
    const t = await wizardEncounter(app, true);
    const before = await app.read();
    const shape = (sheet: PcSheet) => ({ kind: "cast", sourceId, spellId: before.calculated.spells.find(row => row.name === "Polymorph" && row.freeUsePoolId)!.id,
      payment: { kind: "slot", poolId: "slot:4" as never }, expected: sheet.revisions, wizard: { classId: ID, shape: { beastId: Wolf } } }) as const;
    expect(await t.apply(shape(before))).toEqual({ success: true });
    const shaped = await app.read();
    const send = async () => {
      const held = heldConcentration((await t.stored()).effects!, 0);
      return t.send([{ type: "useMark", values: { targetId: 0, quarryId: 1, ...(held.applications.length && { replaces: held }),
        command: { kind: "cast", sourceId, spellId: "mark" as PcSpellId, payment: slot(3), expected: (await app.read()).revisions } } }]);
    };
    expect(await send()).toEqual({ success: false, error: expect.stringMatching(/shape-shifted/) as string });
    expect(await app.read()).toEqual(shaped);
    expect(await t.apply({ kind: "wizard", classId: ID, action: { kind: "endShape" }, expected: shaped.revisions })).toEqual({ success: true });
    expect(await send()).toEqual({ success: true });
    const marks = (await t.stored()).effects!.applications;
    expect(marks).toMatchObject([applied(1, 480)]);
    const marked = await app.read();
    expect(marked.play.spent["slot:3"]).toBe(1);
    // Shape-Shifter still asks for the mark to be ended first, and spends nothing.
    expect(await t.apply(shape(marked))).toMatchObject({ success: false });
    expect(await t.send([{ type: "useMark", values: { targetId: 0, replaces: heldConcentration((await t.stored()).effects!, 0), command: shape(marked) } }]))
      .toMatchObject({ success: false });
    expect([await app.read(), (await t.stored()).effects!.applications]).toEqual([marked, marks]);
  });

  test("another spell with concentration ends the mark with its own payment, and a recast after the quarry died works", async () => {
    const app = await hunt();
    await app.hold({ id: "bless", name: "Bless", spellId: app.printing("Bless", "XPHB") });
    const t = await app.table();
    expect(await t.cast(await t.free())).toEqual({ success: true });
    const [first] = await t.marks();
    expect(await t.cast(await t.paying(1, "Bless"), null)).toEqual({ success: true });
    expect(await t.marks()).toEqual([]);
    expect((await t.stored()).entityStates[0].isConcentrating).toBe(false);
    expect(spent(await app.read())).toHaveLength(2);
    await t.correct();
    expect(await t.marks()).toEqual([first]);
    expect(spent(await app.read())).toEqual([["Favored Enemy", 1]]);
    await t.board.send({ type: "damage", values: { targetId: t.goblin, amount: 50 } });
    // Dropping to 0 HP does not end the spell.
    expect(await t.marks()).toHaveLength(1);
    if (!(await t.stored()).entityStates.find(row => row.instanceId === t.goblin)!.inGrave) {
      await t.board.send({ type: "moveToGrave", values: { targetId: t.goblin } });
    }
    expect(await t.cast(await t.free(), t.ogre)).toEqual({ success: true });
    expect(await t.marks()).toMatchObject([applied(t.ogre)]);
    // Nor does it matter that the GM has hidden the quarry since.
    await t.board.send({ type: "setHidden", values: { targetId: t.ogre, hidden: true } });
    expect(await t.cast(await t.paying(2, "Bless"), null)).toEqual({ success: true });
    expect(await t.marks()).toEqual([]);
  });

  test("Undo and Redo move the mark and its payment together, unless the slot was spent again", async () => {
    const app = await hunt();
    const t = await app.table();
    expect(await t.cast(await t.paying(3))).toEqual({ success: true });
    const after = { marks: await t.marks(), spent: spent(await app.read()) };
    expect((await t.history())[0]).toMatchObject({ summary: expect.stringContaining("Effects updated") as string });
    await t.correct();
    expect([await t.marks(), spent(await app.read())]).toEqual([[], []]);
    await t.correct();
    expect({ marks: await t.marks(), spent: spent(await app.read()) }).toEqual(after);
    // An unrelated edit does not stand in the way.
    await t.board.send({ type: "damage", values: { targetId: t.ogre, amount: 1 } });
    // The GM's edit keeps what the server knows about the cast.
    const [app0] = await t.marks();
    await t.board.send({ type: "effect", values: { type: "edit", applicationId: app0.id, revision: app0.revision, overrides: { concentration: true, reminders: [] } } });
    expect(await t.marks()).toMatchObject([{ cast: { name: "huntersMark", printing: "revised" } }]);
    await t.correct(true);
    // A later spend from the same slots refuses the Undo of the player.
    await app.command({ kind: "spendPool", poolId: "slot:3", amount: 1, expected: (await app.read()).revisions }).expect(200);
    const mine = (await t.history()).find(row => row.reversal === null && row.correction && !/damage/i.test(row.summary));
    expect(mine?.correction).toEqual({ ok: false, reason: "resource" });
    expect(pool(await app.read(), "slot:3").spent).toBe(2);
  });

  test("a Rewind and its Redo carry the cast, and keep a slot that was spent since", async () => {
    const app = await hunt();
    const t = await app.table();
    for (const later of [false, true]) {
      const before = await t.marks();
      expect(await t.cast(await t.paying(later ? 2 : 1))).toEqual({ success: true });
      const marked = await t.marks();
      const poolId = later ? "slot:2" : "slot:1";
      const anchor = (await t.history(true))[0].operationId;
      await t.board.send({ type: "damage", values: { targetId: t.ogre, amount: 1 } });
      if (later) await app.command({ kind: "spendPool", poolId: poolId as never, amount: 1, expected: (await app.read()).revisions }).expect(200);
      for (const kind of ["rewind", "redo"] as const) {
        const { body } = await asToken(app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${anchor}/rewind-preview`), app.gm.token)
          .query({ kind }).expect(200);
        const review = body as RewindPreview;
        if (!review.ok) throw new Error(JSON.stringify(review));
        expect(review.preview.kept?.map(row => row.poolId) ?? []).toEqual(later ? [poolId] : []);
        expect(await t.send([{ type: "history", values: review.preview }], review.preview.version, true)).toEqual({ success: true });
        expect(await t.marks()).toEqual(kind === "redo" ? marked : before);
        expect(pool(await app.read(), poolId).spent).toBe(later ? 2 : kind === "redo" ? 1 : 0);
      }
    }
  });

  test.each([["endCombat", 1], ["resetEncounter", 0]] as const)("%s keeps the payment, and the released sheet has no mark or quarry", async (ending, left) => {
    const app = await hunt();
    const t = await app.table();
    expect(await t.cast(await t.free())).toEqual({ success: true });
    await t.board.send(await reviewed(t.encounterId, ending) as DnD5eEncounterEvent);
    const sheet = await app.read();
    expect(sheet.context.authority.kind).toBe("persistent");
    expect(spent(sheet)).toEqual([["Favored Enemy", 1]]);
    expect(sheet.huntersMarks).toBeUndefined();
    expect(JSON.stringify((await readPcSheetRow(dnd5ePool, app.id)).play)).not.toMatch(/quarry|huntersMark|boardLink/);
    // The ended board keeps its last state. A Reset clears it.
    expect(await t.marks()).toHaveLength(left);
    // Off the board the spell is an ordinary cast again.
    await app.command(await t.free()).expect(200);
  });

  test("other players receive the effect alone: no payment, class, spell link or command", async () => {
    const app = await hunt();
    const t = await app.table();
    const other = await createPlayer();
    await campaignService.addMember(app.campaign.id, other.user.id);
    const viewer = await scriptedEncounterClient(await t.connect("/encounter", other.token), t.encounterId, "other");
    const seen: EncounterOperation[] = [];
    viewer.socket.on("encounter:operation", (operation: EncounterOperation) => seen.push(operation));
    expect(await t.cast(await t.free())).toEqual({ success: true });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0].appliedEvents.map(event => event.type)).toEqual(["effectChange"]);
    expect(JSON.stringify(seen)).not.toMatch(/useMark|"command"|poolId|payment|spellId|sourceId|Favored|Ranger|slot:/);
    const { text } = await asToken(app.http.get(`/api/dnd5e/encounters/${t.encounterId}/history`), other.token).query({ mine: 0, undone: "show" }).expect(200);
    expect(text).not.toMatch(/Favored|poolId|spellId|slot:/);
  });

  test("a player's cast never ends an effect on someone they cannot act on, also one tied to the old mark", async () => {
    const app = await hunt();
    const t = await app.table();
    const refusal = /GM has to end the current concentration first/;
    const effect = (values: object) => t.board.send({ type: "effect", values: { type: "apply", source: 0, targets: [{ instanceId: t.ogre }], ...values } as never });
    const hide = (hidden: boolean) => t.board.send({ type: "setHidden", values: { targetId: t.ogre, hidden } });
    await effect({ preset: { name: "Bane", concentration: true } });
    await hide(true);
    await t.refused(async () => t.cast(await t.free()), refusal);
    await hide(false);
    expect(await t.cast(await t.free(), t.ogre)).toEqual({ success: true });
    // It ends with the mark and stands on the same creature. Only the mark itself may go unseen.
    await effect({ preset: { name: "Cowed", endsWhen: ["sourceConcentrationEnds"] } });
    await hide(true);
    const spentBefore = spent(await app.read());
    await t.refused(async () => t.cast(await t.paying(1)), refusal);
    await t.refused(async () => t.cast({ ...await t.paying(1), noQuarry: true }, null), refusal);
    expect(spent(await app.read())).toEqual(spentBefore);
    const tied = (await t.marks()).find(row => row.snapshot.name === "Cowed")!;
    await t.board.send({ type: "effect", values: { type: "remove", applicationId: tied.id, revision: tied.revision } as never });
    expect(await t.cast(await t.paying(1))).toEqual({ success: true });
    expect(await t.marks()).toMatchObject([applied(t.goblin)]);
  });

  test("away from My Sheet nothing pays for new concentration while the mark stands, also when the mark came back meanwhile", async () => {
    const app = await hunt({ second: true });
    await app.hold({ id: "bless", name: "Bless", spellId: app.printing("Bless", "XPHB") }, { id: "typed", name: "Quiet word" });
    const t = await app.table();
    expect(await t.cast(await t.free())).toEqual({ success: true });
    const stays = async (command: Cast) => {
      const before = [await app.read(), await t.stored()];
      expect((await app.command(command).expect(409)).body).toMatchObject({ reason: "liveAuthority", message: expect.stringMatching(/My Sheet/) as string });
      expect([await app.read(), await t.stored()]).toEqual(before);
    };
    await stays(await t.paying(1, "Bless"));
    await stays({ ...await t.paying(1), noQuarry: true });
    await stays({ ...await t.free(), noQuarry: true });
    await app.command(await t.paying(1, "Quiet word")).expect(200);
    expect(await t.marks()).toMatchObject([applied(t.goblin)]);
    // The GM ends it, so this request is a fair one when the player makes it. Then the GM takes that back.
    await t.board.send({ type: "effect", values: { type: "endConcentration", instanceId: 0 } });
    const made = { ...await t.paying(2), noQuarry: true as const };
    await t.correct(true);
    await stays(made);
    await t.board.send({ type: "effect", values: { type: "endConcentration", instanceId: 0 } });
    await app.command(made).expect(200);
    expect(await t.marks()).toEqual([]);
  });

  test("a concealed caster still has to say that the quarry is off the board, and learns nothing about the fight", async () => {
    const app = await hunt();
    const t = await app.table();
    const conceal = (hidden: boolean) => t.board.send({ type: "setHidden", values: { targetId: 0, hidden } });
    const refusal = async (command: Cast) => {
      const before = await app.read();
      const { body, text } = await app.command(command).expect(409);
      expect(body).toMatchObject({ reason: "liveAuthority" });
      expect(text).not.toMatch(/Spell school|instanceId|encounterId|Goblin|Ogre/);
      expect(await app.read()).toEqual(before);
    };
    await conceal(true);
    const sheet = await app.read();
    expect(sheet.context.authority).toEqual({ kind: "other-scope" });
    expect(sheet.huntersMarks).toMatchObject([{ printing: "revised" }]);
    await refusal(await t.free());
    await app.command({ ...await t.free(), noQuarry: true }).expect(200);
    await conceal(false);
    expect(await t.cast(await t.paying(1))).toEqual({ success: true });
    await conceal(true);
    await refusal({ ...await t.paying(2), noQuarry: true });
    expect(await t.marks()).toMatchObject([applied(t.goblin)]);
  });

  test("a copy whose printing the player cannot read still ends the sheet's own focus, on the board and off it", async () => {
    const app = await hunt({ level: 5 });
    await rebuild(app.id, build => {
      darken(build);
      holdSpells(build, { id: "older", name: "My quarry", spellId: app.printing(mark, "PHB") });
    });
    await asToken(app.http.put(`/api/dnd5e/spells/${app.printing(mark, "PHB")}/visibility?campaignId=${app.campaign.id}`), app.gm.token)
      .send({ scope: "campaign", hidden: true }).expect(200);
    const focus = async () => (await app.read()).play.monk?.effects ?? [];
    const darkness = async () => {
      await app.command({ kind: "monk", action: "darkness", option: "cast", expected: (await app.read()).revisions }).expect(200);
      expect(await focus()).toMatchObject([{ key: "darkness" }]);
    };
    const copy = async (): Promise<Cast> => {
      const { calculated, revisions } = await app.read();
      const spell = calculated.spells.find(row => row.id === "older")!;
      expect(spell.details).toBeUndefined();
      return { kind: "cast", sourceId: spell.sourceId, spellId: spell.id, payment: slot(1), expected: revisions };
    };
    await darkness();
    await app.command(await copy()).expect(200);
    expect(await focus()).toEqual([]);
    const t = await app.table();
    await darkness();
    const held = await focus();
    expect(await t.cast(await copy())).toEqual({ success: true });
    expect([await focus(), await t.marks()]).toMatchObject([[], [applied(t.goblin, 60, "older")]]);
    await t.correct();
    expect([await focus(), await t.marks()]).toEqual([held, []]);
  });

  test("a request without a quarry ends the mark only for new concentration, and a mark off the board says so", async () => {
    const app = await hunt();
    await app.hold({ id: "typed", name: "Quiet word" });
    const t = await app.table();
    expect(await t.cast(await t.free())).toEqual({ success: true });
    await t.refused(async () => t.cast(await t.paying(1, "Quiet word"), null));
    await t.refused(async () => t.cast(await t.paying(1), null));
    expect(await t.cast({ ...await t.paying(1), noQuarry: true }, null)).toEqual({ success: true });
    expect(await t.marks()).toEqual([]);
  });
});
