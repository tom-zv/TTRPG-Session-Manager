import type { PoolConnection } from "mysql2/promise";
import type { ActionProposal, ProposalCommand, ProposalList, ProposalReview } from "shared/DTO/actionProposals.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { isInPlay } from "shared/domain/encounters/dnd5e/view.js";
import { actionBoardFacts, type UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import { saveOf, spellDefinition } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { parseUseIntent } from "shared/domain/encounters/dnd5e/useAction/intent.js";
import { reviewUse } from "shared/domain/encounters/dnd5e/useAction/review.js";
import type { UseIntent } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { HttpError, ValidationError } from "src/api/HttpErrors.js";
import { lockCampaignMembership } from "src/api/campaigns/campaignModel.js";
import { readCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import { getCombatProfiles, type EntityCombatProfile } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import proposals, { type StoredProposal } from "src/api/encounters/history/proposalModel.js";
import { readScopedSheet } from "src/api/pcSheets/pcSheetService.js";
import type { PcSheetViewer } from "src/api/pcSheets/pcSheetAccess.js";
import type { SqlExecutor } from "src/db.js";
import type { ActionRun } from "./history/actionRecord.js";
import { evidenceFor } from "./prepareActionUse.js";

const changed = () => new HttpError(409, "This request changed. Check Pending.");
const unavailable = () => new HttpError(409, "Review the character and its current sheet.");

export async function listProposals(db: SqlExecutor, run: ActionRun, viewer: PcSheetViewer): Promise<ProposalList> {
  const rows = await proposals.open(db, run, viewer.isGm ? undefined : viewer.userId);
  const result: ActionProposal[] = [];
  for (const { useId, revision, status, controllerRevision, intent, dc, castLevel, note, review } of rows) {
    if (status === "pending" || status === "returned") {
      result.push({ useId, revision, status, controllerRevision, intent, dc, castLevel,
        ...(note && { note }), ...(viewer.isGm && review && { review }) });
    }
  }
  return { proposals: result };
}

function sameSource(a: UseIntent, b: UseIntent) {
  return sameJson(a.actor, b.actor) && sameJson(a.source, b.source) &&
    sameJson(a.definition, b.definition) && a.fingerprint === b.fingerprint;
}

function canPropose(state: DnD5eEncounterState, intent: UseIntent, profile: EntityCombatProfile | undefined,
  userId: number, revision: number) {
  const member = state.entityStates.find(row => row.instanceId === intent.actor.instanceId && row.templateId === intent.actor.templateId);
  if (member && isInPlay(member) && profile?.role === "pc" && profile.controllerRevision === revision &&
      profile.controllerUserIds.includes(userId)) return member;
  throw unavailable();
}

/** A corrected attack replaces only its own row. Keep the GM's private assignments and
 * answers on unchanged rows even when a higher slot adds another attack. */
function carryAttacks(previous: UseIntent, review: ProposalReview, intent: UseIntent): ProposalReview {
  const before = previous.rolls;
  const kept = review.rolls;
  const { targets, rolls } = intent;
  if (before.kind !== "attacks" || kept.kind !== "attacks" || rolls.kind !== "attacks") return { targets, rolls };
  const attacks = rolls.attacks.map((row, index) => {
    const target = targets.find(target => target.instanceId === row.instanceId);
    return kept.attacks[index] && sameJson(before.attacks[index], row) &&
      previous.targets.some(old => sameJson(old, target)) ? kept.attacks[index] : row;
  });
  const ids = new Set(attacks.map(row => row.instanceId));
  return {
    targets: [...review.targets, ...targets].filter(target => ids.delete(target.instanceId)),
    rolls: { kind: "attacks", attacks },
  };
}

/** One strike for each target belongs to its creature, wherever it stands in the list. A target only the GM added or
 * removed stays so while the player leaves it alone. */
function carryStrikes(previous: UseIntent, review: ProposalReview, intent: UseIntent): ProposalReview {
  const before = previous.rolls, kept = review.rolls, sent = intent.rolls;
  if (before.kind !== "attacks" || kept.kind !== "attacks" || sent.kind !== "attacks") return { targets: intent.targets, rolls: sent };
  const has = (rows: ProposalReview["targets"], target: ProposalReview["targets"][number]) => rows.some(row => sameJson(row, target));
  const strikeOf = ({ attacks }: typeof sent, id: number) => attacks.find(row => row.instanceId === id);
  const unchanged = (target: ProposalReview["targets"][number]) => has(previous.targets, target) &&
    sameJson(strikeOf(before, target.instanceId), strikeOf(sent, target.instanceId));
  const merged = [
    ...review.targets.filter(target => has(intent.targets, target) ? has(previous.targets, target) : !has(previous.targets, target)),
    ...intent.targets.filter(target => !has(previous.targets, target) || !has(review.targets, target) && !unchanged(target)),
  ];
  // Taking off everyone but a target the GM had removed leaves the player's own choice.
  const targets = merged.length ? merged : intent.targets;
  return { targets, rolls: { kind: "attacks", attacks: targets.map(target => {
    const own = strikeOf(sent, target.instanceId);
    return (!own || unchanged(target) ? strikeOf(kept, target.instanceId) : own) ?? own ?? { instanceId: target.instanceId };
  }) } };
}

/** The attack stays with the creature it names. The GM's own answers and targets stand wherever the player left theirs alone. */
function carryAttackSave(previous: StoredProposal, review: ProposalReview, intent: UseIntent, castLevel?: number, dc?: number): ProposalReview {
  const before = previous.intent, kept = review.rolls, sent = intent.rolls;
  if (before.rolls.kind !== "attackSave" || kept.kind !== "attackSave" || sent.kind !== "attackSave") return { targets: intent.targets, rolls: sent };
  const has = (rows: ProposalReview["targets"], target: ProposalReview["targets"][number]) => rows.some(row => sameJson(row, target));
  const targets = [
    ...review.targets.filter(target => has(intent.targets, target) || !has(before.targets, target)),
    ...intent.targets.filter(target => !has(before.targets, target) && !has(review.targets, target)),
  ];
  const listed = (id?: number) => targets.some(target => target.instanceId === id);
  let strike = sent.strike;
  if (sameJson(before.rolls.strike, sent.strike)) {
    // Taking the attacked creature off leaves the attack open until somebody names another one.
    strike = [kept.strike, sent.strike].find(row => listed(row.instanceId)) ?? {};
  } else {
    const own = intent.targets.find(target => target.instanceId === strike.instanceId);
    if (own && !listed(strike.instanceId)) targets.push(own);
  }
  // Nobody is left when the player takes off the only target the GM kept.
  if (!targets.length) return { targets: intent.targets, rolls: sent };
  // A Pact Magic slot can change level under the same pool ID, and its dice with it.
  const damage = before.rolls.damage === sent.damage && castLevel === previous.castLevel ? kept.damage : sent.damage;
  const marks = dc === previous.dc ? kept.marks.filter(({ instanceId }) =>
    review.targets.some(target => target.instanceId === instanceId && has(targets, target))) : [];
  return { targets, rolls: { kind: "attackSave", strike, ...(damage !== undefined && { damage }), marks } };
}

/** A divided heal keeps the GM's answer, even a cleared one, for each target whose own amount the player left as it was. */
function carryAmounts(previous: UseIntent, review: ProposalReview, intent: UseIntent, targets: ProposalReview["targets"]): ProposalReview {
  const amountsOf = (rolls: UseIntent["rolls"]) => new Map(rolls.kind === "heal" ? rolls.amounts?.map(row => [row.instanceId, row.amount]) : []);
  const before = amountsOf(previous.rolls), kept = amountsOf(review.rolls), sent = amountsOf(intent.rolls);
  const amounts = targets.flatMap(({ instanceId }) => {
    const unchanged = sent.get(instanceId) === before.get(instanceId) && review.targets.some(row => row.instanceId === instanceId);
    const amount = (unchanged ? kept : sent).get(instanceId);
    return amount === undefined ? [] : [{ instanceId, amount }];
  });
  return { targets, rolls: { kind: "heal", ...(amounts.length && { amounts }) } };
}

/** Preserve the GM's selection for a slot-only change. Shared totals come from the new submission. */
function carryReview(previous: StoredProposal, intent: UseIntent, castLevel?: number, dc?: number): ProposalReview | undefined {
  const old = previous.review;
  if (!old) return;
  if (intent.rolls.kind === "attacks") {
    const rule = spellDefinition(intent.definition.key)?.resolution;
    return (rule?.kind === "attacks" && rule.each ? carryStrikes : carryAttacks)(previous.intent, old, intent);
  }
  if (intent.rolls.kind === "attackSave") return carryAttackSave(previous, old, intent, castLevel, dc);
  const targets = sameJson(previous.intent.targets, intent.targets) ? old.targets : intent.targets;
  if (intent.rolls.kind === "restore" && !sameJson(targets, intent.targets)) {
    // A private replacement needs its own recipient ID. Never copy the player's cause onto it.
    const keep = old.rolls.kind === "restore" && old.rolls.cause?.condition === intent.rolls.cause?.condition;
    return { targets, rolls: keep ? old.rolls : { kind: "restore" } };
  }
  if (intent.rolls.kind === "heal" && intent.rolls.amounts) return carryAmounts(previous.intent, old, intent, targets);
  // The GM's answer is about the creature they answered for. Apply reads its HP again.
  if (intent.rolls.kind === "threshold") return { targets, rolls: sameJson(targets, old.targets) ? old.rolls : { kind: "threshold" } };
  if (intent.rolls.kind !== "save") return { targets, rolls: intent.rolls };
  // A target may choose to fail for one outcome and not for another, so a changed choice asks for the saves again.
  const sameSave = dc === previous.dc && previous.intent.impairment === intent.impairment && previous.intent.choice === intent.choice;
  const marks = sameSave && old.rolls.kind === "save" ? old.rolls.marks.filter(({ instanceId }) => targets.some(target =>
    target.instanceId === instanceId && old.targets.some(row => sameJson(row, target)))) : [];
  // The GM alone can enter the HP-dependent roll. Preserve it across a return
  // only for the same target and player's modifier choice. Apply rechecks HP.
  if (old.rolls.kind === "save" && old.rolls.wounded !== undefined && sameJson(targets, old.targets) &&
      previous.intent.rolls.kind === "save" && previous.intent.rolls.agonizing === intent.rolls.agonizing) {
    return { targets, rolls: { ...old.rolls, marks } };
  }
  return { targets, rolls: { ...intent.rolls, marks } };
}

async function submit(db: PoolConnection, run: ActionRun, state: DnD5eEncounterState, viewer: PcSheetViewer,
  command: Extract<ProposalCommand, { kind: "send" }>, previous: StoredProposal | null): Promise<StoredProposal> {
  const { useId, controllerRevision, intent } = command;
  if (viewer.isGm || (previous && (previous.status !== "returned" || previous.requesterId !== viewer.userId ||
      !sameSource(previous.intent, intent))) ||
      (!previous && await actionModel.findUse(run, useId, db))) throw changed();
  if (intent.source.kind !== "pcSpell" || intent.turn.runId !== run.runId ||
      ((intent.rolls.kind === "save" || intent.rolls.kind === "attackSave") && intent.rolls.marks.length)) {
    throw new ValidationError("Send the action without saving throw results. The GM records saves.");
  }
  const id = intent.actor.templateId;
  const ids = new Set([id, ...intent.targets.map(target => target.templateId)]);
  const { rolls } = intent;
  // Only the caster chooses whether to replace their own temporary HP.
  if (rolls.kind === "tempHp") throw new ValidationError("Apply this action directly.");
  const restoreTarget = rolls.kind === "restore" ? intent.targets[0]?.instanceId : undefined;
  if (rolls.kind === "restore") {
    const source = state.effects?.applications.find(app => app.id === rolls.cause?.applicationId)?.source;
    const caster = state.entityStates.find(row => row.instanceId === source);
    if (caster) ids.add(caster.templateId);
  }
  const profiles = new Map((await getCombatProfiles([...ids], db)).map(profile => [profile.id, profile]));
  const member = canPropose(state, intent, profiles.get(id), viewer.userId, controllerRevision);
  const sheet = await readScopedSheet(db, id, viewer);
  if (!sheet || sheet.context.authority.kind !== "live" || sheet.context.authority.encounterId !== state.id) throw unavailable();
  const evidence = await evidenceFor(db, viewer, sheet, intent.source);
  const board = actionBoardFacts(rosterState(state), run.runId, false, member, state.entityStates, id => profiles.get(id), restoreTarget);
  const result = reviewUse(intent, { kind: "pc", sheet, evidence }, board);
  if (!result.ok) throw new HttpError(409, result.refusal.message);
  const { use, issues } = result.preview;
  const problem = issues.find(issue => issue.code !== "unanswered" || issue.instanceId === undefined);
  if (problem) throw new HttpError(409, problem.message);
  if (!use.applies || use.castLevel === undefined) throw unavailable();
  const dc = saveOf(use.resolution)?.dc;
  const review = previous && carryReview(previous, intent, use.castLevel, dc);
  return { useId, controllerRevision, intent, requesterId: viewer.userId, revision: command.revision + 1,
    status: "pending", dc, castLevel: use.castLevel, ...(review && { review }) };
}

// Partial GM answers only make sense against the stored proposal. Parse them after authorization.
export type IncomingProposal = Exclude<ProposalCommand, { kind: "return" }> |
  (Omit<Extract<ProposalCommand, { kind: "return" }>, "review"> & { review: Record<string, unknown> });

function returnReview(original: UseIntent, input: Record<string, unknown>): ProposalReview {
  const parsed = parseUseIntent({ ...original, targets: input.targets, rolls: input.rolls });
  if (!parsed.ok || parsed.value.rolls.kind !== original.rolls.kind) throw new ValidationError("Check the review.");
  const { targets, rolls } = parsed.value;
  const ids = new Set(targets.map(row => row.instanceId));
  if (ids.size !== targets.length || (rolls.kind === "attackSave" && rolls.strike.instanceId !== undefined && !ids.has(rolls.strike.instanceId)) ||
      ((rolls.kind === "save" || rolls.kind === "attackSave") && rolls.marks.some(row => !ids.delete(row.instanceId))) ||
      (rolls.kind === "heal" && rolls.amounts?.some(row => !ids.delete(row.instanceId))) ||
      (rolls.kind === "attacks" && rolls.attacks.some(row => row.instanceId !== undefined && !ids.has(row.instanceId)))) {
    throw new ValidationError("Check the review targets.");
  }
  return { targets, rolls };
}

/** The board queue and campaign lock cover these transitions and the GM's combat request alike. */
export async function changeProposal(db: PoolConnection, run: ActionRun, state: DnD5eEncounterState,
  viewer: PcSheetViewer, command: IncomingProposal): Promise<number> {
  const previous = await proposals.find(db, run, command.useId);
  if (command.revision !== (previous?.revision ?? 0)) {
    // An identical submission can be repeated after a lost HTTP reply, without reopening a closed ID.
    if (command.kind === "send" && previous?.status === "pending" && previous.requesterId === viewer.userId &&
        previous.revision === command.revision + 1 && previous.controllerRevision === command.controllerRevision &&
        sameJson(previous.intent, command.intent)) return viewer.userId;
    throw changed();
  }
  let next: StoredProposal;
  if (command.kind === "send") {
    next = await submit(db, run, state, viewer, command, previous);
  } else {
    if (!previous || (previous.status !== "pending" && previous.status !== "returned")) throw changed();
    const revision = previous.revision + 1;
    if (command.kind === "withdraw") {
      if (previous.requesterId !== viewer.userId) throw changed();
      next = { ...previous, revision, status: "withdrawn" };
    } else {
      if (!viewer.isGm || previous.status !== "pending") throw changed();
      next = { ...previous, revision, status: "returned", note: command.note, review: returnReview(previous.intent, command.review) };
    }
  }
  await proposals.save(db, run, next);
  return next.requesterId;
}

export type ApprovedProposal = Pick<StoredProposal, "requesterId" | "castLevel"> & { targets: number[] };

/** Called after the campaign and actor locks. Any later refusal rolls back this transition too. */
export async function approveProposal(db: PoolConnection, state: DnD5eEncounterState, profiles: ReadonlyMap<number, EntityCombatProfile>,
  campaignId: number, request: UseActionRequest): Promise<ApprovedProposal | undefined> {
  const { intent, proposalRevision, controllerRevision } = request;
  const run = { encounterId: state.id, runId: intent.turn.runId };
  const row = await proposals.find(db, run, request.useId);
  if (!row && proposalRevision === undefined) return;
  if (!row || row.status !== "pending" || row.revision !== proposalRevision || row.controllerRevision !== controllerRevision ||
      !sameSource(row.intent, intent) || row.intent.impairment !== intent.impairment || row.intent.choice !== intent.choice ||
      row.intent.damageType !== intent.damageType || !sameJson(row.intent.payment, intent.payment) ||
      !sameJson(row.intent.replaces, intent.replaces) || row.dc !== request.saveDc) throw changed();
  if (row.intent.rolls.kind === "restore") {
    // The GM can move the cure, but only the player can replace their chosen cause on the same target.
    if (intent.rolls.kind !== "restore" || row.intent.rolls.cause?.condition !== intent.rolls.cause?.condition ||
        (sameJson(row.intent.targets, intent.targets) && !sameJson(row.intent.rolls, intent.rolls))) throw changed();
  }
  const { requesterId } = row;
  const { selected } = await readCampaignAndCurrentEncounter(db, campaignId);
  if (selected !== state.id || !await lockCampaignMembership(db, campaignId, requesterId)) throw unavailable();
  canPropose(state, intent, profiles.get(intent.actor.templateId), requesterId, controllerRevision);
  await proposals.save(db, run, { ...row, revision: row.revision + 1, status: "applied" });
  return { requesterId, castLevel: row.castLevel, targets: row.intent.targets.map(target => target.instanceId) };
}
