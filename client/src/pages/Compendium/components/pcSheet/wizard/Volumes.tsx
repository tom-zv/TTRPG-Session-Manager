import { useState } from "react";
import type { PcInventoryRow, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { tomeCastingTime } from "shared/domain/encounters/dnd5e/pcCastingTime.js";
import { concentrationWarning } from "shared/domain/encounters/dnd5e/pcConcentration.js";
import { useCatalogCasting } from "../play/SpellActionPreview.js";
import type { WizardBook } from "shared/domain/encounters/dnd5e/pcWizard/volumeCatalog.js";
import { availablePages, inscribedPages, volumeCharges } from "shared/domain/encounters/dnd5e/pcWizard/volumePowers.js";
import { exchangeOnly, volumeRule } from "shared/domain/encounters/dnd5e/pcWizard/volumes.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { ignoreHeldEnter } from "../play/ReactionUse.js";
import { Group, type WizardPanel } from "./controls.js";
import { PayForWriting } from "./Writing.js";
import { bySpell, SpellChecks, SpellSelection } from "./SpellChoices.js";
import styles from "./Wizard.module.css";

interface Props { panel: WizardPanel; row: PcInventoryRow }
type Pages = ReturnType<typeof availablePages>;

function Write({ panel, row, writable }: Props & Pick<Pages, "writable">) {
  const [selected, select] = useState<PcSpellId[]>([]);
  if (!writable.length) return null;
  const marked = writable.filter(page => selected.includes(page.id));
  return <details className={styles.disclosure}>
    <summary>Write spells in this book</summary>
    <div className={styles.stack}>
      <SpellChecks spells={writable} label="spells to copy" selected={selected} setSelected={select} />
      {marked.length > 0 && <PayForWriting panel={panel} kind="backup" rank={marked.reduce((sum, page) => sum + page.level, 0)}
        label={"Write " + marked.length + (marked.length === 1 ? " page" : " pages")} submit={cost => void panel.volume(row.rowId,
          { kind: "write", spells: marked.map(page => page.id), ...cost }, "Copied into " + row.name + ".").then(ok => { if (ok) select([]); })} />}
    </div>
  </details>;
}

function Study({ panel, row, ready, options, studyPage }: Props & Pick<Pages, "ready" | "options" | "studyPage">) {
  const [outgoing, replace] = useState<PcSpellId>();
  const [incoming, learn] = useState<PcSpellId>();
  const old = ready.find(page => page.id === outgoing);
  const next = options.find(page => page.id === incoming);
  const school = volumeRule(row)?.school;
  const page = next && studyPage(next);
  if (!school) return null;
  return <details className={styles.disclosure}>
    <summary>Study for 1 minute · exchange one preparation</summary>
    <div className={styles.stack}>
      <p>Choose {school === "any" ? "a spell" : "a spell of the " + school + " school"} in this book. Other schools can still be prepared normally.</p>
      {!ready.length ? <p>Prepare a Wizard spell first.</p> : !options.length ? <p>No eligible unprepared page in this book.</p> : <>
        <SpellSelection label="Prepared spell to replace" value={old?.id ?? ""} choose={replace} spells={ready} />
        <SpellSelection label="Page to study" value={next?.id ?? ""} choose={learn} spells={options} />
        {next && page && page.spellId !== next.spellId && <p>Study the {page.source} {page.magic?.school} page. Your prepared copy stays {next.source}.</p>}
        {next && exchangeOnly(next) && <p>This exchange is specific to the Primer. It does not add the spell to your permanent list.</p>}
        <Button disabled={!old || !next || !volumeCharges(row) || panel.locked} onKeyDown={ignoreHeldEnter}
          onClick={() => old && next && void panel.volume(row.rowId, { kind: "study", replace: old.id, spell: next.id, studied: true },
            "Exchanged one prepared spell.")}>Finish study · 1 charge</Button>
      </>}
    </div>
  </details>;
}

function Tome({ panel, row, written }: Props & Pick<Pages, "written">) {
  const [page, pick] = useState<PcSpellId>();
  const [confirm, ask] = useState(false);
  const volume = inscribedPages(panel.state, row);
  const options = written.filter(spell => spell.eligible && volume.spells.includes(spell.id));
  const spell = options.find(spell => spell.id === page);
  const catalog = useCatalogCasting();
  const blocked = panel.sheet.calculated.untrainedArmor?.reason;
  const warning = spell && tomeCastingTime(spell, { catalog }).sustained && concentrationWarning(panel.sheet);
  return <>
    <p>Once per dawn · cast a spell you wrote, prepared or not. No slot, verbal or somatic components. Material components still apply.</p>
    {volume.usedTongue ? <p>Available at the next dawn.</p> : !row.equipped ? <p>Hold the Tome to cast.</p> : options.length > 0 && <>
      <SpellSelection label="Written spell" choose={pick} value={spell?.id ?? ""} spells={options} />
      {spell?.details?.materialCost && <p>Required · {spell.details.materialCost}</p>}
      {(blocked || warning) && <p>{blocked ?? warning}</p>}
      <Button disabled={panel.locked || !spell || !!blocked} onKeyDown={ignoreHeldEnter}
        onClick={() => spell && void panel.volume(row.rowId, { kind: "tome", spell: spell.id }, spell.name + " cast from the Tome.")}>
        Cast as a Bonus Action
      </Button>
    </>}
    {volume.spells.length > 0 && <Button disabled={panel.locked} variant="danger-ghost" onClick={() => ask(true)}>Remove tongue…</Button>}
    <ConfirmDialog isOpen={confirm} title="Remove the tongue?" message="This permanently erases every spell written in this copy. Your other books are unchanged."
      danger confirmLabel="Remove tongue and erase" onCancel={() => ask(false)} onConfirm={() => {
        ask(false);
        void panel.volume(row.rowId, { kind: "erase", confirmed: true }, "Written spells erased.");
      }} />
  </>;
}

/** What one charge buys. It is spent on the book in Gear. */
const powers: Partial<Record<WizardBook, string>> = {
  chronicle: "Omit verbal and somatic components and materials worth up to 100 GP of a Wizard spell. Provide any costlier materials.",
  manuscript: "Reaction · impose Disadvantage on a visible creature’s save or Investigation check against your Illusion.",
  treatise: "Reaction · a creature you see taking damage from your Evocation takes 2d6 extra Force and falls Prone if Large or smaller.",
  primer: "Give one target Disadvantage on its first save against your Enchantment.",
  codex: "When a Conjuration summons one creature, it gains Advantage on attack rolls for 1 minute.",
  verses: "When you cast an Abjuration, grant one visible creature within 30 feet 2d10 Temporary HP.",
  libram: "Appear Undead for 10 minutes. Undead you haven’t damaged are indifferent. Ends on dealing damage or forcing a save.",
  archive: "Reaction · after a visible creature within 30 feet makes a D20 Test, add or subtract 1d4 before applying its effects.",
  atlas: "Reaction when hit · teleport up to 10 feet to a visible unoccupied space. Moving out of range makes the attack miss.",
  compendium: "Action · transform an unworn, uncarried nonmagical object you touch, 1 ft. on a side or less. A second charge allows 3 ft., a third 5 ft. The new object can’t be worth more than the original.",
};

function Cover({ panel, row }: Props) {
  const { sealed } = inscribedPages(panel.state, row);
  return <>
    <p>{sealed ? "Arcane Lock · only designated creatures or your password can open the cover until dispelled." : "Iron lock · DC 20. Touch the cover to seal it as an action."}</p>
    <Button disabled={panel.locked} onClick={() => void panel.volume(row.rowId, { kind: sealed ? "unseal" : "seal" }, "Cover updated.")}>
      {sealed ? "Arcane Lock dispelled" : "Seal the cover"}
    </Button>
  </>;
}

function Volume({ panel, row }: Props) {
  const pages = availablePages(panel.sheet, panel.entry, row);
  const rule = volumeRule(row);
  const book = row.rules?.wizardBook;
  if (!rule || !book) return null;
  return <Group title={row.name}>
    {rule.school && <p className={styles.meta}>{volumeCharges(row)} of {row.chargeCapacity ?? 3} charges · regain 1d3 at dawn</p>}
    {rule.extra && <p>Choose this book under Prepare after a Long Rest for {rule.extra} extra {rule.extra === 1 ? "spell" : "spells"}.</p>}
    {!row.equipped && rule.school && <p>Equip this book in Gear to use its charges and hold it as a focus.</p>}
    {book === "chronicle" && <p>{row.equipped ? "Held" : "While held"} · Mage Hand, Message and Mind Sliver if you don’t already know them.</p>}
    {powers[book] && <p>{powers[book]}</p>}
    {book === "verses" && <Cover row={row} panel={panel} />}
    {rule.school && row.equipped && <Study panel={panel} row={row} {...pages} />}
    {book === "tongue" && <Tome panel={panel} row={row} written={pages.written} />}
    <details className={styles.disclosure}>
      <summary>{pages.written.length} available pages</summary>
      {pages.written.toSorted(bySpell).map(page => <p key={page.id}>{page.level} · {page.name}
        {pages.pages(page).map(print => " · " + [print.source, print.magic?.school].filter(Boolean).join(" "))}
        {exchangeOnly(page) ? " · study only" : !page.eligible ? " · level too high" : page.prepared ? " · prepared" : ""}</p>)}
    </details>
    <Write panel={panel} row={row} writable={pages.writable} />
  </Group>;
}

export function Volumes({ panel }: { panel: WizardPanel }) {
  return panel.sheet.inventory.items.filter(volumeRule).map(row => <Volume key={row.rowId} row={row} panel={panel} />);
}
