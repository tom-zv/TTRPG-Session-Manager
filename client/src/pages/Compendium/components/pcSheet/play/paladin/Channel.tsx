import { useState } from "react";
import { GROUP_CHANNELS, type PaladinTarget } from "shared/DTO/pcSheets/paladin.js";
import { paladinMagic } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { attackWeapons } from "shared/domain/encounters/dnd5e/pcPaladin/armory.js";
import { healingSelf } from "shared/domain/encounters/dnd5e/pcPaladin/healing.js";
import { paladinPool } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { PALADIN_TRAITS } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { Amount, Commit, Name, Roll, Toggle, type Controls } from "./controls.js";
import { ActiveGroups, ChannelTargets } from "./ChannelTargets.js";
import { Target, Targets } from "./Targets.js";
import styles from "./Paladin.module.css";

const choices = ["sense", "beacon", "athlete", "peace", "sacredWeapon", "vow", "guided", "tide", ...GROUP_CHANNELS] as const;
type Choice = typeof choices[number];

function Tide({ controls }: { controls: Controls }) {
  const [rolled, setRolled] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [include, setInclude] = useState(false);
  const [targets, setTargets] = useState<PaladinTarget[]>([]);
  const { sheet } = controls;
  return <>
    <p>Choose Bloodied creatures within 30 ft. who can hear you.</p>
    <Toggle checked={include} change={setInclude}>Include me · {sheet.vitals.currentHp}/{sheet.vitals.maxHp} HP</Toggle>
    <Targets label="recipient" range={30} targets={targets} change={next => { setTargets(next); setConfirmed(false); }} />
    <Toggle checked={confirmed} change={setConfirmed}>All recipients have half HP or less and can hear me</Toggle>
    <Roll label="Healing die" sides={6} value={rolled} change={setRolled} />
    {rolled && <p>Each regains {Math.max(1, Number(rolled) + sheet.calculated.abilities.cha.modifier)} HP.</p>}
    <Commit controls={controls} action={{ kind: "tide", rolled: Number(rolled), targets, confirmed, ...(include && { self: healingSelf(sheet) }) }}
      issue={!rolled ? "Roll a d6." : targets.some(target => !target.name.trim()) ? "Name each recipient." : undefined}
      onDone={() => { setConfirmed(false); setRolled(""); }}>
      Turn the Tide · Bonus action
    </Commit>
  </>;
}

