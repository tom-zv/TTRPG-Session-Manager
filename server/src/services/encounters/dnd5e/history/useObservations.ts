import { noticeOf } from "shared/domain/encounters/dnd5e/combat/followUps.js";
import type { SpellRider } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { BoundUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import type { ResolvedStep } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { UseIntent } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { briefKey, singleKey } from "../oneAtATime.js";
import type { NewAction } from "./actionRecord.js";
import { deadKey, deathWardKey, printedReactionKeys } from "./dependencyKeys.js";

const riderKey = (name: SpellRider, id: number) => `linkEdit:${name}:${id}`;

/**
 * What a use rested on, besides what its events write. It is the same whether a target was hit or missed, saved or not,
 * and kept its temporary HP or not, so a correction that is refused later says nothing about that.
 */
export function useObservations({ rules, concentration, endsConcentration, brief, owner, briefSpellId = owner?.id, single, spends }: BoundUse, steps: readonly ResolvedStep[], { actor: { instanceId: actor }, source }: UseIntent, gm: boolean):
  Pick<NonNullable<NewAction["actionUse"]>, "observed" | "grantsTempHp"> {
  const read = new Set<string>();
  const write = new Set<string>();
  // Free, or holding what this ended, also when nobody was affected.
  if (concentration || endsConcentration) read.add(`concentration:${actor}`);
  // The one it took the place of, or that there was none.
  if (brief && briefSpellId !== undefined) read.add(briefKey(actor, briefSpellId));
  if (single !== undefined) read.add(singleKey(actor, single));
  if (spends === "reaction") for (const key of printedReactionKeys(actor)) read.add(key);
  // A later step rests on the cast that it belongs to.
  if (source.kind === "laterStep") {
    const notice = noticeOf(source);
    if (notice !== undefined) read.add(`followUp:${notice}`);
    if (source.moment !== "ends") read.add(`application:${source.applicationId}`);
  }
  const grantsTempHp = new Set<number>();
  for (const { step, test, rows } of steps) {
    const kinds = new Set(rules.steps.at(step)?.results.map(result => result.kind));
    const hurts = test?.kind === "hp" || kinds.has("damage") || kinds.has("heal") || kinds.has("tempHp") || kinds.has("life");
    if (test?.kind === "attack") read.add(riderKey("viciousMockery", actor));
    for (const { target: { instanceId: id }, damage, heal, tempHp, life } of rows) {
      if (hurts || damage.length || heal !== undefined || tempHp || life) read.add(`vitals:${id}`);
      // Neither reaches the dead.
      if (kinds.has("heal") || kinds.has("life") || heal !== undefined || life) read.add(deadKey(id));
      if (kinds.has("tempHp") || tempHp) {
        write.add(`vitals:${id}`);
        grantsTempHp.add(id);
      }
      if (test) for (const name of ["guidingBolt", "bladeWard"] as const) read.add(riderKey(name, id));
      if (life === "dead") read.add(deathWardKey(id));
      // A player acted on a friend in sight.
      if (!gm) read.add(`metadata:${id}`).add("settings:visibility");
    }
  }
  return { observed: { read: [...read], write: [...write] }, ...(grantsTempHp.size && { grantsTempHp: [...grantsTempHp] }) };
}
