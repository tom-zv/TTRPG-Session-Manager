import { useState } from "react";
import type { PcSpellId } from "shared/DTO/pcSheets/types.js";
import type { WizardPayment } from "shared/DTO/pcSheets/wizard.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { pcCastTiming, replacesConcentration, scrollCastingTime } from "shared/domain/encounters/dnd5e/pcCastingTime.js";
import { concentrationWarning } from "shared/domain/encounters/dnd5e/pcConcentration.js";
import { useCatalogCasting } from "../play/SpellActionPreview.js";
import { deflectionIssue } from "shared/domain/encounters/dnd5e/pcWizard/cast.js";
import { inBook, wizardSource } from "shared/domain/encounters/dnd5e/pcWizard/state.js";
import { canScribe, writingCost } from "shared/domain/encounters/dnd5e/pcWizard/writing.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { ignoreHeldEnter } from "../play/ReactionUse.js";
import { Check, Group, NumberField, type WizardPanel } from "./controls.js";
import { LearnSpell, SpellChecks, SpellSelection, spellRank } from "./SpellChoices.js";
import styles from "./Wizard.module.css";

type WritingKind = Parameters<typeof writingCost>[0];

export function PayForWriting({ panel, kind, rank, submit, label, disabled }: {
  panel: WizardPanel; kind: WritingKind; rank: number; submit: (payment: WizardPayment) => void; label: string; disabled?: boolean;
}) {
  const [paid, setPaid] = useState(false);
  const [quick, setQuick] = useState(true);
  const scribe = kind === "scribe";
  const canSpeed = panel.has(scribe ? "scrivener" : "quill");
  const quill = quick && canSpeed;
  const { gp, minutes } = writingCost(kind, rank, quill);
  const cost = panel.sheet.calculated.copperValue / 100;
  const time = scribe ? (minutes / 480) + (minutes === 480 ? " workday" : " workdays")
    : minutes % 60 === 0 ? minutes / 60 + (minutes === 60 ? " hour" : " hours") : minutes + " minutes";
  return <div className={styles.stack}>
    {canSpeed && <Check checked={quick} onChange={setQuick}>{scribe ? "Master Scrivener · halve time and cost" : "Wizardly Quill · 2 minutes per spell level"}</Check>}
    <p><strong>{gp.toLocaleString()} GP · {time}</strong> · {cost.toLocaleString()} GP in purse</p>
    <Check checked={paid} onChange={setPaid}>Materials already paid for elsewhere</Check>
    <Button variant="primary" disabled={panel.locked || (!paid && cost < gp) || disabled} onKeyDown={ignoreHeldEnter}
      onClick={() => submit({ payment: paid ? "paid" : "purse", ...(quill && { quill: true }) })}>
      {!paid && cost < gp ? "Short " + (gp - cost).toLocaleString() + " GP" : label + (paid ? "" : " · pay " + gp.toLocaleString() + " GP")}
    </Button>
  </div>;
}

export function CopySpell({ panel }: { panel: WizardPanel }) {
  const [from, setFrom] = useState<"book" | "library" | "scroll" | "volume">("book");
  const [spell, setSpell] = useState<SpellSummary>();
  const [arcana, setArcana] = useState(Number.NaN);
  const { state, write, sheet } = panel;
  const total = sheet.calculated.skills.arcana.total;
  const scroll = from === "scroll";
  const dc = 10 + (spell?.level ?? 0);
  const submit = async (payment: WizardPayment) => {
    if (!spell) return;
    const ok = await write({ kind: "copy", from, spellId: spell.id, ...(scroll && { arcana }), ...payment }, spell.name + " copied.");
    if (ok) {
      setSpell(undefined);
      setArcana(Number.NaN);
    }
  };
  return <>
    <Group title="Add a spell to your book">
      <label className={styles.field}>Copy from
        <select value={from} onChange={event => {
          setFrom(event.target.value as typeof from);
          setSpell(undefined);
          setArcana(Number.NaN);
        }}>
          <option value="book">Another spellbook</option>
          {panel.spells.some(row => row.inVolume) && <option value="volume">My attuned spellbook · copy into permanent book</option>}
          <option value="scroll">Spell Scroll</option>
          <option value="library">Institution library · eligible member</option>
        </select>
      </label>
      {from === "library" && <p>Use your institution’s benefit for a Player’s Handbook spell. It pays half the gold cost.</p>}
      <LearnSpell panel={panel} selected={spell} onPick={setSpell} handbook={from === "library"} volume={from === "volume"} />
      {spell && scroll && <>
        <p>Intelligence (Arcana) {typeof total === "number" && total >= 0 && "+"}{total} · DC {dc}. The scroll is destroyed on success or failure.</p>
        <NumberField label="Arcana check total" value={arcana} min={-100} max={200} onChange={setArcana} />
      </>}
      {spell && <PayForWriting key={spell.id} panel={panel} rank={spell.level} kind={from} submit={payment => void submit(payment)}
        disabled={scroll && !Number.isInteger(arcana)} label={scroll && arcana < dc ? "Record failed attempt" : "Copy " + spell.name} />}
    </Group>
    {state.lastCopy && <p className={styles.meta}>Last attempt · {state.lastCopy.name} · {state.lastCopy.cost} GP · {state.lastCopy.minutes} minutes
      {state.lastCopy.scroll && " · " + state.lastCopy.scroll + ", scroll spent"}</p>}
  </>;
}

