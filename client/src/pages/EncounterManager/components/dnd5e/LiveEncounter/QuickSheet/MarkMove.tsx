import { useId, useState, type RefObject } from "react";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { Button } from "src/components/Button/Button.js";
import type { QuickSheetBinding } from "./quickSheetBindings.js";
import styles from "./MarkMove.module.css";

type Props = {
  caster: DnD5eEntity;
  move: NonNullable<QuickSheetBinding["markMove"]>;
  offline?: boolean;
  /** The open sheet, which takes the focus once this control goes away with the mark. */
  sheet: RefObject<HTMLElement | null>;
};

/** Offers the same Hunter's Mark or Hex a new quarry once the marked creature fell. A pick never outlives that mark on that creature. */
export function MarkMove(props: Props) {
  const { caster, move } = props;
  return <MoveForm key={`${caster.instanceId}:${move.applicationId}:${move.quarryId}`} {...props} />;
}

function MoveForm({ caster, move, offline, sheet }: Props) {
  const name = caster.displayName ?? caster.name;
  const disabled = move.disabled || offline;
  const id = useId();
  const [picked, setPicked] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  // A pick is not kept while nothing can be picked.
  if (picked !== undefined && !busy && move.wait) setPicked(undefined);
  else if (picked !== undefined && !busy && !move.quarries.some(row => row.id === picked)) {
    setPicked(undefined);
    setProblem("That creature is no longer available. Choose again.");
  }
  const submit = async () => {
    if (picked === undefined) return;
    setBusy(true);
    setProblem(undefined);
    const outcome = await move.send({ applicationId: move.applicationId, quarryId: picked });
    setBusy(false);
    setPicked(undefined);
    if (outcome.kind === "ok") {
      if (document.activeElement === document.body) sheet.current?.querySelector("h2")?.focus({ preventScroll: true });
    }
    else setProblem(outcome.kind === "conflict" ? outcome.reason : outcome.kind === "failed" ? outcome.message : undefined);
  };
  return (
    <section className={styles.move} aria-label={`Move ${move.name}`}>
      <p id={id}>{move.from} dropped to 0 HP. {move.wait
        ? `${move.name} can move on ${move.wait === "laterTurn" ? "a later turn of " : ""}${name}${move.wait === "turn" ? "'s turn" : ""}.`
        : `${move.name} can move.`}</p>
      {!move.wait && move.used && <p>{move.used}</p>}
      {!move.wait && <div className={styles.controls}>
        <select aria-label="New quarry" aria-describedby={id} value={picked ?? ""} disabled={disabled || busy}
          onChange={event => { setPicked(event.target.value ? Number(event.target.value) : undefined); setProblem(undefined); }}>
          <option value="">New quarry</option>
          {move.quarries.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select>
        <Button size="sm" variant="secondary" disabled={disabled || picked === undefined} loading={busy} onClick={() => void submit()}>
          Move · Bonus Action
        </Button>
      </div>}
      {problem && <p role="alert">{problem}</p>}
    </section>
  );
}
