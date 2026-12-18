import { randomInt } from "node:crypto";
import { rollPrepHp, rollPrepInitiative } from "shared/domain/encounters/dnd5e/combat/prep.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { PrepCommand, PrepPick, ResolvedRosterChange } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { makeEntityStateful } from "shared/domain/encounters/dnd5e/events/modules/global.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { readPrepTemplates } from "src/api/encounters/dnd5e/prepModel.js";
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
    return only(value, "type", "instanceId", "initiative", "roll") && index(value.instanceId) &&
      value.initiative === null && (value.roll === "missing" || value.roll === "reroll");
  }
  const { templateId, quantity, hidden, inReserve, displayName, privateLabel, affiliation, hp, initiative, group } = value;
  return value.type === "add" && only(value, "type", "templateId", "quantity", "hidden", "inReserve",
    "displayName", "privateLabel", "affiliation", "hp", "initiative", "group") &&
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
    return [templateId, { role, hp, hpFormula, name, partyMember,
      dexterity: typeof dexterity === "number" && Number.isSafeInteger(dexterity) && dexterity >= 0 ? dexterity : null }];
  }));
}

/** Run once on the queued transaction after opening PC authority for the board and all
 * added template IDs. On failure discard that authority with the transaction. Replay the
 * returned events as-is, including seeds, without invoking authority a second time. */
export async function expandPrep(
  db: SqlExecutor, state: DnD5eEncounterState, commands: readonly PrepCommand[], authority: PcEncounterAuthority,
  rollDie: (sides: number) => number = sides => randomInt(1, sides + 1),
): Promise<DnD5eEncounterEvent[]> {
  if (!commands.length || commands.length > 100 || !commands.every(isPrepCommand)) throw new Error("Invalid prep batch");
  const additions = commands.filter(command => command.type === "add");
  const rolls = commands.filter(command => command.type === "initiative");
  if (additions.reduce((count, pick) => count + (pick.quantity ?? 1), 0) > 100 ||
      (rolls.length && (additions.length || (rolls.length > 1 && rolls.some(command => command.roll !== "missing"))))) {
    throw new Error("Choose up to 100 copies, roll missing initiative or reroll one slot");
  }

  const draft = rosterState(structuredClone(state));
  const ids = new Set(additions.map(pick => pick.templateId));
  for (const member of draft.entityStates) ids.add(member.templateId);
  const templates = await loadTemplates(db, state.id, ids);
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

  function initiative(instanceId: number, choice: number | "missing" | "reroll") {
    const total = typeof choice === "number" ? choice : rollPrepInitiative(draft, instanceId, templates, choice, rollDie);
    if (total === null) throw new Error("Enter initiative manually or choose an available NPC roller");
    apply({ type: "initiative", instanceId, initiative: total });
  }

  const seen = new Set<number>();
  for (const { instanceId, roll } of rolls) {
    const target = draft.entityStates.find(member => member.instanceId === instanceId);
    if (!target || target.inGrave || seen.has(instanceId)) throw new Error("Choose distinct available slots");
    const group = draft.roster.groups.find(entry => entry.memberIds.includes(instanceId));
    const members = group?.memberIds ?? [instanceId];
    for (const id of members) seen.add(id);
    if (roll === "missing") {
      if (target.initiativeEntered) continue;
      const hasPc = draft.entityStates.some(member => members.includes(member.instanceId) &&
        templates.get(member.templateId)?.role === "pc");
      if (hasPc) continue;
    }
    initiative(instanceId, roll);
  }

  // Allocate every copy before resolving mixed groups. A pick can refer only to a
  // preceding new group or to a group already present on the opening board.
  const picks: { pick: PrepPick; memberIds: number[] }[] = [];
  for (const pick of additions) {
    const { templateId, group, affiliation, privateLabel } = pick;
    const template = templates.get(templateId);
    if (!template) throw new Error("Unavailable roster template");
    if (template.role === "pc" && pick.hp !== undefined && pick.hp !== "average") throw new Error("PCs use carried HP");
    if (group && group.kind !== "new" && pick.initiative !== undefined) throw new Error("Joining copies inherit initiative");
    const memberIds: number[] = [];
    if (group?.kind === "existing" && !draft.roster.groups.some(entry => entry.id === group.groupId)) {
      throw new Error("Unavailable group");
    }
    if (group?.kind === "same" && picks[group.pickIndex]?.pick.group?.kind !== "new") throw new Error("Unavailable group");
    for (let i = 0; i < (pick.quantity ?? 1); i++) {
      const hp = pick.hp === "roll" ? rollPrepHp(template, rollDie) : typeof pick.hp === "number" ? pick.hp : template.hp;
      if (hp === null) throw new Error("Unsupported HP formula. Choose average or enter HP manually");
      const instanceId = draft.nextInstanceId;
      const member = makeEntityStateful(templateId, instanceId, hp, pick.displayName?.trim(), pick.hidden);
      apply({ type: "add", member, name: template.name, partyMember: template.partyMember, inReserve: pick.inReserve });
      if (affiliation || privateLabel) apply({ type: "edit", instanceId, affiliation, privateLabel });
      memberIds.push(instanceId);
    }
    if (group?.kind === "same") picks[group.pickIndex].memberIds.push(...memberIds);
    picks.push({ pick, memberIds });
  }
  for (const { pick, memberIds } of picks) {
    const { group } = pick;
    if (group?.kind === "same") continue;
    if (group?.kind === "existing") {
      apply({ type: "join", groupId: group.groupId, memberIds });
      continue;
    }
    if (group) {
      const rollerId = memberIds[group.rollerIndex ?? 0];
      if (rollerId === undefined) throw new Error("Choose a rolling member of this group");
      apply({ type: "group", name: group.name, memberIds, rollerId });
    }
    if (pick.initiative !== undefined) {
      for (const id of group ? [memberIds[0]] : memberIds) {
        initiative(id, pick.initiative === "roll" ? "reroll" : pick.initiative);
      }
    }
  }
  if (!events.length) throw new Error("No missing NPC initiative");
  return events;
}
