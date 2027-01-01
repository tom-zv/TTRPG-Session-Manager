import type { PoolConnection } from "mysql2/promise";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { momentName } from "shared/domain/dnd5e/useRulesText.js";
import { activeConditions, heldConcentration, recipientEffect, sameConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectApplication, EffectRecipient } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { ownerBehind } from "shared/domain/encounters/dnd5e/combat/followUps.js";
import { normalizeEffects, ownConditions } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { playerIdentities } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { usesDeathSaves } from "shared/domain/encounters/dnd5e/settings.js";
import { bindCreatureUse, bindLaterStep, bindUse, effectOf, unpricedIssue, type Binding, type BoundUse, type UseRecords } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { ungivenIssue } from "shared/domain/encounters/dnd5e/useAction/creatureSpells.js";
import { reachesNow } from "shared/domain/encounters/dnd5e/useAction/later.js";
import { appliesDirectly, isFriend, playerMaySend, resolveUse, type OpenAnswer, type ResolvedStep } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { UseActionRequest, UseIntent, UseMember } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { ConflictError } from "src/api/HttpErrors.js";
import { dnd5eEntityDbToDomain, dnd5eEntityWithUses } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { readEntity, type EntityCombatProfile } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { fetchListOptionIds, fetchSpellById } from "src/api/compendium/spells/spellModel.js";
import { spellDbToDomain } from "src/api/compendium/spells/spellTransformer.js";
import { itemPayment } from "src/api/pcSheets/itemPayments.js";
import { huntersMarks } from "src/api/pcSheets/pcRangerMarkModel.js";
import { publicRecall, reactionCast } from "src/api/pcSheets/pcReactionCast.js";
import { reactionPayment } from "src/api/pcSheets/pcReactionUse.js";
import type { PcSheetViewer } from "src/api/pcSheets/pcSheetAccess.js";
import { readPcCatalogLinks } from "src/api/pcSheets/pcSheetModel.js";
import { readCastCatalog, commandOnLockedSheet } from "src/api/pcSheets/pcSheetService.js";
import type { UsePlan } from "./applyActionUse.js";
import type { ApprovedProposal } from "./actionProposals.js";
import { loadDamageDefenses, readConditionImmunities } from "./damageDefenses.js";
import type { SheetUse } from "./history/actionRecord.js";
import { useObservations } from "./history/useObservations.js";
import type { PcEncounterAuthority } from "./pcEncounterAuthority.js";

const refuse = (message: string) => new ConflictError(message);

async function readSpell(db: PoolConnection, id: number, viewer: PcSheetViewer) {
  const row = await fetchSpellById(db, id, viewer);
  return row && spellDbToDomain(row.spell, row.tags, viewer);
}

/** The Compendium spell or options a source names, as this viewer may read it. */
export async function readUseRecords(db: PoolConnection, viewer: PcSheetViewer, { source }: UseIntent): Promise<UseRecords> {
  if (source.kind === "feature") {
    const { rows } = await readPcCatalogLinks(db, [...new Set([source, ...source.with ?? []].map(({ option }) => option.id))], viewer);
    const options = rows.map(({ id, revision, uses }) => ({ id, revision, uses: uses ?? undefined }));
    return source.spell ? { options, spell: await readSpell(db, source.spell.id, viewer), lists: await fetchListOptionIds(db, viewer, { spellId: source.spell.id }) } : { options };
  }
  const named = (source.kind === "spell" || source.kind === "creatureSpell" || source.kind === "itemSpell") && source.spell;
  return { spell: named ? await readSpell(db, named.id, viewer) : null };
}

/** What on this board keeps the use whose later step an intent takes. */
export const activeEffect = (state: DnD5eEncounterState, { source }: UseIntent) => source.kind === "laterStep"
  ? ownerBehind(normalizeEffects(rosterState(state)), source) : undefined;

const OPEN: Record<OpenAnswer["kind"], string> = {
  outcome: "Say how each target fared.", amount: "Enter every amount that applies.", damageType: "Choose the damage type.", variant: "Choose which form the effect takes.",
};

/** Bound, resolved and complete. The rest of the checks need the board. */
function resolve(binding: Binding, { intent, saveDc }: UseActionRequest) {
  if (!binding.ok) throw refuse(binding.message);
  const { use } = binding;
  const ungiven = ungivenIssue(use, intent);
  if (ungiven) throw refuse(ungiven);
  const result = resolveUse(use.rules, intent);
  if (!result.ok) throw refuse(result.message);
  if (result.open.length) throw refuse(OPEN[result.open[0].kind]);
  const unpriced = unpricedIssue(use, result.steps);
  if (unpriced) throw refuse(unpriced);
  if (result.steps.some(({ rows }) => rows.some(row => row.finalDamage !== undefined && !row.damage.length))) {
    throw refuse("A final damage needs a target that takes damage.");
  }
  // A creature's action has its own for each save, which the state of the row stands for.
  if (result.steps.some(({ test }) => test?.kind === "save") && saveDc !== use.dc) throw refuse(`The save DC is ${use.dc}. Check the saves against it.`);
  return { use, steps: result.steps };
}

