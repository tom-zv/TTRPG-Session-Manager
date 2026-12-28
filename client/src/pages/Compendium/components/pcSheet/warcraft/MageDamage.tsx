import { useId, useState } from "react";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { MageAction, MageBurn, MageDamage, MageDefenses, MageElement } from "shared/DTO/pcSheets/warcraft.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { mageFeats } from "shared/domain/encounters/dnd5e/pcWarcraft/identity.js";
import { lastMageSpell } from "shared/domain/encounters/dnd5e/pcWarcraft/mage.js";
import { burningTarget, mageElements } from "shared/domain/encounters/dnd5e/pcWarcraft/mageDamage.js";
import { Button } from "src/components/Button/Button.js";
import { ignoreHeldEnter } from "../play/ReactionUse.js";
import { Check, Group, NumberField } from "../wizard/controls.js";
import styles from "../wizard/Wizard.module.css";

export interface MagePanel {
  sheet: PcSheet;
  locked: boolean;
  run: (action: MageAction) => Promise<boolean>;
}

const elementName: Record<MageElement, string> = { cold: "Cold", fire: "Fire", force: "Force" };

function Defenses({ value, set }: { value: MageDefenses; set: (next: MageDefenses) => void }) {
  return <div className={styles.row}>
    <Check checked={!!value.resistant} onChange={checked => set({ ...value, resistant: checked || undefined })}>Resistance</Check>
    <Check checked={!!value.vulnerable} onChange={checked => set({ ...value, vulnerable: checked || undefined })}>Vulnerability</Check>
    <Check checked={!!value.immune} onChange={checked => set({ ...value, immune: checked || undefined })}>Immunity</Check>
  </div>;
}

function Result({ damage }: { damage: MageDamage }) {
  const { amount, total, spell, element, target, defenses, ones, ignored, frostbite, burning } = damage;
  const steps = [
    target, spell, burning ? "Burning " + burning.length + "d4 (" + burning.join(", ") + ")" : amount + " rolled",
    ones && "+" + ones + " Force Adept", frostbite && "Frostbite +" + frostbite.join(" + "),
    defenses.immune ? "Immune" : [ignored ? "Resistance ignored" : defenses.resistant && "Resisted", defenses.vulnerable && "Vulnerable"].filter(Boolean).join(" · "),
  ];
  return <div role="status">
    <p><strong>{total} {elementName[element]} damage</strong></p>
    <p>{steps.filter(Boolean).join(" · ")}</p>
    <p>Use this total once. Target HP is unchanged.</p>
  </div>;
}

function Flame({ panel, flame }: { panel: MagePanel; flame: MageBurn }) {
  const [defenses, set] = useState<MageDefenses>({});
  const { locked, run } = panel;
  const { target, dice } = flame;
  return <Group title={target + " · " + dice + "d4 Fire each turn"}>
    <Defenses value={defenses} set={set} />
    <div className={styles.row}>
      <Button size="sm" disabled={locked} onKeyDown={ignoreHeldEnter}
        onClick={() => void run({ kind: "tick", target, ...defenses })}>Roll at start of turn</Button>
      <Button size="sm" disabled={locked} onClick={() => void run({ kind: "extinguish", target })}>Extinguished</Button>
    </div>
  </Group>;
}

type Option = { element: MageElement; at?: number; label: string };

