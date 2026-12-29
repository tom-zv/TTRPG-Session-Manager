import { useRef, useState } from "react";
import type { PcSheetCommand, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { sameConcentration, type HeldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { concentrationWarning } from "shared/domain/encounters/dnd5e/pcConcentration.js";
import { markCopy } from "shared/domain/encounters/dnd5e/pcRangerMark.js";
import { usePcSheetAdapter } from "../adapter.js";
import styles from "./CastPopover.module.css";

const same = (a?: HeldConcentration, b?: HeldConcentration) => a && b ? sameConcentration(a, b) : a === b;

/** Whom an official Hunter's Mark is put on, chosen before anything is paid. Undefined for every other cast.
 * `sending`: the cast's own answer changes the board under an open popup, which ends no choice. */
export function useQuarry(spell: PcSpellView | undefined, sending: boolean) {
  const { sheet, context, markBoard } = usePcSheetAdapter();
  const [pick, setPick] = useState<{ id: number | "off"; held?: HeldConcentration }>();
  const ref = useRef<HTMLSelectElement>(null);
  if (!spell || context.authority.kind !== "live" || !markCopy(sheet.huntersMarks, { sourceId: spell.sourceId, spellId: spell.id })) return undefined;
  if (!markBoard) return { ref, elsewhere: `Open this character’s sheet on the encounter board to cast ${spell.name}.` };

  const { quarries, held, ends, marked, cast } = markBoard;
  const quarry = quarries.find(({ id }) => id === pick?.id);
  const gone = !sending && typeof pick?.id === "number" && !quarry;
  // Consent to end one concentration does not carry over to whatever took its place.
  const swapped = !sending && !gone && !!pick && !same(pick.held, held);
  const chosen = gone || swapped ? undefined : pick;
  const off = chosen?.id === "off";
  const own = concentrationWarning(sheet);
  const notes = off && !marked ? [own] : [ends && `Ends ${ends}`, own?.startsWith("Ends ") && !ends?.includes(own.slice(5)) && own];
  return {
    ref, ready: !!chosen, off, name: chosen && quarry?.name,
    cast: chosen && quarry && cast && ((command: Extract<PcSheetCommand, { kind: "cast" }>) => cast(command, quarry.id, chosen.held)),
    control: <label className={styles.mode}>
      Quarry
      <select ref={ref} value={chosen?.id ?? ""} onChange={({ target: { value } }) =>
        setPick(value ? { id: value === "off" ? value : Number(value), held } : undefined)}>
        <option value="">Choose a creature</option>
        {quarries.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        <option value="off">Not on the board</option>
      </select>
      {(gone || swapped) && <span role="alert">{gone ? "That creature is no longer available." : "Concentration changed."} Choose again. Nothing was spent.</span>}
      {off && <span>Pays for the cast. The board shows no mark.</span>}
      {notes.map(note => note && <span key={note}>{note}.</span>)}
    </label>,
  };
}
