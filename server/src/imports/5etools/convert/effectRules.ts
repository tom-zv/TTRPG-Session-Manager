import type { EffectDuration, EffectEnding, EffectRules, EffectSave } from "shared/DTO/effects/types.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import { DAMAGE_TYPE_NAMES, DEFENSE_MODES, type SpeedChange, type Movement, type ArmorAdd, type AttackKind, type DefenseChange, type GrowingAmount, type HitAmount, type HitChange, type HitPointChange, type RollChange, type StatChange } from "shared/domain/dnd5e/statChange.js";

export function minutes(count: number): EffectDuration {
  return { kind: "minutes", count, anchor: "source", boundary: "start" };
}

export function next(anchor: "source" | "target", boundary: "start" | "end"): EffectDuration {
  return { kind: "nextTurn", anchor, boundary };
}

export const manual: EffectDuration = { kind: "manual" };

export function impose(...names: StandardCondition[]): Pick<EffectRules, "conditions"> {
  return { conditions: names.map(name => ({ name })) };
}

/** Every damage type, without those named. */
export const allBut = (...types: string[]) => DAMAGE_TYPE_NAMES.filter(type => !types.includes(type));
export const WEAPON_DAMAGE = ["bludgeoning", "piercing", "slashing"];

/** What the effect changes in numbers. Without anything, for a part that lies on somebody else. */
export const change = (...changes: StatChange[]): Pick<EffectRules, "changes"> => ({ changes });
export const ac = (amount: ArmorAdd["amount"], more: Pick<ArmorAdd, "when" | "group" | "needs" | "reach"> = {}): ArmorAdd => ({ kind: "add", to: "ac", amount, ...more });

type HitLimit = NonNullable<HitChange["only"]>;
type HitMore = { with?: readonly NonNullable<HitLimit["with"]>[number][]; abilities?: HitLimit["abilities"]; reach?: HitLimit["reach"] } & Pick<HitChange, "when" | "of">;
export const WEAPON = ["meleeWeapon", "rangedWeapon"] as const satisfies AttackKind[];
export const HANDS = [...WEAPON, "unarmed"] as const;
export const MELEE = ["meleeWeapon", "unarmed", "meleeSpell"] as const satisfies AttackKind[];
/** Every attack, and spells that ask for no attack roll too. */
export const ANY_DAMAGE = [...HANDS, "spell"] as const;

/** "1d6", "-1d4" or a number. */
const amountOf = (amount: string | number | HitAmount): HitAmount => {
  if (typeof amount !== "string") return amount;
  const [count, sides] = amount.split("d").map(Number);
  return { count, sides };
};
export const rollBonus = (to: RollChange["to"], amount: string | HitAmount, more?: Pick<RollChange, "when" | "only" | "group" | "reach">): RollChange =>
  ({ kind: "add", to, amount: amountOf(amount), ...more });
export const cover = (amount: 2 | 5, reach?: number) => [
  ac(amount, { group: "cover", ...(reach && { reach }) }),
  rollBonus("save", amount, { group: "cover", only: { abilities: ["dex"] }, ...(reach && { reach }) }),
];
const changed = (to: HitChange["to"], amount: string | number | HitAmount, type: string | readonly string[] | undefined, { with: kinds, abilities, reach, ...more }: HitMore = {}): HitChange => ({
  kind: "add", to, amount: amountOf(amount), ...(typeof type === "string" ? { type } : type && { types: [...type] }),
  ...((kinds || abilities || reach) && { only: { ...(kinds && { with: [...kinds] }), ...(abilities && { abilities }), ...(reach && { reach }) } }), ...more,
});
/** What the effect adds to attack rolls. */
export const toHit = (amount: string | number | HitAmount, more?: HitMore) => changed("attack", amount, undefined, more);
/** What it adds to damage rolls. Several types: one of them. None: more of what the attack deals. */
export const extra = (amount: string | number | HitAmount, type?: string | readonly string[], more?: HitMore) => changed("damage", amount, type, more);
/** The Hit Point maximum, and current Hit Points with it unless the text leaves them alone. */
export const maximum = (amount: HitPointChange["amount"], current = true): HitPointChange => ({ kind: "add", to: "hpMax", amount, ...(current && { current: true }) });
/** The same number on both, for one weapon. */
export const enchanted = (amount: number | HitAmount) => [toHit(amount, { with: ["this"] }), extra(amount, undefined, { with: ["this"] })];
export const growing = (by: GrowingAmount["by"], ...steps: [from: number, amount: string | number][]): GrowingAmount =>
  ({ by, steps: steps.map(([from, amount]) => [from, amountOf(amount) as GrowingAmount["steps"][number][1]]) });

/** What the effect defends against, and what it changes beside that. */
export function defend(rows: Partial<Record<DefenseChange["mode"], readonly string[]>> = {}, ...more: StatChange[]): Pick<EffectRules, "changes"> {
  return change(...more, ...DEFENSE_MODES.flatMap(mode => (rows[mode] ?? []).map(value => ({ kind: "defense" as const, mode, value }))));
}

export function repeat(ability: EffectSave["ability"], boundary: EffectSave["boundary"] = "end",
  onSuccess: EffectSave["onSuccess"] = "endRecipient", onFailure: EffectSave["onFailure"] = "continue"): Pick<EffectRules, "saves"> {
  return { saves: [{ ability, anchor: "target", boundary, dc: { kind: "sourceDC" }, onSuccess, onFailure }] };
}

export function remind(text: string, context: "active" | "apply" | "start" | "end" | "damage" = "active"): { reminders: NonNullable<EffectRules["reminders"]> } {
  return { reminders: [{ context, text }] };
}

/** The victim state of a concentration effect ends when the caster's concentration does. */
export function whileConcentrating(): Pick<EffectRules, "endsWhen"> {
  return { endsWhen: ["sourceConcentrationEnds"] };
}

/** A grapple held by a creature ends when it dies or becomes incapacitated (the Grappled condition rule). */
export const grappleEndings: EffectEnding[] = ["sourceDead", "sourceIncapacitated"];

export const pace = (amount: number | GrowingAmount, mode?: Movement): SpeedChange =>
  ({ kind: "add", to: "speed", amount, ...(mode && { only: { modes: [mode] } }) });
export const grantSpeed = (mode: Movement, amount: number | "walk" | "walk x2", hover?: true): SpeedChange =>
  ({ kind: "gives", to: "speed", mode, amount, ...(hover && { hover }) });
export const scaleSpeed = (by: 0.5 | 2, mode?: Movement): SpeedChange =>
  ({ kind: "times", to: "speed", by, ...(mode && { only: { modes: [mode] } }) });
export const speedLimit = (amount: number, condition?: "charmed" | "stunned"): SpeedChange =>
  ({ kind: "atMost", to: "speed", amount, ...(condition && { while: condition }) });
export const gaseous: SpeedChange[] = [
  grantSpeed("fly", 10, true),
  { kind: "atMost", to: "speed", amount: 10, only: { modes: ["fly"] } },
  { kind: "atMost", to: "speed", amount: 0, only: { modes: ["walk", "climb", "swim", "burrow"] } },
];
