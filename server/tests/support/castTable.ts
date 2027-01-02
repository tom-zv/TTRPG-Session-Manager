import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import type { EncounterHistory, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { PcCastingPayment, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { spendChoice, spendParts, type TurnKind } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { bindUse, heldUses, payerOf, paymentOptions, type UseRecords } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import type { UseIntent, UseSource } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { parse5eToolsSpells } from "src/imports/5etools/convert/spell-converter.js";
import { addEntity } from "../fixtures/encounters.js";
import { asToken } from "./http.js";
import { classWorld, type Answers } from "./pcClassPreview.js";
import { picks, pinnedClasses, pinnedData } from "./pinnedPcCatalog.js";
import { useEvent } from "./useIntent.js";
import { wizardEncounter } from "./wizardEncounter.js";

/** A character of an imported class and subclass with the printed spells it is granted, as the import makes them. */
export async function castWorld({ file, subclass, spells, book = "XPHB", earlier, chosen = [] }: {
  file: string; subclass: string; spells: readonly string[]; book?: string; earlier?: Parameters<typeof classWorld>[1];
  /** Optional features of this book that the class takes as soon as it can, such as invocations. */
  chosen?: readonly string[];
}) {
  const printings = JSON.parse(readFileSync(join(pinnedData, `spells/spells-${book.toLowerCase()}.json`), "utf8")) as unknown;
  const { failed, results } = await import5eToolsSpells(parse5eToolsSpells(printings).filter(row => row.source === book && spells.includes(row.name as string)));
  expect(failed).toBe(0);
  const [shortName, source] = subclass.split("|");
  const { optionalfeature } = JSON.parse(readFileSync(join(pinnedData, "optionalfeatures.json"), "utf8")) as { optionalfeature: { name: string; source: string }[] };
  const app = await classWorld(() => pinnedClasses([file, book, subclass]), earlier, chosen.length ? { optionalFeatures: optionalfeature.filter(row => row.source === book && chosen.includes(row.name)) } : {}, true);
  const named = (kind: string, name: RegExp, of: string) => [...app.options.values()].find(row => row.kind === kind && name.test(row.name) && row.source === of)!;
  const klass = named("class", new RegExp(`^${file}$`, "i"), book), own = named("subclass", new RegExp(shortName), source);
  const answers: Answers = chosen.length ? [[klass, chosen.map(name => {
    const option = [...app.options.values()].find(row => row.name === name)!;
    const choice = klass.choices.find(row => row.kind === "optionalFeature" && row.filter.families.some(family => option.families?.includes(family)))!;
    return { key: choice.key, option };
  }).reduce<ReturnType<typeof picks>[]>((all, { key, option }) => {
    const entry: [string, string, { catalogId: number }] = [`option:${option.id}`, option.name, { catalogId: option.id }], own = all.find(row => row.key === key);
    if (own) own.selections.push(...picks(key, entry).selections);
    else all.push(picks(key, entry));
    return all;
  }, [])]] : [];
  const copies = (sheet: PcSheet, name: string) => sheet.calculated.spells.filter(row => row.name === name);
  /** Each copy by what pays for it: the class's own, or the one a feature casts on terms of its own. */
  const copy = (sheet: PcSheet, name: string, free = true) => copies(sheet, name).find(row => !!row.castTerms === free)!;
  const pool = (sheet: PcSheet, label: string) => sheet.calculated.pools.find(row => row.label === label)!;
  const printing = (name: string) => results.find(row => row.name === name)!.spellId!;
  return { ...app, printing, levelUp: (level: number) => app.level(klass, level, own, answers), copies, copy, pool, classOption: klass };
}
export type CastWorld = Awaited<ReturnType<typeof castWorld>>;

/** That character in a fight, with two others beside it, acting for its player or for the GM. */
export async function castFight(app: CastWorld) {
  const board = await wizardEncounter(app);
  const other = ((await asToken(app.http.post("/api/dnd5e/entities"), app.gm.token).send({ data: { name: "Ally", role: "creature", hp: 20 }, placement: { campaignIds: null, hidden: false } })
    .expect(201)).body as { entity: { templateId: number } }).entity.templateId;
  await board.board.send([addEntity(other), addEntity(other)]);
  for (const { instanceId, templateId } of (await board.stored()).entityStates) if (templateId === other) {
    await board.board.send({ type: "roster", values: { expectedVersion: (await board.stored()).version, command: { type: "edit", instanceId, affiliation: "ally" } } });
  }
  const members = (await board.stored()).entityStates.map(({ instanceId, templateId }) => ({ instanceId, templateId }));
  const spell = async (id: number, token = app.owner.token) => ((await asToken(app.http.get(`/api/dnd5e/spells/${id}?campaignId=${app.campaign.id}`), token)).body as { spell: Spell }).spell;
  const effects = async () => normalizeEffects(rosterState(await board.stored()));
  const held = async () => heldConcentration(await effects(), 0);
  /** What it takes, as the form reads it here. */
  const bound = async (source: UseSource, payment: UseIntent["payment"], records: UseRecords) => {
    const made = bindUse(await app.read(), { runId: "", actor: members[0], source, payment, rows: [], totals: [], added: [], effect: null }, records);
    if (!made.ok) throw new Error(made.message);
    return made.use;
  };
  /** Sends a use on these members as its form would, and gives the answer. */
  const use = async (source: UseSource, payment: UseIntent["payment"], records: UseRecords, { on = [], gm = false, nothing = false }: { on?: number[]; gm?: boolean; nothing?: boolean } = {}) => {
    const bind = await bound(source, payment, records), state = await board.stored(), now = await held(), variant = bind.rules.effect?.variants?.[0].key;
    const replaces = (bind.concentration || bind.endsConcentration) && (now.manual || now.applications.length > 0) ? now : undefined;
    return board.send([await useEvent(board.encounterId, members[0], { source, payment, rows: on.map(target => ({ step: 0, target: members[target], ...(bind.rules.steps[0].test && { outcome: "landed" as const }) })), effect: bind.rules.effect ? { kind: "own", ...(variant && { variant }) } : null,
      ...(replaces && { replaces }), ...(bind.spends && !nothing && { spends: spendChoice(state, state.entityStates[0], bind.spends) }) }, bind.dc !== undefined && bind.rules.steps.some(({ test }) => test?.kind === "save") ? { saveDc: bind.dc } : {})], undefined, gm) as Promise<{ success: boolean; error?: string }>;
  };
  /** A spell of the sheet from the form, paid in its first way. */
  const cast = async (name: string, options: { on?: number[]; gm?: boolean; free?: boolean; nothing?: boolean } = {}) => {
    const sheet = await app.read(), row = app.copy(sheet, name, options.free ?? true), known = await spell(row.spellId!);
    return use({ kind: "spell", sourceId: row.sourceId, entryId: row.id, spell: { id: known.id, revision: known.revision } },
      { kind: "cast", casting: paymentOptions(sheet, row)[0].casting }, { spell: known }, options);
  };
  /** A use of a feature, paid from its pool. */
  const feature = async (name: string, options: { on?: number[]; gm?: boolean } = {}) => {
    const { source, payment, records } = await asked(name);
    return use(source, payment, records, options);
  };
  const asked = async (name: string) => {
    const sheet = await app.read(), found = heldUses(sheet).find(row => row.use.name === name)!, { feature: { id }, use: { key }, option } = found;
    return { source: { kind: "feature", featureId: id, use: key, option } as const, payment: { kind: "pool", poolId: payerOf(sheet, found)!.id } as const,
      records: { options: [{ ...option, uses: sheet.featureCatalog?.[option.id]?.uses }] } };
  };
  /** A feature's use that casts a chosen spell. `blind`: sent by a client that checks nothing. */
  const castBy = async (name: string, spellName: string, { blind = false, ...options }: { on?: number[]; gm?: boolean; blind?: boolean } = {}) => {
    const { source, payment, records } = await asked(name), known = await spell(app.printing(spellName), app.gm.token), chosen = { ...source, spell: { id: known.id, revision: known.revision } };
    if (!blind) return use(chosen, payment, { ...records, spell: known, lists: [app.classOption.id] }, options);
    return board.send([await useEvent(board.encounterId, members[0], { source: chosen, payment })], undefined, options.gm) as Promise<{ success: boolean; error?: string }>;
  };
  /** The sheet's own Cast in this fight. */
  const sheetCast = async (name: string, kind: TurnKind, payment?: PcCastingPayment) => {
    const sheet = await app.read(), row = app.copy(sheet, name), state = await board.stored();
    const command: PcSheetCommand = { kind: "cast", sourceId: row.sourceId, spellId: row.id, payment: payment ?? paymentOptions(sheet, row)[0].casting, expected: { build: sheet.revisions.build, play: sheet.revisions.play } };
    return board.send([{ type: "useCast", values: { targetId: 0, command, spends: spendChoice(state, state.entityStates[0], kind) } }]) as Promise<{ success: boolean; error?: string }>;
  };
  /** What the character has given up since its own turn last began, and for what. */
  const marks = async () => {
    const { spends = {}, entityStates: [{ instanceId, lastStart }] } = await board.stored();
    return Object.entries(spends).flatMap(([key, { on }]) => {
      const part = spendParts(key);
      return part.instanceId === instanceId && part.start === lastStart ? [`${part.kind}: ${on}`] : [];
    }).sort();
  };
  const lying = async () => (await effects()).applications.map(({ snapshot, recipients }) => `${snapshot.name}@${recipients.map(row => row.instanceId).join()}`);
  const journal = async (token = app.gm.token) => (await asToken(app.http.get(`/api/dnd5e/encounters/${board.encounterId}/history`), token).query({ mine: 0, undone: "show" }).expect(200)).body as EncounterHistory;
  /** What stands, newest first. */
  const standing = async () => (await journal()).entries.filter(row => row.reversal === null && row.isEffective);
  /** Takes back everything since this action, or brings all of that back. */
  const rewind = async (operationId: string, kind: "rewind" | "redo") => {
    const { body } = await asToken(app.http.get(`/api/dnd5e/encounters/${board.encounterId}/history/${operationId}/rewind-preview`), app.gm.token).query({ kind }).expect(200), group = body as RewindPreview;
    if (!group.ok) throw new Error(`no ${kind}: ${JSON.stringify(group)}`);
    expect(await board.send([{ type: "history", values: group.preview }], group.preview.version, true)).toEqual({ success: true });
  };
  /** The GM ends an effect by hand. */
  const end = async (name: string) => {
    const { id, revision } = (await effects()).applications.find(({ snapshot }) => snapshot.name === name)!;
    return board.send([{ type: "effect", values: { type: "remove", applicationId: id, revision } }], undefined, true);
  };
  /** Undoes the last thing that stands, or what was undone last. */
  const turnBack = async (undone = false, gm = true) => {
    const history = await journal(gm ? undefined : app.owner.token);
    const correction = (undone ? history.undone?.last : history.entries.find(row => row.reversal === null))?.correction;
    if (!correction?.ok) throw new Error(`no Undo: ${JSON.stringify(correction)}`);
    expect(await board.send([{ type: "history", values: correction.preview }], correction.preview.version, gm)).toEqual({ success: true });
  };
  return { ...board, members, journal, spell, effects, held, bound, use, cast, feature, castBy, sheetCast, marks, lying, standing, rewind, end, turnBack };
}
