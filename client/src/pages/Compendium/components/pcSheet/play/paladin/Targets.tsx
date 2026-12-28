import type { PaladinTarget } from "shared/DTO/pcSheets/paladin.js";
import { Button } from "src/components/Button/Button.js";
import { Amount, Name } from "./controls.js";
import styles from "./Paladin.module.css";

export function Target({ label, target, change, range }: {
  label: string; target: PaladinTarget; change: (target: PaladinTarget) => void; range: number;
}) {
  return <div className={styles.row}>
    <Name label={label} value={target.name} change={name => change({ ...target, name })} />
    <Amount label="Distance (ft.)" value={Number.isFinite(target.feet) ? String(target.feet) : ""}
      change={value => change({ ...target, feet: value ? Number(value) : NaN })} max={range} />
  </div>;
}

export function Targets({ label, targets, change, range, max = 30 }: {
  label: string; targets: PaladinTarget[]; change: (targets: PaladinTarget[]) => void; range: number; max?: number;
}) {
  return <>
    {targets.map((row, index) => <div className={styles.row} key={index}>
      <Target label={`${label} ${index + 1}`} target={row} range={range}
        change={target => change(targets.map((entry, i) => i === index ? target : entry))} />
      <Button size="sm" variant="ghost" aria-label={`Remove ${label} ${index + 1}`}
        onClick={() => change(targets.filter((_, i) => index !== i))}>Remove</Button>
    </div>)}
    {targets.length < max && <Button size="sm" onClick={() => change([...targets, { name: "", feet: Math.min(5, range) }])}>Add {label}</Button>}
  </>;
}
