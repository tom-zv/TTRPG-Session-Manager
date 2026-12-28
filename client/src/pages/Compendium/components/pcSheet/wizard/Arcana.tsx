import { useState } from "react";
import { Button } from "src/components/Button/Button.js";
import { memoryLimit } from "shared/domain/encounters/dnd5e/pcWizard/cast.js";
import { Check, Group, NumberField, PaySlot, Use, type WizardPanel } from "./controls.js";
import styles from "./Wizard.module.css";

export function Conjurer({ panel }: { panel: WizardPanel }) {
  const { has, entry, pool, state } = panel;
  const [hp, change] = useState(30);
  const [swap, exchange] = useState(false);
  const split = state.cast?.options?.splinter;
  return <>
    <Group title="Benign Transposition">
      <Use panel={panel} feature="teleport" label={swap ? "Swap places" : "Teleport"}>
        <p>Bonus Action · within {has("distant") ? 60 : 30} ft.</p>
        <Check checked={swap} onChange={exchange}>Swap with a willing Medium or smaller creature</Check>
        {!swap && <p>Choose an unoccupied space you can see.</p>}
      </Use>
      {has("distant") && !!pool("teleport")?.spent && <PaySlot panel={panel} minimum={3} label="Restore teleport"
        action={slot => ({ kind: "recharge", feature: "teleport", slot })} />}
    </Group>
    {has("durable") && <Group title="Durable Summons">
      <p>Creatures created or summoned by a slotted Conjuration appear with temporary HP. While those remain they resist all damage except Force, Necrotic, Psychic and Radiant.</p>
      <NumberField label="Creature’s normal HP" min={1} value={hp} onChange={change} />
      {hp > 0 && <p>{split ? "Two spirits, each " + Math.floor(hp / 2) : hp} HP + {entry.level * 2} temporary HP.</p>}
      {has("focused") && <p>Damage can’t break your concentration on a Conjuration.</p>}
    </Group>}
    {has("splinter") && <Group title="Splintered Summons">
      <p>Choose two half-HP spirits in the cast options of a qualifying summon. They occupy separate spaces and share concentration.</p>
      {pool("splinter")?.spent ? <PaySlot panel={panel} minimum={5} label="Restore split"
        action={slot => ({ kind: "recharge", feature: "splinter", slot })} /> : <p>Ready</p>}
    </Group>}
  </>;
}

export function Enchanter({ panel }: { panel: WizardPanel }) {
  const { sheet, has, pool, state, run, dc, locked, intelligence } = panel;
  const [minutes, setMinutes] = useState(1);
  const active = state.memory;
  const spell = active && sheet.calculated.spells.find(row => row.id === active.spell);
  const limit = memoryLimit(spell, intelligence);
  return <>
    <Group title="Hypnotic Presence">
      <Use panel={panel} feature="hypnotic" label="Hypnotize">
        <p>Magic action · visible creature within 10 ft. that can see or hear you · Wisdom DC {dc}.</p>
        <p>On failure, Charmed and Incapacitated with Speed 0. Ends on damage, leaving range, loss of both sight and hearing, or after 1 minute.</p>
      </Use>
    </Group>
    {has("split") && <p>Split Enchantment · {pool("split")?.current} left. Choose an extra target when casting an eligible spell with a slot.</p>}
    {has("charm") && <Group title="Instinctive Charm">
      <Use panel={panel} feature="charm" label="Redirect hit · Reaction">
        <p>Visible attacker within 30 ft. · Wisdom DC {dc}. On failure, the attack misses you. Choose another target in reach if possible and reuse the attack roll.</p>
        {!pool("charm")?.current && <p>Restored by a slotted Enchantment or a Long Rest.</p>}
      </Use>
    </Group>}
    {has("memories") && <Group title="Alter Memories">
      {!active ? <p>Name a creature in the cast options of a slotted Enchantment that charms it.</p> : <>
        <p>{active.target} is unaware of the charm from {spell?.name}. {spell?.details?.duration}</p>
        {active.minutes === undefined ? <>
          <p>Magic action · Intelligence DC {dc}. On failure erase up to {limit} minutes within the spell’s duration.</p>
          <NumberField label="Minutes to forget" value={minutes} min={1} max={limit} onChange={setMinutes} />
          <div className={styles.row}>
            <Button disabled={locked || !Number.isInteger(minutes) || minutes < 1 || minutes > limit}
              onClick={() => void run({ kind: "memory", minutes }, "Memory altered.")}>Failed save · erase</Button>
            <Button disabled={locked} onClick={() => void run({ kind: "memory", minutes: 0 }, "Save succeeded.")}>Saved</Button>
          </div>
        </> : <p>{active.minutes ? active.minutes + " minutes forgotten." : "Save succeeded. Memory retained."}</p>}
        <Button variant="ghost" disabled={locked} onClick={() => void run({ kind: "endMemory" }, "Charm ended.")}>End charm</Button>
      </>}
    </Group>}
  </>;
}

