import { useState } from "react";
import { pcPlantGrowth } from "shared/domain/encounters/dnd5e/pcPlantGrowth.js";
import { PALADIN_CAPSTONES, type PaladinCapstone } from "shared/DTO/pcSheets/paladin.js";
import type { PcSpellView } from "shared/DTO/pcSheets/types.js";
import { actionSpell, capstone, levelFiveSlots, peacefulToward } from "shared/domain/encounters/dnd5e/pcPaladin/capstone.js";
import { paladinMagic, paladinSpells } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { healingSpells } from "shared/domain/encounters/dnd5e/pcPaladin/healingSpells.js";
import { restorationSpells } from "shared/domain/encounters/dnd5e/pcPaladin/restoration.js";
import { warcraftSpell } from "shared/domain/encounters/dnd5e/pcPaladin/warcraft.js";
import { HealingSpells } from "./HealingSpells.js";
import { SpellAuras } from "./SpellAuras.js";
import { spellAura } from "shared/domain/encounters/dnd5e/pcPaladin/spellAuras.js";
import { Warcraft } from "./Warcraft.js";
import { paladinPool } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { REACTION_RULES, reactionAvailable, reactionTitle } from "shared/domain/encounters/dnd5e/pcPaladin/reactions.js";
import { PALADIN_TRAITS } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { useCatalogCastingTime } from "../SpellActionPreview.js";
import { Amount, Commit, Name, Toggle, type Controls } from "./controls.js";
import { usePayment } from "./payment.js";
import { Target } from "./Targets.js";
import { Reaction } from "./Reaction.js";
import { TRIGGERS, Trigger } from "./Trigger.js";
import styles from "./Paladin.module.css";

function SwiftSpell({ controls, spell }: { controls: Controls; spell: PcSpellView }) {
  const { picker, cast } = usePayment(controls, spell, true);
  const { sheet, paladin } = controls;
  if (healingSpells(sheet, paladin).includes(spell) || restorationSpells(sheet, paladin).includes(spell)) {
    return <HealingSpells controls={{ ...controls, spell, swift: true }} />;
  }
  if (spellAura(spell) && paladinSpells(sheet, paladin).includes(spell)) return <SpellAuras controls={{ ...controls, spell, swift: true }} />;
  if (warcraftSpell(spell) === "Consecration" && paladinSpells(sheet, paladin).includes(spell)) {
    return <Warcraft controls={{ ...controls, spell, swift: true }} />;
  }
  return <>
    {picker}
    {pcPlantGrowth(spell) && <p>Overgrowth only. Enrichment requires 8 hours of Concentration.</p>}
    {cast && <Commit controls={controls} action={{ kind: "swift", cast: pcPlantGrowth(spell) ? { ...cast, plantGrowth: "overgrowth" } : cast }}>
      Cast {spell.name} · Bonus action
    </Commit>}
  </>;
}

function Swift({ controls }: { controls: Controls }) {
  const castingTime = useCatalogCastingTime();
  const spells = controls.sheet.calculated.spells.filter(spell => actionSpell(spell, castingTime));
  const [chosen, setChosen] = useState("");
  const selected = spells.find(spell => spell.id === chosen);
  return <>
    <label className={styles.field}>Swift Spells
      <select value={chosen} onChange={event => setChosen(event.target.value)}>
        <option value="">{spells.length ? "Choose an action spell" : "No eligible action spells"}</option>
        {spells.map(spell => <option key={spell.id} value={spell.id}>
          {spell.name} · {controls.sheet.build.spellSources.find(row => row.id === spell.sourceId)?.origin.name}
        </option>)}
      </select>
    </label>
    {selected && <SwiftSpell controls={controls} spell={selected} key={selected.id} />}
  </>;
}

function Emissary({ controls }: { controls: Controls }) {
  const [creature, setCreature] = useState("");
  const [event, setEvent] = useState<"aggression" | "hit" | "other">("hit");
  const [damage, setDamage] = useState("");
  const protectedNow = peacefulToward(controls.state, creature);
  const aggressive = event === "aggression";
  return <>
    <p>Resist a creature’s damage until you attack it, cast a spell on it or harm it in another way. Damage from this power keeps your protection.</p>
    {controls.state.excluded?.length ? <p>Unprotected until Long Rest · {controls.state.excluded.join(", ")}</p> : null}
    <Name label="Creature" value={creature} change={setCreature} />
    <label className={styles.field}>Event
      <select value={event} onChange={e => setEvent(e.target.value as typeof event)}>
        <option value="hit">Its attack hit me</option>
        <option value="other">It dealt other damage</option>
        <option value="aggression">I attacked, cast on or harmed it</option>
      </select>
    </label>
    {!aggressive && protectedNow && <Amount label="Damage before resistance" value={damage} change={setDamage} />}
    <Commit controls={controls} action={{ kind: "emissary", creature, event, ...(!aggressive && { damage: Number(damage) }) }}
      issue={!creature.trim() ? "Name the creature." : !protectedNow ? "No protection against this creature until your Long Rest."
        : !aggressive && !damage ? "Enter damage." : undefined}>
      {aggressive ? "Suspend protection" : "Resolve resistance and show damage"}
    </Commit>
  </>;
}

