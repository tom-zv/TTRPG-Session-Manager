import { useRef, useState } from "react";
import { FiDroplet } from "react-icons/fi";
import type { PcCauldronAction } from "shared/DTO/pcSheets/bubblingCauldron.js";
import type { PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { CAULDRON_SPELL, cauldronStock, cauldronVials, isBubblingCauldron, potionFits } from "shared/domain/encounters/dnd5e/bubblingCauldron.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import styles from "../artificer/Workshop.module.css";

export function useCauldronCast(sheet: PcSheet, spell?: PcSpellView) {
  const [id, select] = useState<number>();
  const { context } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const match = isBubblingCauldron(spell);
  const detail = catalog?.useSpellDetail(match && spell?.spellId ? spell.spellId : null);
  const edition = detail?.data;
  const active = match && (!edition || (edition.name === CAULDRON_SPELL && edition.source === "XPHB" && edition.origin === "imported"));
  const request = catalog?.useCauldronPotions?.(active);
  if (!active || !spell) return;
  if (detail?.status === "loading") return { control: <p role="status">Checking the spell…</p>, potionId: undefined };
  const options = request?.data?.filter(potionFits) ?? [];
  const potion = options.find(item => item.id === id);
  const old = cauldronStock(sheet);
  const count = Math.max(1, spell.abilityModifier ?? 0);
  return {
    potionId: potion?.id,
    control: (
      <div className={styles.fields}>
        {request?.status === "error" ?
          <p role="alert">{request.error} <Button size="sm" onClick={request.retry}>Retry</Button></p>
          : <label>Potion to duplicate
            <select value={potion?.id ?? ""} onChange={event => select(Number(event.target.value))} disabled={!options.length}>
              <option value="">{request?.status === "loading" ? "Checking potions…" : options.length ? "Choose one" : "No eligible potions available"}</option>
              {options.map(row => <option key={row.id} value={row.id}>{row.name} · {row.rarity} · {row.source}</option>)}
            </select>
          </label>}
        <p>Unoccupied ground within 5 ft. · 10 minutes · {count} {count === 1 ? "vial" : "vials"}.
          {" "}After casting, open Bubbling Cauldron{!canRun(context, "cauldron") && " on your full sheet"}.</p>
        {old > 0 && <p role="status">Casting again removes {old === 1 ? "the last vial" : `all ${old} vials`} from your previous cast, including any with allies.</p>}
      </div>
    ),
  };
}

export function CauldronButton({ icon }: { icon?: boolean }) {
  const { sheet, context, inGrave } = usePcSheetAdapter();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const active = sheet.play.cauldron;
  if (!active || inGrave || !canRun(context, "cauldron") || (!open && !active.remaining && !cauldronStock(sheet))) return null;
  const title = "Bubbling Cauldron";
  return (
    <>
      <Button ref={trigger} size="sm" variant="ghost" iconOnly={icon} aria-label={title} title={title} aria-haspopup="dialog"
        onClick={() => setOpen(true)}>
        <FiDroplet aria-hidden="true" />{!icon && `${title} · ${active.remaining} left`}
      </Button>
      {open && <Dialog isOpen onClose={() => setOpen(false)} title={title} className={styles.dialog} returnFocusRef={trigger}>
        <Cauldron />
      </Dialog>}
    </>
  );
}

function Cauldron() {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const [ally, setAlly] = useState("");
  const [last, setLast] = useState("");
  const request = usePcCatalogAdapter()?.useCauldronPotions?.(true);
  const cauldron = sheet.play.cauldron;
  if (!cauldron) return null;
  const chosen = request?.data?.find(item => item.id === cauldron.potionId);
  const vials = cauldronVials(sheet);
  const recipient = ally.trim();
  const submit = async (action: PcCauldronAction, message: string) => {
    const outcome = await command.submit({ kind: "cauldron", action, expected: sheet.revisions });
    if (outcome?.kind === "ok") setLast(message);
  };
  return (
    <div className={styles.workshop}>
      <CommandNote command={command} />
      {last && <p role="status" className={styles.result}>{last}</p>}
      <h3>{chosen?.name ?? (request?.status === "loading" ? "Checking potion…" : "Potion unavailable")}</h3>
      {request?.status === "error" && <p role="alert">{request.error} <Button size="sm" onClick={request.retry}>Retry</Button></p>}
      {cauldron.remaining ? <div className={styles.panel}>
        <strong>{cauldron.remaining} left · 10 minutes</strong>
        <p>You or an ally within reach can withdraw one vial as a Bonus Action. The cauldron stays where it was cast.</p>
        <div className={styles.line}>
          <Button size="sm" disabled={command.locked || !chosen} onClick={() => void submit({ type: "withdraw" }, "Added one vial to Gear.")}>Take into Gear</Button>
          <Button size="sm" variant="ghost" disabled={command.locked} onClick={() => void submit({ type: "expire" }, "The cauldron disappeared.")}>10 minutes passed</Button>
        </div>
      </div> : <p>The cauldron is gone.</p>}
      <p>Withdrawn vials last until consumed or you cast this spell again.</p>
      {(cauldron.remaining > 0 || vials.length > 0) && <>
        <label className={styles.input}>Ally taking a vial
          <input value={ally} maxLength={80} onChange={event => setAlly(event.target.value)} />
        </label>
        <span className={styles.hint}>Record the handoff here. The ally’s sheet stays unchanged.</span>
        {cauldron.remaining > 0 && <Button size="sm" disabled={command.locked || !chosen || !recipient} onClick={() =>
          void submit({ type: "withdraw", ally: recipient }, `${recipient} took a vial from the cauldron.`)}>Ally takes from cauldron</Button>}
      </>}
      {!!vials.length && <div className={styles.line}>
        <strong>{vials.length} in Gear</strong>
        {canRun(context, "consumeItem") && <Button size="sm" disabled={command.locked}
          onClick={() => void command.submit({ kind: "consumeItem", rowId: vials[0].rowId, amount: 1, expected: sheet.revisions },
            { describe: () => { setLast("One vial consumed. Apply its effects."); return "One vial consumed."; } })}>Consume vial</Button>}
        <Button size="sm" variant="ghost" disabled={command.locked || !recipient}
          onClick={() => void submit({ type: "give", rowId: vials[0].rowId, ally: recipient }, `Gave a vial to ${recipient}.`)}>Give from Gear</Button>
      </div>}
      {cauldron.allies.map((name, index) => (
        <div className={styles.line} key={index}>
          <span>With {name}</span>
          <Button size="sm" variant="ghost" disabled={command.locked}
            onClick={() => void submit({ type: "consumed", index }, `${name} consumed one vial.`)}>Mark consumed</Button>
        </div>
      ))}
    </div>
  );
}
