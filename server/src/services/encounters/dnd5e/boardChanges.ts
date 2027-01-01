import type { SqlExecutor } from "src/db.js";
import { getCombatProfiles, getDamageRules } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { changesNow, type BoardChange } from "shared/domain/encounters/dnd5e/combat/changesNow.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { publicIdentities, publicIdentityOf } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { reasonReader, isVisibleTo, type NamedCombatant } from "shared/domain/encounters/dnd5e/view.js";

import { readRowsWithRulesByEntity } from "src/api/compendium/entities/dnd5e/dnd5eInventoryModel.js";
import { dnd5eEntityDbToDomain } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { pcRangerGrants } from "shared/domain/encounters/dnd5e/pcRanger.js";
import { readRangerPrintings, readPcCombatSheets } from "src/api/pcSheets/pcSheetModel.js";
import { pcGrantedEffects, projectPcSheet, type PcSheetInput } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { livePcAuthority, readLivePc } from "./pcEncounterAuthority.js";
import type { PcBuild, PcCalculatedSheet } from "shared/DTO/pcSheets/types.js";
import { heldArmor } from "shared/domain/dnd5e/armorClass.js";
import type { HitQuestion, HitReason } from "shared/domain/dnd5e/hitNumbers.js";
import { heldRoll } from "shared/domain/dnd5e/rollNumbers.js";
import { hitAmountText, isArmorChange, isRollChange, type StatChange } from "shared/domain/dnd5e/statChange.js";
import { creatureNumber } from "shared/domain/encounters/dnd5e/combat/creatureHits.js";
import { sheetNumber } from "shared/domain/encounters/dnd5e/pcHits.js";

type CombatSheets = Awaited<ReturnType<typeof readPcCombatSheets>>;
type Member = DnD5eEncounterState["entityStates"][number];

export const grantsNearby = (build: PcBuild | null | undefined) =>
  !!build && !!pcGrantedEffects(build).changes?.some(reason => reason.rows.some(row => "reach" in row));

/** Temporary effects belong to the bound instance. Only pre-binding characters require legacy board selection. */
export async function activeCopies(db: SqlExecutor, board: DnD5eEncounterState, sheets: CombatSheets) {
  const active = new Map<number, number>();
  for (const [id, row] of sheets) {
    if (row.binding) {
      if (row.binding.encounterId === board.id) active.set(id, row.binding.instanceId);
    } else if (row.play && !row.authorityInitializedAt && !board.secondaryPcIds?.includes(id)) {
      const live = await readLivePc(db, id, row, board);
      if (live?.snapshot.id === board.id) active.set(id, live.instance.instanceId);
    }
  }
  return active;
}

export function combatSheet(
  campaignId: number, board: DnD5eEncounterState, member: Member, input: Omit<PcSheetInput, "context">, changes: BoardChange[] = [],
) {
  return projectPcSheet({
    ...input, context: {
      campaignId, authority: livePcAuthority(board, member, input.play ?? null, changes),
      capabilities: { editBuild: false, liveActions: false, commands: [] },
    },
  });
}

type Viewer = { campaignId: number; isGm: boolean; userId?: number };

/** With the number of its bearer. A reader who has the same number of their own must never take it for that, so what nobody knows is asked for. */
function settled(row: StatChange, reason: HitReason, number: HitQuestion["number"], name: string): StatChange {
  if (isRollChange(row) && row.only?.proficient) return row;
  const held = isRollChange(row) ? heldRoll(row, number, reason) : heldArmor(row, number);
  if (!(isRollChange(held) || isArmorChange(held) && held.kind === "add") || typeof held.amount !== "object" || "ask" in held.amount || "count" in held.amount) return held;
  return { ...held, amount: { ask: `${hitAmountText(held.amount).replace(/^\+ /, "")} of ${name}` } };
}

/** Only the table knows who is in range. No private equipment, choices or name of the owner goes with a line. */
export function outward(reasons: readonly HitReason[], name: string, disguised: boolean, number: HitQuestion["number"]): BoardChange[] {
  return reasons.flatMap(reason => {
    const { source, rows, id } = reason;
    const lines = new Map<string, BoardChange>();
    for (const row of rows) {
      if (!("reach" in row) || !row.reach || row.kind !== "add") continue;
      const when = [`within ${row.reach} ft of ${name}`, row.when].filter(Boolean).join(", ");
      const key = "rule" in row && row.rule || id || source;
      const line: BoardChange = lines.get(key) ?? { source: disguised ? name : `${source} (${name})`, id: key, rows: [] };
      line.rows.push({ ...settled(row, reason, number, name), when } as StatChange);
      lines.set(key, line);
    }
    return [...lines.values()];
  });
}