function Hit({ panel, option }: { panel: MagePanel; option: Option }) {
  const { sheet, locked, run } = panel;
  const { element, at } = option;
  const [damage, change] = useState(NaN);
  const [ones, setOnes] = useState(0);
  const [target, name] = useState("");
  const [restrained, restrain] = useState(!at && element === "cold");
  const [already, existing] = useState(!at);
  const [dice, setDice] = useState(1);
  const [defenses, defend] = useState<MageDefenses>({});
  const list = useId();
  const flames = sheet.play.mage?.burning;
  const active = burningTarget(flames, target);
  const burning = element === "fire" && !active && already;
  const valid = Number.isInteger(damage) && damage > 0 && damage <= PC_LIMITS.amount &&
    (element !== "fire" || !!target.trim()) && (!burning || (Number.isInteger(dice) && dice > 0 && dice < PC_LIMITS.entries)) &&
    (element !== "force" || (Number.isInteger(ones) && ones >= 0 && ones <= damage));
  const resolve = () => void run({
    kind: "damage", element, at, amount: damage, target: target.trim() || undefined,
    ...(element === "force" && ones && { ones }), ...(restrained && { restrained: true }),
    ...(burning && { burning: dice }), ...defenses,
  }).then(ok => { if (ok) { change(NaN); setOnes(0); } });
  return <>
    {element === "fire" && <>
      <label className={styles.field}>Creature
        <input list={list} placeholder="Target name or number" value={target} maxLength={PC_LIMITS.label} onChange={event => name(event.target.value)} />
      </label>
      <datalist id={list}>{flames?.map(flame => <option key={flame.target} value={flame.target} />)}</datalist>
      {active ? <p>Already burning · {active.dice}d4. Fire damage adds 1d4.</p> : <>
        {at !== undefined && <Check checked={already} onChange={existing}>Already burning from another source</Check>}
        {burning && <NumberField label="Current burning d4s" min={1} max={PC_LIMITS.entries - 1} value={dice} onChange={setDice} />}
      </>}
    </>}
    <NumberField label={elementName[element] + " before defenses"} value={damage} onChange={change} min={1} max={PC_LIMITS.amount} />
    {element === "force" && <NumberField label="Force Adept · 1s to treat as 2s" value={ones} onChange={setOnes} max={damage || undefined} />}
    {element === "cold" && <Check checked={restrained} disabled={!at} onChange={restrain}>
      Restrained · Frostbite adds {sheet.calculated.proficiency}d4
    </Check>}
    {at && element !== "force" && <p>{elementName[element]} Mastery · this spell ignores Resistance.</p>}
    <Defenses value={defenses} set={defend} />
    <Button disabled={locked || !valid} onKeyDown={ignoreHeldEnter} onClick={resolve}>Resolve {elementName[element]} damage</Button>
  </>;
}

export function MageEffects({ panel }: { panel: MagePanel }) {
  const { sheet } = panel;
  const feats = mageFeats(sheet.build);
  const spell = lastMageSpell(sheet);
  const [choice, select] = useState("");
  const options: Option[] = mageElements(sheet).map(element => ({
    element, at: sheet.play.mageCast?.at, label: spell?.name + " · " + elementName[element],
  }));
  if (feats.frost) options.push({ element: "cold", label: "Other Cold · Restrained target" });
  if (feats.streak) options.push({ element: "fire", label: "Other Fire · already burning" });
  const option = options.find(row => row.label === choice) ?? options[0];
  const { damage, burning } = sheet.play.mage ?? {};
  return <>
    {option && <Group title="Damage">
      <label className={styles.field}>Damage source
        <select value={option.label} onChange={event => select(event.target.value)}>
          {options.map(row => <option key={row.label}>{row.label}</option>)}
        </select>
      </label>
      <Hit panel={panel} option={option} key={option.label} />
    </Group>}
    {damage && <Result damage={damage} />}
    {feats.clearcasting && !options.some(row => row.element === "force") && <p>Force Adept · after casting a Force spell, choose how many rolled 1s to treat as 2s.</p>}
    {feats.frost && !options.some(row => row.at && row.element === "cold") && <p>Cold spells ignore Resistance. Frostbite also works with other Cold damage.</p>}
    {feats.streak && <>
      <p>Fire spells ignore Resistance and ignite creatures. More Fire damage increases burning by 1d4.</p>
      {!!burning?.length && <p>The fire goes out when doused, submerged or smothered. A burning creature can use its action to fall Prone and roll.</p>}
      {burning?.map(row => <Flame key={row.target} panel={panel} flame={row} />)}
    </>}
  </>;
}
