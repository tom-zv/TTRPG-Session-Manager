import { useEffect, useId, useRef, useState, type RefObject } from "react";
import type { PcCastingPayment, PcSheet, PcSpellId, PcSpellSourceId, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { previewPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { modalContainer } from "src/components/Popover/modalContainer.js";
import { Popover } from "src/components/Popover/Popover.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { usesLeft } from "./counterText.js";
import { describeCounter } from "./ResourceCounter.js";
import { CommandNote } from "../CommandNote.js";
import { MicroBadge } from "../ui/MicroBadge.js";
import { useCommand } from "../useCommand.js";
import { formatModifier } from "./AbilitiesAndSkills.js";
import { SpellActionName } from "./SpellActionPreview.js";
import styles from "./CastPopover.module.css";

export type PcCastChoice = {
  payment: PcCastingPayment;
  /** The paying pool or method, e.g. "Pact Magic (level 1)". */
  label: string;
  /** Remaining uses of the paying pool, e.g. "1 of 2 left". */
  remaining?: string;
  castLevel: number;
};

const paymentKey = (payment: PcCastingPayment) => "poolId" in payment ? `${payment.kind}:${payment.poolId}` : payment.kind;

/** A bound spell can only use the pool resolved for this grant. */
export function castPoolId(spell: PcSpellView) {
  return spell.binding ? spell.rights?.poolId : spell.freeUsePoolId;
}

export function castUnavailable(sheet: PcSheet, spell: PcSpellView) {
  if (!spell.binding) {
    // A spell no slot pays for has only its counter's use.
    const use = sheet.calculated.pools.find(entry => entry.id === spell.freeUsePoolId);
    if (spell.withSlot !== false || !use || use.current > 0) return "No slot left";
    return use.recovery.some(rule => rule.on === "short") ? "Spent · short or long rest" : "Spent · long rest";
  }
  if (spell.binding.kind === "atWill" && spell.binding.whilePrepared && spell.eligible && !spell.prepared) return "At will while prepared";
  const pool = sheet.calculated.pools.find(entry => entry.id === castPoolId(spell));
  // The use is still there, so the Pact Magic slot it also takes is what is missing.
  if (spell.binding.kind === "pactSlot" && spell.eligible && pool && pool.current > 0) return "No slot left";
  if (spell.binding.kind === "resource" && spell.eligible && !pool) return "No linked counter pays for this";
  if (!spell.eligible || !pool || pool.current >= (spell.binding.kind === "resource" ? spell.binding.amount : 1)) return "Grant unavailable";
  if (spell.binding.kind === "resource") return `Needs ${spell.binding.amount} ${pool.label} · ${pool.current} left`;
  return pool.recovery.some(rule => rule.on === "short") ? "Spent · short or long rest" : "Spent · long rest";
}

/** Offer each payment the shared planner accepts for this projected spell. */
export function pcCastChoices(sheet: PcSheet, sourceId: PcSpellSourceId, spellId: PcSpellId): PcCastChoice[] {
  const spell = sheet.calculated.spells.find(entry => entry.sourceId === sourceId && entry.id === spellId);
  if (!spell || (spell.binding && (!spell.eligible || !spell.rights))) return [];
  const pools = sheet.calculated.pools;
  const poolId = castPoolId(spell);
  const resource = spell.binding?.kind === "resource" ? spell.binding : undefined;
  const use = spell.binding?.kind === "pactSlot" ? pools.find(entry => entry.id === poolId) : undefined;
  const candidates: { payment: PcCastingPayment; label: string }[] = [
    { payment: { kind: "atWill" }, label: spell.binding?.kind === "chain" ? "Magic action, no slot" : "At will" },
    { payment: { kind: "ritual" }, label: "Ritual, no slot" },
    ...(poolId ? [{ payment: { kind: resource ? "resource" : "freeUse", poolId } as const, label: "Free use" }] : []),
    // A feat's own slot, Spellcasting slots by level, then Pact Magic: display order only; eligibility comes from the planner.
    ...[...pools.filter(pool => pool.slotFor), ...pools.filter(pool => pool.kind === "slot"), ...pools.filter(pool => pool.kind === "pact")]
      .map(pool => ({ payment: { kind: "slot", poolId: pool.id } as const, label: pool.label })),
  ];
  const expected = { build: sheet.revisions.build, play: sheet.revisions.play };
  return candidates.flatMap(({ payment, label }) => {
    const result = previewPcSheetCommand(sheet, { kind: "cast", sourceId, spellId, payment, expected });
    if (!result.ok || !result.cast) return [];
    const pool = "poolId" in payment ? pools.find(entry => entry.id === payment.poolId) : undefined;
    const recharge = payment.kind === "freeUse" && spell.binding?.kind === "limited"
      ? pool?.recovery.some(rule => rule.on === "short") ? " · short or long rest" : " · long rest"
      : "";
    const { castLevel } = result.cast;
    // A grant that casts above the spell's own level says so, as a slot does.
    const raised = payment.kind !== "slot" && castLevel > spell.level;
    if (use && pool) return [{ payment, castLevel, label: `${pool.label} and 1 use`, remaining: `${usesLeft(pool)} · use ${usesLeft(use)} · long rest` }];
    const free = raised ? `Level ${castLevel} free use` : "Free use";
    return [{
      payment,
      castLevel,
      label: payment.kind === "resource" ? `${pool?.label} × ${resource?.amount}` : pool ? recharge || raised ? `${free} · ${pool.label}` : pool.label
        : raised ? `${label} at level ${castLevel}` : label,
      remaining: pool ? `${usesLeft(pool)}${recharge}` : undefined,
    }];
  });
}

/** A row's text. Slot pools are named for a list ("Level 2 spell slots"); one cast uses one slot. */
const choiceLabel = ({ payment, label, castLevel }: PcCastChoice) =>
  payment.kind === "slot" && payment.poolId.startsWith("slot:") ? `Level ${castLevel} slot` : label;

type CastPopoverProps = {
  /** The Cast button that was pressed. Mount one popup per press. */
  anchor: HTMLElement;
  sourceId: PcSpellSourceId;
  spellId: PcSpellId;
  onClose: () => void;
};

/**
 * Casts a spell from a popup at its Cast button: choosing a slot, free use or ritual casts at once.
 * The spell's name opens its full rules. The granting source's attack and DC stay the same whichever
 * pool pays (design §4).
 */
export function CastPopover({ anchor, sourceId, spellId, onClose }: CastPopoverProps) {
  const { sheet, context, inGrave, owner, retired: tellRetired } = usePcSheetAdapter();
  const command = useCommand();
  // A chooser opened before burial, a drop or lost permission is retired, not left to pay.
  const retired = inGrave || !canRun(context, "cast");
  const popoverId = useId();
  const useLabelId = useId();
  const [anchorRef] = useState<RefObject<HTMLElement>>(() => ({ current: anchor }));
  const listRef = useRef<HTMLDivElement>(null);
  // A cast that answers after its popup was dismissed must not close a newer one.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    listRef.current?.querySelector("button")?.focus({ preventScroll: true });
    return () => {
      mounted.current = false;
    };
  }, []);

  // An accepted send is not a canceled one: only a chooser that had not sent anything says so.
  const sending = useRef(false);
  useEffect(() => {
    sending.current = command.pending;
  });
  useEffect(() => {
    if (!retired) return;
    if (!sending.current) tellRetired?.("Your unsent cast was canceled: this character can no longer pay.");
    onClose();
  }, [retired, onClose, tellRetired]);
  const spell = sheet.calculated.spells.find(entry => entry.sourceId === sourceId && entry.id === spellId);
  if (!spell || retired) return null;
  const source = sheet.build.spellSources.find(entry => entry.id === sourceId);
  const options = pcCastChoices(sheet, sourceId, spellId);
  const details = spell.details;
  const facts = [spell.level === 0 ? "Cantrip" : `Level ${spell.level}`, details?.castingTime, details?.range].filter(Boolean).join(" · ");
  const casting = [
    source?.origin.name,
    spell.dc !== undefined ? `Save DC ${spell.dc}` : undefined,
    spell.attack !== undefined ? `Attack ${formatModifier(spell.attack)}` : undefined,
  ].filter(Boolean).join(" · ");

  const cast = async (choice: PcCastChoice) => {
    const { payment } = choice;
    const outcome = await command.submit(
      { kind: "cast", sourceId, spellId, payment, expected: { build: sheet.revisions.build, play: sheet.revisions.play } },
      {
        describe: () => `Cast ${spell.name} using ${choice.label}.`,
        current: next => {
          const pool = "poolId" in payment ? next.calculated.pools.find(entry => entry.id === payment.poolId) : undefined;
          return pool ? describeCounter(pool.label, pool) : undefined;
        },
      },
    );
    if (outcome?.kind !== "ok" || !mounted.current) return;
    onClose();
    anchor.focus();
  };

  return (
    <Popover
      id={popoverId}
      label={`Cast ${spell.name}`}
      anchorRef={anchorRef}
      align="end"
      portalContainer={modalContainer(anchor)}
      className={styles.popover}
      onClose={onClose}
    >
      <div className={styles.content} data-popover-row>
        <header className={styles.header}>
          <div className={styles.title}>
            <strong><SpellActionName spell={spell} preferSide>{spell.name}</SpellActionName></strong>
            {details?.concentration && <MicroBadge tone="info">Concentration</MicroBadge>}
          </div>
          <p>{facts}</p>
          <p>{casting}</p>
          {owner && <p>Charges {owner}.</p>}
          {details?.materialCost && <p>Material cost: {details.materialCost}</p>}
        </header>
        {options.length > 0 ? (
          <div ref={listRef} role="group" aria-labelledby={useLabelId} className={styles.choices}>
            <span id={useLabelId} className={styles.useLabel}>{options.some(option => "poolId" in option.payment) ? "Use" : "Cast"}</span>
            {options.map(option => (
              <button
                key={paymentKey(option.payment)}
                type="button"
                className={styles.choice}
                aria-disabled={command.locked || undefined}
                // Enter held down on Cast must not go on to spend a slot.
                onKeyDown={event => {
                  if (event.repeat && event.key === "Enter") event.preventDefault();
                }}
                onClick={() => void cast(option)}
              >
                <span>{choiceLabel(option)}</span>{" "}
                {option.remaining && <span className={styles.remaining}>{option.remaining}</span>}
              </button>
            ))}
          </div>
        ) : !command.pending && <p className={styles.empty}>{spell.binding ? castUnavailable(sheet, spell) : "No eligible slot or free use remains for this spell."}</p>}
        <CommandNote command={command} />
      </div>
    </Popover>
  );
}