/** Read the sheets in one batch. A bearer is calculated before any lines from other creatures are considered. */
export async function readBoard(db: SqlExecutor, board: DnD5eEncounterState, viewer: Viewer, projectingSheet = false) {
  // Copies are numbered over the whole roster.
  const members = board.entityStates;
  const profiles = new Map((await getCombatProfiles([...new Set(members.map(({ templateId }) => templateId))], db)).map(profile => [profile.id, profile]));
  const combatants = new Map<number, NamedCombatant>(members.map(member => {
    const profile = profiles.get(member.templateId);
    return [member.instanceId, { ...member, name: profile?.name ?? "", identity: publicIdentityOf(member, profile) }];
  }));
  const seen = publicIdentities(members, profiles);
  const readerOf = reasonReader({ isGm: viewer.isGm, userId: viewer.userId }, id => combatants.get(id), id => combatants.get(id)?.name ?? board.formerNames?.[id]);
  const nameOf = (id: number) => {
    if (!viewer.isGm) return seen.get(id)?.name;
    const member = members.find(row => row.instanceId === id);
    return member && (member.privateLabel || member.displayName || profiles.get(member.templateId)?.name);
  };
  const visible = members.filter(member => isVisibleTo({ isGm: viewer.isGm, userId: viewer.userId }, member));
  const ids = [...new Set(visible.filter(member => profiles.get(member.templateId)?.role === "pc").map(member => member.templateId))];
  const held = await readPcCombatSheets(db, ids);
  // A private sheet already has its own inputs. Only project other sheets that can send a line.
  const needed = projectingSheet ? ids.filter(id => grantsNearby(held.get(id)?.build)) : ids;
  const direct = new Map(visible.map(({ instanceId }) => [instanceId, changesNow(board.effects, instanceId, { readerOf, nameOf })]));
  const rules = await getDamageRules(needed, db);
  const active = await activeCopies(db, board, held);
  const gear = await readRowsWithRulesByEntity(db, needed, { isGm: true, campaignId: viewer.campaignId });
  const printed = needed.some(id => held.get(id)?.play?.primalBeast) ? await readRangerPrintings(db) : undefined;
  const emitted = new Map<number, BoardChange[]>();
  const sheets = new Map<number, PcCalculatedSheet>();
  const calculate = (member: Member, changes: BoardChange[]) => {
    const id = member.templateId, row = held.get(id);
    return combatSheet(viewer.campaignId, board, member, {
      entity: dnd5eEntityDbToDomain(rules.get(id)!), inventory: gear.get(id) ?? [], build: row?.build,
      ranger: printed && row?.build && row.play?.primalBeast && active.get(id) === member.instanceId ? pcRangerGrants(row.build, printed, row.play.drake) : undefined,
      play: active.get(id) === member.instanceId ? row?.play : null,
    }, changes).calculated;
  };
  for (const member of visible) {
    const { instanceId, templateId } = member;
    const changes = direct.get(instanceId)!;
    const sheet = rules.has(templateId) && calculate(member, changes);
    if (sheet) sheets.set(instanceId, sheet);
    const name = nameOf(instanceId);
    if (!name || member.inGrave || member.inReserve) continue;
    const own = sheet ? [...sheet.rolls.filter(reason => !reason.running), ...sheet.armorAuras ?? []] : [];
    const number = sheet ? sheetNumber(sheet) : creatureNumber(profiles.get(templateId)?.numbers ?? {});
    const lines = outward([...changes, ...own], name, !viewer.isGm && !!seen.get(instanceId)?.disguised, number);
    if (lines.length) emitted.set(instanceId, lines);
  }
  const near = (id: number) => [...emitted].flatMap(([bearer, rows]) => bearer === id ? [] : rows);
  const changesOf = (id: number) => [...direct.get(id) ?? [], ...near(id)];
  if (!projectingSheet) for (const member of visible) if (sheets.has(member.instanceId) && near(member.instanceId).length) {
    sheets.set(member.instanceId, calculate(member, changesOf(member.instanceId)));
  }
  return { visible, profiles, near, sheets, active, changesOf };
}

export async function readBoardChanges(db: SqlExecutor, board: DnD5eEncounterState, viewer: Viewer) {
  return (await readBoard(db, board, viewer, true)).changesOf;
}