const forms = [["normal", "Regular"], ["undead", "Regular · Undead"], ["skeleton", "Skeleton"], ["zombie", "Zombie"]] as const;

function DeathsMaster({ panel }: { panel: WizardPanel }) {
  const [dice, setDice] = useState(1);
  const [damage, setDamage] = useState(0);
  const [other, setOther] = useState(false);
  const count = Math.max(1, Math.ceil(dice / 2));
  return <Group title="Death’s Master · hold spellbook">
    <Use panel={panel} feature="deathsMaster" label="Bolster Undead">
      <p>Bonus Action · {panel.entry.level} temporary HP to Undead you created or summoned with Necromancy within 60 ft.</p>
    </Use>
    <strong>Extinguish Undead · visible Undead reduced to 0 HP</strong>
    <Check checked={other} onChange={setOther}>You don’t control this Undead</Check>
    {other && <PaySlot panel={panel} minimum={5} label="Extinguish · Reaction" action={slot => ({ kind: "extinguish", slot })} />}
    <NumberField label="Unspent Hit Dice" value={dice} onChange={setDice} />
    {Number.isFinite(count) && <>
      <NumberField label={"Roll " + count + "d6 · total"} value={damage} onChange={setDamage} min={count} max={count * 6} />
      <p>10 ft. Emanation · Dexterity DC {panel.dc}. {damage >= count && damage <= count * 6 &&
        ("Fail · " + damage + " Necrotic and no reactions until the start of the target’s next turn. Save · " + Math.floor(damage / 2) + " Necrotic.")}</p>
    </>}
  </Group>;
}

export function Necromancer({ panel }: { panel: WizardPanel }) {
  const { has, state, entry, sheet, locked, run, intelligence } = panel;
  const [hp, change] = useState(13);
  const [holding, hold] = useState(true);
  const cast = state.cast;
  const spell = sheet.calculated.spells.find(row => row.id === cast?.spell);
  const slot = cast?.slot && sheet.calculated.pools.find(row => row.id === cast.slot?.poolId)?.slotLevel;
  const live = sheet.context.authority.kind !== "persistent";
  return <>
    {has("harvest") && <Group title="Harvest Undead">
      <p>Reaction when damage makes you Bloodied above 0 HP. Reduce one visible Undead you control to 0 HP.</p>
      {live ? <p>Have the board restore {entry.level} HP to you.</p> :
        <Button disabled={!state.bloodied || locked} onClick={() => void run({ kind: "harvest" }, "Undead sacrificed. HP restored.")}>
          Sacrifice Undead · heal {Math.min(entry.level, sheet.vitals.maxHp - sheet.vitals.currentHp)} HP
        </Button>}
    </Group>}
    <Group title="Undead Familiar">
      {state.familiar && <p>{forms.find(([id]) => id === state.familiar)?.[1]} · trade one of your attacks for the familiar’s Reaction attack.</p>}
      {spell?.name.toLowerCase() === "find familiar" ? <div className={styles.row}>
        {forms.map(([form, label]) => <Button key={form} disabled={locked} aria-pressed={form === state.familiar}
          onClick={() => void run({ kind: "familiar", form }, label + " familiar chosen.")}>{label}</Button>)}
      </div> : <p>Cast Find Familiar in the spellbook to choose its form.</p>}
    </Group>
    <Group title="Undead Vitality">
      {slot && spell?.magic?.school === "necromancy" ? <p>{spell.name} · one visible Undead within 60 ft. can regain {slot + entry.level} HP.</p>
        : <p>A slotted Necromancy heals one visible Undead within 60 ft. by {entry.level} + slot level.</p>}
      {has("thralls") && <>
        <Check checked={holding} onChange={hold}>Holding my spellbook</Check>
        {holding && <>
          <NumberField label="Summoned Undead’s base HP" value={hp} min={1} onChange={change} />
          <p>Undead Thralls · {hp + intelligence + Math.floor(entry.level / 2)} current and maximum HP. Controlled Undead within 60 ft. add {Math.max(1, intelligence)} Necrotic per hit.</p>
          <p>Ignore Necrotic resistance with Wizard spells and features. Arcane Recovery also lowers Exhaustion by 1.</p>
        </>}
      </>}
    </Group>
    {holding && has("deathsMaster") && <DeathsMaster panel={panel} />}
  </>;
}
