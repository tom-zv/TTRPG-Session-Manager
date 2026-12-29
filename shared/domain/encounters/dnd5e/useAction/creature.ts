import { readActionFacts } from "../actionFacts.js";
import type { DnD5eEntityDetails, EntityAction } from "../entity.js";
import { PARALYZING_TENTACLES, PRINTED_ATTACK } from "./definitions.js";
import { printedRolls, useRoll } from "./rolls.js";
import { refused, refuse, useFingerprint, useWords } from "./source.js";
import type { BoundUse, UseBinding, UseDamagePart, UseRefusal, UseSource } from "./types.js";

export type UseCreature = Pick<DnD5eEntityDetails,
  "templateId" | "name" | "role" | "source" | "imported" | "locallyEdited" | "origin" | "traits" | "actions">;
type CreatureSource = Extract<UseSource, { kind: "creatureAction" }>;

const FEET = String.raw`\d+(?:/\d+)? (?:ft\.|feet\.?)`;
const DAMAGE = String.raw`(?:\d+ \(\d+d\d+(?: ?[+−-] ?\d+)?\)|\d+) [A-Z][a-z]+ damage`;
/**
 * The whole of an action that is one attack and its damage. Any other word is a rider, an alternative or a condition and
 * leaves it to the table: "with Advantage if", ", or 9 (3d4 + 2)", ", and the target has".
 */
const ONE_PRINTED_HIT = new RegExp(String.raw`^(?:Melee|Ranged|Melee or Ranged) Attack Roll: \+\d+(?: to hit)?, (?:reach|range) ${FEET}`
  + String.raw`(?: or range ${FEET})? Hit: ${DAMAGE}(?: plus ${DAMAGE})*\.$`);
/** "The target takes an extra 28 (8d6) Poison damage": something else on the block can raise a hit. */
const RAISES_DAMAGE = /\b(?:extra|additional)\b[^.]*\bdamage\b/i;

const actionText = (creature: UseCreature, action: EntityAction) =>
  useFingerprint(creature.name, creature.source, action.actionType, action.name, action.description);

function printedAttack(creature: UseCreature, action: EntityAction): { bonus: number; damage: UseDamagePart[] } | UseRefusal {
  const unsupported = refuse("unsupported", "Only an attack with nothing beside its printed damage is worked out. Use the attack and damage tools.");
  const text = useWords(action.description);
  // A bracket in the name is a recharge, a use count or a form, which nothing here can check.
  if (action.actionType !== "action" || /[({]/.test(action.name) || !ONE_PRINTED_HIT.test(text)) return unsupported;
  const { attack, hit, saves } = readActionFacts({ name: action.name, text });
  if (!attack || !hit || hit.alternatives.length || saves.length) return unsupported;
  const damage: UseDamagePart[] = [];
  for (const { type, dice, average } of hit.parts) {
    if (dice === undefined) {
      if (average === undefined) return unsupported;
      const flat = useRoll(0, 0, average);
      damage.push({ damageType: type, roll: flat, critical: flat, average });
      continue;
    }
    const printed = printedRolls(dice);
    // The two printed numbers must agree, or one of them is a mistake.
    if (!printed || printed.average !== average) return unsupported;
    damage.push({ damageType: type, ...printed });
  }
  const raising = [...creature.traits ?? [], ...(creature.actions ?? []).filter(other => other !== action)]
    .filter(entry => RAISES_DAMAGE.test(useWords(entry.description)));
  if (raising.length) return refuse("modified", `${raising.map(entry => entry.name).join(", ")} can change this damage. Use the attack and damage tools.`);
  return { bonus: attack.bonus, damage };
}

export function bindCreatureUse(creature: UseCreature, source: CreatureSource): UseBinding {
  if (creature.role === "pc") return refused("unsupported", "A character's actions are used from its sheet.");
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const found = (creature.actions ?? []).filter(action => action.actionType === source.section && same(action.name, source.name));
  if (!found.length) return refused("missing", "This action is no longer on the stat block.");
  if (found.length > 1) return refused("ambiguous", "The stat block has two actions with this name.");
  const [action] = found;
  if (!creature.imported) return refused("unverified", "Only an official stat block's actions are worked out.");
  if (creature.locallyEdited || (creature.origin !== undefined && creature.origin !== "imported")) {
    return refused("edited", "This stat block was edited, so its actions are left to the table.");
  }
  if (creature.source !== PRINTED_ATTACK.book) return refused("unsupported", "This book's stat blocks have not been reviewed.");

  const fingerprint = actionText(creature, action);
  const common = {
    source: { kind: "creatureAction", section: action.actionType, name: action.name },
    fingerprint, name: action.name, checkedBy: "record", actorTemplateId: creature.templateId, timing: "action",
    payment: { kind: "none" }, sheet: { kind: "none" },
  } as const satisfies Partial<BoundUse>;
  const reviewed = PARALYZING_TENTACLES;
  if (creature.name === reviewed.creature && action.name === reviewed.name) {
    if (fingerprint !== reviewed.text) return refused("edited", "This action does not read as the corrected printing does.");
    return { ok: true, use: {
      ...common, definition: { key: reviewed.key, revision: reviewed.revision }, applies: reviewed.applies,
      coverage: { status: "assisted", byHand: [...reviewed.byHand] },
      targeting: { who: "creature", max: 1, facts: ["range", "sight"] },
      resolution: { kind: "save", ability: reviewed.ability, dc: reviewed.dc, lasting: reviewed.lasting },
    } };
  }
  const attack = printedAttack(creature, action);
  if ("code" in attack) return { ok: false, refusal: attack };
  return { ok: true, use: {
    ...common, definition: { key: PRINTED_ATTACK.key, revision: PRINTED_ATTACK.revision }, applies: true,
    coverage: { status: "automated" }, targeting: { who: "creature", max: 1, facts: ["range"] },
    resolution: { kind: "attack", ...attack },
  } };
}
