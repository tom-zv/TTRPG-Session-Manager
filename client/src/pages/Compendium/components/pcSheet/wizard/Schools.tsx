import { useState } from "react";
import { Button } from "src/components/Button/Button.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { divinationSlots, slottedCast } from "shared/domain/encounters/dnd5e/pcWizard/cast.js";
import { wardMaximum, wardPool } from "shared/domain/encounters/dnd5e/pcWizard/pools.js";
import type { WizardEye } from "shared/DTO/pcSheets/wizard.js";
import { Check, Group, NumberField, PaySlot, Use, type WizardPanel } from "./controls.js";
import styles from "./Wizard.module.css";

function WardDamage({ panel, remaining }: { panel: WizardPanel; remaining: number }) {
  const { locked, run, sheet, has } = panel;
  const [amount, change] = useState(0);
  const [resisted, resist] = useState(false);
  const [vulnerable, expose] = useState(false);
  const [immune, prevent] = useState(false);
  const [project, share] = useState(false);
  const live = sheet.context.authority.kind !== "persistent";
  const incoming = (resisted ? Math.floor(amount / 2) : amount) * (vulnerable ? 2 : 1);
  const absorbed = Math.min(incoming, remaining);
  const taken = immune ? 0 : incoming - absorbed;
  const valid = Number.isInteger(amount) && incoming > 0 && incoming <= PC_LIMITS.amount;
  const wardOnly = live || project || immune;
  const apply = async () => {
    if (!valid) return;
    if (wardOnly) await run({ kind: project ? "projectWard" : "absorb", amount: incoming },
      absorbed + " absorbed. " + (project ? "Ally" : "You") + " take " + taken + (live ? " on the board." : "."));
    else await panel.damage(incoming);
    change(0);
  };
  return <Group title="Absorb damage">
    {has("projectedWard") && <Check checked={project} onChange={share}>Projected Ward · Reaction for a visible creature within 30 ft.</Check>}
    <NumberField label="Damage before defenses" value={amount} onChange={change} max={PC_LIMITS.amount} />
    <div className={styles.row}>
      <Check checked={resisted} onChange={resist}>{!project && has("spellResistance") ? "Spell damage or Resistance" : "Resistance"}</Check>
      <Check checked={vulnerable} onChange={expose}>Vulnerability</Check>
      <Check checked={immune} onChange={prevent}>Immunity after ward</Check>
    </div>
    {valid && <p aria-live="polite">{absorbed} absorbed · {remaining - absorbed} ward HP left · {taken} damage {project ? "for ally" : "for you"}</p>}
    {wardOnly && taken > 0 && <p>Apply the remaining {taken} to {project ? "the protected creature" : "your combatant"} on the board.</p>}
    <Button disabled={locked || !valid || (wardOnly && !absorbed)} onClick={() => void apply()}>
      {wardOnly ? "Spend ward HP only" : "Apply to ward and HP"}
    </Button>
  </Group>;
}

export function Abjurer({ panel }: { panel: WizardPanel }) {
  const { sheet, state, entry, has, pool, intelligence, run, locked } = panel;
  const ward = wardPool(sheet, entry);
  const cast = state.cast && sheet.calculated.spells.find(row => row.id === state.cast?.spell);
  const create = !ward && !!pool("ward")?.current && !state.cast?.triggered && slottedCast(sheet, state) && cast?.magic?.school === "abjuration";
  return <>
    {has("ward") && <Group title={"Arcane Ward · " + (ward ? ward.current + " / " + ward.capacity + " HP" : wardMaximum(entry, intelligence) + " HP on creation")}>
      {ward ? <p>A slotted Abjuration restores twice its slot level. {sheet.context.authority.kind === "live"
        ? "On the board, spend ward HP here first. Report only the damage left over."
        : "Damage to this sheet spends the ward before temporary HP."}</p>
        : <p>Cast an Abjuration with a spell slot to create your ward. It lasts until your next Long Rest.</p>}
      {create && <Button disabled={locked} onClick={() => void run({ kind: "resolveWard" }, "Arcane Ward created.")}>Create ward from {cast.name}</Button>}
      {!!ward?.spent && <PaySlot panel={panel} minimum={1} label="Recharge ward" amount={rank => "+" + Math.min(ward.spent, rank * 2) + " HP"}
        action={slot => ({ kind: "fuelWard", slot })} />}
    </Group>}
    {ward && ward.current > 0 && <WardDamage panel={panel} remaining={ward.current} />}
    {has("spellBreaker") && <Group title="Spell Breaker">
      <p>Dispel Magic as a Bonus Action · Intelligence check {intelligence + sheet.calculated.proficiency >= 0 && "+"}{intelligence + sheet.calculated.proficiency} with proficiency.</p>
      <p>After Counterspell or Dispel Magic, resolve the result here to recover a failed slot.</p>
    </Group>}
    {has("spellResistance") && <p>Spell Resistance · Advantage on saves against spells. Halve damage from spells.</p>}
  </>;
}

