import type { SmiteRider } from "shared/DTO/pcSheets/paladin.js";
import { PALADIN_TRAITS } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { paladinMagic } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { paladinPool } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { Button } from "src/components/Button/Button.js";
import { Amount, Roll, Toggle, type Controls } from "./controls.js";
import { Target, Targets } from "./Targets.js";
import styles from "./Paladin.module.css";

type Inspiring = Extract<SmiteRider, { kind: "inspiring" }>;
type Share = Inspiring["shares"][number];
const mine = (hp = 1): Share => ({ name: "Myself", feet: 0, hp, self: true });

function Shares({ controls, rider, change }: { controls: Controls; rider: Inspiring; change: (next: Inspiring) => void }) {
  const { rolled, shares } = rider;
  const total = rolled + controls.paladin.entry.level;
  const left = total - shares.reduce((sum, row) => sum + row.hp, 0);
  const set = (index: number, patch: Partial<Share>) => change({ ...rider, shares: shares.map((row, i) => index === i ? { ...row, ...patch } : row) });
  return <>
    <Roll label="Inspiring Smite · 2d8" count={2} sides={8} value={String(rolled || "")} change={value => {
      const rolled = Number(value);
      change({ ...rider, rolled, shares: shares.length === 1 && shares[0].self ? [mine(rolled + controls.paladin.entry.level)] : shares });
    }} />
    {rolled >= 2 && <>
      <p>{total} temporary HP · {left < 0 ? `${-left} over` : `${left} left to assign`} · Within 30 ft.</p>
      {shares.map((row, index) => <div key={index} className={styles.group}>
        {!row.self && <Target label="Recipient" target={row} range={30} change={target => set(index, target)} />}
        <div className={styles.row}>
          <Amount label={row.self ? "My temporary HP" : "Temporary HP"} value={String(row.hp || "")} min={1} max={total}
            change={value => set(index, { hp: Number(value), temporary: undefined })} />
          {row.hp + left > 0 && left !== 0 && <Button size="sm" onClick={() => set(index, { hp: row.hp + left, temporary: undefined })}>Balance</Button>}
          <Button size="sm" variant="ghost" onClick={() => change({ ...rider, shares: shares.filter((_, i) => index !== i) })}>Remove</Button>
        </div>
        {row.self && controls.sheet.context.authority.kind === "persistent" && controls.sheet.play.tempHp > 0 && <>
          <label className={styles.field}>My existing temporary HP
            <select value={row.temporary ?? ""} onChange={event => set(index, { temporary: event.target.value as Share["temporary"] || undefined })}>
              <option value="">Choose which to keep</option>
              <option value="keep">Keep my current {controls.sheet.play.tempHp}</option>
              <option value="replace">Take {row.hp} from Inspiring Smite</option>
            </select>
          </label>
          <p>Taking the new grant ends effects tied to the old one, even for the same amount.</p>
        </>}
      </div>)}
      <div className={styles.row}>
        {!shares.some(row => row.self) && <Button size="sm" onClick={() => change({ ...rider, shares: [...shares, mine(Math.max(left, 1))] })}>Include me</Button>}
        {shares.length < total && <Button size="sm" onClick={() => change({ ...rider, shares: [...shares, { name: "", feet: 5, hp: Math.max(left, 1), self: false }] })}>Add recipient</Button>}
      </div>
    </>}
  </>;
}

function defaults(kind: string): SmiteRider | undefined {
  switch (kind) {
    case "inspiring": return { kind, rolled: 0, shares: [mine()] };
    case "dao": return { kind };
    case "djinni": return { kind, feet: 5, visible: false, unoccupied: false };
    case "efreeti": return { kind, second: { name: "", feet: 5 }, visible: false };
    case "marid": return { kind, others: [] };
  }
}

export function OathRider({ controls, rider, change }: {
  controls: Controls; rider?: SmiteRider; change: (next?: SmiteRider) => void;
}) {
  const { sheet, paladin } = controls;
  const options = (["inspiring", "dao", "djinni", "efreeti", "marid"] as const).filter(key => paladin.traits[key]);
  if (!options.length) return null;
  const { dc } = paladinMagic(sheet, paladin);
  const left = paladinPool(sheet, paladin, "channel")?.current ?? 0;
  return <div className={styles.group}>
    <label className={styles.field}>After Divine Smite · {left} Channel Divinity left
      <select value={rider?.kind ?? ""} onChange={event => change(defaults(event.target.value))}>
        <option value="">Save Channel Divinity</option>
        {options.map(key => <option key={key} value={key}>{PALADIN_TRAITS[key].name} · 1 use</option>)}
      </select>
    </label>
    {rider?.kind === "inspiring" && <Shares controls={controls} rider={rider} change={change} />}
    {rider?.kind === "dao" && <p>Grapple and restrain the target · Escape DC {dc}</p>}
    {rider?.kind === "djinni" && <>
      <Amount label="Teleport distance (ft.)" max={30} value={String(rider.feet)} change={value => change({ ...rider, feet: Number(value) })} />
      <Toggle checked={rider.visible && rider.unoccupied} change={value => change({ ...rider, visible: value, unoccupied: value })}>
        I can see the unoccupied destination
      </Toggle>
    </>}
    {rider?.kind === "efreeti" && <>
      <Target label="Second creature" target={rider.second} range={30} change={second => change({ ...rider, second })} />
      <Toggle checked={rider.visible} change={visible => change({ ...rider, visible })}>I can see this creature · Both take 2d4 fire</Toggle>
    </>}
    {rider?.kind === "marid" && <>
      <p>Original target and chosen creatures within 10 ft. of you · Strength DC {dc} or pushed 15 ft. and Prone</p>
      <Targets label="creature" targets={rider.others} range={10} change={others => change({ ...rider, others })} />
    </>}
  </div>;
}
