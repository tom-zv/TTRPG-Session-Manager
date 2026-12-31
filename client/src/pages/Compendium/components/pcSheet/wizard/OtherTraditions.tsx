import { useState } from "react";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import type { PcSpellId, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { inBook } from "shared/domain/encounters/dnd5e/pcWizard/state.js";
import { Group, NumberField, signed, usesLeft, type WizardPanel } from "./controls.js";
import { SpellChecks } from "./SpellChoices.js";
import styles from "./Wizard.module.css";

export function Bladesinger({ panel }: { panel: WizardPanel }) {
  const { pool, has, intelligence } = panel;
  return <>
    <Group title={"Bladesong" + usesLeft(pool("bladesong"))}>
      <p>Bonus Action · 1 minute · +{Math.max(1, intelligence)} AC and +10 ft. Speed. {signed(intelligence)} on Constitution saves for concentration.
        Advantage on Acrobatics, and Intelligence for the attack and damage rolls of proficient weapons.</p>
      <p>Not in armor or with a shield. Ends when Incapacitated or on a two-handed attack.</p>
    </Group>
    {has("defense") && <p>Song of Defense · Reaction while singing. Spend a slot to take 5 × its level less damage.</p>}
    {has("bladeAttack") && <p>Extra Attack · attack twice, or replace one attack with a Wizard cantrip that takes an action.</p>}
    {has("victory") && <p>Song of Victory · after casting an action spell, one Bonus Action weapon attack.</p>}
  </>;
}

export function WarMagic({ panel }: { panel: WizardPanel }) {
  const { state, entry, intelligence, locked, run, has } = panel;
  const force = Math.floor(entry.level / 2);
  const surges = state.surges ?? 0;
  const limit = Math.max(1, intelligence);
  const set = (count: number) => void run({ kind: "surges", count }, count + " power surges.");
  return <>
    <Group title="Arcane Deflection · Reaction">
      <p>+2 AC against one attack or +4 on one save. Only cantrips until the end of your next turn.</p>
      {has("shroud") && <p>Deflecting Shroud · up to three visible creatures within 60 ft. each take {force} Force damage.</p>}
    </Group>
    {has("surge") && <Group title={"Power Surge · " + surges + " / " + limit}>
      <p>Once per turn, {force} Force damage more with a Wizard spell. Gain a surge when Counterspell or Dispel Magic stops a spell. A Long Rest resets the count to 1. A Short Rest gives one if empty.</p>
      <div className={styles.row}>
        <Button disabled={locked || !surges} onClick={() => set(surges - 1)}>Spend a surge</Button>
        <Button disabled={locked || surges >= limit} onClick={() => set(surges + 1)}>Gain a surge</Button>
      </div>
    </Group>}
    {has("durableMagic") && <p>Durable Magic · +2 AC and saving throws while you concentrate on a spell. On the board they are added for you.</p>}
  </>;
}

export function Chronurgy({ panel }: { panel: WizardPanel }) {
  const { dc, sheet, state, has, run, locked, pool } = panel;
  const [confirm, ask] = useState(false);
  const live = sheet.context.authority.kind !== "persistent";
  const exhaustion = sheet.vitals.exhaustion;
  return <>
    <Group title={"Chronal Shift · Reaction" + usesLeft(pool("chronalShift"))}>
      <p>After seeing the outcome of your roll or one you see within 30 ft., force a reroll and use the second result.</p>
    </Group>
    {has("stasis") && <Group title={"Momentary Stasis" + usesLeft(pool("stasis"))}>
      <p>Visible Large or smaller target within 60 ft. · Constitution DC {dc}. Failure means Incapacitated and Speed 0 until damage or the end of your next turn.</p>
    </Group>}
    {has("abeyance") && <Group title={"Arcane Abeyance" + usesLeft(pool("abeyance"))}>
      <p>Choose a bead while casting with a level 1–4 slot. AC 15, 1 HP, immune to Poison and Psychic. Its holder releases the spell as an action within an hour.</p>
    </Group>}
    {has("future") && <Group title="Convergent Future · Reaction">
      <p>Choose whether your roll, or one you see within 60 ft., just succeeds or just fails. Gain 1 Exhaustion, removable only by a Long Rest.</p>
      {live ? <p>Add the Exhaustion on the board.</p>
        : <Button disabled={locked || exhaustion >= 6} onClick={() => ask(true)}>Use Convergent Future</Button>}
      {!!state.future && <p>{state.future} Exhaustion from this feature</p>}
      <ConfirmDialog isOpen={confirm} danger={exhaustion >= 5} title="Use Convergent Future?" confirmLabel="Gain Exhaustion"
        message={exhaustion === 5 ? "A sixth level of Exhaustion is fatal." : "Exhaustion increases to " + (exhaustion + 1) + "."}
        onCancel={() => ask(false)} onConfirm={() => {
          ask(false);
          void run({ kind: "future" }, "Exhaustion increased.");
        }} />
    </Group>}
  </>;
}

export function Graviturgy({ panel }: { panel: WizardPanel }) {
  const { pool, has, dc, entry } = panel;
  return <>
    <Group title="Adjust Density">
      <p>Visible {entry.level >= 10 ? "Huge" : "Large"} or smaller creature or object within 30 ft. Concentrate up to a minute.</p>
      <p>Half · +10 ft. Speed, twice normal jump distance and Disadvantage on Strength checks and saves.</p>
      <p>Double · −10 ft. Speed and Advantage on Strength checks and saves.</p>
    </Group>
    {has("well") && <p>Gravity Well · move a spell target 5 ft. to an empty space if willing, hit or failing its save.</p>}
    {has("attraction") && <Group title={"Violent Attraction · Reaction" + usesLeft(pool("attraction"))}>
      <p>Within 60 ft. · +1d10 damage when another visible creature hits with a weapon, or +2d10 when a creature takes fall damage.</p>
    </Group>}
    {has("horizon") && <Group title={"Event Horizon" + usesLeft(pool("horizon"))}>
      <p>Hostiles starting within 30 ft. · Strength DC {dc} · Concentration, up to 1 minute. Again for a level 3+ slot.</p>
      <p>Fail · 2d10 Force and Speed 0. Save · half the damage and triple movement cost.</p>
    </Group>}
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
    {!!pool("word")?.current && <>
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
  const { has, pool } = panel;
  return <>
    {has("mind") && <Group title={"Manifest Mind" + usesLeft(pool("mind"))}>
      <p>With your book on you, manifest within 60 ft. as a Bonus Action. Again for any slot.</p>
      <p>Darkvision 60 ft. · dim light 10 ft. · move 30 ft. as a Bonus Action. Dismiss if more than 300 ft. away.</p>
      <p>Cast from its space on your turn{usesLeft(pool("castFromMind"))}.</p>
    </Group>}
    {has("word") && <OneWithTheWord panel={panel} />}
    <Group title={"Awakened Spellbook" + usesLeft(pool("awakened"))}>
      <p>Hold the spellbook to change a damaging Wizard spell’s damage type to one of another spell of the slot’s level.</p>
      <p>Skip a ritual’s extra time once. Choose it when casting.</p>
      <p>Use the quill in Copy spell and Backups.{has("scrivener") && " Make an enhanced scroll or use the quill to halve scribing costs in Scrolls."}</p>
    </Group>
  </>;
}
