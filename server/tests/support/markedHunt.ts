import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { PcAcquireRequest, PcBuild, PcSheet, PcSheetCommand, PcSpell, PcSpellId, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { held as heldMonk } from "shared/domain/encounters/dnd5e/pcMonk/monk.testSupport.js";
import { isPcMasteryChoice } from "shared/domain/encounters/dnd5e/pcMastery.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { readPcSheetRow, storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { parse5eToolsSpells } from "src/imports/5etools/convert/spell-converter.js";
import { addEntity, turnRequest } from "../fixtures/encounters.js";
import { asToken } from "./http.js";
import { ID } from "./pcAcquireSetup.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "./pinnedPcCatalog.js";
import { wizardEncounter } from "./wizardEncounter.js";

export const mark = "Hunter's Mark";
export type Cast = Extract<PcSheetCommand, { kind: "cast" }>;
type Mark = Extract<DnD5eEncounterEvent, { type: "useMark" }>["values"];
export const pool = (sheet: PcSheet, id: string) => sheet.calculated.pools.find(row => row.id === id || row.label === id)!;
export const spent = (sheet: PcSheet) => sheet.calculated.pools.filter(row => row.spent).map(row => [row.label, row.spent]);
export const slot = (rank: number) => ({ kind: "slot", poolId: `slot:${rank}` }) as Cast["payment"];

/** A Shadow Monk's Darkness is a focus that the sheet keeps to itself. */
export const darken = (build: PcBuild) => {
  const monk = heldMonk(5, "shadow", ["darkness"]);
  build.classes.push(...monk.classes);
  build.features.push(...monk.features);
  build.pools.push(...monk.pools);
};

type HeldSpell = Partial<Omit<PcSpell, "id">> & { id: string; name: string };
export const holdSpells = (build: PcBuild, ...spells: HeldSpell[]) => build.spellSources[0].spells.push(
  ...spells.map(spell => ({ level: 1, availability: "alwaysPrepared", ...spell, id: spell.id as PcSpellId }) as PcSpell));
export async function rebuild(id: number, change: (build: PcBuild) => void) {
  const row = await readPcSheetRow(dnd5ePool, id);
  const saved = structuredClone(row.build!);
  change(saved);
  await withTransaction(dnd5ePool, connection => storePcBuild(connection, id, saved, row.buildRevision + 1));
}

/** Who holds the revised Beast Master: its own Ranger, or a Warcraft Hunter with Beast Mastery or, for Survival, the Ranger's on loan. */
export type BeastRoute = "ranger" | "mastery" | "survival";

/** An older subclass that either parent borrows: the 2014 Beast Master with one of its two companions, or the Drakewarden. */
export type OlderCompanion = "phb" | "tce" | "drake";

const CLIENT = "../../../client/src/pages/Compendium/components/pcSheet";
interface AcquireDraft {
  changedAcquisitions(previous: PcBuild, next: PcBuild): object[];
  previewAcquire(base: object, items: object[], answers: object, catalog: object): { requests: PcAcquireRequest[]; nodes: { id: string; option: { name: string } }[] };
}
/** What the Build dialog sends for every level at once. A test file mocks the dialog's two choosers. */
async function olderAcquisitions(older: OlderCompanion, sheet: PcSheet, build: PcBuild, options: Awaited<ReturnType<Awaited<ReturnType<typeof pinnedWorld>>["previewOptions"]>>) {
  const { changedAcquisitions, previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as AcquireDraft;
  const given: Record<string, ReturnType<typeof picks>> = {
    "Beast Master": picks("branch.replaces-ranger-s-companion", older === "tce" ? ["replacement", "Primal Companion"] : ["printed", "Ranger's Companion"]),
    "Primal Companion": picks("branch.primal-companion", ["beast-of-the-land", "Beast of the Land"]),
    "Draconic Gift": picks("language-1", ["language:draconic", "Draconic"]),
  };
  const choices: Record<string, object> = {};
  const preview = () => previewAcquire({ build, entity: sheet.entity, previous: sheet.build }, changedAcquisitions(sheet.build, build), { ticks: {}, choices },
    { options: new Map(options.map(option => [option.id, option])), failed: new Set() });
  // An answer can open the next question, as the form follows the replacement.
  for (let asked = 0; asked < 3; asked++) for (const { id, option } of preview().nodes) {
    const answer = given[option.name];
    if (answer) choices[id] = { [answer.key]: { picks: answer.selections, dirty: true } };
  }
  return preview().requests;
}

/** A character with the free Hunter's Mark, bound beside a goblin and an ogre. Instance 0 is the caster. */
export async function hunt({ master = false, older, klass = master && master !== "ranger" ? "Hunter" : "Ranger", second = false, level = 17, winter = false }:
  { klass?: "Ranger" | "Hunter" | "Demon Hunter"; second?: boolean; level?: number; winter?: boolean; master?: BeastRoute | false; older?: OlderCompanion } = {}) {
  // A Hunter's weapon masteries, one of which can pay for the beast's, are offered from the item file.
  const pets = master === "mastery" || master === "survival";
  const borrowed = older === "drake" ? "Drakewarden|FTD" : "Beast Master|PHB";
  const app = await pinnedWorld({ classFile: pinnedClasses(...older ? [["ranger", "PHB", borrowed]] as [string, string, ...string[]][] : [], ["ranger", "XPHB", ...older ? [borrowed] : winter ? ["Winter Walker|FRHoF"] : master ? ["Beast Master|XPHB"] : []], ...klass === "Ranger" ? []
    : [["hunter", "WoW", ...master === "mastery" ? ["Beast Master|WoW"] : []], ["demonhunter", "WoW", "Demon Hunter|WoW"]] as [string, string, ...string[]][]),
  ...(pets && { baseItems: (JSON.parse(readFileSync(join(pinnedData, "items-base.json"), "utf8")) as { baseitem: object[] }).baseitem }) });
  const rows = ["xphb", "phb"].flatMap(book => parse5eToolsSpells(JSON.parse(readFileSync(join(pinnedData, `spells/spells-${book}.json`), "utf8"))));
  const revised = master || older ? ["Bless", "Cure Wounds", "Healing Word", "Shield", "Fire Bolt"] : ["Bless"];
  const { results } = await import5eToolsSpells(rows.filter(row => row.name === mark ||
    (row.source === "XPHB" && typeof row.name === "string" && revised.includes(row.name))));
  const printing = (name: string, source: string) => results.find(row => row.name === name && row.source === source)!.spellId!;
  const option = (await app.previewOptions()).find(row => row.kind === "class" && row.name === klass && row.source !== "PHB")!;
  const blank = await app.read();
  const { build, expectedRevision } = app.levelTo(blank, option, level);
  const early = klass === "Demon Hunter";
  if (early) build.classes[0].subclass = pcBuildOrigin((await app.previewOptions()).find(row => row.kind === "subclass" && row.name === klass)!);
  const acquire = [app.asks({ build, entity: blank.entity }, option, pets
    ? [picks(option.choices.find(isPcMasteryChoice)!.key, ["weapon:longbow", "Longbow"], ["weapon:shortsword", "Shortsword"])] : undefined)];
  if (master) {
    const options = await app.previewOptions();
    const subclass = options.find(row => row.kind === "subclass" && row.name === "Beast Master" && row.source === (master === "mastery" ? "WoW" : "XPHB"))!;
    build.classes[0].subclass = pcBuildOrigin(subclass);
    const base = { build, entity: blank.entity };
    acquire.push(app.asks(base, subclass));
    const feature = (name: string) => options.find(row => row.kind === "subclassFeature" && row.name === name)!;
    acquire.push(app.asks(base, feature("Beast Master")), app.asks(base, feature("Primal Companion"),
      // A Hunter's pet family decides the form.
      pets ? undefined : [picks("branch.primal-companion", ["beast-of-the-land", "Beast of the Land"])]));
  }
  if (winter) {
    const options = await app.previewOptions();
    const subclass = options.find(row => row.kind === "subclass" && row.name === "Winter Walker")!;
    build.classes[0].subclass = pcBuildOrigin(subclass);
    const ask = app.asks({ build, entity: blank.entity }, subclass);
    // On loan the subclass's spells join the class's own list, which this preview does not know yet. They are not needed here.
    acquire.push(klass === "Ranger" ? ask : { ...ask, keys: ask.keys.filter(key => key.includes(":feature:")) });
    // Its level 3 entry leads to the features of that level, as the Build dialog follows it.
    acquire.push(app.asks({ build, entity: blank.entity }, options.find(row => row.kind === "subclassFeature" && row.name === "Winter Walker")!));
    for (const { id, kind, level: from, metadata } of options) {
      if (kind === "subclassFeature" && from && from <= level && metadata.resources?.length) {
        acquire.push({ optionId: id, classId: ID, keys: metadata.resources.map(({ key }) => `${id}:pool:${key}`) });
      }
    }
  }
  if (older) {
    const options = await app.previewOptions();
    build.classes[0].subclass = pcBuildOrigin(options.find(row => row.kind === "subclass" && row.parent?.source === "XPHB" && `${row.name}|${row.source}` === borrowed)!);
    build.classes[0].origin = pcBuildOrigin(option);
    acquire.splice(0, acquire.length, ...await olderAcquisitions(older, blank, build, options));
  }
  await app.save({ build, expectedRevision, acquire, ...(early && { earlyDemonHunter: true }) }).expect(200);

  /** Saves more copies of spells on the class's own list, as a sheet from before the import could hold them. */
  const hold = (...spells: HeldSpell[]) => rebuild(app.id, build => { holdSpells(build, ...spells); });
  const creature = async (name: string) => ((await asToken(app.http.post("/api/dnd5e/entities"), app.gm.token)
    .send({ data: { name, role: "creature", hp: 10 }, placement: { campaignIds: null, hidden: false } }).expect(201))
    .body as { entity: { templateId: number } }).entity.templateId;
  const table = async () => {
    const board = await wizardEncounter(app, second);
    const ids: number[] = [];
    for (const name of ["Goblin", "Ogre"]) {
      await board.board.send(addEntity(await creature(name)));
      ids.push((await board.stored()).nextInstanceId - 1);
    }
    const [goblin, ogre] = ids;
    const effects = async () => (await board.stored()).effects;
    const marks = async () => (await effects())?.applications ?? [];
    const held = async () => {
      const state = await effects();
      const concentration = state && heldConcentration(state, 0);
      return concentration && (concentration.manual || concentration.applications.length) ? concentration : undefined;
    };
    const free = async (name = mark, change?: (row: PcSpellView) => boolean): Promise<Cast> => {
      const sheet = await app.read();
      const spell = sheet.calculated.spells.find(row => row.name === name && (change?.(row) ?? true))!;
      return { kind: "cast", sourceId: spell.sourceId, spellId: spell.id, expected: sheet.revisions,
        payment: spell.freeUsePoolId ? { kind: "freeUse", poolId: spell.freeUsePoolId } : slot(1) };
    };
    const paying = async (rank: number, name = mark): Promise<Cast> => ({ ...await free(name), payment: slot(rank) });
    const cast = async (command: Cast, quarryId: number | null = goblin, change: Partial<Mark> = {}, version?: number) => {
      const replaces = await held();
      return board.send([{ type: "useMark", values: { targetId: 0, command, ...(quarryId !== null && { quarryId }), ...(replaces && { replaces }), ...change } }], version);
    };
    const history = async (gm = false) => ((await asToken(app.http.get(`/api/dnd5e/encounters/${board.encounterId}/history`), (gm ? app.gm : app.owner).token)
      .query({ mine: 0, undone: "show" }).expect(200)).body as EncounterHistory).entries;
    /** Neither the board nor the sheet may move. */
    const refused = async (attempt: () => Promise<unknown>, error: string | RegExp = /./) => {
      const before = { board: await board.stored(), sheet: await app.read() };
      expect(await attempt()).toEqual({ success: false, error: expect.stringMatching(error) as string });
      expect({ board: await board.stored(), sheet: await app.read() }).toEqual(before);
    };
    /** The GM ends the turn that is being played. */
    const advance = async () => {
      const state = await board.stored();
      const { runId } = (await asToken(app.http.get(`/api/dnd5e/encounters/${board.encounterId}/history`), app.gm.token)
        .query({ mine: 0 }).expect(200)).body as EncounterHistory;
      const templates = currentSlot(rosterState(state))!.memberIds.map(id => state.entityStates.find(row => row.instanceId === id)!.templateId);
      const profiles = await getCombatProfiles(templates);
      await board.board.send(turnRequest(state, runId, templates.map(id => {
        const { controllerUserIds, controllerRevision } = profiles.find(row => row.id === id)!;
        return { controllerUserIds, controllerRevision };
      })));
    };
    return { ...board, advance, goblin, ogre, effects, marks, held, free, paying, cast, history, refused };
  };
  return { ...app, hold, creature, table, printing };
}

export const applied = (quarry: number, minutes = 60, printing = "revised") => ({
  source: 0, cast: { name: "huntersMark", printing }, recipients: [{ instanceId: quarry }],
  snapshot: { name: mark, concentration: true, duration: { kind: "rounds", count: minutes * 10 } }, clock: { remaining: minutes * 10 },
});
