import { classDc } from "shared/domain/encounters/dnd5e/pcDc.js";
import { useRef, useState, type RefObject } from "react";
import { FiBookOpen } from "react-icons/fi";
import type { PcClass, PcClassId, PcSheet, PcSpellId, PcSpellSource } from "shared/DTO/pcSheets/types.js";
import type { WizardAction, WizardBookAction } from "shared/DTO/pcSheets/wizard.js";
import { isWizard, wizardClass, wizardFeature, wizardTradition } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { portentDice, wizardPool, wardPool } from "shared/domain/encounters/dnd5e/pcWizard/pools.js";
import { activeWizardForm } from "shared/domain/encounters/dnd5e/pcWizard/shape.js";
import { wizardSource, wizardSpells, wizardState } from "shared/domain/encounters/dnd5e/pcWizard/state.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import { PrepareSpells, CopySpell, Scrolls, Safekeeping } from "./Spellbook.js";
import { volumeRule } from "shared/domain/encounters/dnd5e/pcWizard/volumes.js";
import { Volumes } from "./Volumes.js";
import { Tradition } from "./Tradition.js";
import type { WizardPanel } from "./controls.js";
import styles from "./Wizard.module.css";

type Page = "tradition" | "prepare" | "copy" | "scrolls" | "safekeeping" | "volumes";

function activePower(sheet: PcSheet, entry: PcClass) {
  const state = wizardState(sheet.play, entry);
  const ward = wardPool(sheet, entry);
  if (ward) return "Ward " + ward.current + "/" + ward.capacity;
  if (state.portent) return state.portent.slice(0, portentDice(sheet, entry)?.left ?? 0).join(" · ");
  if (state.surges) return "Power surges " + state.surges;
  const form = activeWizardForm(sheet.build, sheet.play);
  if (form) return form.beast.name;
  if (state.crumbled) return "Stone spent";
  return undefined;
}

function WizardButton({ entry, book }: { entry: PcClass; book: boolean }) {
  const { sheet } = usePcSheetAdapter();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const tradition = !book && wizardTradition(entry) && entry.subclass?.name;
  const status = !book && activePower(sheet, entry);
  return <>
    <Button size="sm" ref={anchor} icon={<FiBookOpen aria-hidden="true" />} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {tradition || "Spellbook"}{status ? " · " + status : ""}
    </Button>
    {open && <WizardDialog classId={entry.id} initial={tradition ? "tradition" : "prepare"} onClose={() => setOpen(false)} anchor={anchor} />}
  </>;
}

/** The same tools in the full sheet and in the encounter reader. */
export function WizardTools({ source }: { source?: PcSpellSource }) {
  const { sheet, context, inGrave } = usePcSheetAdapter();
  if (inGrave || !canRun(context, "wizard")) return null;
  return sheet.build.classes.filter(entry => isWizard(entry) && (!source || wizardSource(sheet.build, entry)?.id === source.id))
    .map(entry => <WizardButton key={entry.id} entry={entry} book={!!source} />);
}

export function WizardDialog({ classId, initial, onClose, anchor, exchange }: {
  classId: PcClassId; exchange?: PcSpellId; initial: Page; onClose: () => void; anchor?: RefObject<HTMLElement | null>;
}) {
  const { sheet, context, inGrave } = usePcSheetAdapter();
  const command = useCommand();
  const [page, setPage] = useState(initial);
  const [notice, setNotice] = useState("");
  const entry = wizardClass(sheet.build, classId);
  if (inGrave || !entry || !canRun(context, "wizard")) return null;
  const expected = { build: sheet.revisions.build, play: sheet.revisions.play };
  const submit = async (request: { kind: "wizard"; action: WizardAction } | { kind: "wizardBook"; action: WizardBookAction }, description: string) => {
    if (command.locked) return false;
    setNotice("");
    const outcome = await command.submit({ ...request, classId, expected }, { describe: () => description });
    if (outcome?.kind !== "ok") return false;
    setNotice(description);
    return true;
  };
  const spells = wizardSpells(sheet, entry);
  const intelligence = sheet.calculated.abilities.int.modifier;
  const panel: WizardPanel = {
    sheet, entry, spells, exchange, state: wizardState(sheet.play, entry),
    has: key => !!wizardFeature(sheet.build, entry, key),
    pool: key => wizardPool(sheet, entry, key),
    run: (action, description) => submit({ kind: "wizard", action }, description),
    write: (action, description) => submit({ kind: "wizardBook", action }, description),
    volume: async (rowId, action, description) => {
      if (command.locked) return false;
      setNotice("");
      const outcome = await command.submit({ kind: "wizardVolume", rowId, classId, action, expected: sheet.revisions }, { describe: () => description });
      if (outcome?.kind !== "ok") return false;
      setNotice(description);
      return true;
    },
    canWrite: context.capabilities.editBuild && canRun(context, "wizardBook"),
    locked: command.locked, intelligence, dc: classDc(sheet.build, sheet.calculated, entry, "int"),
  };
  const pages: [Page, string][] = [];
  if (wizardTradition(entry) && entry.subclass) pages.push(["tradition", entry.subclass.name]);
  pages.push(["prepare", "Prepare"]);
  if (canRun(context, "wizardVolume") && sheet.inventory.items.some(volumeRule)) pages.push(["volumes", "Magic books"]);
  if (panel.canWrite) pages.push(["copy", "Copy spell"]);
  pages.push(["scrolls", "Scrolls"], ["safekeeping", "Backups"]);
  const melded = !!activeWizardForm(sheet.build, sheet.play);
  if (melded) pages.splice(1);
  const current = pages.some(([key]) => page === key) ? page : melded ? "tradition" : "prepare";
  const section = { volumes: Volumes, tradition: Tradition, prepare: PrepareSpells, copy: CopySpell, scrolls: Scrolls, safekeeping: Safekeeping };
  const Section = section[current];
  const prep = sheet.calculated.spellPreparation.find(row => row.sourceId === wizardSource(sheet.build, entry)?.id);
  return <Dialog isOpen title={entry.origin.name + " · Level " + entry.level} onClose={onClose} returnFocusRef={anchor} keepScrollOnReturn>
    <div className={styles.dialog}>
      <div className={styles.stack}>
        <p className={styles.meta}>{melded ? "Spellbook melded" : spells.filter(row => row.inSpellbook).length + " in book"}
          {prep && " · " + prep.count + " / " + prep.limit + " prepared"} · DC {panel.dc}</p>
        <div role="group" aria-label="Wizard tools" className={styles.row}>
          {pages.map(([key, title]) => <Button key={key} aria-pressed={key === current} variant={key === current ? "primary" : "secondary"}
            size="sm" onClick={() => { setPage(key); setNotice(""); command.dismiss(); }}>{title}</Button>)}
        </div>
      </div>
      <div className={styles.body} key={current}>
        <Section panel={panel} />
      </div>
      <div className={styles.footer}>
        <div role="status">{command.note ? <CommandNote command={command} /> : command.pending ? "Saving…" : notice}</div>
        <Button onClick={onClose}>Done</Button>
      </div>
    </div>
  </Dialog>;
}
