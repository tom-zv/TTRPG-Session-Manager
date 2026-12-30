import { beastBoardAction } from "shared/domain/encounters/dnd5e/pcBeastTurn.js";
import type { EffectRules } from "shared/DTO/effects/types.js";
import { isCompendiumId } from "shared/domain/compendiumScope.js";
import { isStandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import { resolveEffectSnapshot, validateEffectPreset } from "shared/domain/dnd5e/effects/spec.js";
import { artificerBoardAction } from "shared/domain/encounters/dnd5e/artificer/board.js";
import { branchOf, damagesOnMiss, spellDefinition } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { parseUseIntent } from "shared/domain/encounters/dnd5e/useAction/intent.js";
import { isDamageRequest, knownDefenseFacts } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { SCHEDULE_LIMITS } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { validateEncounterSettingsPatch } from "shared/domain/encounters/dnd5e/settings.js";

import { ABILITY_KEYS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { wizardBoardCommand } from "shared/domain/encounters/dnd5e/pcWizard/live.js";
import { validatePcSheetCommand, validPcConditions, validReactionUse } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { isPublicIconKey } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { isPrepCommand } from "./prepExpansion.js";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const nonNegative = (value: unknown): value is number => finite(value) && value >= 0;
const id = (value: unknown): value is number => nonNegative(value) && Number.isInteger(value);
// HP amounts are stored as signed INTs in the combat log and character templates.
const hpAmount = (value: unknown): value is number => id(value) && value <= 2_147_483_647;
const counter = (value: unknown): value is number => id(value) && value <= 3;

function validSource({ source }: Record<string, unknown>): boolean {
  if (source === undefined) return true;
  if (!source || typeof source !== "object" || Array.isArray(source) || !Object.hasOwn(source, "kind")) return false;
  const { kind, instanceId, groupId } = source as Record<string, unknown>;
  const fieldCount = Object.keys(source).length;
  if (kind === "combatant") return fieldCount === 2 && Object.hasOwn(source, "instanceId") && id(instanceId);
  if (kind === "group") return fieldCount === 2 && rosterId(groupId);
  return fieldCount === 1 && (kind === "environment" || kind === "unknown");
}

function validConditions(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > PC_LIMITS.entries) return false;
  const carry: unknown[] = [];
  for (const entry of value as unknown[]) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const condition = entry as Record<string, unknown>;
    const { name, duration, startedOnRound } = condition;
    if (typeof name !== "string" || !name.trim() || name.length > PC_LIMITS.label ||
        (duration !== null && (!hpAmount(duration) || duration < 1)) ||
        (startedOnRound !== null && !hpAmount(startedOnRound))) return false;
    if (condition.carry !== undefined) {
      if (duration !== null || !condition.carry || typeof condition.carry !== "object" ||
          (condition.carry as { name?: unknown }).name !== name) return false;
      carry.push(condition.carry);
    }
  }
  return validPcConditions(carry);
}

const historyId = (value: unknown) =>
  typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

function validPreview(values: Record<string, unknown>): boolean {
  const { encounterId, runId, version, kind, anchorOperationId, targets, kept } = values;
  if ("boardReview" in values && (typeof values.boardReview !== "string" || !/^[a-f0-9]{64}$/.test(values.boardReview))) return false;
  if (Object.keys(values).length !== 6 + Number("kept" in values) + Number("boardReview" in values)
      || !id(encounterId) || !historyId(runId) || !id(version) ||
      !historyId(anchorOperationId) || (kind !== "undo" && kind !== "redo" && kind !== "rewind") ||
      !Array.isArray(targets) || !targets.length || targets.length > version) return false;
  for (const target of targets as unknown[]) {
    if (!target || typeof target !== "object" || Object.keys(target).length !== 2) return false;
    const { operationId, expectedLastReversalId } = target as Record<string, unknown>;
    if (!historyId(operationId) || !(expectedLastReversalId === null || historyId(expectedLastReversalId))) return false;
  }
  if ("kept" in values) {
    if (kind === "undo" || !Array.isArray(kept) || !kept.length) return false;
    for (const pool of kept as unknown[]) {
      if (!pool || typeof pool !== "object" || Object.keys(pool).length !== 2) return false;
      const { entityId, poolId } = pool as Record<string, unknown>;
      if (!id(entityId) || typeof poolId !== "string" || !poolId) return false;
    }
  }
  return true;
}

