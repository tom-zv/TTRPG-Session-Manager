import { useState } from "react";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import type { PcSpellId, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { canSing, trackedSpell } from "shared/domain/encounters/dnd5e/pcWizard/bonuses.js";
import { inBook } from "shared/domain/encounters/dnd5e/pcWizard/state.js";
import { CastPopover } from "../play/CastPopover.js";
import { Group, NumberField, PaySlot, Use, type WizardPanel } from "./controls.js";
import { SpellChecks } from "./SpellChoices.js";
import styles from "./Wizard.module.css";

export function Bladesinger({ panel }: { panel: WizardPanel }) {
  const { sheet, state, pool, has, intelligence, spells, locked, run } = panel;
  const [cast, setCast] = useState<{ spell: PcSpellView; anchor: HTMLElement }>();
  const [incoming, setIncoming] = useState(10);
  const sing = canSing(sheet.build, sheet.inventory.items, sheet.vitals);
  const bonus = Math.max(1, intelligence);
  const song = pool("bladesong");
  const cantrips = spells.filter(row => row.level === 0 && row.prepared && row.magic?.castingUnit === "action");
  const last = sheet.calculated.spells.find(row => row.id === state.cast?.spell);
  const con = sheet.calculated.saves.con.total;
  return <>
    <Group title={"Bladesong · " + (song?.current ?? 0) + " / " + (song?.capacity ?? 0)}>
      <p>Bonus Action · 1 minute · +{bonus} AC and +10 ft. Speed. Advantage on Acrobatics and Intelligence for proficient weapon attacks.</p>
      {state.singing && sing && <p>Active · AC {sheet.calculated.ac.total} · Speed {sheet.calculated.speeds.walk} ft.
        {typeof con === "number" && " · Concentration save " + (con + intelligence >= 0 ? "+" : "") + (con + intelligence)}</p>}
      {!sing && <p>Remove armor and shields and end Incapacitated before singing.</p>}
      {state.singing ? <Button disabled={locked} onClick={() => void run({ kind: "quiet" }, "Bladesong ended.")}>End song · including a two-handed attack</Button>
        : <Button disabled={locked || !sing || !song?.current} onClick={() => void run({ kind: "sing" }, "Bladesong active for 1 minute.")}>Start Bladesong</Button>}
    </Group>
    {state.singing && sing && has("defense") && <Group title="Song of Defense · Reaction">
      <NumberField label="Incoming damage" value={incoming} onChange={setIncoming} />
      <PaySlot panel={panel} minimum={1} label="Reduce damage" action={slot => ({ kind: "defense", slot })}
        amount={level => "−" + level * 5 + " · " + Math.max(0, (incoming || 0) - level * 5) + " remains"} />
    </Group>}
    {has("bladeAttack") && <Group title="Extra Attack">
      <p>Attack twice, or replace one attack with a Wizard cantrip that takes an action.</p>
      <div className={styles.row}>{cantrips.map(spell => <Button key={spell.id} onClick={event => setCast({ spell, anchor: event.currentTarget })}>{spell.name}</Button>)}</div>
      {cast && <CastPopover anchor={cast.anchor} sourceId={cast.spell.sourceId} spellId={cast.spell.id} onClose={() => setCast(undefined)} />}
    </Group>}
    {has("victory") && <Group title="Song of Victory">
      <p>{last?.magic?.castingUnit === "action" ? last.name + " · " : "After casting an action spell · "}one Bonus Action weapon attack.</p>
      {sheet.calculated.attacks.filter(row => row.roll.kind === "attack").map(row => <p key={row.id}>
        {row.name} · {typeof row.rollValue === "number" && row.rollValue >= 0 && "+"}{row.rollValue} · {row.damageValues.map(value => value.expression).join(" + ")}
      </p>)}
    </Group>}
  </>;
}

export function WarMagic({ panel }: { panel: WizardPanel }) {
  const { sheet, state, entry, intelligence, locked, run, has, spells } = panel;
  const [save, change] = useState(10);
  const cast = spells.find(row => row.id === state.cast?.spell);
  const authority = sheet.context.authority;
  const tracked = trackedSpell(sheet.play);
  const concentrating = tracked || (authority.kind === "live" ? authority.combat.isConcentrating : state.concentrating);
  const force = Math.floor(entry.level / 2);
  return <>
    <Group title="Arcane Deflection · Reaction">
      {state.deflection ? <>
        <p>{state.deflection === "armor" ? "+2 AC against this attack." : "+4 on this save."} Only cantrips until the end of your next turn.</p>
        {has("shroud") && <p>Deflecting Shroud · choose up to three visible creatures within 60 ft. Each takes {force} Force damage.</p>}
        <Button disabled={locked} onClick={() => void run({ kind: "endDeflection" }, "Deflection ended.")}>End restriction</Button>
      </> : <>
        <NumberField label="Failed save total" value={save} onChange={change} min={-100} />
        <div className={styles.row}>
          <Button disabled={locked} onClick={() => void run({ kind: "deflect", against: "armor" }, "Deflected attack.")}>Hit · AC {sheet.calculated.ac.total + 2}</Button>
          <Button disabled={locked || !Number.isInteger(save)} onClick={() => void run({ kind: "deflect", against: "save" }, "Save increased by 4.")}>Save · {save + 4}</Button>
        </div>
      </>}
    </Group>
    {has("surge") && <Group title={"Power Surge · " + (state.surges ?? 0) + " / " + Math.max(1, intelligence)}>
      <p>Resolve Counterspell or Dispel Magic here to gain a surge. A Long Rest resets the count to 1. A Short Rest gives one if empty.</p>
      <Button disabled={locked || !state.surges || !cast?.magic?.damage.length || !!state.usedThisTurn}
        onClick={() => void run({ kind: "surge" }, force + " Force damage added.")}>
        {cast?.magic?.damage.length ? cast.name : "Damage with a Wizard spell"} · +{force} Force
      </Button>
    </Group>}
    {has("durableMagic") && <Group title="Durable Magic">
      <p>{concentrating ? "Active · +2 AC and saving throws included." : "Concentrate on a spell to gain +2 AC and saving throws."}</p>
      {tracked ? <p>Manage this spell in your {tracked} controls.</p> : authority.kind === "persistent" && <Button disabled={locked} onClick={() => void run({ kind: "concentrate", active: !concentrating }, "Concentration updated.")}>
        {concentrating ? "End" : "Start"} concentration
      </Button>}
    </Group>}
  </>;
}

export function Chronurgy({ panel }: { panel: WizardPanel }) {
  const { dc, sheet, state, has, run, locked, pool } = panel;
  const [required, setRequired] = useState(15);
  const [modifier, change] = useState(0);
  const [confirm, ask] = useState<"success" | "failure">();
  const bead = state.bead;
  const valid = Number.isInteger(required) && Number.isInteger(modifier);
  const live = sheet.context.authority.kind !== "persistent";
  const exhaustion = sheet.vitals.exhaustion;
  return <>
    <Group title="Chronal Shift">
      <Use panel={panel} feature="chronalShift" label="Force reroll · Reaction">
        <p>After seeing the outcome of your roll or one you see within 30 ft., use the second result.</p>
      </Use>
    </Group>
    {has("stasis") && <Group title="Momentary Stasis">
      <Use panel={panel} feature="stasis" label="Suspend creature">
        <p>Visible Large or smaller target within 60 ft. · Constitution DC {dc}. Failure means Incapacitated and Speed 0 until damage or the end of your next turn.</p>
      </Use>
    </Group>}
    {has("abeyance") && <Group title="Arcane Abeyance">
      {bead ? <>
        <p>{sheet.calculated.spells.find(row => row.id === bead.spell)?.name} · level {bead.rank} · DC {bead.dc} · attack {bead.attack}</p>
        <p>Bead · AC 15, 1 HP, immune to Poison and Psychic. Holder releases as an action within an hour.</p>
        <Button disabled={locked} onClick={() => void run({ kind: "releaseBead" }, "Bead expended.")}>Release or discard bead</Button>
      </> : <p>{pool("abeyance")?.current ? "Choose a bead while casting with a level 1–4 slot." : "Expended until your next rest."}</p>}
    </Group>}
    {has("future") && <Group title="Convergent Future · Reaction">
      <p>Ignore your roll or one you see within 60 ft. Gain 1 Exhaustion, removable only by a Long Rest.</p>
      <div className={styles.row}>
        <NumberField label="Target DC or AC" value={required} onChange={setRequired} />
        <NumberField label="Roll modifier" value={modifier} min={-100} onChange={change} />
      </div>
      {valid && <div className={styles.row}>
        {(["success", "failure"] as const).map(outcome => <Button key={outcome} disabled={locked || exhaustion >= 6 || live}
          onClick={() => ask(outcome)}>{outcome === "success" ? "Succeed" : "Fail"} · roll {required - modifier - Number(outcome === "failure")}</Button>)}
      </div>}
      {live && <p>Choose the result at the table and add one Exhaustion on the board.</p>}
      {state.outcome && <p>Last result · {state.outcome} · {state.future} Exhaustion from this feature</p>}
      <ConfirmDialog isOpen={!!confirm} danger={exhaustion >= 5} title="Use Convergent Future?" confirmLabel="Choose outcome"
        message={exhaustion === 5 ? "A sixth level of Exhaustion is fatal." : "Exhaustion increases to " + (exhaustion + 1) + "."}
        onCancel={() => ask(undefined)} onConfirm={() => {
          if (confirm) void run({ kind: "future", outcome: confirm }, "Exhaustion increased.");
          ask(undefined);
        }} />
    </Group>}
  </>;
}

export function Graviturgy({ panel }: { panel: WizardPanel }) {
  const { sheet, run, state, pool, has, locked, dc, entry } = panel;
  const [weight, setWeight] = useState(100);
  const [fall, chooseFall] = useState(false);
  const [damage, setDamage] = useState(10);
  const [speed, setSpeed] = useState(30);
  return <>
    <Group title="Adjust Density">
      <p>Visible {entry.level >= 10 ? "Huge" : "Large"} or smaller creature or object within 30 ft. Concentrate up to a minute.</p>
      <NumberField label="Original weight" value={weight} onChange={setWeight} />
      <div className={styles.row}>
        <Button disabled={locked} aria-pressed={state.density === "light"}
          onClick={() => void run({ kind: "density", effect: "light" }, "Your weight is halved.")}>Self · half ({(weight || 0) / 2})</Button>
        <Button disabled={locked} aria-pressed={state.density === "heavy"}
          onClick={() => void run({ kind: "density", effect: "heavy" }, "Your weight is doubled.")}>Self · double ({(weight || 0) * 2})</Button>
        <Button disabled={locked} aria-pressed={state.density === "other"}
          onClick={() => void run({ kind: "density", effect: "other" }, "Concentrating on another target.")}>Other target</Button>
      </div>
      {state.density && <>
        {state.density !== "heavy" && <p>Half · +10 ft. Speed, twice normal jump distance and Disadvantage on Strength checks and saves.</p>}
        {state.density !== "light" && <p>Double · −10 ft. Speed and Advantage on Strength checks and saves.</p>}
        <Button disabled={locked} onClick={() => void run({ kind: "endGravity" }, "Density restored.")}>End Adjust Density</Button>
      </>}
    </Group>
    {has("well") && <p>Gravity Well · move a spell target 5 ft. to an empty space if willing, hit or failing its save.</p>}
    {has("attraction") && <Group title="Violent Attraction · Reaction">
      <div className={styles.row}>
        <Button aria-pressed={!fall} onClick={() => chooseFall(false)}>Weapon hit</Button>
        <Button aria-pressed={fall} onClick={() => chooseFall(true)}>Fall</Button>
      </div>
      <Use panel={panel} feature="attraction" label={fall ? "Add 2d10 falling damage" : "Add 1d10 weapon damage"}>
        <p>{fall ? "Creature taking fall damage" : "Another visible creature hitting with a weapon"} within 60 ft.</p>
      </Use>
    </Group>}
    {has("horizon") && <Group title="Event Horizon">
      {state.horizon ? <>
        <p>Hostiles starting within 30 ft. · Strength DC {dc} · Concentration, up to 1 minute.</p>
        <div className={styles.row}>
          <NumberField label="2d10 Force" value={damage} min={2} max={20} onChange={setDamage} />
          <NumberField label="Target Speed" value={speed} onChange={setSpeed} />
        </div>
        {damage >= 2 && damage <= 20 && <p>Fail · {damage} Force and Speed 0. Save · {Math.floor(damage / 2)} Force and triple movement cost
          {speed > 0 && " (" + Math.floor(speed / 3) + " ft. before other costs)"}.</p>}
        <Button disabled={locked} onClick={() => void run({ kind: "endGravity" }, "Event Horizon ended.")}>End Event Horizon</Button>
      </> : pool("horizon")?.current ? <Button disabled={locked} onClick={() => void run({ kind: "horizon" }, "Event Horizon active.")}>Start Event Horizon</Button>
        : <PaySlot panel={panel} minimum={3} label="Start Event Horizon" action={slot => ({ kind: "horizon", slot })} />}
    </Group>}
    {state.density && <p>Current Speed · {sheet.calculated.speeds.walk} ft.</p>}
  </>;
}

function OneWithTheWord({ panel }: { panel: WizardPanel }) {
  const { state, run, locked, pool, sheet, spells } = panel;
  const [total, change] = useState(Number.NaN);
  const [rests, duration] = useState(Number.NaN);
  const [selected, select] = useState<PcSpellId[]>([]);
  const [consent, ask] = useState(false);
  const available = spells.filter(spell => inBook(state, spell));
  const sum = (list: PcSpellView[]) => list.reduce((count, spell) => count + spell.level, 0);
  const spent = sum(available.filter(row => selected.includes(row.id)));
  const enough = sum(available) >= total;
  const valid = Number.isInteger(total) && total >= 3 && total <= 18;
  const live = sheet.context.authority.kind !== "persistent";
  const save = () => {
    ask(false);
    void run({ kind: "word", total, rests: enough ? rests : 1, spells: enough ? selected : [] }, enough ? "Damage prevented. Pages set aside." : "Mind dismissed. Dropped to zero HP.");
  };
  return <Group title="One with the Word">
    <p>Carry the book for Advantage on Intelligence (Arcana). While its mind is present, dismiss it as a Reaction to prevent all incoming damage.</p>
    {state.mind && !!pool("word")?.current && <>
      <NumberField label="Spell levels to lose · 3d6" value={total} onChange={change} min={3} max={18} />
      {valid && (enough ? <>
        <NumberField label="Long Rests · 1d6" value={rests} onChange={duration} min={1} max={6} />
        <SpellChecks label="spells to set aside" spells={available} selected={selected} setSelected={select} />
        <p>{spent} levels selected · need {total} or more. These spells become unavailable from every source.</p>
      </> : <p>Only {sum(available)} spell levels available. Drop to 0 HP{live && " on the board"}.</p>)}
      {valid && <Button disabled={locked || (enough ? spent < total || !Number.isInteger(rests) || rests < 1 || rests > 6 : live)}
        onClick={() => ask(true)}>Dismiss mind and prevent damage</Button>}
      <ConfirmDialog isOpen={consent} title="Dismiss the spectral mind?" danger confirmLabel="Use One with the Word"
        message={enough ? "Set aside the selected spells for " + rests + " Long Rests." : "The book cannot pay. You drop to 0 HP."}
        onConfirm={save} onCancel={() => ask(false)} />
    </>}
    {state.lost?.map((row, index) => <p key={index}>{row.rests} Long Rest{row.rests !== 1 && "s"} left · {spells.filter(spell => row.spells.includes(spell.id)).map(spell => spell.name).join(", ")}</p>)}
  </Group>;
}

export function Scribes({ panel }: { panel: WizardPanel }) {
  const { state, has, run, locked, pool } = panel;
  return <>
    {has("mind") && <Group title="Manifest Mind">
      {state.mind ? <>
        <p>Darkvision 60 ft. · dim light 10 ft. · move 30 ft. as a Bonus Action. Dismiss if more than 300 ft. away.</p>
        <p>Cast from its space on your turn · {pool("castFromMind")?.current} uses left.</p>
        <Button disabled={locked} onClick={() => void run({ kind: "endMind" }, "Spectral mind dismissed.")}>Dismiss mind</Button>
      </> : <>
        <p>With your book on you, manifest within 60 ft. as a Bonus Action.</p>
        {pool("mind")?.current ? <Button disabled={locked} onClick={() => void run({ kind: "mind" }, "Spectral mind manifested.")}>Manifest</Button>
          : <PaySlot panel={panel} minimum={1} label="Manifest again" action={slot => ({ kind: "mind", slot })} />}
      </>}
    </Group>}
    {has("word") && <OneWithTheWord panel={panel} />}
    <Group title="Awakened Spellbook">
      <p>Hold the spellbook to change a damaging Wizard spell’s damage type using another spell of the slot’s level, or skip a ritual’s extra time.</p>
      <p>{pool("awakened")?.current ? "Fast ritual available." : "Fast ritual spent."} Choose these options when casting.</p>
      <p>Use the quill in Copy spell and Backups.{has("scrivener") && " Make an enhanced scroll or use the quill to halve scribing costs in Scrolls."}</p>
    </Group>
  </>;
}
