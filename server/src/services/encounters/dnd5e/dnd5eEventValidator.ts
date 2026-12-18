import { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { validateEncounterSettingsPatch } from "shared/domain/encounters/dnd5e/settings.js";

import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { validPcConditions } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const nonNegative = (value: unknown): value is number => finite(value) && value >= 0;
const id = (value: unknown): value is number => nonNegative(value) && Number.isInteger(value);
// HP amounts are stored as signed INTs in the combat log and character templates.
const hpAmount = (value: unknown): value is number => id(value) && value <= 2_147_483_647;
const counter = (value: unknown): value is number => id(value) && value <= 3;

function validSource({ source }: Record<string, unknown>): boolean {
  if (source === undefined) return true;
  if (!source || typeof source !== "object" || Array.isArray(source) || !Object.hasOwn(source, "kind")) return false;
  const { kind, instanceId } = source as Record<string, unknown>;
  const fieldCount = Object.keys(source).length;
  if (kind === "combatant") return fieldCount === 2 && Object.hasOwn(source, "instanceId") && id(instanceId);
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
  const { encounterId, runId, version, kind, anchorOperationId, targets } = values;
  if (Object.keys(values).length !== 6 || !id(encounterId) || !historyId(runId) || !id(version) ||
      !historyId(anchorOperationId) || (kind !== "undo" && kind !== "redo" && kind !== "rewind") ||
      !Array.isArray(targets) || !targets.length || targets.length > version) return false;
  for (const target of targets as unknown[]) {
    if (!target || typeof target !== "object" || Object.keys(target).length !== 2) return false;
    const { operationId, expectedLastReversalId } = target as Record<string, unknown>;
    if (!historyId(operationId) || !(expectedLastReversalId === null || historyId(expectedLastReversalId))) return false;
  }
  return true;
}

const rosterId = (value: unknown) => id(value) && Number.isSafeInteger(value);
const rosterLabel = (value: unknown) => typeof value === "string" && !!value.trim() && value.length <= PC_LIMITS.label;
const rosterIds = (value: unknown) => Array.isArray(value) && value.length > 0 && value.length <= PC_LIMITS.entries &&
  value.every(rosterId) && new Set(value).size === value.length;

function validRosterCommand(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const command = value as Record<string, unknown>;
  const { templateId, instanceId, hidden, inReserve, initiative, displayName, affiliation, privateLabel,
    memberIds, groupId, name, rollerId, timing } = command;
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
    case "initiative":
      return only("instanceId", "initiative") && rosterId(instanceId) && (initiative === null || finite(initiative));
    case "group":
      return only("memberIds", "name", "rollerId") && rosterIds(memberIds) && rosterLabel(name) && rosterId(rollerId);
    case "join":
      return only("memberIds", "groupId") && rosterIds(memberIds) && rosterId(groupId);
    case "editGroup":
      return only("groupId", "name", "rollerId", "memberIds") && rosterId(groupId) &&
        (name !== undefined || rollerId !== undefined || memberIds !== undefined) &&
        (name === undefined || rosterLabel(name)) && (rollerId === undefined || rosterId(rollerId)) &&
        (memberIds === undefined || rosterIds(memberIds));
    case "split": case "park":
      return only("memberIds") && rosterIds(memberIds);
    case "deploy":
      return only("memberIds", "hidden", "timing") && rosterIds(memberIds) && typeof hidden === "boolean" &&
        (timing === "normal" || timing === "actNext");
    case "order":
      return only("initiativeOrder") && rosterIds(command.initiativeOrder);
    default: return false;
  }
}

function isDnD5eEvent(event: unknown): event is DnD5eEncounterEvent {
  if (!event || typeof event !== "object") return false;
  const e = event as Record<string, unknown>;
  if (!e.values || typeof e.values !== "object" || Array.isArray(e.values)) return false;
  const values = e.values as Record<string, unknown>;
  switch (e.type) {
    case "roster": return Object.keys(e).length === 2 && Object.keys(values).length === 2 &&
      rosterId(values.expectedVersion) && validRosterCommand(values.command);
    case "advanceTurn": {
      const { token, controllers, pendingIds, defer } = values;
      if (!token || typeof token !== "object" || Array.isArray(token)) return false;
      const { runId, turnGeneration, slotId } = token as Record<string, unknown>;
      return Object.keys(e).length === 2 && Object.keys(values).length === 4 && Object.keys(token).length === 3 &&
        typeof runId === "string" && (historyId(runId) || /^legacy:\d+$/.test(runId)) &&
        rosterId(turnGeneration) && typeof slotId === "string" && /^(actor|group):\d+$/.test(slotId) &&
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
    case "history": return Object.keys(e).length === 2 && validPreview(values);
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
    case "startCombat":
    case "endCombat":
    case "resetEncounter": return true;
    case "moveToGrave": return id(values.targetId);
    case "restoreFromGrave": return id(values.targetId) && hpAmount(values.hp);
    case "setDeathSaves": return id(values.targetId) && counter(values.successes) && counter(values.failures);
    case "updateEncounterSettings":
      try { validateEncounterSettingsPatch(values.patch); return true; }
      catch { return false; }
    case "damage":
    case "heal": return id(values.targetId) && validSource(values) && hpAmount(values.amount);
    case "setHp":
    case "setCurrentHp": return id(values.targetId) && hpAmount(values.hp);
    case "setTempHp": return id(values.targetId) && validSource(values) && hpAmount(values.tempHp);
    case "setInitiative": return id(values.targetId) && finite(values.initiative);
    default: return false;
  }
}

export function validateDnD5eEvent(event: DnD5eEncounterEvent): DnD5eEncounterEvent {
  if (!isDnD5eEvent(event)) throw new Error("Invalid DnD5e event: unsupported fields or values");
  return event;
}
