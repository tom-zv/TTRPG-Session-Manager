import type { PoolConnection } from "mysql2/promise";
import type {
  CompositionDefinition, CompositionDuplicate, CompositionGroup, CompositionMember, EncounterComposition, EncounterNotes, StartingEffect,
} from "shared/DTO/encounterLibrary.js";
import type { EffectOverrides, EffectPreset } from "shared/DTO/effects/types.js";
import { isCompendiumId } from "shared/domain/compendiumScope.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { effectAnchors } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import type { SaveRosterSelection } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { ConflictError, HttpError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import { effectAccess } from "src/api/compendium/effects/effectAccess.js";
import { fetchEffects, hasCampaignAccess, lockEffect } from "src/api/compendium/effects/effectModel.js";
import { matches } from "src/api/compendium/effects/effectSuggestions.js";
import type { UserDB } from "src/api/users/types.js";
import { dnd5ePool, type SqlExecutor, withReadSnapshot, withTransaction } from "src/db.js";
import encounterRequestQueue from "src/services/encounters/encounterRequestQueue.js";
import { isPrepCommand } from "src/services/encounters/dnd5e/prepExpansion.js";
import { getSnapshot } from "../dnd5e/dnd5eEncounterSnapshotsModel.js";
import { getEncounterDetailsById } from "../encounterModel.js";
import actionModel from "../history/actionModel.js";
import * as model from "./libraryModel.js";

type User = Pick<UserDB, "id" | "is_gm">;
const missing = () => new NotFoundError("Composition not found.");
const invalid = () => new ValidationError("Invalid encounter composition.");
const label = (value: unknown): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= 128;

function fields(value: unknown, ...keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key));
}

function validEffect(value: unknown, members: Set<string>): value is StartingEffect {
  if (!fields(value, "type", "name", "presetId", "revision", "variantKey", "source", "targets", "overrides")) return false;
  const { type, name, presetId, revision, variantKey, source, targets } = value;
  if (type === "manual") {
    if (!label(name) || presetId !== undefined || revision !== undefined || variantKey !== undefined) return false;
  } else if (type !== "preset" || name !== undefined || !isCompendiumId(presetId) ||
    !Number.isSafeInteger(revision) || Number(revision) < 1 || (variantKey !== undefined && !label(variantKey))) return false;
  if (source !== "manual" && source !== "environment" &&
    !(fields(source, "key") && label(source.key) && members.has(source.key))) return false;
  const seen = new Set<string>();
  return Array.isArray(targets) && targets.length > 0 && targets.every(target => {
    if (!fields(target, "key", "overrides") || !label(target.key) || !members.has(target.key) || seen.has(target.key)) return false;
    seen.add(target.key);
    return true;
  });
}

function definition(input: unknown): CompositionDefinition {
  if (!fields(input, "kind", "name", "tags", "members", "groups", "effects")) throw invalid();
  const { kind, name, tags, members, groups = [], effects = [] } = input;
  if ((kind !== "squad" && kind !== "template") || !label(name) ||
    (tags !== undefined && !(Array.isArray(tags) && tags.every(label))) ||
    !Array.isArray(members) || !members.length || members.length > 100 || !Array.isArray(groups) || groups.length > members.length ||
    !Array.isArray(effects)) throw invalid();

  const keys = new Set<string>();
  const pcs = new Set<number>();
  const groupKeys = new Set<string>();
  for (const group of groups) {
    if (!fields(group, "key", "name", "rollerKey", "initiative") || !label(group.key) || groupKeys.has(group.key) ||
      !label(group.rollerKey) || typeof group.name !== "string" || !group.name.trim() || group.name.length > PC_LIMITS.label ||
      (group.initiative !== undefined && group.initiative !== "roll" && !Number.isFinite(group.initiative))) throw invalid();
    groupKeys.add(group.key);
  }
  for (const member of members) {
    if (!fields(member, "key", "templateName", "role", "groupKey", "templateId", "hidden", "inReserve",
      "displayName", "icon", "disguised", "privateLabel", "affiliation", "hp", "initiative")) throw invalid();
    const { key, templateName, role, groupKey, ...pick } = member;
    if (!label(key) || keys.has(key) || !label(templateName) || !isCompendiumId(pick.templateId) ||
      (role !== "pc" && role !== "npc" && role !== "creature") || !isPrepCommand({ type: "add", ...pick }) ||
      (groupKey !== undefined && (!label(groupKey) || !groupKeys.has(groupKey) || pick.initiative !== undefined))) throw invalid();
    if (role === "pc") {
      if (pcs.has(pick.templateId) || (pick.hp !== undefined && pick.hp !== "average") || pick.initiative === "roll") throw invalid();
      pcs.add(pick.templateId);
    }
    keys.add(key);
  }
  if (!effects.every(effect => validEffect(effect, keys))) throw invalid();
  // Rule overrides are checked against the authorized preset before persistence.
  const data = input as unknown as CompositionDefinition;
  for (const group of data.groups ?? []) {
    const copies = data.members.filter(member => member.groupKey === group.key);
    const roller = copies.find(member => member.key === group.rollerKey);
    if (!roller || (group.initiative === "roll" && roller.role === "pc") ||
      copies.some(copy => !!copy.inReserve !== !!roller.inReserve)) throw invalid();
  }
  return data;
}

