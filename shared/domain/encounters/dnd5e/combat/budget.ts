import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { budgetForLevel, xpForCr } from "./budgetRules.js";
import type { RosterMember, TurnGroup, SlotId } from "./rosterTypes.js";

type Member = Pick<RosterMember, "instanceId" | "templateId" | "affiliation" | "inReserve" | "inGrave">;
type Template = Pick<EncounterPrepTemplate, "role" | "pcLevel" | "cr">;
type Enemy = { instanceId: number; xp: number | null };

interface BudgetEstimate {
  enemies: Enemy[];
  knownXp: number;
  unknownXpIds: number[];
  difficulty: "low" | "moderate" | "high" | "aboveHigh" | null;
}

/** Compare enemy selections against the opening party. Omit selectedIds to include all enemies. */
export function estimateEncounterBudget(
  members: readonly Member[],
  templates: ReadonlyMap<number, Template>,
  groups: readonly Pick<TurnGroup, "id" | "memberIds">[],
  selectedIds?: ReadonlySet<number>,
) {
  const knownBudget = { low: 0, moderate: 0, high: 0 };
  const partyIds: number[] = [];
  const missingLevelIds: number[] = [];
  const excluded: Record<"ally" | "neutral" | "reserveParty" | "nonPcParty" | "grave", number[]> = {
    ally: [], neutral: [], reserveParty: [], nonPcParty: [], grave: [],
  };
  const opening: Enemy[] = [];
  const combined: Enemy[] = [];
  const waves = new Map<SlotId, Enemy[]>();
  const groupSlots = new Map<number, SlotId>();
  for (const group of groups) {
    for (const id of group.memberIds) groupSlots.set(id, `group:${group.id}`);
  }

  for (const { instanceId, templateId, affiliation, inReserve, inGrave } of members) {
    const template = templates.get(templateId);
    if (inGrave) excluded.grave.push(instanceId);
    else if (affiliation === "ally" || affiliation === "neutral") excluded[affiliation].push(instanceId);
    else if (affiliation === "party") {
      if (inReserve) excluded.reserveParty.push(instanceId);
      else if (template && template.role !== "pc") excluded.nonPcParty.push(instanceId);
      else {
        partyIds.push(instanceId);
        const row = budgetForLevel(template?.pcLevel ?? null);
        if (!row) missingLevelIds.push(instanceId);
        else {
          knownBudget.low += row[0];
          knownBudget.moderate += row[1];
          knownBudget.high += row[2];
        }
      }
    } else {
      const enemy = { instanceId, xp: xpForCr(template?.cr ?? null) };
      combined.push(enemy);
      if (!inReserve) opening.push(enemy);
      else {
        const slot = groupSlots.get(instanceId) ?? `actor:${instanceId}`;
        const wave = waves.get(slot) ?? [];
        wave.push(enemy);
        waves.set(slot, wave);
      }
    }
  }

  function estimate(enemies: Enemy[]): BudgetEstimate {
    const unknownXpIds = enemies.filter(enemy => enemy.xp === null).map(enemy => enemy.instanceId);
    const knownXp = enemies.reduce((sum, enemy) => sum + (enemy.xp ?? 0), 0);
    let difficulty: BudgetEstimate["difficulty"] = null;
    if (enemies.length && partyIds.length && !missingLevelIds.length && !unknownXpIds.length) {
      // The smallest published budget that can pay for the encounter, including an exact spend.
      if (knownXp <= knownBudget.low) difficulty = "low";
      else if (knownXp <= knownBudget.moderate) difficulty = "moderate";
      else if (knownXp <= knownBudget.high) difficulty = "high";
      else difficulty = "aboveHigh";
    }
    return { enemies, knownXp, unknownXpIds, difficulty };
  }

  return {
    partyIds, missingLevelIds, knownBudget, excluded,
    opening: estimate(opening),
    waves: Array.from(waves, ([slotId, enemies]) => ({ slotId, ...estimate(enemies) })),
    combined: estimate(combined),
    selected: estimate(combined.filter(enemy => !selectedIds || selectedIds.has(enemy.instanceId))),
  };
}
