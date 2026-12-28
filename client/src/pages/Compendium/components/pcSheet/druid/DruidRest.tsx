import { useState } from "react";
import type { PcDruidLand, PcDruidOmen } from "shared/DTO/pcSheets/druid.js";
import type { PcPoolId, PcRestKind, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { pcDruid, type PcDruid } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { druidTerrain, landChoices } from "shared/domain/encounters/dnd5e/pcDruid/land.js";
import { rollDie } from "src/pages/EncounterManager/components/dnd5e/Shared/dice.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { bonus, Roll } from "./DruidRoll.js";
import styles from "../rest/RestDialog.module.css";

export type DruidRestChoices = {
  natural?: Partial<Record<PcPoolId, number>>;
  walker?: PcSpellId;
  destination?: boolean;
  omen?: PcDruidOmen;
  land?: PcDruidLand;
};

function LandChoice({ druid, value, change }: { druid: PcDruid; value?: PcDruidLand; change(land?: PcDruidLand): void }) {
  const catalog = usePcCatalogAdapter();
  const id = druid.entry.subclass?.catalogId;
  const load = catalog?.useDetails(id ? [id] : []);
  const option = id && load?.options.get(id);
  const current = druidTerrain(druid);
  if (load?.loading) return <p className={styles.muted}>Loading lands…</p>;
  const lands = option ? landChoices(druid, option) : [];
  if (!lands.length) return <p className={styles.muted}>You can keep this land. Other lands are unavailable.</p>;
  const selected = lands.find(land => land.name === (value ?? current?.name));
  return <fieldset className={styles.fieldset}>
    <legend>Circle of the Land</legend>
    <label>Land after resting
      <select value={value ?? ""} onChange={event => change(lands.find(land => land.name === event.target.value)?.name)}>
        <option value="">{current ? `Keep ${current.name} Land` : "Choose later"}</option>
        {lands.filter(land => land.name !== current?.name).map(land => <option key={land.id} value={land.name}>{land.label}</option>)}
      </select>
    </label>
    {selected && <>
      <p>{selected.spells.length ? selected.spells.join(" · ") : "No circle spells available."}</p>
      {druid.level >= 10 && <p>Nature’s Ward · {selected.resistance} resistance</p>}
    </>}
  </fieldset>;
}

export function shortRestChoices(draft?: DruidRestChoices) {
  const slots = Object.entries(draft?.natural ?? {}).flatMap(([poolId, amount]) => amount ? [{ poolId: poolId as PcPoolId, amount }] : []);
  return { ...slots.length && { naturalRecovery: { slots } },
    ...draft?.walker && { walkerInDreams: { spellId: draft.walker, hasDestination: draft.destination } } };
}

export function DruidRest({ kind, value = {}, change }: {
  kind: PcRestKind;
  value?: DruidRestChoices;
  change(next: DruidRestChoices): void;
}) {
  const { sheet, rollDie: roll } = usePcSheetAdapter();
  const [hearth, setHearth] = useState(false);
  const druid = pcDruid(sheet.build);
  if (!druid || druid.level < 2) return null;
  const { level, circle } = druid;
  const { calculated, play } = sheet;
  const resources = calculated.pools;
  const natural = resources.find(pool => pool.id === druid.pool("natural-recovery"));
  const expended = resources.filter(slot => slot.kind === "slot" && (slot.slotLevel ?? 6) < 6 && slot.spent && !slot.slotFor);
  const sum = expended.reduce((n, slot) => n + (value.natural?.[slot.id] ?? 0) * slot.slotLevel!, 0);
  const dreams = calculated.spells.filter(spell => spell.druidGrant === "dreams" && spell.eligible &&
    resources.some(pool => pool.id === spell.rights?.poolId && pool.current));
  const selected = dreams.find(spell => spell.id === value.walker);
  const long = kind === "long";
  return <>
    {long && <p className={styles.muted}>After resting, change Druid preparations on Spells and replace one known form on Play.</p>}
    {long && circle === "land" && <LandChoice druid={druid} value={value.land} change={land => change({ ...value, land })} />}
    {long && circle === "stars" && level >= 6 && <fieldset className={styles.fieldset}>
      <legend>Cosmic Omen</legend>
      {play.druid?.starMap?.held === false ? <p>Hold your Star Map on Play to consult it.</p> :
        <div className={styles.poolRow}>
          <label className={styles.poolLabel}>Consult Star Map
            <select value={value.omen ?? ""} onChange={event => change({ omen: event.target.value as PcDruidOmen || undefined })}>
              <option value="">Skip</option><option value="weal">Even · Weal (+1d6)</option><option value="woe">Odd · Woe (−1d6)</option>
            </select>
          </label>
          <Button type="button" size="sm" onClick={() => change({ omen: (roll ?? rollDie)(6) % 2 ? "woe" : "weal" })}>Roll omen</Button>
        </div>}
    </fieldset>}
    {!long && circle === "land" && level >= 6 && !!natural?.current && expended.length > 0 &&
      <fieldset className={styles.fieldset}>
        <legend>Natural Recovery · {sum} / {Math.ceil(level / 2)} slot levels</legend>
        <p className={styles.muted}>Use once per Long Rest. Your free circle spell is separate.</p>
        {expended.map(slot => <label key={slot.id} className={styles.poolRow}>
          <span className={styles.poolLabel}>{slot.label} · {slot.spent} spent</span>
          <input type="number" min={0} max={slot.spent} value={value.natural?.[slot.id] ?? 0} className={styles.rollInput}
            onChange={event => change({ natural: { ...value.natural, [slot.id]: Math.max(0, Math.trunc(Number(event.target.value))) } })} />
        </label>)}
      </fieldset>}
    {circle === "dreams" && level >= 6 && <fieldset className={styles.fieldset}>
      <legend>Hearth of Moonlight and Shadow</legend>
      <label className={styles.check}><input type="checkbox" checked={hearth} onChange={event => setHearth(event.target.checked)} />Guard this rest</label>
      {hearth && <>
        <p>Allies inside the 30 ft. sphere get +5 to Stealth and Perception. Total cover blocks it. Light from open flames stays inside. The sphere ends if you leave or finish resting.</p>
        {(["stealth", "perception"] as const).map(skill => {
          const mod = calculated.skills[skill];
          return <Roll key={skill} name={skill} dice={`1d20${bonus(5 - 2 * sheet.vitals.exhaustion + (typeof mod.total === "number" ? mod.total : mod.derived))}`} />;
        })}
      </>}
    </fieldset>}
    {!long && circle === "dreams" && level >= 14 && dreams.length > 0 && <fieldset className={styles.fieldset}>
      <legend>Walker in Dreams</legend>
      <label>Cast without a slot or materials
        <select value={selected?.id ?? ""} onChange={event => change({ walker: dreams.find(spell => spell.id === event.target.value)?.id })}>
          <option value="">Skip</option>
          {dreams.map(spell => <option key={spell.id} value={spell.id}>{spell.name}</option>)}
        </select>
      </label>
      {selected?.name.toLowerCase() === "dream" && <p>You are the messenger.</p>}
      {selected?.name.toLowerCase() === "teleportation circle" && <>
        <label className={styles.check}><input type="checkbox" checked={!!value.destination}
          onChange={event => change({ ...value, destination: event.target.checked })} />
          I’ve finished a Long Rest on this plane</label>
        <p>{value.destination ? "The portal leads to the last place you finished a Long Rest on this plane."
          : "Without a destination the portal fails. You keep your use of Walker in Dreams."}</p>
      </>}
    </fieldset>}
  </>;
}
