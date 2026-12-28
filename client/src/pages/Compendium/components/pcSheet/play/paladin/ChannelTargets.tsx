import { useState } from "react";
import type { GroupChannel, PaladinTarget } from "shared/DTO/pcSheets/paladin.js";
import { paladinMagic } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { groupLimit, groupRule } from "shared/domain/encounters/dnd5e/pcPaladin/channel.js";
import { PALADIN_TRAITS } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { Commit, Toggle, type Controls } from "./controls.js";
import { Targets } from "./Targets.js";
import styles from "./Paladin.module.css";

export function ChannelTargets({ controls, rule }: { controls: Controls; rule: GroupChannel }) {
  const { sheet, paladin } = controls;
  const { dc, bonus } = paladinMagic(sheet, paladin);
  const { range, save, confirm, result, repeat } = groupRule[rule];
  const max = groupLimit(rule, bonus);
  const [targets, setTargets] = useState<PaladinTarget[]>(rule === "will" ? [] : [{ name: "", feet: 5 }]);
  const [confirmed, setConfirmed] = useState(false);
  const [rating, setRating] = useState("");
  const ask = (next: PaladinTarget[]) => {
    setTargets(next);
    setConfirmed(false);
  };
  const name = PALADIN_TRAITS[rule].name;
  const issue = (targets.length === 0 && rule !== "will") || targets.some(row => !row.name.trim()) ? "Name each creature you chose."
    : rule === "control" && !rating ? "Choose the target’s CR." : undefined;
  return <>
    <p>{range} ft. · {rule === "will" && "You and "}{max ? `up to ${max}` : "all eligible creatures"}
      {save && ` · ${save} DC ${dc}`}</p>
    <p>{result} {repeat}</p>
    <Targets label="creature" range={range} targets={targets} change={ask} max={max} />
    {rule === "control" && <label className={styles.field}>Undead challenge rating
      <select value={rating} onChange={event => setRating(event.target.value)}>
        <option value="">Choose CR below {paladin.entry.level}</option>
        {[0, 0.125, 0.25, 0.5, ...Array.from({ length: paladin.entry.level - 1 }, (_, i) => i + 1)].map(value =>
          <option value={value} key={value}>{value === 0 || value >= 1 ? value : `1/${1 / value}`}</option>)}
      </select>
    </label>}
    {targets.length > 0 && <Toggle checked={confirmed} change={setConfirmed}>{confirm}</Toggle>}
    <Commit controls={controls} issue={issue} action={{ kind: "group", rule, targets, confirmed, ...(rating && { cr: Number(rating) }) }}
      onDone={() => { ask([]); setRating(""); }}>
      {name} · {rule === "challenge" ? "Bonus action" : rule === "abjure" || rule === "wrath" ? "Magic action" : "Action"}
    </Commit>
  </>;
}

export function ActiveGroups({ controls }: { controls: Controls }) {
  return controls.state.groups?.map(({ rule, targets, rounds, dc }, group) => {
    const { save, result, repeat } = groupRule[rule];
    return <div key={group} className={styles.group}>
      <div className={styles.line}><strong>{PALADIN_TRAITS[rule].name}</strong>
        <span>{rounds ? `${rounds} rounds left` : "Until released"}{save && ` · ${save} DC ${dc}`}</span>
      </div>
      <p>{result} {repeat}</p>
      {targets.map(({ name, pending }) => {
        const base = { kind: "resolve", group, target: name } as const;
        return <div key={name} className={styles.line}>
          <span>{name} · {pending ? "Save pending" : "Active"}</span>
          <div className={styles.row}>
            {(pending || repeat) && <Commit controls={controls} action={{ ...base, result: "saved" }} secondary>Saved</Commit>}
            {pending
              ? <Commit controls={controls} action={{ ...base, result: "failed" }} secondary>Failed</Commit>
              : <Commit controls={controls} action={{ ...base, result: "end" }} secondary>End</Commit>}
          </div>
        </div>;
      })}
    </div>;
  });
}
