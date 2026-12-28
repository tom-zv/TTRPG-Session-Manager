import { useState } from "react";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { WarcraftAction, WarcraftFaction } from "shared/DTO/pcSheets/warcraft.js";
import { trainingChoices, trained } from "shared/domain/encounters/dnd5e/pcWarcraft/training.js";
import type { renown } from "shared/domain/encounters/dnd5e/pcWarcraft/renown.js";
import { Button } from "src/components/Button/Button.js";
import { Check, NumberField } from "../wizard/controls.js";
import { ignoreHeldEnter } from "../play/ReactionUse.js";
import styles from "../wizard/Wizard.module.css";

export interface FactionPanel {
  sheet: PcSheet;
  standing: ReturnType<typeof renown>;
  locked: boolean;
  run: (action: WarcraftAction, description: string) => Promise<boolean>;
}

function Days({ panel, index }: { panel: FactionPanel; index: number }) {
  const [days, setDays] = useState(1);
  const [confirmed, confirm] = useState(false);
  const { sheet, locked, run } = panel;
  const current = sheet.play.warcraftRenown?.courses?.[index];
  if (!current) return null;
  const remaining = 30 - current.days;
  if (!remaining || trained(sheet.build, current)) return <p>{current.name} · Learned</p>;
  const valid = Number.isInteger(days) && days > 0 && days <= remaining;
  return <div className={styles.stack}>
    <p>{current.name} · {current.days} / 30 days</p>
    <progress aria-label={current.name} value={current.days} max={30} />
    {sheet.context.capabilities.editBuild && <>
      <div className={styles.row}>
        <NumberField label="Days completed" min={1} max={remaining} value={days} onChange={setDays} />
        <Button variant="ghost" size="sm" onClick={() => setDays(remaining)}>All {remaining} remaining</Button>
      </div>
      <Check checked={confirmed} onChange={confirm}>8 consecutive hours with a trainer on each day</Check>
      <Button disabled={locked || !valid || !confirmed} onKeyDown={ignoreHeldEnter}
        onClick={() => void run({ kind: "train", index, days, fullDays: true }, days === remaining ? current.name + " learned." : "Training saved.")}>
        {days === remaining ? "Finish training" : "Record days"}
      </Button>
    </>}
  </div>;
}

export function Training({ panel, faction }: { panel: FactionPanel; faction: WarcraftFaction }) {
  const { sheet, locked, run, standing } = panel;
  const [name, pick] = useState("");
  const state = sheet.play.warcraftRenown ?? {};
  const options = trainingChoices(faction, sheet.build, state);
  const course = options.find(row => row.name === name);
  const kirin = faction === "kirin";
  const held = state.courses?.flatMap((row, index) => row.faction === faction ? [index] : []) ?? [];
  const enroll = sheet.context.capabilities.editBuild && (kirin ? standing.remaining > 0 : !!standing.tier);
  if (!enroll && !held.length) return null;
  return <details className={styles.disclosure}>
    <summary>Training · 30 days{kirin ? " · one favor" : ""}</summary>
    <div className={styles.stack}>
      <p>Days can be separate. Complete 8 consecutive hours with the trainer each day.</p>
      {held.map(index => <Days key={index + "-" + state.courses?.[index].days} panel={panel} index={index} />)}
      {enroll && (options.length ? <>
        <label className={styles.stack}>Learn from a trainer
          <select value={course?.name ?? ""} onChange={event => pick(event.target.value)}>
            <option disabled value="">Choose a subject</option>
            {options.map(row => <option key={row.name} value={row.name}>{row.name} · {row.subject}</option>)}
          </select>
        </label>
        {kirin && <p>Only one tool proficiency can come from this perk. A new language takes another favor.</p>}
        <Button disabled={!course || locked} onKeyDown={ignoreHeldEnter} onClick={async () => {
          if (course && await run({ kind: "enroll", course }, "Training started.")) pick("");
        }}>{kirin ? "Request training · 1 favor" : "Start training"}</Button>
      </> : <p>No more training options here.</p>)}
    </div>
  </details>;
}