const rosterId = (value: unknown) => id(value) && Number.isSafeInteger(value);
const rosterLabel = (value: unknown) => typeof value === "string" && !!value.trim() && value.length <= PC_LIMITS.label;
const rosterIds = (value: unknown) => Array.isArray(value) && value.length > 0 && value.length <= PC_LIMITS.entries &&
  value.every(rosterId) && new Set(value).size === value.length;

const SLOT_ID = /^(actor|extra|group):\d{1,15}$/;
/** Everyone's main turn and second one. */
const slotIds = (value: unknown) => Array.isArray(value) && value.length > 0 && value.length <= 2 * PC_LIMITS.entries &&
  value.every(id => typeof id === "string" && SLOT_ID.test(id)) && new Set(value).size === value.length;

export function isOrdinaryRosterCommand(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const command = value as Record<string, unknown>;
  const { templateId, instanceId, hidden, inReserve, initiative, displayName, affiliation, privateLabel,
    memberIds, groupId, name, rollerId, timing, credit, disguised, icon } = command;
  const keys = Object.keys(command);
  const only = (...allowed: string[]) => keys.every(key => key === "type" || allowed.includes(key));
  switch (command.type) {
    case "add":
      return only("templateId", "hidden", "inReserve") && rosterId(templateId) && templateId !== 0 &&
        (hidden === undefined || typeof hidden === "boolean") && (inReserve === undefined || typeof inReserve === "boolean");
    case "edit":
      return only("instanceId", "displayName", "privateLabel", "affiliation", "hidden") && rosterId(instanceId) &&
        [displayName, privateLabel, affiliation, hidden].some(field => field !== undefined) &&
        (displayName === undefined || rosterLabel(displayName)) &&
        (privateLabel == null || rosterLabel(privateLabel)) && (hidden === undefined || typeof hidden === "boolean") &&
        (affiliation === undefined || affiliation === "party" || affiliation === "ally" || affiliation === "neutral" || affiliation === "enemy");
    case "identity":
      return only("instanceId", "name", "disguised", "icon") && rosterId(instanceId) &&
        [name, disguised, icon].some(field => field !== undefined) &&
        (name == null || rosterLabel(name)) && (disguised === undefined || typeof disguised === "boolean") &&
        (icon == null || isPublicIconKey(icon));
    case "initiative":
      return only("instanceId", "initiative", "extra") && rosterId(instanceId) && (initiative === null || finite(initiative)) &&
        (command.extra === undefined || command.extra === true);
    case "addTurn":
      return only("instanceId", "initiative") && rosterId(instanceId) && (initiative === null || finite(initiative));
    case "removeTurn":
      return only("instanceId") && rosterId(instanceId);
    case "group":
      return only("memberIds", "name", "rollerId", "initiative") && rosterIds(memberIds) && rosterLabel(name) &&
        rosterId(rollerId) && (initiative === undefined || initiative === null || finite(initiative));
    case "join":
      return only("memberIds", "groupId", "initiative") && rosterIds(memberIds) && rosterId(groupId) &&
        (initiative === undefined || initiative === null || finite(initiative));
    case "editGroup":
      return only("groupId", "name", "rollerId", "memberIds", "credit") && rosterId(groupId) &&
        [name, rollerId, memberIds, credit].some(field => field !== undefined) &&
        (credit == null || credit === "pooled" || credit === "individual") &&
        (name === undefined || rosterLabel(name)) && (rollerId === undefined || rosterId(rollerId)) &&
        (memberIds === undefined || rosterIds(memberIds));
    case "split": case "park":
      return only("memberIds") && rosterIds(memberIds);
    case "deploy":
      return only("memberIds", "hidden", "timing", "initiative") && rosterIds(memberIds) && (hidden === undefined || typeof hidden === "boolean") &&
        (initiative === undefined || initiative === null || initiative === "roll" || finite(initiative)) && (timing === "normal" || timing === "actNext");
    case "order":
      return command.positions === undefined ? only("initiativeOrder") && rosterIds(command.initiativeOrder)
        : only("positions") && slotIds(command.positions);
    default: return false;
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const DUE_ID = /^\d{1,15}:\d{1,15}:\d{1,15}$/;

function validReminderAnswers(value: unknown) {
  return Array.isArray(value) && value.length <= 2 * SCHEDULE_LIMITS.reminders && value.every((item: unknown) =>
    record(item) && Object.keys(item).length === (item.done === undefined ? 3 : 4) && (item.done === undefined || item.done === true) &&
    rosterId(item.reminderId) && rosterId(item.round) && rosterId(item.revision));
}

export function isReminderPlan(value: unknown) {
  if (!record(value)) return false;
  const { text, round, repeat, count, side, link } = value;
  return Object.keys(value).length === (link === undefined ? 5 : 6) &&
    typeof text === "string" && !!text && text === text.trim() && text.length <= SCHEDULE_LIMITS.text &&
    id(round) && round >= 1 && round <= SCHEDULE_LIMITS.round && typeof repeat === "boolean" &&
    (count === null || (finite(count) && Math.abs(count) <= SCHEDULE_LIMITS.count)) && (side === "start" || side === "end") &&
    (link === undefined || (record(link) && Object.keys(link).length === 3 && rosterLabel(link.name) &&
      typeof link.entry === "string" && SLOT_ID.test(link.entry) && rosterIds(link.memberIds)));
}

function validSchedule(command: Record<string, unknown>) {
  const { type, id: reminder, revision, plan, dueId } = command;
  const fields = Object.keys(command).length;
  switch (type) {
    case "create": return fields === 3 && rosterId(reminder) && isReminderPlan(plan);
    case "edit": return fields === 4 && rosterId(reminder) && rosterId(revision) && isReminderPlan(plan);
    case "stop": return fields === 3 && rosterId(reminder) && rosterId(revision);
    case "done": return fields === 2 && typeof dueId === "string" && DUE_ID.test(dueId);
    default: return false;
  }
}

function validManualRules(rules: EffectRules) {
  return !rules.conditions?.some(condition => condition.name === "exhaustion") &&
    !rules.saves?.some(save => save.dc.kind !== "manual" && save.dc.kind !== "fixed");
}

/** The damage timing is the whole effect's, so no single recipient has its own. */
function validOverrides(value: unknown, fromPreset = false, whole = false) {
  if (value === undefined) return true;
  if (!record(value) || (!whole && "damageTiming" in value)) return false;
  // A suppression can refer to an inherited condition. Validate that link on the locked application.
  const { suppress, ...rules } = value;
  if (suppress !== undefined && (!Array.isArray(suppress) || !suppress.every(isStandardCondition))) return false;
  const result = resolveEffectSnapshot({ name: "Manual" }, { overrides: rules });
  return result.ok && (fromPreset ? !result.value.conditions.some(c => c.name === "exhaustion") : validManualRules(rules));
}

function validResolution(value: unknown, single = false) {
  if (!record(value) || Object.keys(value).length !== (single ? 4 : 3)) return false;
  const { pendingId, revision, outcome } = value;
  return rosterId(pendingId) && rosterId(revision) &&
    (outcome === "success" || outcome === "failure" || outcome === "dismiss" || outcome === "defer");
}

function validResolutions(value: unknown) {
  return Array.isArray(value) && value.length > 0 && value.length <= PC_LIMITS.entries &&
    value.every((item: unknown) => validResolution(item));
}

function validReplacement(command: Record<string, unknown>) {
  const { concentration, replaces } = command;
  if (replaces === undefined) return true;
  if (concentration !== "replace" || !record(replaces) || Object.keys(replaces).length !== 3) return false;
  const { source, manual, applications } = replaces;
  return (source === "manual" || source === "environment" || rosterId(source)) && typeof manual === "boolean" && Array.isArray(applications) && applications.length <= PC_LIMITS.entries &&
    applications.every((app: unknown) => record(app) && Object.keys(app).length === 2 && rosterId(app.id) &&
      Array.isArray(app.recipients) && app.recipients.length <= PC_LIMITS.entries && app.recipients.every(rosterId));
}

function validEffect(command: Record<string, unknown>) {
  const { applicationId, revision, recipientId, source, overrides, concentration, refresh, targets, preset } = command;
  const only = (...fields: string[]) => Object.keys(command).every(key => key === "type" || fields.includes(key));
  const application = rosterId(applicationId) && rosterId(revision);
  const validSource = source === "manual" || source === "environment" || rosterId(source);
  const fromPreset = command.type === "preset";
  if (!validOverrides(overrides, fromPreset, command.type !== "recipient") || (refresh !== undefined && typeof refresh !== "boolean") ||
      (concentration !== undefined && concentration !== "replace" && concentration !== "without" &&
        concentration !== "cancel")) return false;
  switch (command.type) {
    case "resolve":
      if (command.outcome === "override") {
        return only("pendingId", "revision", "outcome", "ability", "dc") && rosterId(command.pendingId) &&
          rosterId(revision) && ABILITY_KEYS.some(key => key === command.ability) &&
          (command.dc === null || rosterId(command.dc) && command.dc !== 0);
      }
      return only("resolutions") ? validResolutions(command.resolutions) : validResolution(command, true);
    case "preset":
    case "apply": {
      if (!validSource || !Array.isArray(targets) || !targets.length || targets.length > PC_LIMITS.entries ||
          !targets.every((target: unknown) => record(target) &&
            Object.keys(target).every(key => key === "instanceId" || key === "overrides") &&
            rosterId(target.instanceId) && validOverrides(target.overrides, fromPreset))) return false;
      if (fromPreset) {
        return only("source", "presetId", "revision", "variantKey", "targets", "overrides", "concentration", "replaces") &&
          validReplacement(command) && isCompendiumId(command.presetId) && rosterId(revision) && revision !== 0 &&
          (command.variantKey === undefined || typeof command.variantKey === "string" && !!command.variantKey.trim());
      }
      if (!only("source", "preset", "targets", "overrides", "concentration", "replaces") || !validReplacement(command) ||
          !record(preset) || "sources" in preset || "variants" in preset) return false;
      const result = validateEffectPreset(preset);
      return result.ok && validManualRules(result.value);
    }
    case "edit":
      return application && only("applicationId", "revision", "source", "overrides", "concentration", "replaces", "refresh") &&
        validReplacement(command) &&
        (source === undefined || validSource) && (source !== undefined || overrides !== undefined || refresh === true);
    case "recipient":
      return application && only("applicationId", "revision", "recipientId", "overrides", "refresh") &&
        rosterId(recipientId) && overrides !== undefined;
    case "suppress":
      return application && only("applicationId", "revision", "recipientId", "condition") &&
        rosterId(recipientId) && isStandardCondition(command.condition);
    case "remove":
      return application && only("applicationId", "revision", "recipientId") &&
        (recipientId === undefined || rosterId(recipientId));
    case "exhaustion":
      return only("instanceId", "level", "confirmed") && rosterId(command.instanceId) &&
        id(command.level) && command.level <= PC_LIMITS.exhaustion &&
        (command.confirmed === true || (command.confirmed === undefined && command.level < PC_LIMITS.exhaustion));
    case "noDamage": return only("dueId", "recipientIds") && rosterId(command.dueId) && rosterIds(command.recipientIds);
    case "stand": case "endConcentration": return only("instanceId") && rosterId(command.instanceId);
    case "removeLegacy": return only("id") && rosterId(command.id);
    default: return false;
  }
}

function validOpeningHp(value: unknown) {
  if (!record(value) || Object.keys(value).length !== (value.wholeParty === undefined ? 2 : 3) ||
      (value.wholeParty !== undefined && value.wholeParty !== true) || !rosterId(value.expectedVersion) ||
      !Array.isArray(value.choices) || !value.choices.length || value.choices.length > PC_LIMITS.entries) return false;
  const seen = new Set<unknown>();
  return value.choices.every((choice: unknown) => {
    if (!record(choice) || Object.keys(choice).length !== 3 || !record(choice.reviewed)) return false;
    const { instanceId, hp, reviewed } = choice;
    const { carryRevision, currentHp, maxHp, tempHp, source } = reviewed;
    if (!rosterId(instanceId) || seen.has(instanceId) || Object.keys(reviewed).length !== 5 || !rosterId(carryRevision) ||
        !nonNegative(currentHp) || !nonNegative(maxHp) || !nonNegative(tempHp) ||
        !(source === null || (record(source) && Object.keys(source).length === 2 &&
          rosterId(source.encounterId) && rosterId(source.instanceId)))) return false;
    seen.add(instanceId);
    return hp === "full" || hp === "keep" || (hpAmount(hp) && hp <= maxHp);
  });
}

function isDnD5eEvent(event: unknown): event is DnD5eEncounterEvent {
  if (!event || typeof event !== "object") return false;
  const e = event as Record<string, unknown>;
  if (!e.values || typeof e.values !== "object" || Array.isArray(e.values)) return false;
  const values = e.values as Record<string, unknown>;
  switch (e.type) {
    case "effect": return Object.keys(e).length === 2 && validEffect(values);
    case "roster": {
      const { command } = values;
      if (Object.keys(e).length !== 2 || Object.keys(values).length !== 2 || !rosterId(values.expectedVersion)) return false;
      if (record(command) && command.type === "applyComposition") {
        return Object.keys(command).length === 3 && isCompendiumId(command.id) &&
          rosterId(command.revision) && command.revision !== 0;
      }
      return isOrdinaryRosterCommand(command) || isPrepCommand(command);
    }
    case "advanceTurn": {
      const { token, controllers, pendingIds, defer } = values;
      if (!token || typeof token !== "object" || Array.isArray(token)) return false;
      const { runId, turnGeneration, slotId } = token as Record<string, unknown>;
      return Object.keys(e).length === 2 && Object.keys(values).length === 4 + Number(values.resolutions !== undefined) + Number(values.reminders !== undefined) &&
        (values.reminders === undefined || validReminderAnswers(values.reminders)) &&
        (values.resolutions === undefined || validResolutions(values.resolutions)) && Object.keys(token).length === 3 &&
        typeof runId === "string" && (historyId(runId) || /^legacy:\d+$/.test(runId)) &&
        rosterId(turnGeneration) && typeof slotId === "string" && /^(actor|extra|group):\d+$/.test(slotId) &&
        Array.isArray(controllers) && controllers.length > 0 &&
        controllers.every((entry: unknown) => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
          const { controllerUserIds, controllerRevision } = entry as Record<string, unknown>;
          return Object.keys(entry).length === 2 && rosterId(controllerRevision) &&
            Array.isArray(controllerUserIds) && controllerUserIds.every(rosterId);
        }) &&
        Array.isArray(pendingIds) && pendingIds.every((key: unknown) => typeof key === "string") &&
        typeof defer === "boolean";
    }
    case "schedule": return Object.keys(e).length === 2 && validSchedule(values);
    case "history": return Object.keys(e).length === 2 && validPreview(values);
    case "useAction": {
      const { useId, controllerRevision, intent, defenses, attackDefenses, saveDefenses, saveDc, proposalRevision } = values;
      const parsed = parseUseIntent(intent);
      const optional = [defenses, attackDefenses, saveDefenses, saveDc, proposalRevision].filter(field => field !== undefined).length;
      if (Object.keys(e).length !== 2 || Object.keys(values).length !== 3 + optional ||
        !historyId(useId) || !id(controllerRevision) || !parsed.ok || !historyId(parsed.value.turn.runId) ||
        (proposalRevision !== undefined && !id(proposalRevision))) return false;
      const { targets, rolls } = parsed.value;
      if (!targets.length || new Set(targets.map(target => target.instanceId)).size !== targets.length) return false;
      if (rolls.kind === "attacks") {
        const hits = rolls.attacks.filter(row => row.grade === "hit" || row.grade === "critical");
        return defenses === undefined && saveDefenses === undefined && saveDc === undefined &&
          Array.isArray(attackDefenses) && attackDefenses.length === hits.length &&
          hits.every(({ instanceId }, i) => instanceId !== undefined && knownDefenseFacts(attackDefenses[i], instanceId));
      }
      if (rolls.kind === "attackSave") {
        // The attack's defenses only for a hit, and everyone's for the save.
        const { instanceId, grade } = rolls.strike;
        const hits = grade === "miss" ? 0 : 1;
        return defenses === undefined && id(saveDc) && instanceId !== undefined && targets.some(target => target.instanceId === instanceId) &&
          Array.isArray(attackDefenses) && attackDefenses.length === hits && (!hits || knownDefenseFacts(attackDefenses[0], instanceId)) &&
          Array.isArray(saveDefenses) && saveDefenses.length === targets.length &&
          targets.every((target, index) => knownDefenseFacts(saveDefenses[index], target.instanceId));
      }
      if (attackDefenses !== undefined) return false;
      if (rolls.kind === "save") {
        if (defenses !== undefined || !id(saveDc)) return false;
        // Only a damaging save needs the reviewed defenses of every target.
        const resolution = spellDefinition(parsed.value.definition.key)?.resolution;
        if (resolution?.kind !== "save" || !resolution.damage) return saveDefenses === undefined;
        return Array.isArray(saveDefenses) && saveDefenses.length === targets.length &&
          targets.every(({ instanceId }, index) => knownDefenseFacts(saveDefenses[index], instanceId));
      }
      if (saveDefenses !== undefined) return false;
      if (rolls.kind === "threshold") {
        // Defenses only for a branch that deals damage. The DC also where the branch asks for no save, so it tells nothing.
        const { key } = parsed.value.definition;
        const resolution = spellDefinition(key)?.resolution;
        const branch = branchOf(key, rolls);
        return resolution?.kind === "threshold" && !!branch && targets.length === 1 &&
          (resolution.repeats ? id(saveDc) : saveDc === undefined) &&
          (branch.does === "damage" ? knownDefenseFacts(defenses, targets[0].instanceId) : defenses === undefined);
      }
      if (saveDc !== undefined) return false;
      if (rolls.kind !== "attack") return defenses === undefined;
      const hit = rolls.grade !== "miss" || damagesOnMiss(parsed.value.definition.key);
      return targets.length === 1 && (hit ? knownDefenseFacts(defenses, targets[0].instanceId) : defenses === undefined);
    }
    case "reviewDamage": return Object.keys(e).length === 2 && isDamageRequest(values);
    case "addEntity":
      return id(values.templateId) && typeof values.name === "string" && values.name.trim().length > 0 &&
        nonNegative(values.hp) && values.hp > 0 && (values.hidden === undefined || typeof values.hidden === "boolean") &&
        (values.currentHp === undefined || nonNegative(values.currentHp));
    case "setConditions":
      return id(values.targetId) && validConditions(values.conditions) &&
        (values.exhaustion === undefined || (id(values.exhaustion) && values.exhaustion <= PC_LIMITS.exhaustion));
    case "setHidden": return id(values.targetId) && typeof values.hidden === "boolean";
    case "removeEntity": return id(values.instanceId);
    case "addParty": return Object.keys(values).length === 0;
    // Anything besides the choices would otherwise start combat without them.
    case "startCombat":
      return Object.keys(e).length === 2 && (Object.keys(values).length === 0 ||
        (Object.keys(values).length === 1 && validOpeningHp(values.openingHp)));
    case "endCombat":
    case "resetEncounter": return Object.keys(e).length === 2 && (Object.keys(values).length === 0 ||
      (Object.keys(values).length === 1 && typeof values.review === "string" && /^[a-f0-9]{64}$/.test(values.review)));
    case "moveToGrave": return id(values.targetId) && values.shown === undefined && values.burial === undefined;
    // The server alone resolves the place it returns to.
    case "restoreFromGrave": return id(values.targetId) && hpAmount(values.hp) && values.positions === undefined &&
      (values.expectedVersion === undefined || id(values.expectedVersion));
    case "setDeathSaves": return id(values.targetId) && counter(values.successes) && counter(values.failures);
    case "setReactionUsed": return Object.keys(values).length === 2 && id(values.targetId) && typeof values.used === "boolean";
    case "useReaction": return validReactionUse(values);
    case "useWizard": {
      const checked = validatePcSheetCommand(values.command);
      return Object.keys(e).length === 2 && Object.keys(values).length === 2 && id(values.targetId) && checked.ok && wizardBoardCommand(checked.value);
    }
    case "useBeast": {
      const checked = validatePcSheetCommand(values.command);
      return Object.keys(e).length === 2 && Object.keys(values).length === 2 && rosterId(values.targetId)
        && checked.ok && checked.value.kind === "primalBeast" && beastBoardAction(checked.value.action);
    }
    case "useMark": {
      const checked = validatePcSheetCommand(values.command);
      const { quarryId, replaces } = values;
      const fields = ["targetId", "command", "quarryId", "replaces"];
      return Object.keys(e).length === 2 && Object.keys(values).every(key => fields.includes(key)) && rosterId(values.targetId)
        && checked.ok && checked.value.kind === "cast" && !checked.value.feyMinute
        && (quarryId === undefined ? replaces !== undefined || (!!checked.value.noQuarry && !!checked.value.winter) : rosterId(quarryId) && !checked.value.noQuarry)
        && validReplacement({ concentration: "replace", replaces });
    }
    case "moveMark":
      return Object.keys(e).length === 2 && Object.keys(values).length === 3 && rosterId(values.targetId) &&
        rosterId(values.applicationId) && rosterId(values.quarryId);
    case "useArtificer": {
      const checked = validatePcSheetCommand(values.command);
      return Object.keys(e).length === 2 && Object.keys(values).length === 2 && id(values.targetId)
        && checked.ok && checked.value.kind === "artificer" && artificerBoardAction(checked.value.action);
    }
    case "useDruid": {
      const checked = validatePcSheetCommand(values.command);
      return Object.keys(values).length === 2 && id(values.targetId) && checked.ok && checked.value.kind === "druid";
    }
    case "updateEncounterSettings":
      try { validateEncounterSettingsPatch(values.patch); return true; }
      catch { return false; }
    case "damage":
    case "heal": return id(values.targetId) && validSource(values) && hpAmount(values.amount) && values.correction === undefined
      && values.stayAtOne === undefined;
    case "setHp":
    // Only the server names whoever killed without damage.
    case "setCurrentHp": return id(values.targetId) && hpAmount(values.hp) && values.correction === undefined && values.source === undefined;
    case "setTempHp": return id(values.targetId) && validSource(values) && hpAmount(values.tempHp) &&
      (values.correction === undefined || values.correction === true);
    case "setInitiative": return id(values.targetId) && finite(values.initiative);
    default: return false;
  }
}

export function validateDnD5eEvent(event: DnD5eEncounterEvent): DnD5eEncounterEvent {
  if (!isDnD5eEvent(event)) throw new Error("Invalid DnD5e event: unsupported fields or values");
  return event;
}
