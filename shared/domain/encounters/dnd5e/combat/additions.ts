import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { makeEntityStateful } from "../events/modules/global.js";
import { openingPlacement, placeScore, tiePlace } from "./openingOrder.js";
import { rollNpcInitiative, rollPrepHp } from "./prep.js";
import { insertRefusal, insertTarget } from "./reserves.js";
import { applyRosterChange } from "./roster.js";
import type { PrepPick, ResolvedRosterChange } from "./rosterRequest.js";
import { additionChanges, type RollFacts } from "./rosterSharing.js";
import type { RosterState } from "./rosterTypes.js";
import { currentSlot } from "./turnSlots.js";

export type AdditionTemplate = Pick<EncounterPrepTemplate, "role" | "name" | "hp" | "hpFormula" | "dexterity" | "printedInitiative" | "partyMember">;
export type AdditionTemplates = ReadonlyMap<number, AdditionTemplate>;

/** The dice of one addition, by the instance ID a copy will get. Null is a roll that cannot be made. An
 * initiative left undefined is still to be rolled, as in a preview, and stays blank. */
export interface AdditionRolls {
  hp: (template: AdditionTemplate, instanceId: number) => number | null;
  initiative: (template: AdditionTemplate, instanceId: number) => number | null | undefined;
}

/** Why an addition cannot be made on this board. */
export class AdditionRefused extends Error {}

export const diceRolls = (rollDie: (sides: number) => number, notes?: string[]): AdditionRolls => ({
  hp: template => rollPrepHp(template, rollDie),
  initiative: template => rollNpcInitiative(template, rollDie, notes),
});

/** A player character is on a board once: in play, hidden, in reserve or in the grave. The first one among
 * these picks that is already there, or that is picked twice. */
export function repeatedPlayer(state: RosterState, picks: readonly PrepPick[], templates: ReadonlyMap<number, { role: AdditionTemplate["role"] }>): number | undefined {
  const present = new Set(state.entityStates.map(member => member.templateId));
  return picks.find(({ templateId, quantity = 1 }) => {
    if (templates.get(templateId)?.role !== "pc") return false;
    const repeated = quantity > 1 || present.has(templateId);
    present.add(templateId);
    return repeated;
  })?.templateId;
}

interface Addition {
  /** Changed in place by `apply`. */
  draft: RosterState;
  /** The board the request began with, by which preparation tells which totals are new. */
  opening: RosterState;
  picks: readonly PrepPick[];
  /** Everything this campaign may add now. */
  templates: AdditionTemplates;
  /** Roles and Dexterity of these templates and of everyone already here. */
  facts: RollFacts;
  rolls: AdditionRolls;
  apply: (change: ResolvedRosterChange) => void;
}

/**
 * Resolves a batch of picks into the ordinary changes that record it. The server runs it on the locked board
 * and the picker on the board shown, so what the GM reads is what will be recorded.
 */
