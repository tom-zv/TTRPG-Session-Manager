import { useId, useState, type RefObject } from "react";
import type { PcCastingPayment, PcSheet, PcSpellGrantId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { applyPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import { formatModifier } from "./AbilitiesAndSkills.js";
import styles from "./PlayTab.module.css";

export type PcCastChoice = {
  payment: PcCastingPayment;
  /** The paying pool or method, e.g. "Pact Magic (level 1)". */
  label: string;
  /** Remaining uses of the paying pool, e.g. "1 of 2 left". */
  remaining?: string;
  castLevel: number;
};

const paymentKey = (payment: PcCastingPayment) => "poolId" in payment ? `${payment.kind}:${payment.poolId}` : payment.kind;

/**
 * The ways this grant can be cast now. Each candidate is checked with step 01's command planner
 * against the canonical sheet, so the dialog never picks a winning source with its own rules.
 */
export function pcCastChoices(sheet: PcSheet, sourceId: PcSpellSourceId, spellId: PcSpellGrantId): PcCastChoice[] {
  const spell = sheet.calculated.spells.find(entry => entry.sourceId === sourceId && entry.id === spellId);
  if (!spell) return [];
  const pools = sheet.calculated.pools;
  const candidates: { payment: PcCastingPayment; label: string }[] = [
    { payment: { kind: "atWill" }, label: "At will" },
    { payment: { kind: "ritual" }, label: "As a ritual (no slot)" },
    ...(spell.freeUsePoolId ? [{ payment: { kind: "freeUse", poolId: spell.freeUsePoolId } as const, label: "Free use" }] : []),
    // Spellcasting slots by level, then Pact Magic: display order only; eligibility comes from the planner.
    ...[...pools.filter(pool => pool.kind === "slot"), ...pools.filter(pool => pool.kind === "pact")]
      .map(pool => ({ payment: { kind: "slot", poolId: pool.id } as const, label: pool.label })),
  ];
  const expected = { build: sheet.revisions.build, play: sheet.revisions.play };
  return candidates.flatMap(({ payment, label }) => {
    const result = applyPcSheetCommand(sheet, { kind: "cast", sourceId, spellId, payment, expected });
    if (!result.ok || !result.cast) return [];
    const pool = "poolId" in payment ? pools.find(entry => entry.id === payment.poolId) : undefined;
    return [{
      payment,
      castLevel: result.cast.castLevel,
      label: pool?.label ?? label,
      remaining: pool ? `${pool.current} of ${pool.capacity} left` : undefined,
    }];
  });
}

type CastPoolDialogProps = {
  open: boolean;
  sourceId: PcSpellSourceId;
  spellId: PcSpellGrantId;
  onClose: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** Defaults to `pcCastChoices` on the current sheet. */
  choices?: PcCastChoice[];
};

/**
 * Chooses how to pay for a cast: eligible free uses, Spellcasting slots and Pact Magic. The
 * granting source's attack and DC stay the same whichever pool pays (design §4).
 */
export function CastPoolDialog({ open, sourceId, spellId, onClose, returnFocusRef, choices }: CastPoolDialogProps) {
  const { sheet } = usePcSheetAdapter();
  const command = useCommand();
  const groupName = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const spell = sheet.calculated.spells.find(entry => entry.sourceId === sourceId && entry.id === spellId);
  const source = sheet.build.spellSources.find(entry => entry.id === sourceId);
  const options = choices ?? pcCastChoices(sheet, sourceId, spellId);
  const chosen = options.find(option => paymentKey(option.payment) === selected) ?? (options.length === 1 ? options[0] : undefined);

  const close = () => {
    setSelected(null);
    command.dismiss();
    onClose();
  };

  if (!spell) return null;
  const casting = [
    source?.origin.name,
    spell.dc !== undefined ? `Save DC ${spell.dc}` : undefined,
    spell.attack !== undefined ? `Attack ${formatModifier(spell.attack)}` : undefined,
  ].filter(Boolean).join(" · ");

  return (
    <Dialog isOpen={open} onClose={close} title={`Cast ${spell.name}`} returnFocusRef={returnFocusRef}>
      <form
        className={styles.dialogForm}
        onSubmit={async event => {
          event.preventDefault();
          if (!chosen) return;
          const outcome = await command.submit(
            { kind: "cast", sourceId, spellId, payment: chosen.payment, expected: { build: sheet.revisions.build, play: sheet.revisions.play } },
            {
              describe: () => `Cast ${spell.name} using ${chosen.label}.`,
              current: next => {
                if (!("poolId" in chosen.payment)) return undefined;
                const { poolId } = chosen.payment;
                const pool = next.calculated.pools.find(entry => entry.id === poolId);
                return pool ? `${pool.label}: ${pool.current} of ${pool.capacity} left.` : undefined;
              },
            },
          );
          if (outcome?.kind === "ok") close();
        }}
      >
        <p className={styles.castSource}>{casting}</p>
        {spell.details?.concentration && <p className={styles.muted}>Requires Concentration.</p>}
        {spell.details?.materialCost && <p className={styles.muted}>Material cost: {spell.details.materialCost}</p>}
        {options.length === 0 ? (
          <p>No eligible slot or free use remains for this spell.</p>
        ) : (
          <fieldset className={styles.choiceList}>
            <legend>Pay with</legend>
            {options.map(option => {
              const key = paymentKey(option.payment);
              return (
                <label key={key} className={styles.choice}>
                  <input
                    type="radio"
                    name={groupName}
                    value={key}
                    checked={chosen ? paymentKey(chosen.payment) === key : false}
                    onChange={() => setSelected(key)}
                  />
                  <span>
                    {option.label}
                    {option.remaining && <span className={styles.muted}> · {option.remaining}</span>}
                    {option.castLevel > spell.level && <span className={styles.muted}> · cast at level {option.castLevel}</span>}
                  </span>
                </label>
              );
            })}
          </fieldset>
        )}
        <CommandNote command={command} />
        <div className={styles.dialogActions}>
          <Button variant="primary" type="submit" disabled={!chosen || command.locked} loading={command.pending}>
            Cast
          </Button>
          <Button onClick={close}>Cancel</Button>
        </div>
      </form>
    </Dialog>
  );
}
