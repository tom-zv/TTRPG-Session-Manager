import type { PoolConnection } from "mysql2/promise";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { projectEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { pcIncapacitated } from "shared/domain/encounters/dnd5e/pcConditions.js";
import { directBenefitTarget, actionBoardFacts, type UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { UseEvidence } from "shared/domain/encounters/dnd5e/useAction/source.js";
import type { UsePreview, UseSource } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { reviewUse, useCommitIssue, type UseSubject } from "shared/domain/encounters/dnd5e/useAction/review.js";
import { fetchSpellById } from "src/api/compendium/spells/spellModel.js";
import { spellDbToDomain } from "src/api/compendium/spells/spellTransformer.js";
import { readPcCatalogOption } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import { dnd5eEntityDbToDomain } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { readEntity, type EntityCombatProfile } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { commandOnLockedSheet } from "src/api/pcSheets/pcSheetService.js";
import type { PcSheetViewer } from "src/api/pcSheets/pcSheetAccess.js";
import { reactionPayment } from "src/api/pcSheets/pcReactionUse.js";
import { reactionCast } from "src/api/pcSheets/pcReactionCast.js";
import type { NewAction, SheetUse } from "./history/actionRecord.js";
import type { PcEncounterAuthority } from "./pcEncounterAuthority.js";

type Prepared = { record: NonNullable<NewAction["actionUse"]> } & (
  | { heal: Extract<DnD5eEncounterEvent, { type: "heal" }>; sheetUse?: SheetUse }
  | { hit?: DamageRequest }
);

/** The sheet names the record. The submitter still needs access to that exact printing. */
async function evidenceFor(db: PoolConnection, viewer: PcSheetViewer, sheet: PcSheet, source: UseSource): Promise<UseEvidence> {
  if (source.kind === "pcSpell") {
    const spell = sheet.calculated.spells.find(s => s.sourceId === source.sourceId && s.id === source.spellId);
    const row = spell?.spellId && await fetchSpellById(db, spell.spellId, viewer);
    return { from: "record", spell: row ? spellDbToDomain(row.spell, row.tags, viewer) : null };
  }
  if (source.kind !== "pcFeature") throw new Error("Choose an action on the sheet.");
  const optionId = sheet.build.features.find(entry => entry.id === source.featureId)?.source.catalogId;
  const option = optionId ? await readPcCatalogOption({ campaignId: viewer.campaignId, includeHidden: viewer.isGm, optionId }, db) : null;
  return { from: "record", option };
}

/** Only the locked copy and exact grant decide what to mark. Never accept a client HP or sheet command. */
export async function prepareActionUse(
  db: PoolConnection, state: DnD5eEncounterState, profiles: ReadonlyMap<number, EntityCombatProfile>,
  authority: PcEncounterAuthority, viewer: PcSheetViewer, request: UseActionRequest,
): Promise<Prepared> {
  const { intent, defenses } = request;
  const { actor, targets: [target], turn: { runId } } = intent;
  const member = state.entityStates.find(row => row.instanceId === actor.instanceId && row.templateId === actor.templateId);
  const recipient = state.entityStates.find(row => row.instanceId === target.instanceId && row.templateId === target.templateId);
  const profile = profiles.get(actor.templateId);
  const other = profiles.get(target.templateId);
  if (!member || !recipient || !profile || !other || profile.controllerRevision !== request.controllerRevision ||
      member.inReserve || member.inGrave || recipient.inReserve || recipient.inGrave ||
      (!viewer.isGm && !directBenefitTarget(recipient, other))) {
    throw new Error("Review the actor and target on the current board.");
  }
  const roster = rosterState(state);
  const board = actionBoardFacts(roster, runId, viewer.isGm, member, [recipient], id => profiles.get(id));
  const resolve = (subject: UseSubject) => {
    const result = reviewUse(intent, subject, board);
    if (!result.ok) throw new Error(result.refusal.message);
    const problem = useCommitIssue(result.preview);
    if (problem) throw new Error(result.preview.issues[0]?.message ?? problem.message);
    if (result.preview.route !== "direct") throw new Error("The GM resolves this action.");
    return result.preview;
  };
  if (pcIncapacitated({ currentHp: member.currentHp, exhaustion: member.exhaustion ?? 0, conditions: board.actor.conditions })) {
    throw new Error("This combatant cannot act.");
  }
  const source = { kind: "combatant", instanceId: actor.instanceId } as const;
  if (profile.role !== "pc") {
    if (!viewer.isGm) throw new Error("The GM resolves attacks.");
    const row = await readEntity(db, actor.templateId);
    if (!row) throw new Error("This stat block is no longer available.");
    const { use, outcomes: [outcome] } = resolve({ kind: "creature", creature: dnd5eEntityDbToDomain(row) });
    const { result: attack, effect } = outcome;
    if (attack !== "miss" && attack !== "critical" && attack !== "hit") throw new Error("Review the attack.");
    const record = { request, label: use.name, attack } satisfies NonNullable<NewAction["actionUse"]>;
    if (attack === "miss" && !defenses) return { record };
    if (!defenses || effect.kind !== "damage" || (attack === "critical" && defenses.criticalProtection)) {
      throw new Error("Review the hit and target defenses.");
    }
    return { record, hit: {
      encounterId: state.id, runId, source: actor, actionSource: source, mode: "rolled",
      expression: String(effect.portions.reduce((sum, part) => sum + part.amount, 0)), portions: effect.portions,
      recipients: [{ recipient: target, facts: defenses, share: effect.share }],
    } };
  }

  if (defenses || !authority.isBound(actor.templateId, actor.instanceId)) throw new Error("Use the character's active, bound copy.");
  const conditions = projectEffects(normalizeEffects(roster), recipient.instanceId).badges;
  if ((recipient.exhaustion ?? 0) >= 6 || conditions.has("dead")) throw new Error("Review the target before healing.");
  const before = authority.commandRow(member);
  let resolved: UsePreview | undefined;
  const result = await commandOnLockedSheet(db, viewer, actor.templateId, async sheet => {
    const evidence = await evidenceFor(db, viewer, sheet, intent.source);
    resolved = resolve({ kind: "pc", sheet, evidence });
    const change = resolved.use.sheet;
    return change.kind === "command" ? change.command : null;
  }, { row: before });
  const effect = resolved?.outcomes[0]?.effect;
  if (!resolved || effect?.kind !== "heal") throw new Error("Missing healing outcome.");
  const { name: label, sheet, castLevel } = resolved.use;
  const spell = intent.source.kind === "pcSpell";
  const heal = { type: "heal", values: { source, amount: effect.amount, targetId: target.instanceId } } as const;
  const record = { request, label: castLevel ? `${label} · level ${castLevel} slot` : label };
  if (sheet.kind === "alreadyMarked") return { record: { ...record, alreadyMarked: true }, heal };

  const { row, input } = result;
  const { pools, costs, monk } = reactionPayment(result);
  if (!costs.length || result.inventory) throw new Error("Use the manual tools for this sheet change.");
  const cast = row.play && reactionCast(input.play, row.play, input.revisions.build);
  const sheetUse = { entityId: actor.templateId, use: { name: label, spell, costs }, pools,
    ...(monk && { monk }), ...(cast && { cast }) };
  authority.stageCommand(member, before, row, { kind: "reaction", reaction: sheetUse });
  return { record, heal, sheetUse };
}
