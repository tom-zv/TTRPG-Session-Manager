import { useState } from "react";
import { auraActive, auraRadius } from "shared/domain/encounters/dnd5e/pcPaladin/aura.js";
import { currentPaladinState } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { PALADIN_OATHS, paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { canRun, usePcSheetAdapter } from "../../adapter.js";
import { CommandNote } from "../../CommandNote.js";
import { useCommand } from "../../useCommand.js";
import { pcCastChoices } from "../CastPopover.js";
import { Aura } from "./Aura.js";
import { PaladinChoices } from "./Choices.js";
import { Runeforging } from "./DeathKnight.js";
import { Steed } from "./Steed.js";
import styles from "./Paladin.module.css";

const panels = { rune: Runeforging, steed: Steed, aura: Aura, choices: PaladinChoices };
type Page = keyof typeof panels;

/** Shared by desktop, phone and encounter Play. A single open dialog follows the sheet's canonical revisions. */
export function PaladinActions() {
  const { sheet, context, owner, inGrave } = usePcSheetAdapter();
  const [page, setPage] = useState<Page>();
  const command = useCommand();
  const paladin = paladinOf(sheet.build);
  if (!paladin || !Object.keys(paladin.traits).length || !canRun(context, "paladin") || inGrave || context.authority.kind === "other-scope") return null;
  const state = currentPaladinState(sheet.play, paladin);
  const controls = { sheet, paladin, state, command, castChoices: pcCastChoices };
  const { traits, oath } = paladin;
  const pages: Partial<Record<Page, string>> = {
    rune: traits.runeforging && (state.forging?.inscribed?.rune ?? "Runeforging"),
    steed: traits.steed && "Steed",
    aura: traits.protection && (auraActive(paladin, sheet) ? `Aura · ${auraRadius(paladin)} ft.` : "Aura off"),
    choices: context.authority.kind === "persistent" && (state.styleLevels || state.rest?.prepare || state.rest?.mastery || page === "choices")
      ? "Change choices" : undefined,
  };
  if (!Object.values(pages).some(Boolean)) return null;
  const Panel = page && pages[page] ? panels[page] : undefined;
  const buttons = (inside: boolean) => Object.entries(pages).map(([id, label]) => label && (
    <Button key={id} size="sm" variant="ghost" aria-haspopup={inside ? undefined : "dialog"} aria-pressed={inside ? page === id : undefined}
      onClick={() => { command.dismiss(); setPage(id as Page); }}>{label}</Button>
  ));
  return <>
    <div className={styles.launch} role="group" aria-label="Paladin actions">{buttons(false)}</div>
    {Panel && <Dialog isOpen title={oath ? `Paladin · ${PALADIN_OATHS[oath]}` : "Paladin"} keepScrollOnReturn
      className={styles.dialog} onClose={() => setPage(undefined)}>
      <div className={styles.content}>
        <div className={styles.launch} role="group" aria-label="Paladin options">{buttons(true)}</div>
        {owner && <p>Charges {owner}.</p>}
        <Panel controls={controls} />
        <CommandNote command={command} />
      </div>
    </Dialog>}
  </>;
}
