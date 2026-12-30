import type { DnD5eEntityDetails, DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { conditionLabel } from "shared/domain/dnd5e/effects/conditionRules.js";
import { prepareActionEffect, type ActionEffect } from "./actionEffects.js";
import type { ApprovedProposal } from "./actionProposals.js";
import type { PoolConnection } from "mysql2/promise";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { preventsZero, type DeathPrevention } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import { damageRulingChoices } from "shared/domain/encounters/dnd5e/combat/damageResolution.js";
import { usesDeathSaves } from "shared/domain/encounters/dnd5e/settings.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { pcIncapacitated } from "shared/domain/encounters/dnd5e/pcConditions.js";
import { deadForHealing, directBenefitTarget, actionBoardFacts, type UseActionRequest } from "shared/domain/encounters/dnd5e/useActionRequest.js";
import type { PcAbility, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { UseEvidence } from "shared/domain/encounters/dnd5e/useAction/source.js";
import { branchOf, choiceName, saveOf, spellDefinition, targetType, SPELL_DEFINITIONS, PARALYZING_TENTACLES } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { agonizingBlast, tomeGrant } from "shared/domain/encounters/dnd5e/useAction/invocations.js";
import { halfDamageTraits } from "shared/domain/encounters/dnd5e/useAction/modifiers.js";
import type { UseMember, UseOutcome, UsePreview, UseSource } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { drainedHealing, reviewUse, useCommitIssue, type UseSubject } from "shared/domain/encounters/dnd5e/useAction/review.js";
import { fetchSpellById } from "src/api/compendium/spells/spellModel.js";
import { spellDbToDomain } from "src/api/compendium/spells/spellTransformer.js";
import { readPcCatalogOption } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import { dnd5eEntityDbToDomain } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { readEntity, type EntityCombatProfile } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { readPcBuilds } from "src/api/pcSheets/pcSheetModel.js";
import { commandOnLockedSheet } from "src/api/pcSheets/pcSheetService.js";
import type { PcSheetViewer } from "src/api/pcSheets/pcSheetAccess.js";
import { reactionPayment } from "src/api/pcSheets/pcReactionUse.js";
import { reactionCast } from "src/api/pcSheets/pcReactionCast.js";
import { loadDamageDefenses, readConditionImmunities } from "./damageDefenses.js";
import { prepareDamageRequest, type PreparedDamage } from "./damageRequest.js";
import { readMasteries } from "./monkMastery.js";
import type { NewAction, SheetUse } from "./history/actionRecord.js";
import type { PcEncounterAuthority } from "./pcEncounterAuthority.js";

type Prepared = { record: NonNullable<NewAction["actionUse"]>; sheetUse?: SheetUse; lasting?: ActionEffect } & (
  | { benefits: Extract<DnD5eEncounterEvent, { type: "heal" | "setTempHp" }>[] }
  | { stabilize: Extract<DnD5eEncounterEvent, { type: "stabilize" }> }
  /** A death without damage. Only the locked review can say that the target dies of it. */
  | { fall: Extract<DnD5eEncounterEvent, { type: "setCurrentHp" }> }
  /** Temporary HP divided among others, which only the locked review can authorize. */
  | { grants: Extract<DnD5eEncounterEvent, { type: "setTempHp" }>[] }
  /** `drain`: what the caster regains from the hit, unless something keeps it from regaining HP by then. */
  | { hit?: DamageRequest; drain?: Extract<DnD5eEncounterEvent, { type: "heal" }> }
  /** `blast`: what the save after the attack deals, once the attack is settled. */
  | { strikes: PreparedStrike[]; blast?: PreparedBlast }
);

/** The sheet names the record. The submitter still needs access to that exact printing. */
export async function evidenceFor(db: PoolConnection, viewer: PcSheetViewer, sheet: PcSheet, source: UseSource): Promise<UseEvidence> {
  if (source.kind === "pcSpell") {
    const spell = sheet.calculated.spells.find(s => s.sourceId === source.sourceId && s.id === source.spellId);
    const row = spell?.spellId && await fetchSpellById(db, spell.spellId, viewer);
    const optionId = spell?.level === 0 ? sheet.build.features.find(agonizingBlast)?.source.catalogId : undefined;
    const option = (optionId: number) => readPcCatalogOption({ campaignId: viewer.campaignId, includeHidden: viewer.isGm, optionId }, db);
    if (spell && SPELL_DEFINITIONS.some(definition => definition.ordinaryClass && definition.name === spell.name)) {
      const grant = sheet.build.spellSources.find(entry => entry.id === spell.sourceId);
      const id = sheet.build.classes.find(entry => entry.id === grant?.classId)?.origin.catalogId;
      const slotClass = id && await option(id);
      return { from: "record", spell: row ? spellDbToDomain(row.spell, row.tags, viewer) : null, ...(slotClass && { slotClass }) };
    }
    const agonizing = optionId && await option(optionId);
    const tomeId = spell && agonizing && tomeGrant(sheet, spell)?.source.catalogId;
    const tome = tomeId && await option(tomeId);
    return { from: "record", spell: row ? spellDbToDomain(row.spell, row.tags, viewer) : null, ...(agonizing && { agonizing }), ...(tome && { tome }) };
  }
  if (source.kind !== "pcFeature") throw new Error("Choose an action on the sheet.");
  const optionId = sheet.build.features.find(entry => entry.id === source.featureId)?.source.catalogId;
  const option = optionId ? await readPcCatalogOption({ campaignId: viewer.campaignId, includeHidden: viewer.isGm, optionId }, db) : null;
  return { from: "record", option };
}

/** Evasion and similar exceptions apply to a save for half, never to a save for no damage. */
async function checkHalfDamage(db: PoolConnection, ability: PcAbility, outcomes: readonly UseOutcome[]) {
  const templates = [...new Set(outcomes.map(outcome => outcome.templateId))];
  const builds = await readPcBuilds(db, templates);
  for (const id of templates) {
    const row = await readEntity(db, id);
    if (!row) throw new Error("A target's stat block is no longer available.");
    const traits = halfDamageTraits(dnd5eEntityDbToDomain(row), ability, builds.get(id));
    if (traits.length) {
      throw new Error(`${row.name} has ${traits.join(", ")}, which changes the damage after a save. Cast from the sheet and use Damage.`);
    }
  }
}

/** A successful save for zero has no hit. Keep the original target index for every defense check. */
function saveRecipients(outcomes: readonly UseOutcome[], defenses: NonNullable<UseActionRequest["saveDefenses"]>) {
  return outcomes.flatMap(({ instanceId, templateId, effect }, index) => {
    if (effect.kind === "none") return [];
    const facts = defenses[index];
    if (effect.kind !== "damage" || facts?.targetId !== instanceId) throw new Error("Review the saves and target defenses.");
    const { portions, share } = effect;
    if (damageRulingChoices({ targetId: instanceId, mode: "rolled", portions, share, defenses: facts.defenses }).size) {
      throw new Error("A target's defense needs a ruling. Cast from the sheet and use Damage.");
    }
    return { recipient: { instanceId, templateId }, facts, share };
  });
}

/** Staying up at 0 HP is that player's choice, which this request cannot carry. */
export async function assertNoSurvivalChoice(db: PoolConnection, viewer: PcSheetViewer, { history, hits }: PreparedDamage) {
  const offers = await readMasteries(db, viewer, history.encounterId, history.recipients);
  for (const hit of hits) checkSurvival(offers.get(hit.targetId)?.offer, hit.amount);
}

function checkSurvival(offer: DeathPrevention | undefined, amount: number, target?: DnD5eEntityState) {
  if (!offer) return;
  // The locked offer names the opening vitals. A prior attack may have spent some of them.
  const current = target ? { ...offer, threshold: target.currentHp + target.tempHp } : offer;
  if (preventsZero(current, amount)) throw new Error("A target can choose to stay above 0 HP. Cast from the sheet and use Damage.");
}

/** One printed weapon or spell attack. The rider on a hit is independent of the HP change. A miss can still deal a share. */
function attackOutcome(state: DnD5eEncounterState, request: UseActionRequest, outcome: UseOutcome, defenses = request.defenses) {
  const { actor, turn: { runId } } = request.intent;
  const { instanceId, templateId, result: attack, effect } = outcome;
  const target = { instanceId, templateId };
  if (attack === "miss" && effect.kind === "none" && !defenses) return { attack, hit: undefined } as const;
  if ((attack !== "critical" && attack !== "hit" && attack !== "miss") || !defenses || effect.kind !== "damage" ||
    (attack === "critical" && defenses.criticalProtection)) throw new Error("Review the hit and target defenses.");
  const { portions, share } = effect;
  if (damageRulingChoices({ targetId: target.instanceId, mode: "rolled", portions, share, defenses: defenses.defenses }).size) {
    throw new Error("A target's defense needs a ruling. Use Damage.");
  }
  const hit: DamageRequest = {
    encounterId: state.id, runId, source: actor, actionSource: { kind: "combatant", instanceId: actor.instanceId }, mode: "rolled",
    expression: String(portions.reduce((sum, part) => sum + part.amount, 0)), portions,
    recipients: [{ recipient: target, facts: defenses, share }],
  };
  return { attack, hit } as const;
}

export type PreparedStrike = { targetId: number } & (
  | { attack: "miss" }
  | { attack: "hit" | "critical"; resolve: (target: DnD5eEntityState) => PreparedDamage }
);

/** The GM and the locked sheet have already established the run, source and distinct recipients.
 * Keep misses in order too. Only hits consume defenses, and each hit is reviewed on its own. */
async function prepareStrikes(
  db: PoolConnection, state: DnD5eEncounterState, authority: PcEncounterAuthority, viewer: PcSheetViewer,
  request: UseActionRequest, outcomes: UseOutcome[],
): Promise<PreparedStrike[]> {
  const { attackDefenses, intent: { actor, turn: { runId } } } = request;
  if (!viewer.isGm || request.intent.source.kind !== "pcSpell" || !attackDefenses) throw new Error("The GM resolves these attacks.");
  const facts = await loadDamageDefenses(db, state, viewer, attackDefenses.map(row => row.targetId), authority);
  let index = 0;
  const attacks = outcomes.map((outcome, strike) => {
    if (outcome.strike !== strike) throw new Error("Review the attack order.");
    const defense = outcome.result === "miss" ? undefined : attackDefenses[index++];
    return { targetId: outcome.instanceId, ...attackOutcome(state, request, outcome, defense) };
  });
  const offers = await readMasteries(db, viewer, state.id, attacks.flatMap(({ hit }) => hit?.recipients ?? []));
  return attacks.map(({ targetId, attack, hit }) => {
    if (!hit || attack === "miss") return { targetId, attack: "miss" };
    return { targetId, attack, resolve(target) {
      const recipient = hit.recipients[0].recipient;
      const damage = prepareDamageRequest(hit, {
        encounterId: state.id, runId, source: actor, recipients: [{ recipient, facts: facts(targetId) }],
      });
      if (!damage) throw new Error("Defenses changed. Review the attacks or use Damage for hits that change defenses mid-cast.");
      if (damage.hits.length) checkSurvival(offers.get(targetId)?.offer, damage.hits[0].amount, target);
      return damage;
    } };
  });
}

/** Settles the damage of a save that follows an attack. It throws when the board no longer fits what the GM reviewed. */
export type PreparedBlast = (current: (instanceId: number) => DnD5eEntityState) => PreparedDamage | null;

/**
 * The whole area at once, on the board the attack left: one roll, and each recipient's own defenses read before anyone takes
 * any of it. A creature the attack dropped takes no more. One that makes death saves would, which is for the table.
 */
async function prepareBlast(
  db: PoolConnection, state: DnD5eEncounterState, profiles: ReadonlyMap<number, EntityCombatProfile>, authority: PcEncounterAuthority,
  viewer: PcSheetViewer, request: UseActionRequest, outcomes: UseOutcome[], attackedId: number,
): Promise<PreparedBlast> {
  const { saveDefenses, intent: { actor, targets, turn: { runId } } } = request;
  if (!viewer.isGm || !saveDefenses || outcomes.length !== targets.length) throw new Error("The GM resolves this action.");
  const facts = await loadDamageDefenses(db, state, viewer, saveDefenses.map(row => row.targetId), authority);
  const offers = await readMasteries(db, viewer, state.id, targets.map((recipient, index) => ({ recipient, facts: saveDefenses[index] })));
  return current => {
    const attacked = current(attackedId);
    const fell = attacked.currentHp <= 0 || attacked.inGrave;
    if (fell && usesDeathSaves(profiles.get(attacked.templateId)!)) {
      throw new Error("The attack drops a creature that makes death saves, before its save. Cast from the sheet and use Damage.");
    }
    const reached = outcomes.map(outcome => fell && outcome.instanceId === attackedId ? { ...outcome, effect: { kind: "none" } as const } : outcome);
    const damage = reached.find(row => row.effect.kind === "damage")?.effect;
    if (damage?.kind !== "damage") return null;
    const recipients = saveRecipients(reached, saveDefenses);
    const prepared = prepareDamageRequest({
      encounterId: state.id, runId, source: actor, actionSource: { kind: "combatant", instanceId: actor.instanceId }, mode: "rolled",
      expression: String(damage.portions.reduce((sum, part) => sum + part.amount, 0)), portions: damage.portions, recipients,
    }, { encounterId: state.id, runId, source: actor, recipients: recipients.map(({ recipient }) => ({ recipient, facts: facts(recipient.instanceId) })) });
    if (!prepared) throw new Error("Defenses changed. Review the saves or use Damage for an attack that changes them.");
    for (const { targetId, amount } of prepared.hits) checkSurvival(offers.get(targetId)?.offer, amount, current(targetId));
    return prepared;
  };
}

/**
 * Only the locked copy and exact grant decide what to mark. Never accept a client HP or sheet command.
 * `viewer` judges the targets and the route. For an approved submission the sheet and its records are
 * read as the player who sent it, `requestedBy`.
 */
export async function prepareActionUse(
  db: PoolConnection, state: DnD5eEncounterState, profiles: ReadonlyMap<number, EntityCombatProfile>,
  authority: PcEncounterAuthority, viewer: PcSheetViewer, request: UseActionRequest, approval?: ApprovedProposal,
): Promise<Prepared> {
  const requestedBy = approval?.requesterId;
  const { intent, saveDefenses, saveDc } = request;
  const { actor, targets, turn: { runId } } = intent;
  const find = ({ instanceId, templateId }: UseMember) =>
    state.entityStates.find(row => row.instanceId === instanceId && row.templateId === templateId);
  const member = find(actor);
  const profile = profiles.get(actor.templateId);
  const recipients = targets.flatMap(target => find(target) ?? []);
  if (!member || !profile || profile.controllerRevision !== request.controllerRevision || member.inReserve || member.inGrave ||
      !recipients.length || recipients.length !== targets.length ||
      recipients.some(row => row.inReserve || row.inGrave || !profiles.has(row.templateId) ||
        (!viewer.isGm && !directBenefitTarget(row, profiles.get(row.templateId))))) {
    throw new Error("Review the actor and target on the current board.");
  }
  const roster = rosterState(state);
  const board = actionBoardFacts(roster, runId, viewer.isGm, member, recipients, id => profiles.get(id),
    intent.rolls.kind === "restore" ? targets[0].instanceId : undefined);
  const templates = new Map<number, DnD5eEntityDetails>();
  const definition = spellDefinition(intent.definition.key);
  const rule = definition?.resolution;
  const branch = branchOf(intent.definition.key, intent.rolls);
  const checksConditions = !!intent.impairment || branch?.does === "lasting" && branch.lasting.conditions.length > 0 || intent.definition.key === PARALYZING_TENTACLES.key || (rule && rule.kind !== "heal" && rule.lasting?.conditions.length);
  const checksType = !!(definition && targetType(definition.targeting.who)) || definition?.key === "xphb/blight";
  // A player may apply a condition buff to their own side. The immunities stay on the server.
  const buffsCondition = rule?.kind === "buff" && rule.lasting.conditions.length > 0;
  if (viewer.isGm && (checksConditions || checksType) || buffsCondition) {
    for (const participant of board.participants) {
      const id = participant.templateId;
      if (!templates.has(id)) {
        const row = await readEntity(db, id);
        if (!row) throw new Error("A target's stat block is no longer available.");
        templates.set(id, dnd5eEntityDbToDomain(row));
      }
      if (viewer.isGm) participant.creatureType = templates.get(id)?.creatureType;
    }
  }
  const immunities = templates.size && checksConditions
    ? await readConditionImmunities(db, state, viewer.campaignId, recipients, templates) : undefined;
  const resolve = (subject: UseSubject) => {
    const result = reviewUse(intent, subject, board);
    if (!result.ok) throw new Error(result.refusal.message);
    const problem = useCommitIssue(result.preview);
    if (problem) throw new Error(result.preview.issues[0]?.message ?? problem.message);
    if (result.preview.route !== "direct") throw new Error("The GM resolves this action.");
    const save = saveOf(result.preview.use.resolution);
    if (save && saveDc !== save.dc) throw new Error(`The save DC is ${save.dc}. Check the saves against it.`);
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
    const preview = resolve({ kind: "creature", creature: dnd5eEntityDbToDomain(row) });
    const record = { request, label: preview.use.name };
    if (preview.use.resolution.kind === "save") {
      return { record, lasting: await prepareActionEffect(db, viewer, preview, immunities) };
    }
    const { attack, hit } = attackOutcome(state, request, preview.outcomes[0]);
    return { record: { ...record, attack }, hit };
  }

  if (!authority.isBound(actor.templateId, actor.instanceId)) throw new Error("Use the character's active, bound copy.");
  if (intent.rolls.kind === "heal" && recipients.some(row => deadForHealing(roster, row))) throw new Error("Review the target before healing.");
  const before = authority.commandRow(member);
  let resolved: UsePreview | undefined;
  const owner = requestedBy === undefined ? viewer : { ...viewer, isGm: false, userId: requestedBy };
  const result = await commandOnLockedSheet(db, owner, actor.templateId, async sheet => {
    const evidence = await evidenceFor(db, owner, sheet, intent.source);
    resolved = resolve({ kind: "pc", sheet, evidence });
    // Pact slots can change level while keeping the same pool ID.
    if (approval && resolved.use.castLevel !== approval.castLevel) {
      throw new Error("The chosen slot changed. Send it back for the player to choose again.");
    }
    const change = resolved.use.sheet;
    return change.kind === "command" ? change.command : null;
  }, { row: before });
  if (!resolved) throw new Error("Missing action outcome.");
  const { outcomes, use: { name: label, sheet, castLevel, resolution } } = resolved;
  const cure = outcomes[0]?.effect;
  const ended = cure?.kind === "restore" ? ` · End ${conditionLabel(cure.cause.condition)}` : "";
  const action = intent.choice ? `${label} · ${choiceName(intent.definition.key, intent.choice)}`
    : intent.damageType ? `${label} · ${intent.damageType === "radiant" ? "Radiant" : "Necrotic"}`
    : intent.impairment ? `${label} · ${intent.impairment === "blinded" ? "Blinded" : "Deafened"}` : label;
  const record: NonNullable<NewAction["actionUse"]> = {
    request, label: castLevel ? `${action}${ended} · level ${castLevel} slot` : action, ...(requestedBy !== undefined && { requestedBy }),
    ...(approval && resolution.kind === "attackSave" && { requestedTargets: approval.targets }),
  };
  const lasting = await prepareActionEffect(db, owner, resolved, immunities);
  let prepared: Prepared = { record, lasting };
  if (resolution.kind === "save" && resolution.damage) {
    if (!viewer.isGm || !saveDefenses) throw new Error("The GM resolves this action.");
    if (resolution.damage.onPass === "half") await checkHalfDamage(db, resolution.ability, outcomes);
    const hits = saveRecipients(outcomes, saveDefenses);
    const damage = outcomes.find(row => row.effect.kind === "damage")?.effect;
    // The first target might have saved. All actual hits use the same total.
    if (damage?.kind === "damage") {
      prepared.hit = {
        encounterId: state.id, runId, source: actor, actionSource: source, mode: "rolled",
        expression: String(damage.portions.reduce((sum, part) => sum + part.amount, 0)), portions: damage.portions, recipients: hits,
      };
    }
  } else if (resolution.kind === "attacks") {
    prepared = { record, strikes: await prepareStrikes(db, state, authority, viewer, request, outcomes) };
  } else if (resolution.kind === "attackSave" && intent.rolls.kind === "attackSave") {
    const [strikes, saves] = [outcomes.filter(row => row.strike !== undefined), outcomes.filter(row => row.strike === undefined)];
    if (strikes.length !== 1) throw new Error("Missing attack outcome.");
    prepared = { record, strikes: await prepareStrikes(db, state, authority, viewer, request, strikes),
      blast: await prepareBlast(db, state, profiles, authority, viewer, request, saves, strikes[0].instanceId) };
  } else if (resolution.kind === "attack") {
    const { attack, hit } = attackOutcome(state, request, outcomes[0]);
    record.attack = attack;
    prepared.hit = hit;
    // The hit is refused unless these defenses still hold, so its healing rests on the same ones.
    const amount = request.defenses ? drainedHealing(outcomes[0], request.defenses.defenses) : 0;
    if (amount) prepared.drain = { type: "heal", values: { source, amount, targetId: actor.instanceId } };
  } else if (resolution.kind === "threshold") {
    const [outcome] = outcomes;
    if (!viewer.isGm || outcomes.length !== 1) throw new Error("The GM resolves this action.");
    if (outcome.effect.kind === "dies") {
      prepared = { record, fall: { type: "setCurrentHp", values: { source, targetId: outcome.instanceId, hp: 0 } } };
    } else if (outcome.effect.kind === "damage") {
      if (!request.defenses) throw new Error("Review the target's defenses.");
      const { portions } = outcome.effect;
      prepared.hit = { encounterId: state.id, runId, source: actor, actionSource: source, mode: "rolled",
        expression: String(portions.reduce((sum, part) => sum + part.amount, 0)), portions, recipients: saveRecipients(outcomes, [request.defenses]) };
    }
  } else if (resolution.kind === "stabilize") {
    const [outcome] = outcomes;
    if (outcomes.length !== 1 || outcome.effect.kind !== "stabilize") throw new Error("Missing stabilization outcome.");
    prepared = { record, stabilize: { type: "stabilize", values: { targetId: outcome.instanceId } } };
  } else if (resolution.kind === "tempHp") {
    const [outcome] = outcomes;
    if (outcomes.length !== 1 || outcome.effect.kind !== "tempHp") throw new Error("Missing temporary HP outcome.");
    // A new grant can end the old source even on a tie. Keeping it only pays for the cast.
    prepared = { record, benefits: outcome.effect.choice === "keep" ? [] : [
      { type: "setTempHp", values: { source, targetId: outcome.instanceId, tempHp: outcome.effect.amount } },
    ] };
    if (lasting) prepared.lasting = lasting;
  } else if (resolution.kind === "heal" && resolution.by === "pool" && resolution.temporary) {
    if (outcomes.length !== targets.length) throw new Error("Missing temporary HP outcome.");
    // A target with as many or more keeps its own, so no event ends what gave them. The row is locked.
    const grants = outcomes.flatMap(({ instanceId, effect }) => {
      if (effect.kind !== "grant") throw new Error("Missing temporary HP outcome.");
      const { tempHp } = recipients.find(target => target.instanceId === instanceId)!;
      return tempHp >= effect.amount ? [] : [{ type: "setTempHp", values: { source, targetId: instanceId, tempHp: effect.amount } } as const];
    });
    prepared = { record, grants };
  } else if (resolution.kind === "heal") {
    if (outcomes.length !== targets.length) throw new Error("Missing healing outcome.");
    const heals = outcomes.map(({ instanceId, effect }) => {
      if (effect.kind !== "heal") throw new Error("Missing healing outcome.");
      // The request never says how much "all" is. The locked row does.
      const row = recipients.find(target => target.instanceId === instanceId)!;
      const amount = effect.amount === "full" ? Math.max(0, row.maxHp - row.currentHp) : effect.amount;
      return { type: "heal", values: { source, amount, targetId: instanceId } } as const;
    });
    prepared = { record, benefits: heals };
  }
  if (sheet.kind === "alreadyMarked") {
    record.alreadyMarked = true;
    return prepared;
  }

  const spell = intent.source.kind === "pcSpell";
  const { row, input } = result;
  const { pools, costs, monk } = reactionPayment(result);
  // A cantrip can still change the caster's turn or class state. Keep such a change in the same Undo.
  const cantrip = spell && castLevel === 0;
  if ((cantrip ? pools.length > 0 : !costs.length) || result.inventory) throw new Error("Use the manual tools for this sheet change.");
  if (cantrip && !result.changed) return prepared;
  const cast = row.play && reactionCast(input.play, row.play, input.revisions.build);
  const sheetUse = { entityId: actor.templateId, use: { name: label, spell, costs }, pools,
    ...(monk && { monk }), ...(cast && { cast }) };
  const hits = "strikes" in prepared ? prepared.strikes.some(strike => strike.attack !== "miss") || !!prepared.blast && outcomes.some(row => row.effect.kind === "damage") : "hit" in prepared && !!prepared.hit;
  const grant = "benefits" in prepared && prepared.benefits.some(event => event.type === "setTempHp") ||
    "grants" in prepared && prepared.grants.length > 0;
  // Stunning or killing can also end what the caster's class keeps up, on the sheet this cast has just paid from.
  const word = resolution.kind === "threshold";
  authority.stageCommand(member, before, row, { kind: "reaction", reaction: sheetUse }, { boardConsequences: hits || grant || word });
  return { ...prepared, sheetUse };
}