/** Everyone a use names has to be here. Only the dead can be brought back from the grave. */
function checkBoard(state: DnD5eEncounterState, profiles: ReadonlyMap<number, EntityCombatProfile>, request: UseActionRequest) {
  const { actor, rows, added } = request.intent;
  const find = ({ instanceId, templateId }: UseMember) => state.entityStates.find(row => row.instanceId === instanceId && row.templateId === templateId);
  const member = find(actor);
  const profile = profiles.get(actor.templateId);
  if (!member || !profile || member.inReserve || member.inGrave || profile.controllerRevision !== request.controllerRevision ||
      [...rows, ...added].some(({ target }) => !find(target) || find(target)!.inReserve || !profiles.has(target.templateId))) {
    throw refuse("Review the actor and the targets on the current board.");
  }
  return { member, profile };
}

/** Whether an effect imposes these conditions there itself, now. One that only comes with another cannot end alone. */
function endable(app: EffectApplication, recipient: EffectRecipient, conditions: readonly string[]) {
  const active: ReadonlySet<string> = activeConditions(recipientEffect(app, recipient), false);
  return conditions.every(name => active.has(name));
}

function checkSteps(state: DnD5eEncounterState, steps: readonly ResolvedStep[], use: BoundUse, { actor, replaces, source }: UseIntent) {
  const effects = normalizeEffects(rosterState(state));
  const part = (applicationId: number, recipientId: number) => effects.applications.find(app => app.id === applicationId &&
    app.recipients.some(row => row.id === recipientId));
  const behind = source.kind === "laterStep" ? ownerBehind(effects, source) : undefined;
  if (behind && steps.some(({ step, rows }) => use.rules.steps[step] && rows.some(({ target }) => !reachesNow(behind, use.rules.steps[step], target.instanceId)))) {
    throw refuse("instanceIds" in behind ? "Not every target is on this notice, or that was settled already. Review the targets."
      : "Not every target is under this effect now. Review the targets.");
  }
  for (const { target, life, ends } of steps.flatMap(step => step.rows)) {
    const { inGrave } = state.entityStates.find(row => row.instanceId === target.instanceId)!;
    if (inGrave && life !== "alive") throw refuse("A target is in the grave. Review the targets.");
    const own = ownConditions(effects, target.instanceId);
    for (const { applicationId, recipientId, revision, conditions = [] } of ends) {
      if (own.some(({ pick, condition }) => pick.applicationId === applicationId && pick.recipientId === recipientId && sameJson(conditions, [condition]))) continue;
      const app = part(applicationId, recipientId);
      const recipient = app?.recipients.find(row => row.id === recipientId && row.instanceId === target.instanceId);
      if (!app || app.revision !== revision || !recipient || !endable(app, recipient, conditions)) {
        throw refuse("The effect to end has changed. Choose it again.");
      }
    }
  }
  // Its user agreed to end one particular concentration, so it is named exactly.
  const held = heldConcentration(effects, actor.instanceId);
  const ends = (use.concentration || use.endsConcentration) && (held.manual || held.applications.length > 0);
  if (ends ? !replaces || !sameConcentration(held, replaces) : replaces) throw refuse("Concentration changed. Confirm what this ends.");
}

async function readImmunities(db: PoolConnection, state: DnD5eEncounterState, viewer: PcSheetViewer, use: BoundUse, steps: readonly ResolvedStep[]) {
  const ids = new Set(steps.flatMap(step => step.rows).filter(row => row.effects.some(effect =>
    effect.kind === "conditions" || effectOf(use, effect.variant, effect.extra)?.conditions?.length)).map(row => row.target.instanceId));
  const recipients = state.entityStates.filter(row => ids.has(row.instanceId));
  const templates = new Map<number, DnD5eEntityDetails>();
  for (const id of new Set(recipients.map(row => row.templateId))) {
    const row = await readEntity(db, id);
    if (!row) throw refuse("A target's stat block is no longer available.");
    templates.set(id, dnd5eEntityDbToDomain(row));
  }
  return recipients.length ? readConditionImmunities(db, state, viewer.campaignId, recipients, templates) : new Map<number, never>();
}

