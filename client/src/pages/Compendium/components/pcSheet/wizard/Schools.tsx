import { rollText } from "shared/domain/dnd5e/rollNumbers.js";
import { proficientCheck } from "shared/domain/encounters/dnd5e/pcRolls.js";
import { useState } from "react";
import { Button } from "src/components/Button/Button.js";
import { divinationSlots } from "shared/domain/encounters/dnd5e/pcWizard/cast.js";
import { portentDice, wardMaximum, wardPool } from "shared/domain/encounters/dnd5e/pcWizard/pools.js";
import { Group, NumberField, PaySlot, signed, usesLeft, type WizardPanel } from "./controls.js";
import styles from "./Wizard.module.css";

export function Abjurer({ panel }: { panel: WizardPanel }) {
  const { sheet, entry, has, pool, intelligence, run, locked } = panel;
  const ward = wardPool(sheet, entry);
  const live = sheet.context.authority.kind === "live";
  return <>
    {has("ward") && <Group title={"Arcane Ward · " + (ward ? ward.current + " / " + ward.capacity + " HP" : wardMaximum(entry, intelligence) + " HP on creation")}>
      {ward ? <p>A slotted Abjuration restores twice its slot level. {live
        ? "On the board, spend the Arcane Ward HP counter first. Report only the damage left over."
        : "Damage to this sheet spends the ward before temporary HP."}</p>
        : <p>Cast an Abjuration with a spell slot to create your ward. It lasts until your next Long Rest.</p>}
      {has("projectedWard") && <p>Projected Ward · Reaction. The ward takes the damage of a visible creature within 30 ft.</p>}
      {!ward && !!pool("ward")?.current && <Button disabled={locked} onClick={() => void run({ kind: "resolveWard" }, "Arcane Ward created.")}>Create ward</Button>}
      {!!ward?.spent && <PaySlot panel={panel} minimum={1} label="Recharge ward" amount={rank => "+" + Math.min(ward.spent, rank * 2) + " HP"}
        action={slot => ({ kind: "fuelWard", slot })} />}
    </Group>}
    {has("spellBreaker") && <Group title="Spell Breaker">
      <p>Dispel Magic as a Bonus Action · Intelligence check {rollText(proficientCheck(sheet.calculated, "int"))} with proficiency.</p>
      <p>Counterspell or Dispel Magic that fails to stop a spell does not spend its slot. Give the slot back on its counter.</p>
    </Group>}
    {has("spellResistance") && <p>Spell Resistance · Advantage on saves against spells. Halve damage from spells.</p>}
  </>;
}

function Portent({ panel }: { panel: WizardPanel }) {
  const { state, locked, run } = panel;
  const dice = portentDice(panel.sheet, panel.entry);
  const [rolls, record] = useState<number[]>(state.portent ?? []);
  const [editing, edit] = useState(!state.portent);
  if (!dice) return null;
  const { count, left, pool } = dice;
  const complete = Array.from({ length: count }, (_, index) => rolls[index] ?? Number.NaN);
  const valid = complete.every(value => Number.isInteger(value) && value >= 1 && value <= 20);
  const save = async () => {
    if (valid && await run({ kind: "recordPortent", rolls: complete }, "Portents recorded.")) edit(false);
  };
  return <Group title={(panel.has("greaterPortent") ? "Greater Portent" : "Portent") + " · " + left + " left"}>
    <p>Replace your own or a visible creature’s D20 Test before the roll. Once per turn.</p>
    {editing && !pool.spent ? <>
      <p>Record physical dice here. The sheet rolls new portents on a Long Rest.</p>
      <div className={styles.row}>
        {complete.map((roll, index) => <NumberField key={index} label={"d20 #" + (index + 1)} min={1} max={20}
          value={roll} onChange={value => record(complete.with(index, value))} />)}
      </div>
      <Button disabled={!valid || locked} onClick={() => void save()}>Save rolls</Button>
    </> : <div className={styles.row}>
      {state.portent?.map((roll, index) => <Button key={index} disabled={locked || index >= left}
        onClick={() => void run({ kind: "portent", index }, "Use " + roll + " instead of rolling.")}>
        {index >= left ? "Used " : "Use "}{roll}
      </Button>)}
      {!pool.spent && <Button variant="ghost" onClick={() => edit(true)}>Record my dice</Button>}
    </div>}
  </Group>;
}

