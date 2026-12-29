import { useRef, useState } from "react";
import type { PcSheetCommand, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { sameConcentration, type HeldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { concentrationWarning, sheetFocus } from "shared/domain/encounters/dnd5e/pcConcentration.js";
import { markCopy } from "shared/domain/encounters/dnd5e/pcRangerMark.js";
import { usePcSheetAdapter } from "../adapter.js";
import styles from "./CastPopover.module.css";

const same = (a?: HeldConcentration, b?: HeldConcentration) => a && b ? sameConcentration(a, b) : a === b;

/** A choice and everything it was made on. When any of that changes, the choice is dropped and the user makes a new one. */
type Pick = { id: number | "off"; held?: HeldConcentration; who: string; focus: string };

/** Whom an official Hunter's Mark is put on, chosen before anything is paid. Undefined for every other cast.
 * `sending`: the cast's own answer changes the board under an open popup, which ends no choice. */
export function useQuarry(spell: PcSpellView | undefined, sending: boolean) {
  const { sheet, context: { authority }, markBoard } = usePcSheetAdapter();
  const [pick, setPick] = useState<Pick>();
  const [dropped, setDropped] = useState<string>();
  // A cast that left this popup may have been paid, whatever came back.
  const [sent, setSent] = useState(false);
  if (sending && !sent) setSent(true);
  const ref = useRef<HTMLSelectElement>(null);
  const copy = spell && markCopy(sheet.huntersMarks, { sourceId: spell.sourceId, spellId: spell.id });
  const { quarries = [], held, ends, marked, cast } = markBoard ?? {};
  const quarry = quarries.find(({ id }) => id === pick?.id);
  const who = JSON.stringify([authority.kind, authority.kind === "live" && [authority.encounterId, authority.instanceId],
    spell?.sourceId, spell?.id, spell?.name, copy?.printing]);
  const focus = sheetFocus(sheet);
  const lost = !pick || sending ? undefined
    : typeof pick.id === "number" && !quarry ? "That creature is no longer available."
    : pick.who !== who ? "The character changed."
    : !same(pick.held, held) || pick.focus !== focus ? "Concentration changed." : undefined;
  if (lost) {
    setPick(undefined);
    setDropped(lost);
  }
  if (!spell || !copy || authority.kind === "persistent") return undefined;
  if (authority.kind === "live" && !markBoard) return { ref, elsewhere: `Open this character’s sheet on the encounter board to cast ${spell.name}.` };

  const chosen = lost ? undefined : pick;
  const off = chosen?.id === "off";
  const own = concentrationWarning(sheet);
  const notes = off && !marked ? [own] : [ends && `Ends ${ends}`, own?.startsWith("Ends ") && !ends?.includes(own.slice(5)) && own];
  return {
    ref, ready: !!chosen, off, name: chosen && quarry?.name,
    cast: chosen && quarry && cast && ((command: Extract<PcSheetCommand, { kind: "cast" }>) => cast(command, quarry.id, chosen.held)),
    control: <label className={styles.mode}>
      Quarry
      <select ref={ref} value={chosen?.id ?? ""} onChange={({ target: { value } }) => {
        setPick(value ? { id: value === "off" ? value : Number(value), held, who, focus } : undefined);
        setDropped(undefined);
      }}>
        <option value="">{markBoard ? "Choose a creature" : "Choose"}</option>
        {quarries.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        <option value="off">Not on the board</option>
      </select>
      {dropped && <span role="alert">{dropped} Choose again.{!sent && " Nothing was spent."}</span>}
      {off && <span>Pays for the cast. The board shows no mark.</span>}
      {notes.map(note => note && <span key={note}>{note}.</span>)}
    </label>,
  };
}