/** Whom a request names. */
const namedTargets = ({ rows, added }: UseIntent) => [...new Set([...rows, ...added].map(row => row.target.instanceId))];

const differs = (before?: number | "full", after?: number | "full") => before !== undefined && after !== undefined && before !== after;

type Typed = { damageType?: string | null; amount: number | "full" };

/** Whether one of these was changed. They have no place of their own, so the amounts that stayed are set aside first: neither leaving out another nor a new damage type is a change to one. */
function typedOver(sent: readonly Typed[], applied: readonly Typed[]) {
  const now = [...applied];
  const without = (rows: readonly Typed[], same: (row: Typed, other: Typed) => boolean) => rows.filter(row => {
    const index = now.findIndex(other => same(row, other));
    if (index >= 0) now.splice(index, 1);
    return index < 0;
  });
  const exact = without(sent, (row, other) => row.damageType === other.damageType && row.amount === other.amount);
  return without(exact, (row, other) => row.amount === other.amount).length > 0 && now.length > 0;
}

/**
 * Whether the GM changed an amount that the player supplied. One that is no longer asked for, after a save, a miss or another
 * target, is not a change: to say so would tell the player how everybody fared.
 */
export function amountsChanged(sent: UseIntent, applied: UseIntent) {
  if (sent.totals.some(total => differs(total.amount, applied.totals.find(t => t.step === total.step && t.result === total.result)?.amount))) return true;
  if (Object.entries(sent.typed ?? {}).some(([ask, amount]) => differs(amount, applied.typed?.[ask]))) return true;
  const rows = [...applied.rows];
  for (const row of sent.rows) {
    const index = rows.findIndex(r => r.step === row.step && r.target.instanceId === row.target.instanceId);
    const next = index < 0 ? undefined : rows.splice(index, 1)[0];
    if (row.results?.some(r => differs(r.amount, next?.results?.find(n => n.result === r.result)?.amount)) || typedOver(row.extra ?? [], next?.extra ?? [])) return true;
  }
  const addedLike = ({ added }: UseIntent, { kind, target }: UseIntent["added"][number]) =>
    added.filter(row => "amount" in row).filter(row => row.kind === kind && row.target.instanceId === target.instanceId);
  return sent.added.some(row => typedOver(addedLike(sent, row), addedLike(applied, row)));
}

function labelOf({ name, owner, options, rules, castLevel: effective, paidLevel: castLevel = effective, level }: BoundUse, { effect, payment, source }: UseIntent) {
  const variant = effect?.kind === "own" ? rules.effect?.variants?.find(row => row.key === effect.variant)?.name : undefined;
  const later = source.kind === "laterStep" && momentName(source.moment, owner?.kind);
  const slot = castLevel > 0 && (castLevel > level || later || (payment.kind === "cast" && payment.casting.kind === "slot"));
  return [name, variant, ...options?.map(choice => choice.name) ?? [], ...(rules.extras ?? []).map(part => part.name), slot && `level ${castLevel}`, later].filter(Boolean).join(" · ");
}

/**
 * Checks a use against the locked board and sheet, and takes its cost. `viewer` judges the targets and the route. For a
 * player's approved request the sheet and its spell are read as that player.
 */
