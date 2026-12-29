import { useState } from "react";
import type { PcClass, PcPoolId, PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { WizardCasting } from "shared/DTO/pcSheets/wizard.js";
import { volumeCharges, volumeTrigger } from "shared/domain/encounters/dnd5e/pcWizard/volumePowers.js";
import { replacesConcentration } from "shared/domain/encounters/dnd5e/pcCastingTime.js";
import { concentrationWarning } from "shared/domain/encounters/dnd5e/pcConcentration.js";
import { useCatalogCasting } from "../play/SpellActionPreview.js";
import { castCounter, grantIllusion, wizardCastChoices, wizardCastingTime } from "shared/domain/encounters/dnd5e/pcWizard/cast.js";
import { isWizard, wizardFeature, type WizardFeature } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { wizardPool } from "shared/domain/encounters/dnd5e/pcWizard/pools.js";
import { wizardSource, wizardState } from "shared/domain/encounters/dnd5e/pcWizard/state.js";
import { Button } from "src/components/Button/Button.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import type { PcCastChoice } from "../play/CastPopover.js";
import { ignoreHeldEnter } from "../play/ReactionUse.js";
import { ShapeChoice } from "./ShapeShifter.js";
import { Check } from "./controls.js";
import styles from "./Wizard.module.css";

type Props = {
  sheet: PcSheet; spell: PcSpellView; choices: PcCastChoice[]; locked: boolean;
  /** The dialog's choice of a duration without Concentration. */
  brief?: boolean;
  cast: (choice: PcCastChoice, options?: WizardCasting) => Promise<void>;
};

type Switch = Exclude<keyof WizardCasting, "classId" | "restore" | "replaceDamage" | "obscure" | "shape">;
const switches: Record<Switch, string> = {
  createWard: "Create Arcane Ward",
  overchannel: "Overchannel · maximum damage this turn",
  split: "Split Enchantment · effective level +1",
  empower: "Empowered Transmutation · effective level +1",
  phantasmal: "Summon as an Illusion",
  splinter: "Splintered Summons · two spirits with half HP",
  thralls: "Undead Thralls · effective level +1",
  bead: "Arcane Abeyance · store for one hour",
  fastRitual: "Awakened Spellbook · no extra ritual time",
  fromMind: "Cast from Manifest Mind",
};

function SpellNotes({ sheet, entry, spell, choices }: Pick<Props, "sheet" | "spell" | "choices"> & { entry: PcClass }) {
  const { magic } = spell;
  if (!magic) return null;
  const own = spell.sourceId === wizardSource(sheet.build, entry)?.id;
  const has = (feature: WizardFeature) => wizardFeature(sheet.build, entry, feature);
  const modifier = sheet.calculated.abilities.int.modifier;
  const distance = magic.rangeFeet;
  const illusion = has("improvedIllusions") && magic.school === "illusion";
  const damage = !!magic.damage.length;
  return <>
    {sheet.inventory.items.map(row => {
      const effect = choices.map(({ castLevel, payment }) => volumeTrigger(row, spell, own, {
        rank: castLevel,
        options: own && has("phantasmal") && grantIllusion(spell, payment) ? { classId: entry.id, phantasmal: true } : undefined,
      })).find(Boolean);
      return effect && volumeCharges(row) > 0 ? <p key={row.rowId}>{row.name} · {row.rules?.wizardBook === "codex" && "Only if the Conjuration summons one creature. "}{effect} Resolve under Magic books when casting.</p> : null;
    })}
    {illusion && <p>No verbal component{distance && distance >= 10 ? " · range " + (distance + 60) + " ft." : ""}</p>}
    {illusion && /^minor illusion$/i.test(spell.name) && <p>Bonus Action · sound and image together</p>}
    {has("phantasmal") && choices.some(row => grantIllusion(spell, row.payment)) && <p>Free use · Illusion with half HP</p>}
    {has("potentCantrip") && !spell.level && damage && <p>Miss or successful save · half damage only</p>}
    {has("sculpt") && magic.school === "evocation" && <p>Sculpt Spells · protect {1 + spell.level} at base level, one more per level above it</p>}
    {has("empoweredEvocation") && magic.school === "evocation" && own && damage && <p>One damage roll can add Intelligence ({modifier >= 0 && "+"}{modifier})</p>}
    {has("spellBreaker") && /^dispel magic$/i.test(spell.name) && <p>Bonus Action · add proficiency (+{sheet.calculated.proficiency}) to your check</p>}
    {has("gravePower") && magic.damage.includes("necrotic") && <p>Ignore resistance to Necrotic damage.</p>}
    {has("focused") && magic.school === "conjuration" && spell.details?.concentration && <p>Damage cannot break this concentration.</p>}
    {has("victory") && magic.castingUnit === "action" && <p>After casting · one Bonus Action weapon attack</p>}
    {has("well") && <p>Gravity Well · a willing target, a hit or a failed save allows a 5 ft. move.</p>}
  </>;
}

type Offered = ReturnType<typeof wizardCastChoices> & { choice: PcCastChoice };

function Configure({ sheet, spell, entry, offer, brief, locked, cast }: Pick<Props, "sheet" | "spell" | "brief" | "locked" | "cast"> & { entry: PcClass; offer: Offered }) {
  const { options, rank, restore, types, choice } = offer;
  const [draft, update] = useState<WizardCasting>({ classId: entry.id });
  const [name, setName] = useState("");
  const state = wizardState(sheet.play, entry);
  const selected = types.findIndex(row => row.type === draft.replaceDamage?.type && row.spell === draft.replaceDamage?.spell);
  const repeated = state.overchannel ?? 0;
  const catalog = useCatalogCasting();
  const timing = wizardCastingTime(sheet, spell, choice.payment, draft, { catalog, brief });
  const warning = concentrationWarning(sheet);
  const chosen = (Object.keys(switches) as Switch[]).filter(key => options[key]);
  const pool = (key: Switch) => key in castCounter ? wizardPool(sheet, entry, castCounter[key as keyof typeof castCounter]) : undefined;
  const error = chosen.some(key => draft[key] && key in castCounter && !pool(key)?.current)
    || (!!draft.shape && !sheet.wizardBeasts?.some(beast => beast.id === draft.shape?.beastId))
    || (!!draft.restore && !restore.some(row => row.id === draft.restore)) || (draft.replaceDamage && selected < 0);
  const active = chosen.some(key => draft[key]) || draft.shape || draft.restore || draft.replaceDamage || name.trim();
  return <>
    {chosen.map(key => {
      const uses = pool(key);
      return <Check key={key} checked={!!draft[key]} disabled={key in castCounter && !uses?.current} onChange={checked => update({ ...draft, [key]: checked || undefined })}>
        {switches[key]}{uses && " · " + uses.current + " left"}
      </Check>;
    })}
    {options.shape && <ShapeChoice sheet={sheet} value={draft.shape} uses={wizardPool(sheet, entry, "shapeShifter")?.current ?? 0}
      choose={shape => update({ ...draft, shape })} />}
    {draft.overchannel && rank && <p role="status">{repeated ?
      "Take " + (rank * (repeated + 1)) + "d12 Necrotic damage. Resistance and immunity do not apply." : "First use since your Long Rest. No backlash."}</p>}
    {options.restore && <label className={styles.field}>Expert Divination
      <select value={draft.restore ?? ""} onChange={event => update({ ...draft, restore: (event.target.value || undefined) as PcPoolId | undefined })}>
        <option value="">Choose a lower slot</option>
        {restore.map(row => <option key={row.id} value={row.id}>Recover {row.label} · {row.spent} spent</option>)}
      </select>
    </label>}
    {options.replaceDamage && <label className={styles.field}>Awakened Spellbook · hold your book
      <select value={selected} onChange={event => {
        const other = types[Number(event.target.value)];
        update({ ...draft, replaceDamage: other && { spell: other.spell, type: other.type } });
      }}>
        <option value="-1">Keep the damage type</option>
        {types.map((row, index) => <option key={row.spell + row.type} value={index}>{row.type} · {row.name}</option>)}
      </select>
    </label>}
    {options.obscure && <label className={styles.field}>Alter Memories · creature unaware of charm
      <input maxLength={PC_LIMITS.label} value={name} placeholder="Creature name" onChange={event => setName(event.target.value)} />
    </label>}
    {active && !error && warning && <p role="status">{replacesConcentration(timing)
      ? warning + "." : "Your current Concentration continues."}</p>}
    <Button variant="primary" disabled={locked || !!error || !active} onKeyDown={ignoreHeldEnter}
      onClick={() => void cast(choice, { ...draft, ...(name.trim() && { obscure: name.trim() }) })}>
      Cast with {choice.label}
    </Button>
  </>;
}

const keyOf = ({ choice: { payment } }: Offered) => "poolId" in payment ? payment.kind + payment.poolId : payment.kind;

function Options({ sheet, entry, spell, choices, brief, locked, cast }: Props & { entry: PcClass }) {
  const [key, setKey] = useState("");
  const offers = choices.flatMap(choice => {
    const found = wizardCastChoices(sheet, entry, spell, choice.payment);
    return Object.values(found.options).some(Boolean) ? [{ choice, ...found }] : [];
  });
  const selected = offers.find(row => keyOf(row) === key) ?? offers[0];
  if (!selected) return null;
  return <details className={styles.cast}>
    <summary>{entry.origin.name} options</summary>
    <div className={styles.stack}>
      <label className={styles.field}>Pay with
        <select value={keyOf(selected)} onChange={event => setKey(event.target.value)}>
          {offers.map(row => <option key={keyOf(row)} value={keyOf(row)}>{row.choice.label} {row.choice.remaining}</option>)}
        </select>
      </label>
      <Configure key={keyOf(selected) + ":" + sheet.vitals.tempHp} sheet={sheet} spell={spell} entry={entry} offer={selected} brief={brief} locked={locked} cast={cast} />
    </div>
  </details>;
}

export function WizardCastOptions(props: Props) {
  return props.sheet.build.classes.filter(isWizard).map(entry => <Options key={entry.id} {...props} entry={entry} />);
}

export function WizardSpellNotes({ sheet, spell, choices }: Pick<Props, "sheet" | "spell" | "choices">) {
  return sheet.build.classes.filter(isWizard).map(entry => <SpellNotes key={entry.id} entry={entry} sheet={sheet} spell={spell} choices={choices} />);
}