export function Scrolls({ panel }: { panel: WizardPanel }) {
  const { state, spells, sheet, run, locked } = panel;
  const armor = sheet.calculated.untrainedArmor;
  const [id, choose] = useState<PcSpellId>();
  const [enhanced, select] = useState<PcSpellId>();
  const prepared = spells.filter(row => row.prepared && row.magic && row.eligible);
  const source = prepared.find(row => row.id === id);
  const ready = spells.find(row => row.id === state.scroll);
  const restricted = deflectionIssue(sheet, 1);
  const warning = concentrationWarning(sheet);
  const catalog = useCatalogCasting();
  const options = spells.filter(row => row.eligible && inBook(state, row) && row.level <= 2 && row.magic?.castingUnit === "action");
  const magic = options.find(row => row.id === enhanced);
  return <>
    {restricted && (ready || state.scrolls?.some(row => row.level > 0)) && <p>{restricted}</p>}
    {panel.has("scrivener") && <Group title="Master Scrivener">
      {ready ? <>
        <p>{ready.name} · Level {ready.level + 1} · usable by you until your next Long Rest</p>
        {warning && replacesConcentration(pcCastTiming(ready, { payment: { kind: "item" }, castLevel: ready.level + 1 }, { catalog })) && <p>{warning}</p>}
        <Button disabled={locked || !ready.eligible || !!armor || !!restricted} title={armor?.reason ?? restricted} onClick={() => void run({ kind: "useScrivener" }, ready.name + " cast from the enhanced scroll.")}>Use enhanced scroll</Button>
      </> : state.scrivener ? <>
        <SpellSelection label="Level 1 or 2 action spell" spells={options} value={magic?.id ?? ""} choose={select} />
        <Button disabled={locked || !magic} onClick={() => magic && void run({ kind: "scrivener", spell: magic.id }, magic.name + " enhanced scroll created.")}>
          {magic ? "Make level " + (magic.level + 1) + " scroll" : "Make enhanced scroll"}
        </Button>
      </> : <p>Finish a Long Rest to make a free scroll one spell level higher.</p>}
    </Group>}
    {state.scrolls?.length && <Group title="Finished scrolls">
      {state.scrolls.map((row, index) => <div key={index} className={styles.row}>
        <span className={styles.field}>{row.count} × {row.name}
          <small>{spellRank(row.level)}{row.source && " · " + row.source}{row.dc !== undefined && " · DC " + row.dc}
            {row.attack !== undefined && " · Attack " + (row.attack >= 0 ? "+" : "") + row.attack}
            {!row.level && " · Caster level " + row.casterLevel}</small>
          {warning && replacesConcentration(scrollCastingTime(sheet, row, { catalog })) && <small>{warning}</small>}
        </span>
        <Button disabled={locked || !!armor || (!!restricted && row.level > 0)} title={armor?.reason ?? (row.level ? restricted : undefined)}
          onKeyDown={ignoreHeldEnter} onClick={() => void run({ kind: "useScroll", index }, row.name + " scroll expended.")}>Use scroll</Button>
      </div>)}
    </Group>}
    <Group title="Scribe a Spell Scroll">
      {!canScribe(sheet) ? <p>You need proficiency in Arcana or Calligrapher’s Supplies.</p> : <>
        <p>Keep the spell prepared every workday. Have its materials on hand and consume any required components when you finish.</p>
        <SpellSelection label="Prepared spell" value={source?.id ?? ""} spells={prepared} choose={choose} />
        {source && <>
          {source.details?.materialCost && <p>Also provide materials · {source.details.materialCost}</p>}
          <PayForWriting key={source.id} panel={panel} rank={source.level} kind="scribe" label="Finish scroll"
            submit={cost => void run({ kind: "scribe", spell: source.id, ...cost }, source.name + " scroll finished.")} />
        </>}
      </>}
    </Group>
  </>;
}

