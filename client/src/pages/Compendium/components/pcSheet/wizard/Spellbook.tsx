import { pcRitualAvailable } from "shared/domain/encounters/dnd5e/pcResources.js";
import { pcCastingRows } from "shared/domain/encounters/dnd5e/pcClassPreparations.js";
import { useState } from "react";
import type { PcSpellId, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { extraPrepared, grimoirePlaces, grimoires, infinitusSaves } from "shared/domain/encounters/dnd5e/pcWizard/volumes.js";
import { arcaneGrimoire } from "shared/domain/encounters/dnd5e/pcWizard/items.js";
import { classCantrips, masteredSpells } from "shared/domain/encounters/dnd5e/pcWizard/book.js";
import { inBook, wizardSource } from "shared/domain/encounters/dnd5e/pcWizard/state.js";
import { Button } from "src/components/Button/Button.js";
import { CastPopover } from "../play/CastPopover.js";
import { Group, type WizardPanel } from "./controls.js";
import { LearnSpell, SpellChecks, SpellSelection, toggleSpell } from "./SpellChoices.js";
import styles from "./Wizard.module.css";

export { CopySpell, Scrolls, Safekeeping } from "./Writing.js";

function ReplaceCantrip({ panel }: { panel: WizardPanel }) {
  const { sheet, entry, spells, write } = panel;
  const choices = classCantrips(sheet.build, entry);
  const [id, setId] = useState<PcSpellId>();
  const [next, setNext] = useState<SpellSummary>();
  if (!choices.length) return null;
  const held = spells.filter(row => choices.some(choice => choice.id === row.id));
  const old = held.find(row => row.id === id);
  return <details className={styles.disclosure}>
    <summary>Replace one cantrip</summary>
    <div className={styles.stack}>
      <SpellSelection spells={held} value={old?.id ?? ""} label="Cantrip to replace" choose={setId} />
      <LearnSpell panel={panel} cantrip selected={next} onPick={setNext} />
      <Button disabled={!old || !next || panel.locked} onClick={() => old && next &&
        void write({ kind: "cantrip", replace: old.id, spellId: next.id }, old.name + " replaced by " + next.name + ".")}>
        {old && next ? "Replace " + old.name + " with " + next.name : "Replace cantrip"}
      </Button>
    </div>
  </details>;
}

function ReplaceMastery({ panel }: { panel: WizardPanel }) {
  const { sheet, entry, spells, write, state } = panel;
  const choices = masteredSpells(sheet.build, entry);
  const [id, setId] = useState<PcSpellId>();
  const [other, setOther] = useState<PcSpellId>();
  if (!choices.length) return null;
  const held = spells.filter(row => choices.some(choice => choice.id === row.id));
  const old = held.find(row => row.id === id);
  const available = spells.filter(row => wizardSource(sheet.build, entry)?.spells.some(page => page.id === row.id && inBook(state, page))
    && row.magic?.castingUnit === "action"
    && row.spellId !== undefined && row.spellId !== old?.spellId && row.level === old?.level);
  const next = available.find(row => row.id === other);
  return <details className={styles.disclosure}>
    <summary>Change Spell Mastery</summary>
    <div className={styles.stack}>
      <SpellSelection spells={held} value={old?.id ?? ""} label="Mastered spell to replace" choose={setId} />
      {old && (available.length ? <SpellSelection spells={available} value={next?.id ?? ""} label="Replacement from your book" choose={setOther} />
        : <p>You need another level {old.level} spell with a casting time of one action in your book.</p>)}
      <Button disabled={!old || !next || panel.locked} onClick={() => old && next?.spellId &&
        void write({ kind: "mastery", replace: old.id, spellId: next.spellId }, next.name + " mastered. " + old.name + " stays in the book.")}>
        Change mastered spell
      </Button>
    </div>
  </details>;
}

function Preparation({ panel }: { panel: WizardPanel }) {
  const { sheet, entry, state, spells, run } = panel;
  const source = wizardSource(sheet.build, entry);
  const places = sheet.calculated.spellPreparation.find(row => row.sourceId === source?.id)?.limit ?? 0;
  const books = grimoires(sheet.inventory.items);
  const [grimoire, setGrimoire] = useState(state.grimoire?.rowId ?? "");
  const extra = grimoirePlaces(books.find(row => row.rowId === grimoire));
  const limit = state.prepare === "long" ? places - extraPrepared(entry, sheet.play, spells) + extra : places;
  const options = spells.filter(row => row.canPrepare && (inBook(state, row) || row.prepared));
  const current = options.filter(row => row.prepared).map(row => row.id);
  const [selected, setSelected] = useState(() => panel.exchange && options.some(row => row.id === panel.exchange)
    ? toggleSpell(current, panel.exchange) : current);
  const short = state.prepare === "short";
  const removed = current.filter(id => !selected.includes(id));
  const added = selected.filter(id => !current.includes(id));
  const blocked = (row: PcSpellView) => {
    const active = selected.includes(row.id);
    const kept = current.includes(row.id);
    if (!short) return !active && !kept && selected.length >= limit;
    return (active && kept && removed.length > 0) || (!active && !kept && added.length > 0);
  };
  const changes = (ids: PcSpellId[]) => options.filter(row => ids.includes(row.id)).map(row => row.name).join(", ");
  const allowed = short ? removed.length === 1 && added.length === 1 : selected.length <= limit && selected.length >= Math.min(current.length, limit) && (added.length || removed.length);
  if (!state.prepare) return <p>Finish a Long Rest to change your list.{panel.has("memorize") && " After a Short Rest you can swap one spell."}</p>;
  if (!options.length) return <p>No spells available to prepare.</p>;
  return <Group title={short ? "Memorize Spell" : "Prepare from your book"}>
    <p>{short ? "Uncheck one prepared spell and choose its replacement." : "Your always-prepared spells use no places."}</p>
    {!short && books.length > 0 && <label className={styles.field}>Prepare using
      <select value={grimoire} onChange={event => setGrimoire(event.target.value)}>
        <option value="">Ordinary spellbook</option>
        {books.map(row => <option key={row.rowId} value={row.rowId}>{row.name} · +{grimoirePlaces(row)} prepared</option>)}
      </select>
    </label>}
    <SpellChecks label="preparations" spells={options} selected={selected} setSelected={setSelected} blocked={blocked} />
    <p aria-live="polite">{selected.length} of {limit} places{removed.length ? " · Remove " + changes(removed) : ""}{added.length ? " · Add " + changes(added) : ""}</p>
    <div className={styles.row}>
      <Button variant="primary" disabled={!allowed || panel.locked} onClick={() =>
        void run({ kind: "prepare", spells: selected, ...(!short && grimoire ? { grimoire } : {}) }, short ? "One prepared spell exchanged." : "Prepared spells saved.")}>
        {short ? "Swap spells" : "Save preparations"}
      </Button>
      <Button variant="ghost" onClick={() => setSelected(current)}>Reset</Button>
    </div>
  </Group>;
}

function Rituals({ panel }: { panel: WizardPanel }) {
  const [cast, setCast] = useState<{ spell: PcSpellView; anchor: HTMLElement }>();
  const source = wizardSource(panel.sheet.build, panel.entry);
  const armor = panel.sheet.calculated.untrainedArmor;
  const rituals = pcCastingRows(panel.spells).filter(spell => pcRitualAvailable(spell, source));
  if (!rituals.length) return null;
  return <Group title="Ritual Adept">
    <p>{armor?.reason ?? "Read an unprepared ritual from the book. The ritual takes 10 extra minutes and uses no slot."}</p>
    <div className={styles.row}>
      {rituals.map(spell => <Button key={spell.id} disabled={!!armor} aria-description={armor?.reason}
        onClick={event => setCast({ spell, anchor: event.currentTarget })}>
        {spell.name}{!spell.prepared && " · book"}
      </Button>)}
    </div>
    {cast && <CastPopover anchor={cast.anchor} sourceId={cast.spell.sourceId} spellId={cast.spell.id} onClose={() => setCast(undefined)} />}
  </Group>;
}

export function PrepareSpells({ panel }: { panel: WizardPanel }) {
  const { state, sheet, spells } = panel;
  const always = pcCastingRows(spells).filter(row => row.prepared && row.level && row.availability === "alwaysPrepared");
  return <>
    {infinitusSaves(sheet.build, sheet.inventory.items) && <p className={styles.meta}>Grimoire Infinitus · Advantage on saving throws against spells and magical effects.</p>}
    {arcaneGrimoire(sheet) && <p className={styles.meta}>Arcane Grimoire · use as your spellbook, hold as a focus, recover one extra slot level with Arcane Recovery.</p>}
    {panel.canWrite && state.cantrip && <ReplaceCantrip panel={panel} />}
    {panel.canWrite && state.mastery && <ReplaceMastery panel={panel} />}
    <Preparation panel={panel} key={sheet.revisions.build + "-" + sheet.revisions.play + "-" + sheet.revisions.inventory} />
    {always.length > 0 && <p className={styles.meta}>Always prepared · {always.map(row => row.name).join(", ")}</p>}
    {panel.has("ritualAdept") && <Rituals panel={panel} />}
  </>;
}