export function resolveAdditions({ draft, opening, picks: additions, templates, facts, rolls, apply }: Addition): void {
  const isPc = (templateId: number) => templates.get(templateId)?.role === "pc";
  // Plan copies in allocation order. A nominated roller may be in a later pick.
  // Resolve totals before the first add so zero never acts as a provisional slot.
  const copies: { pick: PrepPick; member: ReturnType<typeof makeEntityStateful>; entered: boolean }[] = [];
  const picks: { pick: PrepPick; members: typeof copies }[] = [];
  for (const pick of additions) {
    const { templateId, group, extraTurn } = pick;
    const template = templates.get(templateId);
    if (!template) throw new AdditionRefused("Unavailable roster template");
    if (template.role === "pc" && pick.hp !== undefined && pick.hp !== "average") throw new AdditionRefused("PCs use carried HP");
    if (extraTurn && (group || pick.actNext !== undefined)) throw new AdditionRefused("A combatant with two turns takes both on its own");
    if (extraTurn?.initiative !== undefined && template.role === "pc") throw new AdditionRefused("Enter a player character's initiative at the table");
    if (group && group.kind !== "new" && pick.initiative !== undefined) throw new AdditionRefused("Joining copies inherit initiative");
    if (group?.kind === "existing" && !draft.roster.groups.some(entry => entry.id === group.groupId)) {
      throw new AdditionRefused("Unavailable group");
    }
    if (group?.kind === "same" && picks[group.pickIndex]?.pick.group?.kind !== "new") throw new AdditionRefused("Unavailable group");
    const members: typeof copies = [];
    for (let i = 0; i < (pick.quantity ?? 1); i++) {
      const instanceId = draft.nextInstanceId + copies.length;
      const hp = pick.hp === "roll" ? rolls.hp(template, instanceId) : typeof pick.hp === "number" ? pick.hp : template.hp;
      if (hp === null) throw new AdditionRefused("Unsupported HP formula. Choose average or enter HP manually");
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
  let inserted: number | undefined;
  for (const { pick, members } of picks) {
    const { group, initiative, actNext } = pick;
    if (group && group.kind !== "new") {
      if (actNext !== undefined) throw new AdditionRefused("Only a new turn can act next");
      continue;
    }
    const roller = group && members[group.rollerIndex ?? 0];
    const memberIds = members.map(copy => copy.member.instanceId);
    if (group && !roller) throw new AdditionRefused("Choose a rolling member of this group");
    if (actNext !== undefined) {
      if (inserted !== undefined || !group && members.length > 1 || members.some(copy => copy.pick.inReserve)) {
        throw new AdditionRefused("Only one arriving turn can act next");
      }
      // The GM chose this place after one particular turn.
      if (insertTarget(draft)?.id !== actNext) throw new AdditionRefused("The turn order changed. Check it and choose again");
      const arriving = { ...draft, entityStates: [...draft.entityStates, ...members.map(copy => copy.member)] } as RosterState;
      if (insertRefusal(arriving, memberIds, facts, initiative !== undefined)) {
        throw new AdditionRefused("Only a creature with an initiative can act next");
      }
      inserted = memberIds[0];
    }
    if (group) groups.push({ type: "group", name: group.name, memberIds, rollerId: roller!.member.instanceId,
      ...(actNext !== undefined && { insert: true as const }) });
    // An authored roll stands for the companions alone. The table enters the total of a turn with a PC.
    if (initiative === undefined || (group && initiative === "roll" && members.some(copy => isPc(copy.pick.templateId)) &&
      !isPc(roller!.pick.templateId))) continue;
    for (const slot of group ? [members] : members.map(copy => [copy])) {
      const { member } = roller ?? slot[0];
      const total = initiative === "roll" ? rolls.initiative(templates.get(member.templateId)!, member.instanceId) : initiative;
      if (total === null) throw new AdditionRefused("Enter initiative manually or choose an available NPC roller");
      if (total === undefined) continue;
      for (const copy of slot) {
        copy.member.initiative = total;
        copy.entered = true;
      }
    }
  }

  // In a fight nobody is left to act in, the finished addition starts one turn.
  const last = draft.phase === "running" && !currentSlot(draft) ? copies.filter(copy => !copy.pick.inReserve).at(-1) : undefined;
  let more = !!last;
  for (const copy of copies) {
    const { pick, member, entered } = copy;
    const { group, inReserve, extraTurn } = pick;
    // The second turn of the last one can be the one that comes first.
    const ends = copy === last;
    if (ends && !extraTurn) more = false;
    const { name, partyMember } = templates.get(pick.templateId)!;
    // A new shared turn stands where its roller puts it, so all its members arrive there.
    const roller = groups.find(entry => entry.memberIds.includes(member.instanceId))?.rollerId;
    const { dexterity } = templates.get((copies.find(copy => copy.member.instanceId === roller)?.pick ?? pick).templateId)!;
    const before = draft.phase === "running" && entered && !inReserve ? tiePlace(draft, { initiative: member.initiative, dexterity }, facts) : undefined;
    for (const change of additionChanges(draft, { type: "add", member, name, partyMember, inReserve, initiativeEntered: entered,
      ...(before !== undefined && { before }), ...(!group && member.instanceId === inserted && { insert: true as const }), ...(more && { more }),
      groupId: group?.kind === "existing" ? group.groupId : undefined }, facts)) apply(change);
    if (ends) more = false;
    if (extraTurn) {
      apply({ ...placeScore(draft, { type: "addTurn", instanceId: member.instanceId, initiative: extraTurn.initiative ?? null }, facts), ...(more && { more }) });
    }
  }
  for (const { pick: { affiliation, privateLabel }, member } of copies) {
    if (affiliation || privateLabel) apply({ type: "edit", instanceId: member.instanceId, affiliation, privateLabel });
  }
  for (const group of groups) apply(group);
  const order = openingPlacement(opening, draft, facts);
  if (order) apply(order);
}

/** The board these picks leave, and the IDs of every copy in pick order. A string says why they are refused. */
export function previewAdditions(state: RosterState, picks: readonly PrepPick[], templates: AdditionTemplates, facts: RollFacts, rolls: AdditionRolls):
  { board: RosterState; ids: number[][] } | { refused: string } {
  if (repeatedPlayer(state, picks, templates) !== undefined) return { refused: "This character is already in the encounter" };
  const draft = { ...state };
  try {
    resolveAdditions({ draft, opening: state, picks, templates, facts: new Map([...templates, ...facts]), rolls, apply: change => {
      const next = applyRosterChange(draft, change);
      if (!next) throw new AdditionRefused("The board cannot take this addition");
      Object.assign(draft, next);
    } });
  } catch (error) {
    if (error instanceof AdditionRefused) return { refused: error.message };
    throw error;
  }
  let next = state.nextInstanceId;
  return { board: draft, ids: picks.map(({ quantity = 1 }) => Array.from({ length: quantity }, () => next++)) };
}
