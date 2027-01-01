import type { PoolConnection } from "mysql2/promise";
import type { SqlExecutor } from "src/db.js";
import { getDamageRules } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { readRowsWithRulesByEntity } from "src/api/compendium/entities/dnd5e/dnd5eInventoryModel.js";
import { dnd5eEntityDbToDomain } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { canRead, type PcSheetViewer } from "src/api/pcSheets/pcSheetAccess.js";
import { hasSheetScope, readPcCombatSheets } from "src/api/pcSheets/pcSheetModel.js";
import { defensesNow, ownDefenses, resolvedDamageDefenses, type RecipientDefenses } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { itemDefenses } from "shared/domain/encounters/dnd5e/pcItemEffects.js";
import type { EncounterNumbers } from "shared/DTO/encounterNumbers.js";
import { characterRolls } from "shared/domain/encounters/dnd5e/combat/rollsNow.js";
import { armorChangesNow, creatureArmor } from "shared/domain/encounters/dnd5e/combat/armorNow.js";
import { druidUnableToAct } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { isInPlay, controlsEntity } from "shared/domain/encounters/dnd5e/view.js";
import { activeCopies, combatSheet, readBoard } from "./boardChanges.js";
import type { PcEncounterAuthority } from "./pcEncounterAuthority.js";

type Member = DnD5eEncounterState["entityStates"][number];

/** The condition immunities of `defensesNow`, on the same gear and active copy as damage.
 * Only for the locked GM resolution. None of these sheet facts go into the replay. */
export async function readConditionImmunities(
  db: SqlExecutor, board: DnD5eEncounterState, campaignId: number, recipients: readonly Member[],
  templates: ReadonlyMap<number, DnD5eEntityDetails>,
) {
  const pcs = [...templates.values()].filter(entity => entity.role === "pc").map(entity => entity.templateId);
  const gear = await readRowsWithRulesByEntity(db, pcs, { isGm: true, campaignId });
  const sheets = await readPcCombatSheets(db, pcs);
  const active = await activeCopies(db, board, sheets);
  const effects = normalizeEffects(rosterState(board));
  return new Map(recipients.map(member => {
    const id = member.templateId;
    const entity = templates.get(id)!;
    if (entity.role !== "pc") return [member.instanceId, defensesNow(itemDefenses([], entity), effects, member.instanceId).conditionImmune] as const;
    const row = sheets.get(id);
    const play = active.get(id) === member.instanceId ? row?.play : null;
    const sheet = combatSheet(campaignId, board, member, { entity, inventory: gear.get(id), build: row?.build, play });
    return [member.instanceId, defensesNow(sheet.calculated.defenses, effects, member.instanceId).conditionImmune] as const;
  }));
}

/**
 * The numbers of each visible character of a running fight, on its own sheet and with what the board adds. Everybody reads the
 * totals. The card names equipment and features, so it goes to the GM and to who may read the sheet.
 */
export async function readRosterNumbers(db: PoolConnection, board: DnD5eEncounterState, viewer: PcSheetViewer): Promise<EncounterNumbers> {
  if (board.phase !== "running" && !(viewer.isGm && board.phase === "setup")) return { members: [] };
  const { visible, sheets, near, profiles, active } = await readBoard(db, board, viewer);
  const readable = new Set<number>();
  for (const id of new Set(visible.map(row => row.templateId))) {
    if (profiles.get(id)?.role === "pc" && (viewer.isGm || await canRead(db, id, viewer))) readable.add(id);
  }
  const nearby: NonNullable<EncounterNumbers["nearby"]> = {};
  const members: EncounterNumbers["members"] = [];
  for (const { instanceId, templateId } of visible) {
    const sheet = sheets.get(instanceId);
    if (sheet) {
      const { ac: { card } } = sheet;
      members.push({ instanceId, ac: card.total, speeds: sheet.speeds, ...(viewer.isGm && active.get(templateId) === instanceId && { bound: true as const }), ...(readable.has(templateId) && { speedCard: sheet.speedCard, card, rolls: characterRolls(sheet) }) });
    } else if (controlsEntity(viewer, profiles.get(templateId) ?? {})) {
      const lines = near(instanceId);
      if (lines.length) nearby[instanceId] = lines;
    }
  }
  return { members, ...(Object.keys(nearby).length && { nearby }) };
}

