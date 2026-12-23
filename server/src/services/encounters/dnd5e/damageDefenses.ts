import type { SqlExecutor } from "src/db.js";
import { getDamageRules } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { readRowsWithRulesByEntity } from "src/api/compendium/entities/dnd5e/dnd5eInventoryModel.js";
import type { DamageModifierDB } from "src/api/compendium/entities/dnd5e/types.js";
import type { PcSheetViewer } from "src/api/pcSheets/pcSheetAccess.js";
import { hasSheetScope, readPcBuilds } from "src/api/pcSheets/pcSheetModel.js";
import { damageDefenses, type RecipientDefenses } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { isInPlay } from "shared/domain/encounters/dnd5e/view.js";

const toDomain = (rows: DamageModifierDB[]) =>
  rows.map(({ damage_type, condition_note }) => ({ damageType: damage_type, ...(condition_note ? { conditionNote: condition_note } : {}) }));

/**
 * The current damage rules of each recipient, in the order asked, as `viewer` may use them.
 *
 * A GM inspects every recipient. A player inspects only a character in play whose sheet they may read
 * in this campaign. Every other recipient, including one that is hidden, missing or has no rules, gives
 * the same `settled` answer. Seeing exact HP grants nothing here.
 *
 * Reads only, on the caller's connection. For Apply, call it inside the encounter request after
 * PcEncounterAuthority has locked the campaign and then the templates: that transaction is READ
 * COMMITTED, so it sees every change committed before those locks. For a preview, load `members` and
 * call this in one read snapshot. The caller checks that the viewer may open the encounter and that
 * `viewer.campaignId` is the encounter's own.
 */
export async function readDamageDefenses(
  db: SqlExecutor, members: readonly Pick<DnD5eEntityState, "instanceId" | "templateId" | "hidden" | "inGrave" | "inReserve">[],
  viewer: PcSheetViewer, targetIds: readonly number[],
): Promise<RecipientDefenses[]> {
  const byId = new Map(members.map(member => [member.instanceId, member]));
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
  // An infusion or rune on an item is in the build.
  const builds = await readPcBuilds(db, pcs);
  const defenses = new Map([...stored].map(([id, rules]) => [id, damageDefenses({
    resistances: toDomain(rules.resistances), immunities: toDomain(rules.immunities), vulnerabilities: toDomain(rules.vulnerabilities),
  }, gear.get(id) ?? [], builds.get(id))]));

  return targetIds.map(targetId => {
    const templateId = templateOf(targetId);
    if (!viewer.isGm && (templateId === undefined || !inspectable.has(templateId))) return { targetId, status: "settled" };
    const known = templateId === undefined ? undefined : defenses.get(templateId);
    return known ? { targetId, status: "known", defenses: known } : { targetId, status: "unknown" };
  });
}
