import { useState } from "react";
import type { HealingRecipient, PaladinCondition } from "shared/DTO/pcSheets/paladin.js";
import { healingRecipient, healingSelf, receivesLight, removable, touchCost } from "shared/domain/encounters/dnd5e/pcPaladin/healing.js";
import { paladinPool, steedMaximum } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { Button } from "src/components/Button/Button.js";
import { Amount, Commit, Name, Roll, Toggle, type Controls } from "./controls.js";
import styles from "./Paladin.module.css";

export function Healing({ controls }: { controls: Controls }) {
  const { sheet, paladin, state } = controls;
  const [recipient, setRecipient] = useState<"self" | "steed" | "other">("self");
  const other = recipient === "other";
  const [name, setName] = useState("");
  const [missing, setMissing] = useState("");
  const [bloodied, setBloodied] = useState(false);
  const [hp, setHp] = useState("");
  const [light, setLight] = useState("");
  const [remove, setRemove] = useState<PaladinCondition[]>([]);
  const [radiant, setRadiant] = useState("");
  const target: HealingRecipient = recipient === "steed" ? { kind: "steed", feet: 5 } : other
    ? { kind: "other", name, feet: 5, bloodied, ...(missing && { missing: Number(missing) }) } : healingSelf(sheet);
  const resolved = healingRecipient(state, target);
  const pool = paladinPool(sheet, paladin, "hands");
  const available = removable(paladin, recipient === "self" ? sheet : undefined);
  const chosen = remove.filter(condition => available.includes(condition));
  const paid = touchCost(Number(hp), chosen);
  const limit = Math.max(0, Math.min((pool?.current ?? 0) - 5 * chosen.length,
    !resolved ? 0 : resolved.kind === "other" ? resolved.missing ?? Infinity : sheet.vitals.maxHp - sheet.vitals.currentHp));
  const extra = Number(hp) > 0 && resolved && receivesLight(sheet, paladin, resolved);
  const clear = () => { setHp(""); setLight(""); setRemove([]); };
  const pick = (next: typeof recipient) => { clear(); setRecipient(next); };
  return (
    <>
      <div className={styles.line}><strong>Lay on Hands</strong><span>{pool ? `${pool.current} / ${pool.capacity} points` : "No linked pool"}</span></div>
      <div className={styles.row}>
        <Button size="sm" aria-pressed={recipient === "self"} onClick={() => pick("self")}>Myself · {sheet.vitals.currentHp}/{sheet.vitals.maxHp} HP</Button>
        {state.steed && <Button size="sm" aria-pressed={recipient === "steed"} onClick={() => pick("steed")}>
          Touch {state.steed.form} · {state.steed.hp}/{steedMaximum(state.steed.rank)} HP
        </Button>}
        <Button size="sm" aria-pressed={other} onClick={() => pick("other")}>Creature I can touch</Button>
      </div>
      {other && <>
        <div className={styles.row}>
          <Name label="Recipient" value={name} change={setName} />
          <Amount label="Missing HP" value={missing} change={setMissing} placeholder={state.effects?.beacon ? "Required for Beacon" : "Optional"} />
        </div>
        {paladin.traits.lightbringer && <Toggle checked={bloodied} change={setBloodied}>Bloodied in my aura</Toggle>}
      </>}
      <div className={styles.row}>
        <Amount label="HP to restore" value={hp} change={setHp} max={limit} placeholder="0" />
        <Button size="sm" disabled={!limit} onClick={() => setHp("1")}>1 HP</Button>
        <Button size="sm" disabled={!limit} onClick={() => setHp(String(limit))}>Max · {limit}</Button>
      </div>
      {extra && <Roll label="Lightbringer · d6" sides={6} value={light} change={setLight} />}
      {available.length > 0 && <fieldset className={styles.choices}>
        <legend>End conditions · 5 points each</legend>
        {available.map(name => <Toggle key={name} checked={chosen.includes(name)}
          change={on => setRemove(on ? [...chosen, name] : chosen.filter(entry => entry !== name))}>{name}</Toggle>)}
      </fieldset>}
      {target.kind === "board" && <p>The board controls HP and conditions. Spend here, then apply the result on the board.</p>}
      {other && <p>Only your pool changes. Apply healing and conditions to the recipient at the table.</p>}
      <Commit controls={controls} action={{ kind: "hands", target, hp: Number(hp), remove: chosen, ...(extra && { light: Number(light) }) }}
        issue={other && !name.trim() ? "Name the recipient." : extra && !light ? "Enter the extra d6." : undefined} onDone={clear}>
        Bonus action · Spend {paid} {paid === 1 ? "point" : "points"}
      </Commit>
      {paladin.traits.infusion && <div className={styles.group}>
        <strong>Infusion of Light</strong>
        <Amount label="Radiant damage rolled for your spell" value={radiant} change={setRadiant} min={1} />
        <Commit controls={controls} action={{ kind: "infusion", radiant: Number(radiant) }} secondary
          issue={!radiant ? "Use the total rolled, before reductions." : undefined} onDone={() => setRadiant("")}>
          Restore {Math.min(Number(radiant), pool?.spent ?? 0)} points
        </Commit>
      </div>}
    </>
  );
}
