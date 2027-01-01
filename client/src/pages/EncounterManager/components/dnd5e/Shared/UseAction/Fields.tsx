import { useLayoutEffect, useRef } from "react";
import { GiDiceSixFacesFive } from "react-icons/gi";
import type { UseResult, UseStep } from "shared/domain/dnd5e/useRules.js";
import type { Dice } from "shared/domain/encounters/dnd5e/useAction/amounts.js";
import { DAMAGE_TYPES } from "shared/domain/encounters/dnd5e/entityValidation.js";
import { Button } from "src/components/Button/Button.js";
import { AmountField } from "../AmountField.js";
import { parseAmount } from "../amount.js";
import { rollDie } from "../dice.js";
import { titleCase } from "../Effects/effectText.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import type { Form } from "./formState.js";
import s from "./UseAction.module.css";

const roll = ({ count, flat, min }: Dice, sides: number) => Math.max(min, Array.from({ length: count }, () => rollDie(sides)).reduce((sum, die) => sum + die, flat));

/** An amount rolled at the table. Typing the total is the way in, and the app rolls only when asked. */
export function AmountLine({ label, name = label, dice, note, value, change, children }: {
  label: string; name?: string; dice?: Dice; note?: string; value: string; change: (text: string) => void; children?: React.ReactNode;
}) {
  return <div className={s.amount}>
    <div className={s.identity}><strong>{label}</strong>{(dice || note) && <span>{[dice?.text, note].filter(Boolean).join(" · ")}</span>}</div>
    {children}
    <AmountField inline brief inputMode="numeric" enterKeyHint="next" data-amount placeholder="Total" aria-label={name}
      value={value} amount={parseAmount(value, true)} onChange={event => change(event.target.value)} />
    {dice && dice.count > 0 && [dice.sides, dice.orSides].flatMap(sides => {
      if (!sides) return [];
      const text = dice.orSides ? `${dice.count}d${sides}` : dice.text;
      return <Button key={sides} variant="ghost" size="sm" iconOnly={!dice.orSides} icon={<GiDiceSixFacesFive />} aria-label={`Roll ${name}, ${text}`} title={`Roll ${text}`}
        onClick={() => change(String(roll(dice, sides)))}>{dice.orSides && `d${sides}`}</Button>;
    })}
  </div>;
}

export function TypeSelect({ name = "Damage type", types = DAMAGE_TYPES, value, none, change }: {
  name?: string; types?: readonly string[]; value?: string; none?: string; change: (type?: string) => void;
}) {
  return <select aria-label={name} value={value ?? ""} onChange={event => change(event.target.value || undefined)}>
    <option value="" disabled={!none}>{none ?? "Type…"}</option>
    {types.map(type => <option key={type} value={type}>{titleCase(type)}</option>)}
  </select>;
}

export function resultLabel(result: UseResult): string {
  switch (result.kind) {
    case "damage": return result.damageTypes.length === 1 ? `${titleCase(result.damageTypes[0])} damage` : "Damage";
    case "heal": return "Healing";
    case "tempHp": return "Temporary HP";
    case "effect": return "Effect";
    case "end": return "Ends an effect";
    case "life": return result.becomes === "dead" ? "Death" : "Life";
    case "extraAction": return "One more action";
  }
}

/** What each mark of a test is called, in the order they are offered. */
export const MARKS: Record<NonNullable<UseStep["test"]>["kind"], { outcome: "landed" | "critical" | "resisted"; label: string }[]> = {
  attack: [{ outcome: "landed", label: "Hit" }, { outcome: "critical", label: "Crit" }, { outcome: "resisted", label: "Miss" }],
  save: [{ outcome: "landed", label: "Failed" }, { outcome: "resisted", label: "Saved" }],
  hp: [{ outcome: "landed", label: "Affected" }, { outcome: "resisted", label: "More HP" }],
};

/** Everyone who can be chosen, for where the board is out of reach. A press on the board does the same. It stays open until
 * Done, or until as many are chosen as the spell reaches. */
export function TargetList({ form: { targets, board, edit, raises, fits }, place, limit = null }: { form: Form; place: number; limit?: number | null }) {
  const list = useRef<HTMLDivElement>(null);
  // Whoever chose the last one here goes on from the button that opened the list.
  useLayoutEffect(() => {
    const { current } = list, step = current?.closest("section");
    return () => { if (current?.contains(document.activeElement)) step?.querySelector<HTMLElement>("[data-choose]")?.focus(); };
  }, []);
  const choose = (id: number, toggle: (id: number) => void, name: string, disabled?: boolean) => <button key={id} type="button" role="checkbox"
    aria-checked={targets.ids.includes(id)} disabled={disabled} onClick={() => {
      edit({ picking: targets.ids.includes(id) || targets.ids.length + 1 !== limit });
      toggle(id);
    }}>{name}</button>;
  return <div className={s.targets} ref={list} role="group" aria-label="Choose targets">
    {targets.members.filter(({ instanceId }) => fits(place, instanceId) || targets.ids.includes(instanceId)).map(member => choose(member.instanceId, targets.toggle, memberLabel(member, board.viewer.isGm), !targets.allows(member.instanceId)))}
    {raises(place) && targets.buried.map(member => choose(member.instanceId, targets.toggle, `${memberLabel(member, true)} · Grave`))}
  </div>;
}