function Portent({ panel }: { panel: WizardPanel }) {
  const { state, pool, locked, run } = panel;
  const counter = pool("portent");
  const [rolls, record] = useState<number[]>(state.portent ?? []);
  const [editing, edit] = useState(!state.portent);
  if (!counter) return null;
  const complete = Array.from({ length: counter.capacity }, (_, index) => rolls[index] ?? Number.NaN);
  const valid = complete.every(value => Number.isInteger(value) && value >= 1 && value <= 20);
  const save = async () => {
    if (valid && await run({ kind: "recordPortent", rolls: complete }, "Portents recorded.")) edit(false);
  };
  return <Group title={(panel.has("greaterPortent") ? "Greater Portent" : "Portent") + " · " + counter.current + " left"}>
    <p>Replace your own or a visible creature’s D20 Test before the roll. Once per turn.</p>
    {editing && !counter.spent ? <>
      <p>Record physical dice here. The sheet rolls new portents on a Long Rest.</p>
      <div className={styles.row}>
        {complete.map((roll, index) => <NumberField key={index} label={"d20 #" + (index + 1)} min={1} max={20}
          value={roll} onChange={value => record(complete.with(index, value))} />)}
      </div>
      <Button disabled={!valid || locked} onClick={() => void save()}>Save rolls</Button>
    </> : <div className={styles.row}>
      {state.portent?.map((roll, index) => <Button key={index} disabled={locked || !!state.usedThisTurn || index >= counter.current}
        onClick={() => void run({ kind: "portent", index }, "Use " + roll + " instead of rolling.")}>
        {index >= counter.current ? "Used " : "Use "}{roll}
      </Button>)}
      {!counter.spent && <Button variant="ghost" onClick={() => edit(true)}>Record my dice</Button>}
    </div>}
  </Group>;
}

const sights: [WizardEye, string][] = [["darkvision", "Darkvision 120 ft."], ["comprehension", "Read any language"], ["invisibility", "See Invisibility"]];

export function Diviner({ panel }: { panel: WizardPanel }) {
  const { sheet, state, has, locked, pool, run } = panel;
  const cast = state.cast;
  const spell = sheet.calculated.spells.find(row => row.id === cast?.spell);
  const restore = cast && slottedCast(sheet, state) && !cast.triggered && !cast.options?.restore && spell?.magic?.school === "divination"
    ? divinationSlots(sheet, cast.rank) : [];
  return <>
    <Portent panel={panel} />
    {has("expertDivination") && <Group title="Expert Divination">
      {restore.length > 0 ? <div className={styles.row}>
        {restore.map(slot => <Button key={slot.id} disabled={locked} onClick={() => void run({ kind: "restore", slot: slot.id }, slot.label + " restored.")}>
          Restore {slot.label}
        </Button>)}
      </div> : <p>Use a level 2+ slot for a Divination to restore one lower slot, up to level 5.</p>}
    </Group>}
    {has("thirdEye") && <Group title="The Third Eye">
      {state.eye ? <p>{sights.find(([key]) => key === state.eye)?.[1]} until the start of your next rest.</p> :
        <div className={styles.row}>{sights.map(([sight, label]) =>
          <Button key={sight} disabled={locked || !pool("thirdEye")?.current} onClick={() => void run({ kind: "eye", sight }, label + " active.")}>{label}</Button>)}</div>}
      {state.eye === "invisibility" && (state.seeInvisible ?
        <Button disabled={locked} onClick={() => void run({ kind: "endSight" }, "See Invisibility ended.")}>End See Invisibility</Button>
        : <Button disabled={locked} onClick={() => void run({ kind: "seeInvisible" }, "See Invisibility cast for one hour.")}>Cast See Invisibility · no slot</Button>)}
    </Group>}
  </>;
}