function checkRules(effect: StartingEffect, preset: EffectPreset, concentrating: Set<string>) {
  const variantKey = effect.type === "preset" ? effect.variantKey : undefined;
  const hasSource = typeof effect.source === "object";
  function resolve(overrides?: EffectOverrides) {
    const result = resolveEffectSnapshot(preset, { variantKey, overrides });
    if (!result.ok || effectAnchors(result.value).length ||
      result.value.conditions.some(condition => condition.name === "exhaustion")) throw invalid();
    if (effect.type === "manual" && overrides?.saves?.some(save =>
      save.dc.kind !== "fixed" && save.dc.kind !== "manual")) throw invalid();
    const { duration } = result.value;
    if (!hasSource && duration.kind !== "manual" && duration.anchor === "source") throw invalid();
    return result.value;
  }

  // The shared clock is created even if every recipient replaces its own duration.
  const base = resolve(effect.overrides);
  let linked = false;
  for (const { overrides } of effect.targets) {
    if (overrides !== undefined && (!overrides || typeof overrides !== "object" || Array.isArray(overrides))) throw invalid();
    // Inherit suppression with the other rules. Explicit false and [] replace inherited values.
    const recipient = overrides === undefined ? base : resolve({ ...effect.overrides, ...overrides });
    if (!hasSource && (recipient.concentration || recipient.saves.some(save => save.anchor === "source"))) throw invalid();
    linked ||= recipient.concentration;
  }
  if (linked && typeof effect.source === "object") {
    if (concentrating.has(effect.source.key)) throw invalid();
    concentrating.add(effect.source.key);
  }
}

async function checkScope(db: PoolConnection, user: User, campaignId: number | null, lock: boolean) {
  if (!user.is_gm) throw new HttpError(403, "Only GMs can do this");
  if (campaignId !== null && !await hasCampaignAccess(db, effectAccess(user, campaignId), lock)) {
    throw new NotFoundError("Campaign not found");
  }
}

// Resolve against the definition's own scope, even on a campaign list that also
// includes global entries. A changed identity can be reviewed, a revoked one cannot.
async function dependencies(db: PoolConnection, user: User, campaignId: number | null,
  data: CompositionDefinition, lock: boolean, validate = false) {
  const ids = [...new Set(data.members.map(member => member.templateId))];
  const templates = await model.memberTemplates(db, campaignId, ids, lock);
  if (templates.size !== ids.length) return "missing";
  let changed = data.members.some(({ templateId, templateName, role }) => {
    const current = templates.get(templateId);
    return current?.templateName !== templateName || current.role !== role;
  });

  const viewer = effectAccess(user, campaignId);
  const effects = data.effects ?? [];
  const concentrating = new Set<string>();
  const presets = effects.filter(effect => effect.type === "preset");
  for (const id of [...new Set(presets.map(effect => effect.presetId))].sort((a, b) => a - b)) {
    if (lock) await lockEffect(db, id);
    const [row] = await fetchEffects(db, viewer, id);
    if (!row) return "missing";
    for (const source of row.preset.sources ?? []) {
      const bindings = row.metadata.sourceBindings?.filter(binding => matches(source, binding)) ?? [];
      if (bindings.length > 1 || !await viewer.canReadSource?.(db, viewer, source, bindings[0])) return "missing";
    }
    for (const effect of presets.filter(entry => entry.presetId === id)) {
      if (effect.revision !== row.revision) changed = true;
      else if (validate) checkRules(effect, row.preset, concentrating);
    }
  }
  if (validate) {
    for (const effect of effects) if (effect.type === "manual") checkRules(effect, { name: effect.name }, concentrating);
  }
  return changed ? "changed" : "current";
}

