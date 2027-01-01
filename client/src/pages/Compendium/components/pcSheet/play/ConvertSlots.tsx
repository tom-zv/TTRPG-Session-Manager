import { useEffect, useId, useRef, useState, type RefObject } from "react";
import type { PcPoolId, PcPoolView, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { previewPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { pcSlotConversion, pcSlotPoolId } from "shared/domain/encounters/dnd5e/pcSlotConversion.js";
import { mysticFocus } from "shared/domain/encounters/dnd5e/pcMonk/mysticFocus.js";
import { Button } from "src/components/Button/Button.js";
import { modalContainer } from "src/components/Popover/modalContainer.js";
import { Popover } from "src/components/Popover/Popover.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import { useTrade } from "./useTrade.js";
import { usesLeft } from "./counterText.js";
import { describeCounter } from "./ResourceCounter.js";
import styles from "./CastPopover.module.css";

type Conversion = Extract<PcSheetCommand, { kind: "convertSlot" }>;
type Row = { command: Conversion; label: string; effect: string };

/** The conversions the shared planner accepts now, each with what it gains and costs. */
function conversionRows(sheet: PcSheet, poolId: PcPoolId): Record<Conversion["gain"], Row[]> {
  const conversion = pcSlotConversion(sheet.build, poolId);
  if (!conversion) return { points: [], slot: [] };
  const slots = sheet.calculated.pools.filter(pool => pool.kind === "slot" || pool.kind === "pact");
  const expected = { build: sheet.revisions.build, play: sheet.revisions.play };
  const offer = (gain: Conversion["gain"], slotPoolId: PcPoolId): Row[] => {
    const command: Conversion = { kind: "convertSlot", poolId, slotPoolId, gain, expected };
    const result = previewPcSheetCommand(sheet, command);
    if (!result.ok || !result.conversion) return [];
    const { points, slotLevel } = result.conversion;
    const slot = slots.find(pool => pool.id === slotPoolId);
    const name = `${slot?.kind === "pact" ? "Pact Magic" : `Level ${slotLevel}`} slot`;
    const counted = `${points} ${points === 1 ? "point" : "points"}`;
    if (gain === "points") return [{ command, label: `${name}, ${usesLeft(slot!)}`, effect: `+${counted}${points < slotLevel ? " (maximum)" : ""}` }];
    return [{ command, label: `${conversion.slot === "create" ? "Extra" : "Expended"} ${slot?.kind === "pact" ? name : name.toLowerCase()}`, effect: `−${counted}` }];
  };
  return {
    points: slots.flatMap(pool => offer("points", pool.id)),
    slot: (conversion.slot === "create" ? [...conversion.costs.keys()].map(pcSlotPoolId) : slots.map(pool => pool.id)).flatMap(id => offer("slot", id)),
  };
}

function ConvertPopover({ id, anchor, pool, onClose }: { id: string; anchor: HTMLElement; pool: PcPoolView; onClose: () => void }) {
  const { sheet, owner } = usePcSheetAdapter();
  const command = useCommand();
  const labelId = useId();
  const [anchorRef] = useState<RefObject<HTMLElement>>(() => ({ current: anchor }));
  const contentRef = useRef<HTMLDivElement>(null);
  // A conversion that answers after its popup was dismissed must not close a newer one.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    contentRef.current?.querySelector("button")?.focus({ preventScroll: true });
    return () => { mounted.current = false; };
  }, []);

  const conversion = pcSlotConversion(sheet.build, pool.id);
  const rows = conversionRows(sheet, pool.id);
  const trades = { points: useTrade(command, rows.points[0]?.command), slot: useTrade(command, rows.slot[0]?.command) };
  const convert = async ({ command: request }: Row) => {
    const summary = (next: PcSheet) => [pool.id, request.slotPoolId].flatMap(poolId => {
      const now = next.calculated.pools.find(entry => entry.id === poolId);
      return now ? describeCounter(now.label, now) : [];
    }).join(" ");
    const outcome = await trades[request.gain].submit(request, { describe: summary, current: summary });
    if (outcome?.kind !== "ok" || !mounted.current) return;
    onClose();
    anchor.focus();
  };
  const group = (gain: Conversion["gain"], title: string) => rows[gain].length > 0 && (
    <div role="group" aria-labelledby={`${labelId}-${gain}`} className={styles.choices}>
      <span id={`${labelId}-${gain}`} className={styles.useLabel}>{title}</span>
      {trades[gain].control}
      {rows[gain].map(row => (
        <button
          key={row.command.slotPoolId}
          type="button"
          className={styles.choice}
          aria-disabled={command.locked || undefined}
          onKeyDown={event => { if (event.repeat && event.key === "Enter") event.preventDefault(); }}
          onClick={() => void convert(row)}
        >
          <span>{row.label}</span>{" "}
          <span className={styles.remaining}>{row.effect}</span>
        </button>
      ))}
    </div>
  );

  return (
    <Popover id={id} label={`Convert ${pool.label}`} anchorRef={anchorRef} align="end" portalContainer={modalContainer(anchor)} className={styles.popover} onClose={onClose}>
      <div ref={contentRef} className={styles.content} data-popover-row>
        <header className={styles.header}>
          <div className={styles.title}><strong>{conversion?.featureName ?? pool.label}</strong></div>
          <p>{pool.label}: {usesLeft(pool)}</p>
          {owner && <p>Charges {owner}.</p>}
        </header>
        {group("points", "Spell slot to points")}
        {pool.spent === 0 && <p className={styles.empty}>Already full, so a slot would give no points.</p>}
        {group("slot", "Points to spell slot")}
        {mysticFocus(sheet.build, pool.id) && <p className={styles.empty}>Recover one expended slot at a short rest or when using Uncanny Metabolism.</p>}
        {rows.points.length + rows.slot.length === 0 && !command.pending && <p className={styles.empty}>Nothing to convert now.</p>}
        {rows.slot.length > 0 && (
          <p className={styles.empty}>{conversion?.slot === "create" ? "An extra slot ends on a Long Rest." : "The feature's text says when a slot comes back."}</p>
        )}
        <CommandNote command={command} />
      </div>
    </Popover>
  );
}

/** Beside a points counter: turns spell slots into points and back, for a character whose feature does so. */
export function ConvertSlots({ pool }: { pool: PcPoolView }) {
  const { sheet, context, inGrave, trade } = usePcSheetAdapter();
  const popoverId = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  // The player closes it. A pause only takes it away for a while.
  const close = () => { trade?.forget(pool.id); setAnchor(null); };
  if (inGrave || !canRun(context, "convertSlot") || !pcSlotConversion(sheet.build, pool.id)) return null;
  return (
    <>
      <Button size="sm" variant="ghost" className={styles.convert} aria-label={`Convert ${pool.label} and spell slots`}
        aria-haspopup="dialog" aria-expanded={anchor !== null} aria-controls={anchor ? popoverId : undefined}
        onClick={event => { if (anchor) close(); else setAnchor(event.currentTarget); }}>
        Convert spell slots
      </Button>
      {anchor && <ConvertPopover id={popoverId} anchor={anchor} pool={pool} onClose={close} />}
    </>
  );
}
