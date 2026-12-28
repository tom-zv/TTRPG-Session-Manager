import type { SqlExecutor } from "src/db.js";
import { getDamageRules } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { readRowsWithRulesByEntity } from "src/api/compendium/entities/dnd5e/dnd5eInventoryModel.js";
import { dnd5eEntityDbToDomain } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import type { PcSheetViewer } from "src/api/pcSheets/pcSheetAccess.js";
import { hasSheetScope, readPcCombatSheets } from "src/api/pcSheets/pcSheetModel.js";
import { damageDefenses, resolvedDamageDefenses, type RecipientDefenses } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { projectPcSheet } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { druidUnableToAct } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { isInPlay } from "shared/domain/encounters/dnd5e/view.js";
import { livePcAuthority, readLivePc } from "./pcEncounterAuthority.js";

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
  // Temporary effects belong to the bound instance. Only pre-binding characters require legacy board selection.
  const activeCopy = new Map<number, number>();
  for (const [id, row] of sheets) {
    if (!row.play) continue;
    if (row.binding) {
      if (row.binding.encounterId === board.id) activeCopy.set(id, row.binding.instanceId);
    } else if (!row.authorityInitializedAt && !board.secondaryPcIds?.includes(id)) {
      const live = await readLivePc(db, id, row, board);
      if (live?.snapshot.id === board.id) activeCopy.set(id, live.instance.instanceId);
    }
  }

  return targetIds.map(targetId => {
    const templateId = templateOf(targetId);
    if (!viewer.isGm && (templateId === undefined || !inspectable.has(templateId))) return { targetId, status: "settled" };
    const member = byId.get(targetId);
    const rules = templateId === undefined ? undefined : stored.get(templateId);
    if (!member || !rules) return { targetId, status: "unknown" };
    const entity = dnd5eEntityDbToDomain(rules);
    const inventory = gear.get(entity.templateId) ?? [];
    const row = sheets.get(entity.templateId);
    if (!row?.build && !row?.play) return { targetId, status: "known", defenses: damageDefenses(entity, inventory) };
    const play = activeCopy.get(entity.templateId) === member.instanceId ? row.play : null;
    const sheet = projectPcSheet({
      entity, inventory, build: row.build, play,
      context: {
        campaignId: viewer.campaignId, authority: livePcAuthority(board, member, play),
        capabilities: { editBuild: false, liveActions: false, commands: [] },
      },
    });
    const { defenses, criticalProtection } = sheet.calculated;
    return {
      targetId, status: "known", defenses: resolvedDamageDefenses(defenses),
      ...(criticalProtection && !druidUnableToAct(sheet) && { criticalProtection }),
    };
  });
}