async function checked(db: PoolConnection, user: User, campaignId: number | null, input: unknown) {
  const data = definition(input);
  const status = await dependencies(db, user, campaignId, data, true, true);
  if (status === "missing") throw missing();
  if (status === "changed") throw new ConflictError("Review changed composition references.");
  return data;
}

function isConnection(db: SqlExecutor): db is PoolConnection {
  return "query" in db && "release" in db && "commit" in db;
}

/** Lock the library row first so the executor can include every reference in
 * its single ordered authority pass. Only resolve dependencies after that pass. */
export async function openComposition(db: SqlExecutor, user: User, encounterId: number, id: number, revision: number) {
  if (!isConnection(db)) throw missing();
  const encounter = await getEncounterDetailsById(encounterId, db);
  if (encounter?.system !== "dnd5e") throw missing();
  const campaignId = encounter.campaign_id;
  await checkScope(db, user, campaignId, true);
  const [row] = await model.compositions(db, campaignId, id, true);
  if (!row || row.revision !== revision) throw missing();
  const data = definition(row.definition);
  const ids = new Set(data.members.map(member => member.templateId));
  return {
    ids,
    async resolve() {
      // A live party add can use enrollment alone. A stored reference must
      // still be accessible as a template, in addition to its library scope.
      if (!await actionModel.canRestoreTemplates(campaignId, ids, db)) throw missing();
      await checked(db, user, row.campaign_id, data);
      if (row.campaign_id === null) await checked(db, user, campaignId, data);
      return data;
    },
  };
}

function read(user: User, campaignId: number | null, id?: number) {
  return withReadSnapshot(dnd5ePool, async db => {
    await checkScope(db, user, campaignId, false);
    const visible: EncounterComposition[] = [];
    for (const row of await model.compositions(db, campaignId, id)) {
      const status = await dependencies(db, user, row.campaign_id, row.definition, false);
      if (status !== "missing") visible.push({ ...row.definition, id: row.id, campaignId: row.campaign_id,
        revision: row.revision, changed: status === "changed" });
    }
    if (id !== undefined && !visible.length) throw missing();
    return visible;
  });
}

async function insert(db: PoolConnection, user: User, campaignId: number | null, input: unknown): Promise<EncounterComposition> {
  const data = await checked(db, user, campaignId, input);
  const id = await model.insertComposition(db, campaignId, data);
  return { ...data, id, campaignId, revision: 1, changed: false };
}

function validSelection(input: unknown): input is SaveRosterSelection["selection"] {
  if (!fields(input, "encounterId", "expectedVersion", "members", "includeInitiative")) return false;
  const { encounterId, expectedVersion, members, includeInitiative } = input;
  return isCompendiumId(encounterId) && Number.isSafeInteger(expectedVersion) && Number(expectedVersion) >= 0 &&
    (includeInitiative === undefined || typeof includeInitiative === "boolean") &&
    Array.isArray(members) && members.length > 0 && members.length <= 100 &&
    members.every(member => fields(member, "instanceId", "key") && label(member.key) &&
      Number.isSafeInteger(member.instanceId) && Number(member.instanceId) >= 0) &&
    new Set(members.map(member => member.instanceId)).size === members.length;
}

