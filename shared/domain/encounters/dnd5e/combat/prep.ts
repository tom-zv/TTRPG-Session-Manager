import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { exhaustionRolls, rollExtra, rollNotes, rollReasons } from "shared/domain/dnd5e/rollNumbers.js";
import { hitAmountText } from "shared/domain/dnd5e/statChange.js";
import { changesNow } from "./changesNow.js";
import { creatureNumber, type CreatureNumbers } from "./creatureHits.js";
import { initiativeCard } from "./rollsNow.js";
import type { RosterState } from "./rosterTypes.js";

type Roller = Pick<EncounterPrepTemplate, "role"> & Partial<Pick<EncounterPrepTemplate, "dexterity" | "printedInitiative" | "name">> & { numbers?: CreatureNumbers };
type RollDie = (sides: number) => number;

function die(sides: number, rollDie: RollDie): number {
  const value = rollDie(sides);
  if (!Number.isInteger(value) || value < 1 || value > sides) throw new RangeError("Invalid die result");
  return value;
}

/** One copy per call. Unsupported text needs a manual choice. PCs always use carry. */
export function rollPrepHp(
  template: Pick<EncounterPrepTemplate, "role" | "hpFormula">,
  rollDie: RollDie,
): number | null {
  if (template.role === "pc" || !template.hpFormula) return null;
  const match = /^(\d{1,3})d(4|6|8|10|12|20)(?:\s*([+-])\s*(\d{1,4}))?$/i.exec(template.hpFormula.trim());
  if (!match) return null;
  const count = Number(match[1]);
  const sides = Number(match[2]);
  if (count < 1 || count > 100) return null;
  let hp = Number(match[4] ?? 0) * (match[3] === "-" ? -1 : 1);
  for (let i = 0; i < count; i++) hp += die(sides, rollDie);
  return Math.max(1, hp);
}

/** Resolve once per slot, or for a member's second turn with `extra`. Return null when no roll is allowed or its inputs are unavailable. */
export function rollPrepInitiative(
  state: RosterState,
  instanceId: number,
  templates: ReadonlyMap<number, Roller>,
  mode: "missing" | "reroll",
  rollDie: RollDie,
  extra?: boolean, notes?: string[],
): number | null {
  const group = state.roster.groups.find(entry => entry.memberIds.includes(instanceId));
  const roller = state.entityStates.find(member => member.instanceId === (group?.rollerId ?? instanceId));
  if (!roller || roller.inGrave) return null;
  const slot = extra ? state.roster.extraTurns?.find(turn => turn.instanceId === instanceId) : group ?? roller;
  if (!slot) return null;
  if (mode === "missing" && slot.initiativeEntered) return slot.initiative;
  // The table enters the total of a turn a PC shares, so no NPC rolls for it.
  if (group) {
    const ids = new Set(group.memberIds);
    for (const member of state.entityStates) {
      if (!ids.has(member.instanceId)) continue;
      const role = templates.get(member.templateId)?.role;
      if (!role || role === "pc") return null;
    }
  }
  return rollNpcInitiative(templates.get(roller.templateId), rollDie, notes, { state, roller, extra });
}

export function rollNpcInitiative(
  template: Roller | undefined, rollDie: RollDie, notes?: string[],
  turn?: { state: RosterState; roller: RosterState["entityStates"][number]; extra?: boolean },
): number | null {
  if (!template || template.role === "pc") return null;
  const reasons = turn ? [...rollReasons(changesNow(turn.state.effects, turn.roller.instanceId)), ...exhaustionRolls(turn.roller.exhaustion)] : [];
  const card = initiativeCard(template.dexterity, template.printedInitiative, reasons, creatureNumber(template.numbers ?? { ...(template.dexterity != null && { abilityScores: { dex: template.dexterity } }) }));
  if (!card) return null;
  const natural = die(20, rollDie), more = rollExtra(card.dice, sides => die(sides, rollDie));
  const total = natural + card.total + more.total;
  const name = turn?.roller.privateLabel || turn?.roller.displayName || template.name || "Creature";
  notes?.push([`${name}${turn?.extra ? " (extra)" : ""} · ${natural} ${hitAmountText(card.total)}${more.text} = ${total}`,
    rollNotes(card), template.printedInitiative?.includes("advantage") && "Advantage printed · check at the table"].filter(Boolean).join(" · "));
  return total;
}