/** The Armor Class of these combatants, as the GM's board shows it. */
export async function readArmorClasses(db: PoolConnection, board: DnD5eEncounterState, campaignId: number, instanceIds: readonly number[]): Promise<Record<number, number>> {
  const { members } = await readRosterNumbers(db, board, { isGm: true, userId: 0, campaignId });
  const known = new Map(members.map(({ instanceId, ac }) => [instanceId, ac]));
  const asked = board.entityStates.filter(row => instanceIds.includes(row.instanceId));
  const rules = await getDamageRules([...new Set(asked.filter(row => !known.has(row.instanceId)).map(row => row.templateId))], db);
  return Object.fromEntries(asked.map(({ instanceId, templateId, typedAc }) => [instanceId, known.get(instanceId)
    ?? creatureArmor(dnd5eEntityDbToDomain(rules.get(templateId)!), armorChangesNow(board.effects, instanceId), typedAc).total]));
}

/**
 * The current damage rules of each recipient, in the order asked, as `viewer` may use them.
 *
 * A GM inspects every recipient. A player inspects only a character in play whose sheet they may read
 * in this campaign. Every other recipient, including one that is hidden, missing or has no rules, gives
 * the same `settled` answer. Seeing exact HP grants nothing here.
 *
 * Reads only, on the caller's connection. For Apply, call it inside the encounter request after
 * PcEncounterAuthority has locked the campaign and then the templates: that transaction is READ
 * COMMITTED, so it sees every change committed before those locks. For a preview, load `board` and
 * call this in one read snapshot. The caller checks that the viewer may open the encounter and that
 * `viewer.campaignId` is the encounter's own.
 */
export async function readDamageDefenses(
  db: SqlExecutor, board: DnD5eEncounterState,
  viewer: PcSheetViewer, targetIds: readonly number[],
): Promise<RecipientDefenses[]> {
  const facts = await loadDamageDefenses(db, board, viewer, targetIds);
  return targetIds.map(id => facts(id));
}

/** Load the rules together, but project them on the current copy when each attack reaches it.
 * A previous hit may have ended a form or changed a defense on the staged sheet. */
export async function loadDamageDefenses(
  db: SqlExecutor, board: DnD5eEncounterState, viewer: PcSheetViewer, targetIds: readonly number[],
  authority?: PcEncounterAuthority,
) {
  const byId = new Map(board.entityStates.map(member => [member.instanceId, member]));
  const templateOf = (targetId: number) => {
    const member = byId.get(targetId);
    return member && (viewer.isGm || isInPlay(member)) ? member.templateId : undefined;
  };
  // Copies of one template share its stat block and gear.
  const ids = [...new Set(targetIds.flatMap(id => templateOf(id) ?? []))];
  const inspectable = new Set<number>();
  for (const id of ids) if (viewer.isGm || await hasSheetScope(db, id, viewer)) inspectable.add(id);

  const stored = await getDamageRules([...inspectable], db);
  // Only a player character's sheet applies its items. Their rules are the ones its players see in this campaign.
  // Read together, so a catalog change during the hit reaches every character who carries the item or none.
  const pcs = [...stored].flatMap(([id, { role }]) => (role === "pc" ? [id] : []));
  const gear = await readRowsWithRulesByEntity(db, pcs, { isGm: true, campaignId: viewer.campaignId });
  const sheets = await readPcCombatSheets(db, pcs);
  const activeCopy = await activeCopies(db, board, sheets);
  // Effects stay as this board had them. A preview could not know what an earlier step of the same use ends.
  const effects = normalizeEffects(rosterState(board));

  const rulesOf = (own: Parameters<typeof defensesNow>[0], targetId: number) => {
    const rules = resolvedDamageDefenses(defensesNow(own, effects, targetId));
    // A player could learn from a name which creature is behind an effect.
    return viewer.isGm ? rules : rules.map(({ sources: _sources, ...rule }) => rule);
  };
  return (targetId: number): RecipientDefenses => {
    const templateId = templateOf(targetId);
    if (!viewer.isGm && (templateId === undefined || !inspectable.has(templateId))) return { targetId, status: "settled" };
    const member = authority ? board.entityStates.find(row => row.instanceId === targetId) : byId.get(targetId);
    const rules = templateId === undefined ? undefined : stored.get(templateId);
    if (!member || !rules) return { targetId, status: "unknown" };
    const entity = dnd5eEntityDbToDomain(rules);
    const inventory = gear.get(entity.templateId) ?? [];
    const row = sheets.get(entity.templateId);
    if (!row?.build && !row?.play) return { targetId, status: "known", defenses: rulesOf(ownDefenses(entity, inventory), targetId) };
    const play = authority?.isBound(member.templateId, member.instanceId) ? authority.commandRow(member).play
      : activeCopy.get(entity.templateId) === member.instanceId ? row.play : null;
    const sheet = combatSheet(viewer.campaignId, board, member, { entity, inventory, build: row.build, play });
    const { defenses, criticalProtection } = sheet.calculated;
    return {
      targetId, status: "known", defenses: rulesOf(defenses, targetId),
      ...(criticalProtection && !druidUnableToAct(sheet) && { criticalProtection }),
    };
  };
}