async function saveSelection(db: PoolConnection, user: User, campaignId: number | null,
  selection: SaveRosterSelection["selection"], options: Record<string, unknown>) {
  const { encounterId, expectedVersion, includeInitiative } = selection;
  const encounter = await getEncounterDetailsById(encounterId, db);
  if (encounter?.system !== "dnd5e" || (campaignId !== null && campaignId !== encounter.campaign_id)) throw missing();
  await checkScope(db, user, encounter.campaign_id, true);
  const snapshot = await getSnapshot(encounterId, db);
  if (!snapshot) throw missing();
  if (snapshot.version !== expectedVersion) throw new ConflictError("Review the current roster.");
  const board = rosterState(snapshot);
  const keys = new Map(selection.members.map(({ instanceId, key }) => [instanceId, key]));
  const selected = board.entityStates.filter(member => keys.has(member.instanceId) && !member.inGrave);
  if (selected.length !== keys.size) throw invalid();
  const templates = await model.memberTemplates(db, encounter.campaign_id, selected.map(member => member.templateId), true);
  const groups: CompositionGroup[] = [];
  const members: CompositionMember[] = [];
  const seen = new Set<number>();
  // Preserve the group's order and roller, even for a selection made in reverse.
  // A partial group without its roller becomes independent picks.
  for (const { instanceId } of selection.members) {
    if (seen.has(instanceId)) continue;
    const group = board.roster.groups.find(g => g.memberIds.includes(instanceId) && keys.has(g.rollerId));
    const groupKey = group && `g${groups.length + 1}`;
    if (group && groupKey) groups.push({ key: groupKey, name: group.name, rollerKey: keys.get(group.rollerId)!,
      initiative: includeInitiative && group.initiativeEntered ? group.initiative : undefined });
    for (const id of group?.memberIds.filter(id => keys.has(id)) ?? [instanceId]) {
      seen.add(id);
      const member = selected.find(entry => entry.instanceId === id)!;
      const template = templates.get(member.templateId);
      if (!template) throw missing();
      const { templateId, templateName, role } = template;
      const { displayName, displayNameSource, publicIdentity, hidden, inReserve, affiliation, privateLabel } = member;
      // A number without provenance may be the GM's or the app's. It is never saved, as it would tell of hidden
      // siblings: the copy stays disguised and is numbered again on its next roster.
      const legacyNumber = displayNameSource === undefined && displayName === `${templateName} ${member.copyNumber}`;
      const publicName = legacyNumber || displayNameSource === "automatic" ? undefined : displayName;
      const disguised = role !== "pc" && !publicName && (legacyNumber || !!publicIdentity?.disguised);
      members.push({ key: keys.get(id)!, templateId, templateName, role, groupKey, hidden, inReserve, affiliation,
        privateLabel, displayName: publicName,
        // A copy starts disguised in its next fight, so a reveal in this one stays behind.
        icon: role !== "pc" && (publicName || disguised) ? publicIdentity?.icon : undefined,
        disguised: disguised || undefined,
        initiative: !group && includeInitiative && member.initiativeEntered ? member.initiative : undefined });
    }
  }
  return insert(db, user, campaignId, { ...options, members, groups });
}

function create(user: User, campaignId: number | null, input: unknown) {
  if (input && typeof input === "object" && "selection" in input) {
    if (!fields(input, "name", "kind", "tags", "selection", "effects")) throw invalid();
    const { selection, ...options } = input;
    if (!validSelection(selection)) throw invalid();
    return encounterRequestQueue.enqueue(selection.encounterId, () => withTransaction(dnd5ePool,
      db => saveSelection(db, user, campaignId, selection, options), "READ COMMITTED"));
  }
  return withTransaction(dnd5ePool, async db => {
    await checkScope(db, user, campaignId, true);
    return insert(db, user, campaignId, input);
  }, "READ COMMITTED");
}

type Change = { kind: "edit"; patch: Record<string, unknown> } | { kind: "delete" }
  | ({ kind: "duplicate" } & Omit<CompositionDuplicate, "revision">);

function change(user: User, campaignId: number | null, id: number, revision: number, action: Change) {
  return withTransaction(dnd5ePool, async db => {
    await checkScope(db, user, campaignId, true);
    if (action.kind === "duplicate") await checkScope(db, user, action.destinationCampaignId, true);
    const [row] = await model.compositions(db, campaignId, id, true);
    if (!row || await dependencies(db, user, row.campaign_id, row.definition, true) === "missing") throw missing();
    if (row.revision !== revision) throw new ConflictError("Composition changed.", { revision: row.revision });
    if (action.kind === "delete") return model.deleteComposition(db, id);
    if (action.kind === "duplicate") {
      return insert(db, user, action.destinationCampaignId,
        { ...row.definition, name: action.name ?? row.definition.name });
    }
    const data = await checked(db, user, row.campaign_id, { ...row.definition, ...action.patch });
    await model.updateComposition(db, id, data);
    return { ...data, id, campaignId: row.campaign_id, revision: revision + 1, changed: false };
  }, "READ COMMITTED");
}

function notes(user: User, campaignId: number, encounterId: number, input?: EncounterNotes) {
  const run = input ? withTransaction : withReadSnapshot;
  return run(dnd5ePool, async db => {
    await checkScope(db, user, campaignId, !!input);
    const current = await model.readNotes(db, campaignId, encounterId, !!input);
    if (!current) throw new NotFoundError("Encounter not found.");
    if (!input) return current;
    if (input.revision !== current.revision) throw new ConflictError("Notes changed.", { revision: current.revision });
    const next = { revision: current.revision + 1, text: input.text };
    await model.writeNotes(db, encounterId, next);
    return next;
  });
}

export default { read, create, change, notes };