function ActivePower({ controls, rule }: { controls: Controls; rule: PaladinCapstone }) {
  const { sheet, paladin, state } = controls;
  const { dc, attack } = paladinMagic(sheet, paladin);
  const [confirmed, setConfirmed] = useState(false);
  const [native, setNative] = useState(false);
  const [target, setTarget] = useState({ name: "", feet: 5 });
  const [result, setResult] = useState<"miss" | "hit" | "critical">("hit");
  switch (rule) {
    case "elder": return <Swift controls={controls} />;
    case "legend": return <>
      <Toggle checked={confirmed} change={setConfirmed}>I missed with a weapon on my turn</Toggle>
      <Commit controls={controls} action={{ kind: "legendHit", missed: confirmed }} onDone={() => setConfirmed(false)}>Turn miss into hit</Commit>
    </>;
    case "dread": return <>
      <Target label="Shadow target" target={target} range={30} change={setTarget} />
      <label className={styles.field}>Melee spell attack {attack >= 0 ? "+" : ""}{attack}
        <select value={result} onChange={event => setResult(event.target.value as typeof result)}>
          <option value="hit">Hit</option><option value="critical">Critical hit</option><option value="miss">Miss</option>
        </select>
      </label>
      <Commit controls={controls} action={{ kind: "shadow", target, result }} issue={!target.name.trim() ? "Choose a target." : undefined}>
        Shadow attack · Bonus action
      </Commit>
    </>;
    case "bulwark": return <>
      <strong>Charisma save · DC {dc}</strong>
      {state.protectedFromBanishment?.map(ward => <p key={ward.name}>{ward.name} · Immune for {Math.ceil(ward.rounds / 10)} min</p>)}
      <Name label="Banishment target" value={target.name} change={name => setTarget({ ...target, name })} />
      <Toggle checked={confirmed} change={setConfirmed}>I hit and dealt damage to this creature</Toggle>
      <Toggle checked={native} change={setNative}>Target is on its native plane</Toggle>
      <div className={styles.row}>
        {[true, false].map(saved => <Commit key={String(saved)} controls={controls} secondary
          action={{ kind: "banish", creature: target.name, damaged: confirmed, native, saved }}
          issue={!target.name.trim() ? "Name the creature." : undefined} onDone={() => setConfirmed(false)}>{saved ? "Saved" : "Failed save"}</Commit>)}
      </div>
    </>;
    default: return null;
  }
}

function Power({ rule, controls }: { rule: PaladinCapstone; controls: Controls }) {
  const { sheet, paladin, state } = controls;
  const { name, timing } = PALADIN_TRAITS[rule];
  const { rounds, description, slot } = capstone[rule];
  const pool = paladinPool(sheet, paladin, rule);
  const active = state.effects?.[rule];
  const slots = levelFiveSlots(sheet);
  return <>
    <div className={styles.line}><strong>{name}</strong><span>{active ? `${active.rounds} rounds left` : `${rounds / 10} min`}</span></div>
    <p>{description}</p>
    {active && <ActivePower controls={controls} rule={rule} />}
    {!pool ? <p>Link the power’s own counter to use it.</p>
      : pool.current > 0 ? <Commit controls={controls} action={{ kind: "capstone", rule, mode: "activate" }}>
        {active ? "Restart" : "Activate"} · {timing} · 1 use
      </Commit> : <>
        <p>Used until your next Long Rest.{slot && !slots.length && " No level 5 slot remains."}</p>
        {slot && slots.map(entry => <Commit key={entry.id} controls={controls}
          action={{ kind: "capstone", rule, mode: slot, slotId: entry.id }} secondary>
          {slot === "restore" ? "Regain use · No action" : "Activate · Bonus action"} · Spend level 5 {entry.kind === "pact" ? "Pact Magic " : ""}slot ({entry.current} left)
        </Commit>)}
      </>}
    {active && <Commit controls={controls} action={{ kind: "end", effect: rule }} secondary>End {name}</Commit>}
  </>;
}

const powers = [...PALADIN_CAPSTONES, "emissary"] as const;
export function oathActions(controls: Controls) {
  const { paladin, state } = controls;
  return [
    ...powers.filter(key => paladin.traits[key]).map(rule => ({ kind: "power", rule, name: PALADIN_TRAITS[rule].name } as const)),
    ...REACTION_RULES.filter(rule => reactionAvailable(paladin, state, rule))
      .map(rule => ({ kind: "reaction", rule, name: reactionTitle(rule) } as const)),
    ...TRIGGERS.filter(key => paladin.traits[key]).map(rule => ({ kind: "trigger", rule, name: PALADIN_TRAITS[rule].name } as const)),
  ];
}

export function Oath({ controls }: { controls: Controls }) {
  const options = oathActions(controls);
  const [chosen, setChosen] = useState("");
  const option = options.find(entry => entry.name === chosen) ?? options[0];
  if (!option) return null;
  return <>
    {options.length > 1 && <label className={styles.field}>Powers and reactions
      <select value={option.name} onChange={event => setChosen(event.target.value)}>
        {options.map(({ name, kind }) => <option value={name} key={name}>{name}{kind === "reaction" && " · Reaction"}</option>)}
      </select>
    </label>}
    {option.kind === "reaction" ? <Reaction key={option.rule} controls={controls} rule={option.rule} />
      : option.kind === "trigger" ? <Trigger key={option.rule} controls={controls} rule={option.rule} />
      : option.rule === "emissary" ? <Emissary controls={controls} /> : <Power key={option.rule} controls={controls} rule={option.rule} />}
  </>;
}