export function Diviner({ panel }: { panel: WizardPanel }) {
  const { sheet, has, locked, pool, run } = panel;
  const restore = divinationSlots(sheet);
  return <>
    <Portent panel={panel} />
    {has("expertDivination") && <Group title="Expert Divination">
      <p>A Divination cast with a level 2+ slot restores one lower slot, up to level 5.</p>
      <div className={styles.row}>
        {restore.map(slot => <Button key={slot.id} disabled={locked} onClick={() => void run({ kind: "restore", slot: slot.id }, slot.label + " restored.")}>
          Restore {slot.label}
        </Button>)}
      </div>
    </Group>}
    {has("thirdEye") && <Group title={"The Third Eye" + usesLeft(pool("thirdEye"))}>
      <p>Until your next rest, one of Darkvision 120 ft., reading any language, or See Invisibility without a slot.</p>
    </Group>}
  </>;
}

export function Evoker({ panel }: { panel: WizardPanel }) {
  const { has, intelligence, state, entry } = panel;
  const used = state.overchannel ?? 0;
  return <>
    <Group title="Potent Cantrip">
      <p>A cantrip that misses or is saved against still deals half damage. Its other effects don’t apply.</p>
    </Group>
    {has("empoweredEvocation") && <p>Empowered Evocation · {signed(intelligence)} to one damage roll of a Wizard Evocation.</p>}
    {has("sculpt") && <p>Sculpt Spells · protect 1 + spell level visible creatures. They save automatically and take no damage in place of half.</p>}
    {has("overchannel") && <Group title={"Overchannel · " + used + " used since Long Rest"}>
      <p>Choose Overchannel when casting a damaging {entry.origin.name} spell with a level 1–5 slot. Maximize damage this turn.</p>
      <p>{used ? "Next use · " + (used + 1) + "d12 Necrotic damage to you per slot level." : "First use has no backlash."}</p>
    </Group>}
  </>;
}

export function Illusionist({ panel }: { panel: WizardPanel }) {
  const { pool, spells, has, sheet } = panel;
  const summons = spells.filter(spell => spell.freeUsePoolId && /^summon (beast|fey)$/i.test(spell.name));
  return <>
    {has("illusorySelf") && <Group title={"Illusory Self · Reaction" + usesLeft(pool("illusorySelf"))}>
      <p>Turn a hit against you into a miss.</p>
      {!!pool("illusorySelf")?.spent && <PaySlot panel={panel} minimum={2} label="Restore Illusory Self" action={slot => ({ kind: "recharge", feature: "illusorySelf", slot })} />}
    </Group>}
    {has("reality") && <Group title="Illusory Reality">
      <p>Bonus Action · one inanimate, nonmagical object in a slotted Illusion is real for one minute. It can’t cause damage or conditions.</p>
    </Group>}
    {has("phantasmal") && <Group title="Phantasmal Creatures">
      {summons.map(spell => <p key={spell.id}>{spell.name} · {sheet.calculated.pools.find(row => row.id === spell.freeUsePoolId)?.current ? "free Illusion ready" : "free use spent"}</p>)}
      <p>A free casting is an Illusion and its spirit has half its HP. With a slot, keep full HP and choose the school.</p>
    </Group>}
    <Group title="Improved Illusions">
      <p>+60 ft. on a range of 10 ft. or more · verbal component optional. Minor Illusion can use a Bonus Action and combine sound with an image.</p>
    </Group>
  </>;
}
