import { useState } from "react";
import { healingSelf } from "shared/domain/encounters/dnd5e/pcPaladin/healing.js";
import { paladinPool } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { PALADIN_TRAITS } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { Amount, Commit, Name, Roll, Toggle, type Controls } from "./controls.js";

export const TRIGGERS = ["sentinel", "spirit", "scornful"] as const;

export function Trigger({ controls, rule }: { controls: Controls; rule: typeof TRIGGERS[number] }) {
  const [value, setValue] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const { sheet, paladin } = controls;
  const { currentHp, maxHp, tempHp } = sheet.vitals;
  const { name } = PALADIN_TRAITS[rule];
  const target = healingSelf(sheet);
  const reset = () => { setValue(""); setConfirmed(false); };
  if (rule === "sentinel" && (target.kind === "board" || !currentHp)) return <>
    <strong>{name}</strong>
    <p>{paladinPool(sheet, paladin, rule)?.current ?? 0} use left · Drop to 1 HP, then regain {3 * paladin.entry.level} HP.</p>
    <p>{!currentHp ? "If you missed this choice, undo the hit before entering its damage again."
      : "Choose Undying Sentinel in the board’s damage review when the hit would drop you to 0 HP without killing you outright."}</p>
  </>;
  return <>
    <strong>{name}</strong>
    {rule !== "scornful" && <p>{currentHp} / {maxHp} HP · {tempHp} temporary HP{target.kind === "board" && " · Apply healing on the board"}</p>}
    {rule === "scornful" && <>
      <Name label="Attacker" value={value} change={setValue} />
      <Toggle checked={confirmed} change={setConfirmed}>A creature hit me with an attack</Toggle>
      <Commit controls={controls} action={{ kind: "scornful", attacker: value, hit: confirmed }} issue={!value.trim() ? "Name the attacker." : undefined}
        onDone={reset}>Resolve psychic damage · No action</Commit>
    </>}
    {rule === "sentinel" && <>
      <p>{paladinPool(sheet, paladin, rule)?.current ?? 0} use left · Drop to 1 HP, then regain {3 * paladin.entry.level} HP.</p>
      <Amount label="Incoming damage before applying to HP" value={value} change={setValue} min={1} />
      <Toggle checked={confirmed} change={setConfirmed}>This drops me to 0 HP without killing me outright</Toggle>
      <Commit controls={controls} issue={!value ? "Enter incoming damage." : undefined}
        action={{ kind: "sentinel", target, notKilled: confirmed, incoming: Number(value) }} onDone={reset}>
        Use Undying Sentinel · No action
      </Commit>
    </>}
    {rule === "spirit" && <>
      <p>Regain 1d6 + {Math.floor(paladin.entry.level / 2)} HP when below half HP at the end of your turn.</p>
      <Roll label="Healing die" sides={6} value={value} change={setValue} />
      <Toggle checked={confirmed} change={setConfirmed}>I’m ending my turn in combat</Toggle>
      <Commit controls={controls} issue={!value ? "Roll a d6." : undefined} onDone={reset}
        action={{ kind: "spirit", target, endInCombat: confirmed, roll: Number(value) }}>
        Resolve Protective Spirit · No action
      </Commit>
    </>}
  </>;
}
