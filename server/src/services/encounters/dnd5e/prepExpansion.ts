import { randomInt } from "node:crypto";
import type { CompositionDefinition, StartingEffect } from "shared/DTO/encounterLibrary.js";
import { changeEffects, reconcileEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import type { RosterState, TurnKey } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { openingPlacement, placeScore, tiePlace } from "shared/domain/encounters/dnd5e/combat/openingOrder.js";
import { extraSlotId } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { rollNpcInitiative, rollPrepHp, rollPrepInitiative } from "shared/domain/encounters/dnd5e/combat/prep.js";
import { additionChanges } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { PrepCommand, PrepPick, ResolvedRosterChange } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { triggerBoundary } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { makeEntityStateful } from "shared/domain/encounters/dnd5e/events/modules/global.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { isPublicIconKey } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { resolvePreset } from "src/api/compendium/effects/effectResolution.js";
import type { UserDB } from "src/api/users/types.js";
import { readPrepTemplates } from "src/api/encounters/dnd5e/prepModel.js";
import { getCombatProfiles, knownScore } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import type { SqlExecutor } from "src/db.js";
import type { PcEncounterAuthority } from "./pcEncounterAuthority.js";

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const index = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const label = (value: unknown) => typeof value === "string" && !!value.trim() && value.length <= PC_LIMITS.label;
const only = (value: Record<string, unknown>, ...keys: string[]) => Object.keys(value).every(key => keys.includes(key));

function validGroup(group: unknown) {
  if (!record(group)) return false;
  switch (group.kind) {
    case "new": return only(group, "kind", "name", "rollerIndex") && label(group.name) &&
      (group.rollerIndex === undefined || index(group.rollerIndex));
    case "same": return only(group, "kind", "pickIndex") && index(group.pickIndex);
    case "existing": return only(group, "kind", "groupId") && index(group.groupId) && group.groupId > 0;
    default: return false;
  }
}

/** Also accepts a plain add so it can accompany a quantity pick in the same request. */
export function isPrepCommand(value: unknown): value is PrepCommand {
  if (!record(value)) return false;
  if (value.type === "initiative") {
    return only(value, "type", "instanceId", "initiative", "roll", "extra") && index(value.instanceId) &&
      (value.extra === undefined || value.extra === true) &&
      value.initiative === null && (value.roll === "missing" || value.roll === "reroll");
  }
  const { templateId, quantity, hidden, inReserve, displayName, icon, disguised, privateLabel, affiliation, hp, initiative, group } = value;
  return value.type === "add" && only(value, "type", "templateId", "quantity", "hidden", "inReserve",
    "displayName", "icon", "disguised", "privateLabel", "affiliation", "hp", "initiative", "group") &&
    (icon === undefined || isPublicIconKey(icon)) && (disguised === undefined || disguised === true) &&
    index(templateId) && templateId > 0 && (quantity === undefined || (index(quantity) && quantity > 0 && quantity <= 100)) &&
    (hidden === undefined || typeof hidden === "boolean") && (inReserve === undefined || typeof inReserve === "boolean") &&
    (displayName === undefined || label(displayName)) && (privateLabel === undefined || label(privateLabel)) &&
    (affiliation === undefined || affiliation === "party" || affiliation === "ally" || affiliation === "neutral" || affiliation === "enemy") &&
    (hp === undefined || hp === "average" || hp === "roll" || (index(hp) && hp > 0 && hp <= 2_147_483_647)) &&
    (initiative === undefined || initiative === "roll" || Number.isFinite(initiative)) &&
    (group === undefined || validGroup(group));
}

async function loadTemplates(db: SqlExecutor, encounterId: number, ids: Set<number>) {
  const encounter = await encounterModel.getEncounterDetailsById(encounterId, db);
  if (encounter?.system !== "dnd5e") throw new Error("Unavailable encounter");
  const rows = await readPrepTemplates(db, encounter.campaign_id);
  return new Map(rows.filter(row => ids.has(row.templateId)).map(row => {
    const { templateId, role, hp, hpFormula, name, dexterity, partyMember } = row;
    return [templateId, { role, hp, hpFormula, name, partyMember, dexterity: knownScore(dexterity) }];
  }));
}

/** Run once on the queued transaction after opening PC authority for the board and all
 * added template IDs. On failure discard that authority with the transaction. Replay the
 * returned events as-is, including seeds, without invoking authority a second time. */
export async function expandPrep(
  db: SqlExecutor, state: DnD5eEncounterState, commands: readonly PrepCommand[], authority: PcEncounterAuthority,
  rollDie?: (sides: number) => number,
): Promise<DnD5eEncounterEvent[]> {
  return (await planPrep(db, state, commands, authority, rollDie)).events;
}

async function planPrep(
  db: SqlExecutor, state: DnD5eEncounterState, commands: readonly PrepCommand[], authority: PcEncounterAuthority,
  rollDie: (sides: number) => number = sides => randomInt(1, sides + 1),
) {
  if (!commands.length || commands.length > 100 || !commands.every(isPrepCommand)) throw new Error("Invalid prep batch");
  const additions = commands.filter(command => command.type === "add");
  const rolls = commands.filter(command => command.type === "initiative");
  if (additions.reduce((count, pick) => count + (pick.quantity ?? 1), 0) > 100 ||
      (rolls.length && (additions.length || (rolls.length > 1 && rolls.some(command => command.roll !== "missing"))))) {
    throw new Error("Choose up to 100 copies, roll missing initiative or reroll one slot");
  }

  const draft = rosterState(structuredClone(state));
  const opening = { ...draft };
  // Only an addition must be offered to this campaign now. Members already here keep their role and
  // Dexterity after they leave the party list or the catalog.
  const templates = await loadTemplates(db, state.id, new Set(additions.map(pick => pick.templateId)));
  const present = await getCombatProfiles([...new Set(draft.entityStates.map(member => member.templateId))], db);
  const facts = new Map([...templates, ...present.map(({ id, role, dexterity }) => [id, { role, dexterity: dexterity ?? null }] as const)]);
  const events: DnD5eEncounterEvent[] = [];
  function apply(values: ResolvedRosterChange) {
    const event = { type: "rosterChange", values } as const;
    DnD5eEventProcessor.applyEvent(draft, event);
    events.push(event);
    if (values.type === "add") {
      for (const seed of authority.after(draft, event)) {
        DnD5eEventProcessor.applyEvent(draft, seed);
        events.push(seed);
      }
    }
  }

  const isPc = (templateId: number) => facts.get(templateId)?.role === "pc";
  // One roll per position, so both blank turns of one combatant can roll in the same batch.
  const seen = new Set<TurnKey>();
  for (const { instanceId, roll, extra } of rolls) {
    const member = draft.entityStates.find(item => item.instanceId === instanceId);
    const target = extra ? draft.roster.extraTurns?.find(turn => turn.instanceId === instanceId) : member;
    if (!member || !target || member.inGrave || seen.has(extra ? extraSlotId(instanceId) : instanceId)) {
      throw new Error("Choose distinct available slots");
    }
    const group = draft.roster.groups.find(entry => entry.memberIds.includes(instanceId));
    const members = group?.memberIds ?? [instanceId];
    for (const key of extra ? [extraSlotId(instanceId)] : members) seen.add(key);
    const hasPc = draft.entityStates.some(member => members.includes(member.instanceId) && isPc(member.templateId));
    if (hasPc && roll === "reroll") throw new Error("A turn with a player character is never rolled. Enter its initiative");
    if (roll === "missing" && (hasPc || target.initiativeEntered)) continue;
    const total = rollPrepInitiative(draft, instanceId, facts, roll, rollDie, extra);
    if (total === null) throw new Error("Enter initiative manually or choose an available NPC roller");
    apply(placeScore(draft, { type: "initiative", instanceId, initiative: total, ...(extra && { extra }) }, facts));
  }

  // Plan copies in allocation order. A nominated roller may be in a later pick.
  // Resolve totals before the first add so zero never acts as a provisional slot.
  const copies: { pick: PrepPick; member: ReturnType<typeof makeEntityStateful>; entered: boolean }[] = [];
  const picks: { pick: PrepPick; members: typeof copies }[] = [];
  for (const pick of additions) {
    const { templateId, group } = pick;
    const template = templates.get(templateId);
    if (!template) throw new Error("Unavailable roster template");
    if (template.role === "pc" && pick.hp !== undefined && pick.hp !== "average") throw new Error("PCs use carried HP");
    if (group && group.kind !== "new" && pick.initiative !== undefined) throw new Error("Joining copies inherit initiative");
    if (group?.kind === "existing" && !draft.roster.groups.some(entry => entry.id === group.groupId)) {
      throw new Error("Unavailable group");
    }
    if (group?.kind === "same" && picks[group.pickIndex]?.pick.group?.kind !== "new") throw new Error("Unavailable group");
    const members: typeof copies = [];
    for (let i = 0; i < (pick.quantity ?? 1); i++) {
      const hp = pick.hp === "roll" ? rollPrepHp(template, rollDie) : typeof pick.hp === "number" ? pick.hp : template.hp;
      if (hp === null) throw new Error("Unsupported HP formula. Choose average or enter HP manually");
      const instanceId = draft.nextInstanceId + copies.length;
      const member = makeEntityStateful(templateId, instanceId, hp, pick.displayName?.trim(), pick.hidden);
      if (template.role !== "pc" && (pick.disguised || (pick.icon && pick.displayName))) {
        member.publicIdentity = { disguised: true, ...(pick.icon && { icon: pick.icon }) };
      }
      const copy = { pick, member, entered: false };
      members.push(copy);
      copies.push(copy);
    }
    if (group?.kind === "same") picks[group.pickIndex].members.push(...members);
    picks.push({ pick, members });
  }

  const groups: Extract<ResolvedRosterChange, { type: "group" }>[] = [];
  for (const { pick, members } of picks) {
    const { group, initiative } = pick;
    if (group && group.kind !== "new") continue;
    const roller = group && members[group.rollerIndex ?? 0];
    if (group) {
      if (!roller) throw new Error("Choose a rolling member of this group");
      groups.push({ type: "group", name: group.name, memberIds: members.map(copy => copy.member.instanceId),
        rollerId: roller.member.instanceId });
    }
    // An authored roll stands for the companions alone. The table enters the total of a turn with a PC.
    if (initiative === undefined || (group && initiative === "roll" && members.some(copy => isPc(copy.pick.templateId)) &&
      !isPc(roller!.pick.templateId))) continue;
    for (const slot of group ? [members] : members.map(copy => [copy])) {
      const total = initiative === "roll"
        ? rollNpcInitiative(templates.get((roller ?? slot[0]).member.templateId), rollDie) : initiative;
      if (total === null) throw new Error("Enter initiative manually or choose an available NPC roller");
      for (const copy of slot) {
        copy.member.initiative = total;
        copy.entered = true;
      }
    }
  }

  for (const { pick, member, entered } of copies) {
    const { group, affiliation, privateLabel, inReserve } = pick;
    const { name, partyMember } = templates.get(pick.templateId)!;
    // A new shared turn stands where its roller puts it, so all its members arrive there.
    const roller = groups.find(entry => entry.memberIds.includes(member.instanceId))?.rollerId;
    const dexterity = templates.get((copies.find(copy => copy.member.instanceId === roller)?.pick ?? pick).templateId)!.dexterity;
    const before = draft.phase === "running" && entered && !inReserve ? tiePlace(draft, { initiative: member.initiative, dexterity }, facts) : undefined;
    for (const change of additionChanges(draft, { type: "add", member, name, partyMember, inReserve, initiativeEntered: entered,
      ...(before !== undefined && { before }), groupId: group?.kind === "existing" ? group.groupId : undefined }, facts)) apply(change);
    if (affiliation || privateLabel) apply({ type: "edit", instanceId: member.instanceId, affiliation, privateLabel });
  }
  for (const group of groups) apply(group);
  const order = openingPlacement(opening, draft, facts);
  if (order) apply(order);
  if (!events.length) throw new Error("No missing NPC initiative");
  return { events, draft };
}

function compositionPicks({ members, groups }: CompositionDefinition): PrepCommand[] {
  const founders = new Map<string, number>();
  return members.map(({ key: _key, templateName: _name, role: _role, groupKey, ...pick }, index) => {
    if (!groupKey) return { type: "add", ...pick };
    const pickIndex = founders.get(groupKey);
    if (pickIndex !== undefined) return { type: "add", ...pick, group: { kind: "same", pickIndex } };
    founders.set(groupKey, index);
    const group = groups!.find(entry => entry.key === groupKey)!;
    const rollerIndex = members.filter(member => member.groupKey === groupKey)
      .findIndex(member => member.key === group.rollerKey);
    return { type: "add", ...pick, initiative: group.initiative, group: { kind: "new", name: group.name, rollerIndex } };
  });
}

/** Stage only this set of new members. Replaying Start on the entire board
 * would wake parked applications and repeat falls on unrelated combatants. */
async function startingEffects(db: SqlExecutor, user: UserDB, board: RosterState,
  keys: Map<string, number>, effects: StartingEffect[], previous: EffectsState) {
  const ids = new Set(keys.values());
  const local = { ...board, entityStates: board.entityStates.filter(member => ids.has(member.instanceId)) };
  const setup = { ...local, phase: "setup" as const };
  let staged: EffectsState = { version: 1, nextId: previous.nextId, applications: [], fallenProne: [],
    legacy: previous.legacy.filter(entry => ids.has(entry.instanceId)), manualConcentration: [], pending: [] };
  for (const effect of effects) {
    const source = typeof effect.source === "object" ? keys.get(effect.source.key)! : effect.source;
    const targets = effect.targets.map(({ key, overrides }) => ({ instanceId: keys.get(key)!, overrides }));
    const values = { source, targets, overrides: effect.overrides };
    const actor = local.entityStates.find(member => member.instanceId === source);
    const resolved: Awaited<ReturnType<typeof resolvePreset>> = effect.type === "preset"
      ? await resolvePreset(db, board.id, user, { ...effect, ...values }, actor?.templateId)
      : { change: { type: "apply" as const, preset: { name: effect.name }, ...values } };
    const next = changeEffects(staged, setup, resolved.change, resolved.context);
    if (!next) throw new Error("Review the starting effects");
    staged = next;
  }
  if (board.phase === "running") {
    // Setup clocks start relative to round one. Reinforcements arrive this round.
    for (const app of staged.applications) {
      for (const clock of [app.clock, ...app.recipients.map(recipient => recipient.clock)]) {
        if (clock) clock.firstRound += board.currentRound - 1;
      }
    }
    const active = reconcileEffects(staged, setup, local);
    if (active.applications.some((app, index) => app.revision !== staged.applications[index].revision) ||
        active.applications.length !== staged.applications.length) throw new Error("Review starting concentration");
    staged = active;
  }
  return { ...previous, nextId: staged.nextId, applications: [...previous.applications, ...staged.applications],
    fallenProne: [...previous.fallenProne, ...staged.fallenProne] };
}

export async function expandComposition(db: SqlExecutor, state: DnD5eEncounterState, user: UserDB,
  data: CompositionDefinition, authority: PcEncounterAuthority) {
  if (state.phase === "ended" || data.members.some(member => member.role === "pc" &&
    state.entityStates.some(existing => existing.templateId === member.templateId))) {
    throw new Error("Review the destination roster");
  }
  const { events, draft } = await planPrep(db, state, compositionPicks(data), authority);
  if (!data.effects?.length) return { events };
  // One pick per member, in allocation order. Use actual allocated identities,
  // including gaps retained after a removal or undo.
  const added = draft.entityStates.slice(state.entityStates.length);
  const keys = new Map(data.members.map(({ key }, index) => [key, added[index].instanceId]));
  const before = normalizeEffects(draft);
  let after = await startingEffects(db, user, draft, keys, data.effects, before);
  // Only the finished slot can start a turn, after all groups, PC seeds and effects are in place.
  for (const boundary of scheduledBoundaries(rosterState(state), { type: "roster", after: draft })) {
    after = triggerBoundary(after, boundary, draft);
  }
  return { events, effects: { before, after } };
}