function ChannelForm({ controls, rule }: { controls: Controls; rule: Choice }) {
  const { paladin, sheet, state } = controls;
  const [target, setTarget] = useState({ name: "", feet: 5 });
  const [value, setValue] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [transfer, setTransfer] = useState(false);
  const weapons = rule === "sacredWeapon" ? attackWeapons(sheet, paladin).filter(row => !row.ranged && !row.unarmed) : [];
  const [weaponId, setWeaponId] = useState(weapons[0]?.id ?? "");
  const selected = weapons.find(row => row.id === weaponId);
  const prior = state.effects?.vow;
  const reset = () => { setConfirmed(false); setTransfer(false); setTarget({ name: "", feet: 5 }); setValue(""); };
  switch (rule) {
    case "sense": return <>
      <p>Locate Celestials, Fiends, Undead and sacred or desecrated sites and objects within 60 ft. for 10 minutes or until Incapacitated.</p>
      <Commit controls={controls} action={{ kind: rule }}>Divine Sense · Bonus action</Commit>
    </>;
    case "beacon": return <>
      <p>For 1 minute this ally also regains half what you restore to others with spells or Lay on Hands.</p>
      <Target label="Ally" target={target} range={60} change={setTarget} />
      <Commit controls={controls} action={{ kind: rule, ally: target }} issue={!target.name.trim() ? "Choose an ally within 60 ft." : undefined}
        onDone={reset}>Light Beacon · Magic action</Commit>
    </>;
    case "sacredWeapon": return <>
      <p>+{paladinMagic(sheet, paladin).bonus} to hit for 10 minutes. Choose the usual damage or radiant each time you hit.</p>
      {!!weapons.length && <label className={styles.field}>Weapon to bless
        <select value={selected?.id ?? ""} onChange={e => { setWeaponId(e.target.value); setConfirmed(false); }}>
          {weapons.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          <option value="">Other weapon</option>
        </select>
      </label>}
      {!selected && <Name label="Melee weapon" value={value} change={setValue} />}
      <Toggle checked={confirmed} change={setConfirmed}>I am taking the Attack action and holding this weapon</Toggle>
      <Commit controls={controls} action={{ kind: rule, held: confirmed, weapon: selected?.name ?? value, ...(selected && { weaponId: selected.id }) }}
        issue={!selected && !value.trim() ? "Name your weapon." : undefined}
        onDone={reset}>Sacred Weapon · Attack action</Commit>
    </>;
    case "vow": return <>
      {prior && <Toggle checked={transfer} change={value => { setTransfer(value); setConfirmed(false); }}>
        {prior.targets?.[0]} dropped to 0 HP · Transfer the remaining {prior.rounds} rounds
      </Toggle>}
      <p>Advantage on attacks against a creature within 30 ft.{!transfer && " for 1 minute."}</p>
      <Target label="Vow target" target={target} range={30} change={setTarget} />
      {!(transfer && prior) && <Toggle checked={confirmed} change={setConfirmed}>I take the Attack action and can see the creature</Toggle>}
      <Commit controls={controls} issue={!target.name.trim() ? "Choose a creature." : undefined} onDone={reset}
        action={transfer && prior ? { kind: "transfer", target, dropped: transfer } : { kind: rule, target, visible: confirmed }}>
        {transfer && prior ? "Transfer · No cost" : "Vow of Enmity · Attack action"}
      </Commit>
    </>;
    case "guided": return <>
      <Amount label="Attack total" min={-100} value={value} change={setValue} />
      <Toggle checked={confirmed} change={setConfirmed}>I have rolled but don’t yet know if it hits</Toggle>
      <Commit controls={controls} action={{ kind: rule, attack: Number(value), undecided: confirmed }} onDone={reset}
        issue={!value ? "Enter your attack total." : undefined}>Guided Strike · {value ? `New total ${Number(value) + 10}` : "+10"}</Commit>
    </>;
    case "tide": return <Tide controls={controls} />;
    case "athlete": case "peace": return <>
      <p>{rule === "athlete" ? "Advantage on Athletics and Acrobatics, jumps +10 ft. for 1 hour." : "+5 to Charisma (Persuasion) for 10 minutes."}</p>
      <Commit controls={controls} action={{ kind: rule }}>{PALADIN_TRAITS[rule].name} · Bonus action</Commit>
    </>;
    default: return <ChannelTargets controls={controls} rule={rule} />;
  }
}

export function Channel({ controls }: { controls: Controls }) {
  const { sheet, paladin } = controls;
  const pool = paladinPool(sheet, paladin, "channel");
  const [chosen, setChosen] = useState<Choice>();
  const options = choices.filter(key => paladin.traits[key]);
  const rule = chosen && options.includes(chosen) ? chosen : options[0];
  return <>
    <div className={styles.line}><strong>Channel Divinity</strong><span>{pool ? `${pool.current} / ${pool.capacity} uses` : "No linked pool"}</span></div>
    <p>Spend 1 use. Recover one on a Short Rest, all on a Long Rest.</p>
    {options.length > 1 && <label className={styles.field}>Channel option
      <select value={rule} onChange={event => setChosen(event.target.value as Choice)}>
        {options.map(key => <option key={key} value={key}>{PALADIN_TRAITS[key].name}</option>)}
      </select>
    </label>}
    {rule && <ChannelForm key={rule} controls={controls} rule={rule} />}
    {(paladin.traits.inspiring || paladin.traits.elemental) && <p>Choose the additional Channel effect in Smite when you cast Divine Smite.</p>}
    {paladin.traits.violent && <p>Rebuke the Violent uses a reaction. Find it in Oath.</p>}
    <ActiveGroups controls={controls} />
  </>;
}
