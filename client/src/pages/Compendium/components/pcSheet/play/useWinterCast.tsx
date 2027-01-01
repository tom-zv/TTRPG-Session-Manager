import { useRef, useState } from "react";
import type { TempHpChoice } from "shared/DTO/pcSheets/artificer.js";
import type { PcPoolId, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { WinterCasting } from "shared/DTO/pcSheets/winterWalker.js";
import { hauntPayments, rimeHp, winterCast } from "shared/domain/encounters/dnd5e/pcWinterWalker.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { NumberField, TempHpPicker, fits } from "../artificer/Controls.js";
import styles from "./CastPopover.module.css";

/** Hunter's Rime and Frozen Haunt, decided in the cast of Hunter's Mark itself. Undefined for every other cast.
 * `onBoard`: this cast marks a creature there, so the board can show the form and end it with the spell.
 * `sending`: the cast's own answer spends the payment under an open popup, which ends no choice. */
export function useWinterCast(spell: PcSpellView | undefined, onBoard: boolean, sending: boolean) {
  const { sheet, context: { authority }, markBoard, rollDie } = usePcSheetAdapter();
  const [roll, setRoll] = useState<number>();
  const [choice, setChoice] = useState<{ value: TempHpChoice; on: string }>();
  const [form, setForm] = useState<PcPoolId>();
  const [formLost, setFormLost] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const held = spell && winterCast(sheet, { sourceId: spell.sourceId, spellId: spell.id });
  const payments = held ? hauntPayments(sheet.calculated.pools, held) : [];
  if (form && !sending && !payments.some(({ id }) => id === form)) {
    setForm(undefined);
    setFormLost(true);
  }
  if (!spell || !held) return undefined;
  const { haunt } = held;
  if (authority.kind !== "persistent" && !markBoard?.cast) {
    // This sheet can pay, but the temporary HP belongs to a board it cannot write to.
    return { ref, ready: true, control: <p>Hunter’s Rime · Set 1d10 + {held.level} temporary HP on the board.
      {haunt && " Frozen Haunt · Spend its use or a level 4+ slot on the sheet."}</p> };
  }
  const current = markBoard?.tempHp ?? sheet.vitals.tempHp;
  const amount = fits(roll, 1, 10) ? rimeHp(held, roll) : undefined;
  // A choice made between other amounts, or by another grant, says nothing about these.
  const on = JSON.stringify([authority.kind, spell.sourceId, spell.id, current, roll, held.level, amount]);
  const tempHp = choice?.on === on ? { choice: choice.value, over: current } : undefined;
  const ready = amount !== undefined && (!current || !!tempHp) && !formLost;
  const own = payments[0]?.id === haunt;
  return {
    ref, ready,
    /** Offers payments before the roll is known. */
    preview: { roll: 1, ...(form && { haunt: form }) } satisfies WinterCasting,
    casting: ready && roll !== undefined ? { roll, ...(tempHp && { tempHp }), ...(form && { haunt: form }) } satisfies WinterCasting : undefined,
    control: <div ref={ref} className={styles.mode}>
      <strong>Hunter’s Rime</strong>
      <div className={styles.useInline}>
        <NumberField label="d10 result" min={1} max={10} value={roll} change={setRoll} />
        <Button onClick={() => setRoll(rollDie?.(10) ?? Math.floor(Math.random() * 10) + 1)}>Roll d10</Button>
      </div>
      {amount !== undefined && <output>{amount} temporary HP</output>}
      {amount !== undefined && current > 0 && <TempHpPicker recipient="You" current={current} grant={amount} value={tempHp?.choice}
        change={value => setChoice({ value, on })} />}
      {(haunt || formLost) && <label className={styles.mode}>
        Frozen Haunt
        <select value={formLost ? "lost" : form ?? ""} onChange={({ target: { value } }) => {
          setForm(payments.find(({ id }) => id === value)?.id);
          setFormLost(false);
        }}>
          {formLost && <option disabled value="lost">Choose again</option>}
          <option value="">Stay as you are</option>
          {payments.map(({ id, label, current }) => <option key={id} value={id}>{own ? "Adopt the form · free use" : `Adopt the form · ${label} · ${current} left`}</option>)}
        </select>
        {formLost && <span role="alert">{haunt ? "That payment" : "Frozen Haunt"} is no longer available. Choose again.</span>}
        {haunt && !payments.length && <span>Used until a Long Rest. Needs a level 4+ slot.</span>}
        {form && <span>Creatures of your choice within 15 feet take 2d4 Cold damage now and at the start of each of your later turns.
          {onBoard ? " Open Frozen Haunt on the board and choose When triggered for the first damage. The cast pays for the form. It ends with the spell." : " The form is not shown. It ends with the spell."}</span>}
      </label>}
    </div>,
  };
}