export function Evoker({ panel }: { panel: WizardPanel }) {
  const { sheet, has, intelligence, state, entry } = panel;
  const [damage, setDamage] = useState(0);
  const [rolling, setRolling] = useState(8);
  const [sides, setSides] = useState(6);
  const [level, setLevel] = useState(1);
  const [bonus, add] = useState(false);
  const extra = bonus && has("empoweredEvocation") ? intelligence : 0;
  const total = Math.max(0, Math.trunc(damage || 0) + extra);
  return <>
    <Group title="Potent Cantrip">
      <NumberField label="Damage rolled" value={damage} onChange={setDamage} />
      {has("empoweredEvocation") && <Check checked={bonus} onChange={add}>Wizard Evocation · add Intelligence ({intelligence}) to one damage roll</Check>}
      <p aria-live="polite">{total} damage · {Math.floor(total / 2)} damage on a miss or successful save. Other cantrip effects don’t apply.</p>
    </Group>
    {has("sculpt") && <Group title="Sculpt Spells">
      <NumberField label="Evocation spell level" value={level} min={0} max={9} onChange={setLevel} />
      {Number.isInteger(level) && level >= 0 && level <= 9 && <p>Protect up to {level + 1} visible creatures. They save automatically and take no damage in place of half.</p>}
    </Group>}
    {has("overchannel") && <Group title={"Overchannel · " + (state.overchannel ?? 0) + " used since Long Rest"}>
      <p>Choose Overchannel when casting a damaging {entry.origin.name} spell with a level 1–5 slot. Maximize damage this turn.</p>
      <div className={styles.row}>
        <NumberField label="Dice" value={rolling} min={1} max={100} onChange={setRolling} />
        <label className={styles.field}>Die size
          <select value={sides} onChange={event => setSides(Number(event.target.value))}>
            {[4, 6, 8, 10, 12, 20].map(n => <option key={n} value={n}>d{n}</option>)}
          </select>
        </label>
      </div>
      {Number.isInteger(rolling) && rolling > 0 && rolling <= 100 && <p>{rolling}d{sides} → {rolling * sides} before modifiers</p>}
      <p>{state.overchannel ? "Next use · " + (state.overchannel + 1) + "d12 Necrotic per slot level." : "First use has no backlash."}</p>
      {state.cast?.backlash && <strong>{state.cast.backlash} backlash · {sheet.context.authority.kind === "persistent" ? "already applied" : "apply this amount on the encounter board"}</strong>}
    </Group>}
  </>;
}

function MakeReal({ panel, index }: { panel: WizardPanel; index: number }) {
  const [name, setName] = useState("");
  const { state, sheet, locked, run } = panel;
  const current = state.illusions?.[index];
  const spell = sheet.calculated.spells.find(row => row.id === current?.spell);
  if (!current || !spell) return null;
  return <Group title={spell.name}>
    {current.object ? <p>{current.object} is real for one minute. It can’t cause damage or conditions.</p> :
      <label className={styles.field}>One inanimate, nonmagical object in the illusion
        <input value={name} maxLength={PC_LIMITS.label} onChange={event => setName(event.target.value)} />
      </label>}
    <div className={styles.row}>
      {!current.object && <Button disabled={!name.trim() || locked} onClick={() =>
        void run({ kind: "solid", object: name.trim(), index }, "Object made real for one minute.")}>Make real · Bonus Action</Button>}
      <Button variant="ghost" disabled={locked} onClick={() => void run({ kind: "endIllusion", index }, "Illusion cleared.")}>End illusion</Button>
    </div>
  </Group>;
}

export function Illusionist({ panel }: { panel: WizardPanel }) {
  const { state, pool, spells, has } = panel;
  const [hp, setHp] = useState(30);
  const [distance, setDistance] = useState(30);
  const summons = spells.filter(spell => spell.freeUsePoolId && /^summon (beast|fey)$/i.test(spell.name));
  return <>
    {has("illusorySelf") && <Group title="Illusory Self">
      <Use panel={panel} feature="illusorySelf" label="Turn a hit into a miss · Reaction" />
      {!!pool("illusorySelf")?.spent && <PaySlot panel={panel} minimum={2} label="Restore Illusory Self" action={slot => ({ kind: "recharge", feature: "illusorySelf", slot })} />}
    </Group>}
    {has("reality") && <Group title="Illusory Reality">
      {state.illusions?.length ? state.illusions.map((row, index) => <MakeReal key={row.spell + index} panel={panel} index={index} />) :
        <p>After casting an Illusion with a slot, return while it lasts to make one object real.</p>}
    </Group>}
    {has("phantasmal") && <Group title="Phantasmal Creatures">
      {summons.map(spell => <p key={spell.id}>{spell.name} · {panel.sheet.calculated.pools.find(row => row.id === spell.freeUsePoolId)?.current ? "free Illusion ready" : "free use spent"}</p>)}
      <NumberField label="Spirit’s full HP" value={hp} onChange={setHp} />
      <p>Free casting · {Math.floor((hp || 0) / 2)} HP. With a slot, keep full HP and choose the school.</p>
    </Group>}
    <Group title="Improved Illusions">
      <NumberField label="Printed range in feet" value={distance} onChange={setDistance} />
      <p>{distance >= 10 ? distance + 60 : distance || 0} ft. · verbal component optional. Minor Illusion can use a Bonus Action and combine sound with an image.</p>
    </Group>
  </>;
}