export async function prepareActionUse(
  db: PoolConnection, state: DnD5eEncounterState, profiles: ReadonlyMap<number, EntityCombatProfile>,
  authority: PcEncounterAuthority, viewer: PcSheetViewer, request: UseActionRequest, approval?: ApprovedProposal,
): Promise<{ plan: UsePlan; sheetUse?: SheetUse }> {
  const { intent } = request;
  const { member, profile } = checkBoard(state, profiles, request);
  const check = (binding: Binding) => {
    const resolved = resolve(binding, request);
    checkSteps(state, resolved.steps, resolved.use, intent);
    const friend = ({ instanceId, templateId }: UseMember) => isFriend(state.entityStates.find(row => row.instanceId === instanceId)!, profiles.get(templateId));
    const own = ({ templateId }: UseMember) => !!profiles.get(templateId)?.controllerUserIds.includes(viewer.userId);
    if (!viewer.isGm && (!playerMaySend(resolved.use.rules, intent) || !appliesDirectly(resolved.use.rules, resolved.steps, intent.actor, friend, own))) throw refuse("The GM resolves this action.");
    // Pact slots can change level while keeping the same pool ID.
    if (approval && resolved.use.castLevel !== approval.castLevel) throw refuse("The chosen slot changed. Send it back for the player to choose again.");
    return resolved;
  };
  const names = playerIdentities(state, profiles);
  const planOf = async ({ use, steps }: ReturnType<typeof resolve>): Promise<UsePlan> => {
    const hurt = steps.flatMap(step => step.rows).filter(row => row.damage.length).map(row => row.target);
    const defensesOf = await loadDamageDefenses(db, state, viewer, hurt.map(row => row.instanceId), authority);
    const targets = steps.flatMap(step => step.rows).map(row => row.target.instanceId);
    return {
      request, use, steps, defensesOf, immunities: await readImmunities(db, state, viewer, use, steps),
      makesDeathSaves: id => usesDeathSaves(profiles.get(id)!), nameOf: id => names.get(id)!.name,
      record: {
        request, label: labelOf(use, intent), steps: [], targets: [...new Set(targets)], ...useObservations(use, steps, intent, viewer.isGm),
        ...(approval && { approval: { requestedBy: approval.requesterId, targets: namedTargets(approval.submitted), label: labelOf(use, approval.submitted),
          ...(amountsChanged(approval.submitted, intent) && { amountsChanged: true as const }) } }),
      },
    };
  };

  if (intent.source.kind === "laterStep") {
    if (!viewer.isGm && profile.role !== "pc") throw refuse("The GM uses a creature's actions.");
    return { plan: await planOf(check(bindLaterStep(activeEffect(state, intent), intent))) };
  }

  if (profile.role !== "pc") {
    if (!viewer.isGm || (intent.source.kind === "creatureAction" && intent.payment.kind !== "none")) throw refuse("The GM uses a creature's actions.");
    const row = await readEntity(db, member.templateId);
    if (!row) throw refuse("This stat block is no longer available.");
    return { plan: await planOf(check(bindCreatureUse(dnd5eEntityWithUses(row), intent, await readUseRecords(db, viewer, intent)))) };
  }

  if (!authority.isBound(member.templateId, member.instanceId)) throw refuse("Use the character's active, bound copy.");
  const owner = approval ? { ...viewer, isGm: false, userId: approval.requesterId } : viewer;
  const before = authority.commandRow(member);
  let resolved: ReturnType<typeof resolve> | undefined;
  const result = await commandOnLockedSheet(db, owner, member.templateId, async (sheet: PcSheet) => {
    // Already-paid casts skip the sheet command and its quarry guard. Check their locked copy here.
    if (intent.source.kind === "spell" && intent.payment.kind === "cast" && intent.payment.marked) sheet.huntersMarks = await huntersMarks(db, sheet.build);
    if (intent.source.kind === "spell" && intent.source.with) sheet.featureCatalog = await readCastCatalog(db, owner, intent.source.with);
    resolved = check(bindUse(sheet, intent, await readUseRecords(db, owner, intent)));
    if (resolved.use.lent) sheet.lent = resolved.use.lent;
    return resolved.use.command;
  }, { row: before });
  if (!resolved) throw new Error("Missing action outcome.");
  const plan = await planOf(resolved);
  const { use, steps } = resolved;
  if (!use.command || !result.changed) return { plan };

  const { row, input, locked, inventory } = result;
  const { pools, costs } = reactionPayment(result);
  const charge = inventory && itemPayment(use.command, locked.inventory.items, inventory.items);
  // The name of the item is that of the use.
  if (charge) costs.push({ kind: "pool", label: "used" in charge ? "Item" : "Charge", amount: "used" in charge ? charge.used.quantity : (charge.before ?? { current: charge.after.max }).current - charge.after.current });
  const costly = intent.payment.kind === "pool" || (intent.payment.kind === "cast" && "poolId" in intent.payment.casting);
  const cast = row.play ? reactionCast(input.play, row.play, input.revisions.build) : undefined;
  const recall = cast?.recall?.after;
  // Spell Recall can give the slot straight back. Anything else that costs nothing is not understood here.
  if ((costly && !costs.length && !recall?.retained) || inventory && !charge || result.currentHp !== locked.currentHp) throw refuse("Mark this on the sheet first. Then choose that it is already marked.");
  const sheetUse: SheetUse = { entityId: member.templateId, instanceId: member.instanceId, pools,
    use: { name: plan.record.approval?.label ?? plan.record.label, spell: intent.source.kind === "spell" || intent.source.kind === "itemSpell" || intent.source.kind === "feature" && !!intent.source.spell, costs, ...publicRecall(cast) },
    ...(cast && { cast }), ...(charge && { artificer: { build: input.revisions.build, charge } }) };
  // What happens on the board can also end the caster's form, on the sheet this has just paid from.
  const boardConsequences = steps.length > 0 || !!intent.replaces;
  authority.stageCommand(member, before, row, { kind: "reaction", reaction: sheetUse }, { boardConsequences });
  return { plan, sheetUse };
}