function Pages({ panel, rebuild }: { panel: WizardPanel; rebuild: boolean }) {
  const { spells, state, run, sheet, entry } = panel;
  const [selected, setSelected] = useState<PcSpellId[]>([]);
  const written = wizardSource(sheet.build, entry)?.spells.filter(row => row.inSpellbook) ?? [];
  const available = spells.filter(row => rebuild ? state.missing?.includes(row.id) && written.some(page => page.id === row.id)
    && spells.some(other => other.prepared && (other.id === row.id || (row.spellId && other.spellId === row.spellId)))
    : written.some(page => page.id === row.id) && inBook(state, row) && !state.missing?.includes(row.id) && !state.backup?.includes(row.id));
  if (rebuild && !state.missing?.length) return null;
  const marked = available.filter(row => selected.includes(row.id));
  const kind = rebuild ? "rebuild" : "backup";
  const title = rebuild ? "Rebuild from memory" : "Make a backup";
  return <Group title={title}>
    {available.length ? <>
      <p>{rebuild ? "Only missing spells still prepared can be written from memory." : "Have another book ready. Backed-up pages survive the loss of the original."}</p>
      <Button size="sm" onClick={() => setSelected(marked.length === available.length ? [] : available.map(row => row.id))}>
        {marked.length === available.length ? "Clear" : "Select all " + available.length}
      </Button>
      <SpellChecks label="pages" spells={available} selected={selected} setSelected={setSelected} />
      {marked.length > 0 && <PayForWriting panel={panel} kind={kind} label={title} rank={marked.reduce((sum, row) => sum + row.level, 0)}
        submit={cost => void run({ kind, spells: marked.map(row => row.id), ...cost }, marked.length + " pages written.").then(ok => { if (ok) setSelected([]); })} />}
    </> : <p>{rebuild ? "No missing spells are still prepared." : "No new pages to copy."}</p>}
  </Group>;
}

export function Safekeeping({ panel }: { panel: WizardPanel }) {
  const [confirm, ask] = useState(false);
  const { spells, state, run, locked } = panel;
  const missing = spells.filter(row => state.missing?.includes(row.id));
  const held = wizardSource(panel.sheet.build, panel.entry)?.spells.filter(row => inBook(state, row)) ?? [];
  return <>
    <p>{held.length} available · {state.backup?.length ?? 0} backed up · {missing.length} missing</p>
    {missing.length > 0 && <>
      <p>Missing · {missing.map(spell => spell.name).join(", ")}</p>
      <div className={styles.row}>
        <Button disabled={locked} onClick={() => void run({ kind: "findBook" }, "Original book recovered.")}>Found original book</Button>
        {state.awaken && <Button disabled={locked} onClick={() => void run({ kind: "awakenBook" }, "Awakened spellbook replaced.")}>
          Replace with quill and new book
        </Button>}
      </div>
      <Pages panel={panel} rebuild />
    </>}
    <Pages panel={panel} rebuild={false} />
    {held.length > 0 && <Button disabled={locked} variant="danger-ghost" onClick={() => ask(true)}>Lost spellbook…</Button>}
    <ConfirmDialog isOpen={confirm} onCancel={() => ask(false)} title="Lose this spellbook?" danger confirmLabel="Mark as lost"
      message="Your backup becomes the working copy. Other pages become unavailable. Prepared spells stay prepared."
      onConfirm={() => { ask(false); void run({ kind: "loseBook" }, "Spellbook lost. Available backup pages retained."); }} />
  </>;
}
