import type { PoolConnection } from "mysql2/promise";
import type { ProposalCommand, ProposalList } from "shared/DTO/actionProposals.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { bindLaterStep, bindUse, unpricedIssue, type Binding, type BoundUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { carryReview } from "shared/domain/encounters/dnd5e/useAction/carry.js";
import { playerMaySend, resolveUse } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { UseActionRequest, UseIntent } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { isInPlay } from "shared/domain/encounters/dnd5e/view.js";
import { sameJson } from "shared/domain/sameJson.js";
import { HttpError, ValidationError } from "src/api/HttpErrors.js";
import { lockCampaignMembership } from "src/api/campaigns/campaignModel.js";
import { readCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import { getCombatProfiles, type EntityCombatProfile } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import proposals, { type StoredProposal } from "src/api/encounters/history/proposalModel.js";
import type { PcSheetViewer } from "src/api/pcSheets/pcSheetAccess.js";
import { readScopedSheet } from "src/api/pcSheets/pcSheetService.js";
import type { SqlExecutor } from "src/db.js";
import type { ActionRun } from "./history/actionRecord.js";
import { readArmorClasses } from "./damageDefenses.js";
import { activeEffect, readUseRecords } from "./prepareActionUse.js";

const changed = () => new HttpError(409, "This request changed. Check Pending.");
const unavailable = () => new HttpError(409, "Review the character and its current sheet.");

export async function listProposals(db: SqlExecutor, run: ActionRun, viewer: PcSheetViewer): Promise<ProposalList> {
  const rows = await proposals.open(db, run, viewer.isGm ? undefined : viewer.userId);
  return { proposals: rows.flatMap(({ requesterId: _requester, review, seenAc, status, ...row }) => status === "pending" || status === "returned"
    ? [{ ...row, status, ...(viewer.isGm && { ...(review && { review }), ...(seenAc && { seenAc }) }) }] : []) };
}

/** Only the revision of the spell or option may have advanced since, as a use on an older one could never be applied, and the extras of a feature. */
const lineOf = ({ source }: UseIntent) => source.kind === "spell" ? { ...source, with: null, spell: source.spell?.id ?? null }
  : source.kind === "itemSpell" ? { ...source, spell: source.spell?.id ?? null, item: source.item.id }
  : source.kind === "feature" ? { ...source, option: source.option.id, with: null, spell: source.spell?.id ?? null } : source.kind === "item" ? { ...source, item: source.item?.id ?? null } : source;
const sameUse = (a: UseIntent, b: UseIntent) => sameJson(a.actor, b.actor) && sameJson(lineOf(a), lineOf(b));

function checkRequester(state: DnD5eEncounterState, { actor }: UseIntent, profile: EntityCombatProfile | undefined, userId: number, revision: number) {
  const member = state.entityStates.find(row => row.instanceId === actor.instanceId && row.templateId === actor.templateId);
  if (!member || !isInPlay(member) || profile?.role !== "pc" || profile.controllerRevision !== revision ||
      !profile.controllerUserIds.includes(userId)) throw unavailable();
}

/** The spell or feature as the requester's own live sheet has it, with the payment they chose. A later step is the active effect's. */
async function bindLive(db: PoolConnection, state: DnD5eEncounterState, viewer: PcSheetViewer, intent: UseIntent): Promise<BoundUse> {
  let binding: Binding;
  if (intent.source.kind === "laterStep") binding = bindLaterStep(activeEffect(state, intent), intent);
  else {
    const sheet = await readScopedSheet(db, intent.actor.templateId, viewer);
    if (!sheet || sheet.context.authority.kind !== "live" || sheet.context.authority.encounterId !== state.id) throw unavailable();
    binding = bindUse(sheet, intent, await readUseRecords(db, viewer, intent));
  }
  if (!binding.ok) throw new HttpError(409, binding.message);
  return binding.use;
}

function checkFit(use: BoundUse, intent: UseIntent) {
  const result = resolveUse(use.rules, intent);
  if (!result.ok) throw new HttpError(409, result.message);
  const unpriced = unpricedIssue(use, result.steps);
  if (unpriced) throw new HttpError(409, unpriced);
}

async function submit(db: PoolConnection, run: ActionRun, state: DnD5eEncounterState, viewer: PcSheetViewer,
  { useId, controllerRevision, intent, revision, turn }: Extract<ProposalCommand, { kind: "send" }>, previous: StoredProposal | null): Promise<StoredProposal> {
  if (viewer.isGm || (previous ? previous.status !== "returned" || previous.requesterId !== viewer.userId || !sameUse(previous.intent, intent)
    : await actionModel.findUse(run, useId, db))) throw changed();
  if (intent.runId !== run.runId) throw unavailable();
  const [profile] = await getCombatProfiles([intent.actor.templateId], db);
  checkRequester(state, intent, profile, viewer.userId, controllerRevision);
  if (intent.rows.some(({ mark, target }) => mark && !state.entityStates.some(member =>
    member.instanceId === target.instanceId && member.templateId === target.templateId && isInPlay(member)))) throw unavailable();
  const use = await bindLive(db, state, viewer, intent);
  checkFit(use, intent);
  if (!playerMaySend(use.rules, intent)) throw new ValidationError("Send the action without results of saves or HP. The GM records those.");
  const { name, rules, castLevel } = use;
  const dc = rules.steps.some(step => step.test?.kind === "save") ? use.dc : undefined;
  // Another level or revision makes the GM's answers about another cast.
  const review = previous?.review && sameJson(previous.intent.source, intent.source) && previous.castLevel === castLevel
    ? carryReview(previous.intent, previous.review, intent) : undefined;
  const aimed = intent.rows.filter(row => rules.steps[row.step].test?.kind === "attack").map(row => row.target.instanceId);
  const seenAc = aimed.length ? await readArmorClasses(db, state, viewer.campaignId, aimed) : undefined;
  return { useId, controllerRevision, intent, name, castLevel, requesterId: viewer.userId, revision: revision + 1, status: "pending",
    ...(turn && { turn: { ...turn, memberIds: state.entityStates.filter(row => row.lastStart === turn.id).map(row => row.instanceId) } }),
    ...(dc !== undefined && { dc }), ...(review && { review }), ...(seenAc && { seenAc }) };
}

/** The board queue and campaign lock cover these transitions and the GM's combat request alike. */
export async function changeProposal(db: PoolConnection, run: ActionRun, state: DnD5eEncounterState,
  viewer: PcSheetViewer, command: ProposalCommand): Promise<number> {
  const previous = await proposals.find(db, run, command.useId);
  if (command.revision !== (previous?.revision ?? 0)) {
    // An identical submission can be repeated after a lost HTTP reply, without reopening a closed ID.
    if (command.kind === "send" && previous?.status === "pending" && previous.requesterId === viewer.userId &&
        previous.revision === command.revision + 1 && previous.controllerRevision === command.controllerRevision &&
        sameJson(previous.intent, command.intent)) return viewer.userId;
    throw changed();
  }
  let next: StoredProposal;
  if (command.kind === "send") next = await submit(db, run, state, viewer, command, previous);
  else {
    if (!previous || (previous.status !== "pending" && previous.status !== "returned")) throw changed();
    const revision = previous.revision + 1;
    if (command.kind === "withdraw") {
      if (previous.requesterId !== viewer.userId) throw changed();
      next = { ...previous, revision, status: "withdrawn" };
    } else {
      if (!viewer.isGm || previous.status !== "pending") throw changed();
      next = { ...previous, revision, status: "returned", note: command.note, review: command.review };
    }
  }
  await proposals.save(db, run, next);
  return next.requesterId;
}

export type ApprovedProposal = Pick<StoredProposal, "requesterId" | "castLevel"> & { submitted: UseIntent };

/** Called after the campaign and actor locks. Any later refusal rolls back this transition too. */
export async function approveProposal(db: PoolConnection, state: DnD5eEncounterState, profiles: ReadonlyMap<number, EntityCombatProfile>,
  campaignId: number, { useId, intent, proposalRevision, controllerRevision }: UseActionRequest): Promise<ApprovedProposal | undefined> {
  const run = { encounterId: state.id, runId: intent.runId };
  const row = await proposals.find(db, run, useId);
  if (!row && proposalRevision === undefined) return;
  // The player chose the action, how to pay for it and what it ends. Everything else is the GM's to change.
  if (!row || row.status !== "pending" || row.revision !== proposalRevision || row.controllerRevision !== controllerRevision ||
      !sameJson(row.intent.actor, intent.actor) || !sameJson(row.intent.source, intent.source) || !sameJson(row.intent.payment, intent.payment) ||
      !sameJson(row.intent.replaces, intent.replaces)) throw changed();
  const { requesterId, castLevel } = row;
  const { selected } = await readCampaignAndCurrentEncounter(db, campaignId);
  if (selected !== state.id || !await lockCampaignMembership(db, campaignId, requesterId)) throw unavailable();
  checkRequester(state, intent, profiles.get(intent.actor.templateId), requesterId, controllerRevision);
  await proposals.save(db, run, { ...row, revision: row.revision + 1, status: "applied" });
  return { requesterId, castLevel, submitted: row.intent };
}
