import { useState } from "react";
import type { DiamondDust, HealingTarget, PaladinRestoration } from "shared/DTO/pcSheets/paladin.js";
import type { PcSpellView } from "shared/DTO/pcSheets/types.js";
import { healingSelf } from "shared/domain/encounters/dnd5e/pcPaladin/healing.js";
import { diamondDust, restorationChoices, restorationSpell } from "shared/domain/encounters/dnd5e/pcPaladin/restoration.js";
import { Amount, Commit, Name, Toggle, type Controls } from "./controls.js";
import { Target } from "./Targets.js";
import { usePayment } from "./payment.js";
import styles from "./Paladin.module.css";

export function Restoration({ controls, spell }: { controls: Controls; spell: PcSpellView }) {
  const { sheet, state } = controls;
  const { cast, picker } = usePayment(controls, spell);
  const name = restorationSpell(spell);
  const greater = name === "Greater Restoration";
  const [swift, setSwift] = useState(!!controls.swift);
  const [self, setSelf] = useState(true);
  const [other, setOther] = useState({ name: "", feet: 5 });
  const [effect, setEffect] = useState("");
  const [source, setSource] = useState("");
  const [cursed, setCursed] = useState(false);
  const [stock, setStock] = useState("");
  const [value, setValue] = useState("");
  const [consume, setConsume] = useState(false);
  const target: HealingTarget = self ? healingSelf(sheet) : { kind: "other", ...other, bloodied: false };
  const revision = sheet.inventory.revision;
  const choices = restorationChoices(sheet, target, greater).map(option => ({
    ...option, key: option.item ? `item:${revision}:${option.item.rowId}` : `${option.effect}:${option.conditionId ?? ""}`,
  }));
  const choice = choices.find(row => row.key === effect);
  const stacks = greater && sheet.context.capabilities.commands.includes("consumeItem") ? sheet.inventory.items.flatMap(row => {
    const dose = diamondDust(row);
    return dose ? [{ row, dose, key: `${revision}:${row.rowId}` }] : [];
  }) : [];
  const stack = stacks.find(row => row.key === stock);
  const dust: DiamondDust | undefined = !greater || !consume ? undefined
    : stack ? { kind: "carried", rowId: stack.row.rowId, revision }
      : stock === "table" ? { kind: "table", valueGp: Number(value), consumed: true } : undefined;
  const expedited = greater && !!state.effects?.elder && swift;
  const action: PaladinRestoration | undefined = choice && cast && {
    kind: "restore", cast, target, effect: choice.effect,
    ...(choice.conditionId && { conditionId: choice.conditionId }),
    ...(choice.item && cursed && { attunement: { rowId: choice.item.rowId, revision, cursed: true } }),
    ...(choice.needsSource && { source: source.trim() }), ...(dust && { dust }), ...(expedited && { swift: true }),
  };
  const issue = choice?.item && !cursed ? "Confirm this attunement is cursed."
    : choice?.needsSource && !source.trim() ? "Name the effect to end."
      : !self && !other.name.trim() ? "Name the creature you can touch."
        : greater && (!dust || dust.kind === "table" && dust.valueGp < 100) ? "Confirm a dose worth 100 GP or more." : undefined;
  const select = (key: string) => { setEffect(key); setCursed(false); setSource(""); };
  const reset = () => { select(""); setConsume(false); setValue(""); setStock(""); };
  return <div className={styles.group}>
    <label className={styles.field}>Recipient · Touch
      <select value={self ? "self" : "other"} onChange={event => { setSelf(event.target.value === "self"); reset(); }}>
        <option value="self">Myself</option>
        <option value="other">Another creature</option>
      </select>
    </label>
    {!self && <Target label="Creature" target={other} change={setOther} range={5} />}
    {choices.length ? <label className={styles.field}>One effect to end
      <select value={choice?.key ?? ""} onChange={event => select(event.target.value)}>
        <option value="">Choose an effect</option>
        {choices.map(row => <option key={row.key} value={row.key}>{row.title}</option>)}
      </select>
    </label> : <p>No eligible condition. Choose a creature with Blinded, Deafened, Paralyzed or Poisoned.</p>}
    {choice?.needsSource && <Name label="Cause or effect" value={source} change={setSource} />}
    {choice?.item && <Toggle checked={cursed} change={setCursed}>This item is cursed. End its attunement.</Toggle>}
    {(target.kind !== "self" || choice?.needsSource) && <p>{target.kind === "board"
      ? "Apply the removal on the encounter board." : "Resolve the named effect at the table."}</p>}
    {greater && <>
      <label className={styles.field}>Diamond dust · 100+ GP
        <select value={stack?.key ?? (stock === "table" ? stock : "")} onChange={event => {
          setStock(event.target.value); setConsume(false); setValue("");
        }}>
          <option value="">Choose a supply</option>
          {stacks.map(({ row, dose, key }) => <option key={key} value={key} disabled={!dose.enough}>
            {row.quantity} × {dose.unit} GP in Gear · {dose.enough ? `use ${dose.amount}` : "insufficient"}
          </option>)}
          <option value="table">Provided at the table</option>
        </select>
      </label>
      {!stacks.length && <p>For tracked doses, add “Diamond dust (100 GP)” or the per-unit price in Gear.</p>}
      {stock === "table" && <Amount label="Value supplied (GP)" value={value} change={input => {
        setValue(input); setConsume(false);
      }} min={100} />}
      {(stack || stock === "table") && <Toggle checked={consume} change={setConsume}>
        {stack ? `Consume ${stack.dose.amount} from Gear · ${stack.dose.value} GP` : "Consume the supplied dust at the table"}
      </Toggle>}
    </>}
    {picker}
    {greater && state.effects?.elder && <Toggle checked={swift} change={setSwift}>Swift Spells · Bonus action</Toggle>}
    {action && <Commit controls={controls} action={action} issue={issue} onDone={reset}>
      Cast {name} · {greater && !expedited ? "Action" : "Bonus action"}
    </Commit>}
  </div>;
}
