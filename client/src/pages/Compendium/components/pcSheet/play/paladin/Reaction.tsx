import { useState } from "react";
import { PALADIN_ELEMENTS, type PaladinElement, type PaladinReaction } from "shared/DTO/pcSheets/paladin.js";
import { auraRadius } from "shared/domain/encounters/dnd5e/pcPaladin/aura.js";
import { paladinMagic } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { costsUse, reactionResult, reactionTitle, type ReactionRule } from "shared/domain/encounters/dnd5e/pcPaladin/reactions.js";
import { paladinPool } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { paladinTrait } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { validatePcSheetCommand } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { usePcSheetAdapter } from "../../adapter.js";
import { UseReaction, useNamedReaction } from "../ReactionUse.js";
import { Amount, Commit, Roll, Toggle, type Controls } from "./controls.js";
import { Target } from "./Targets.js";
import styles from "./Paladin.module.css";

const confirms: Record<ReactionRule, string> = {
  runicMastery: "A creature just hit this other creature with an attack roll",
  intercept: "The attacker hit a creature other than me with an attack roll",
  protect: "The attacker is making an attack roll against another creature",
  gloriousDefense: "The attack hit before this AC bonus",
  relentless: "I hit with an opportunity attack and am resolving that reaction",
  soul: "My Vow target just hit or missed with an attack",
  rebuke: "An attack roll just hit me",
  allegiance: "Another creature is taking this damage",
  guardian: "Another creature is taking this damage",
  violent: "This attacker just damaged a creature other than me with an attack",
  vigilant: "This save succeeded",
  legend: "I failed a saving throw and will use the new result",
  scion: "This D20 Test failed",
};

function ReactionUse({ controls, reaction, triggered, issue, reset }: {
  controls: Controls; reaction: PaladinReaction; triggered: boolean; issue?: string; reset: () => void;
}) {
  const { sheet, paladin } = controls;
  const { reactions } = usePcSheetAdapter();
  const { rule } = reaction;
  const price = costsUse(rule) ? paladinPool(sheet, paladin, rule) : undefined;
  const named = useNamedReaction(entry => entry.kind === "feature" && entry.timing === "reaction" && paladinTrait(entry.feature) === rule);
  const action = { kind: "reaction", triggered, reaction } as const;
  const valid = validatePcSheetCommand({ kind: "paladin", action, expected: sheet.revisions });
  const preview = valid.ok && !issue ? reactionResult(controls, reaction) : undefined;
  const error = issue ?? (!valid.ok ? "Check the numbers and target." : undefined);
  const live = sheet.context.authority.kind === "live";
  return <>
    {price && <p>1 {price.label} · {price.current} of {price.capacity} left</p>}
    {preview && !("ok" in preview) && <div className={styles.result} aria-live="polite">
      {preview.lines.map(line => <p key={line}>{line}</p>)}
    </div>}
    {live ? <>
      <p>{rule === "runicMastery"
        ? "The board spends the reaction and Runic Mastery and deducts your HP. Apply the reduced damage to the other creature."
        : "The encounter handles the reaction and payment. Apply any damage on the board."}</p>
      {error ? <p>{error}</p> : !triggered ? <p>Confirm the trigger.</p> : preview && "ok" in preview
        ? <p>{preview.issue.kind === "conflict" ? preview.issue.message : "Check this reaction."}</p>
        : named && reactions?.use ? <UseReaction entry={named} inline /> : <p>Open this character on the encounter board to react.</p>}
    </> : <Commit controls={controls} action={action} issue={error} onDone={reset}>{reactionTitle(rule)} · Reaction</Commit>}
  </>;
}

export function Reaction({ controls, rule }: { controls: Controls; rule: ReactionRule }) {
  const { sheet, paladin, state } = controls;
  const { bonus, dc } = paladinMagic(sheet, paladin);
  const [triggered, setTriggered] = useState(false);
  const [ally, setAlly] = useState(false);
  const [visible, setVisible] = useState(false);
  const [held, setHeld] = useState(false);
  const [covered, setCovered] = useState(false);
  const [apply, setApply] = useState(false);
  const [critical, setCritical] = useState(false);
  const [inRange, setRange] = useState(false);
  const [element, setElement] = useState<PaladinElement>("fire");
  const [ability, setAbility] = useState<"int" | "wis" | "cha">("wis");
  const [save, setSave] = useState("");
  const [value, setValue] = useState("");
  const [ac, setAc] = useState("");
  const [rolled, setRolled] = useState("");
  const [reach, setReach] = useState("5");
  const [target, setTarget] = useState({ name: rule === "soul" ? state.effects?.vow?.targets?.[0] ?? "" : "", feet: 5 });
  const onBoard = sheet.context.authority.kind === "live";
  const protection = rule === "gloriousDefense" || rule === "vigilant" || rule === "scion";
  const absorb = rule === "allegiance" || rule === "guardian";
  const style = rule === "intercept" || rule === "protect";
  const damage = rule === "runicMastery" || absorb || rule === "violent" || rule === "rebuke" || rule === "intercept";
  const saveRequired = rule === "violent" || rule === "rebuke";
  const needsTarget = rule === "runicMastery" || ally || absorb || rule === "soul" || rule === "violent" || style;
  const range = rule === "gloriousDefense" || rule === "runicMastery" ? 10 : rule === "allegiance" || style ? 5 : rule === "guardian" || rule === "scion"
    ? auraRadius(paladin) : rule === "soul" ? Number(reach) : 30;
  const movement = Math.floor((sheet.calculated.speeds.walk ?? 0) / 2);
  const reaction = (): PaladinReaction => {
    switch (rule) {
      case "runicMastery": return { rule, target, visible, damage: Number(value) };
      case "protect": return { rule, target, visible, held };
      case "intercept": return { rule, target, visible, held, damage: Number(value), roll: Number(rolled) };
      case "gloriousDefense": return { rule, attack: Number(value), critical, inRange, ...(ally && { other: { ...target, ac: Number(ac), visible } }) };
      case "legend": return { rule, roll: Number(rolled), modifier: Number(value) };
      case "scion": return { rule, ...(ally && { ally: target }), covered };
      case "relentless": return { rule, move: Number(value) };
      case "soul": return { rule, target, reach: Number(reach) };
      case "rebuke": return { rule, damage: Number(value), element, saved: save === "saved", roll: Number(rolled), apply };
      case "allegiance": case "guardian": return { rule, target, damage: Number(value), apply };
      case "violent": return { rule, attacker: target, damage: Number(value), saved: save === "saved" };
      case "vigilant": return { rule, ability, roll: Number(rolled), ...(ally && { other: { ...target, visible } }) };
    }
  };
  const issue = needsTarget && !target.name.trim() ? "Name the creature."
    : (damage || rule === "gloriousDefense" || rule === "legend") && !value ? "Enter the amount."
    : rule === "gloriousDefense" && ally && !ac ? "Enter the creature’s AC."
    : rule === "soul" && !reach ? "Enter your melee reach."
    : saveRequired && !save ? "Choose the attacker’s save result." : undefined;
  return <>
    <strong>{reactionTitle(rule)}</strong>
    {protection && <Toggle checked={ally} change={setAlly}>{rule === "scion" ? "An ally in my aura" : "Another creature"}</Toggle>}
    {needsTarget && <Target label={rule === "violent" ? "Attacker" : "Creature"} target={target} range={range} change={setTarget} />}
    {(rule === "runicMastery" || ally && rule !== "scion") && <Toggle checked={visible} change={setVisible}>I can see the creature</Toggle>}
    {style && <>
      <Toggle checked={visible} change={setVisible}>I can see the attacker</Toggle>
      <Toggle checked={held} change={setHeld}>I’m holding a Shield{rule === "intercept" && " or a Simple or Martial weapon"}</Toggle>
    </>}
    {rule === "scion" && ally && <Toggle checked={covered} change={setCovered}>Total cover</Toggle>}
    {rule === "gloriousDefense" && <>
      <p>+{bonus} AC against this attack. A new miss lets you strike back.</p>
      <div className={styles.row}>
        {ally && <Amount label="Creature’s AC" value={ac} change={setAc} max={100} />}
        <Amount label="Attack total" value={value} change={setValue} min={-100} max={200} />
      </div>
      <Toggle checked={critical} change={setCritical}>Automatic hit</Toggle>
      <Toggle checked={inRange} change={setRange}>Attacker within my weapon’s range</Toggle>
    </>}
    {rule === "legend" && <>
      <Amount label="Save modifier" value={value} change={setValue} min={-100} max={100} />
      <Roll label="New d20" sides={20} value={rolled} change={setRolled} />
    </>}
    {rule === "relentless" && <Amount label={`Move up to ${movement} ft.`} value={value} change={setValue} placeholder="0" max={movement} />}
    {rule === "soul" && <Amount label="Melee reach (ft.)" value={reach} change={setReach} />}
    {damage && <Amount label="Damage" value={value} change={setValue} min={rule === "rebuke" || rule === "runicMastery" ? 0 : 1} />}
    {rule === "intercept" && <Roll label={`Reduction · 1d10 + ${sheet.calculated.proficiency}`} sides={10} value={rolled} change={setRolled} />}
    {rule === "rebuke" && <label className={styles.field}>Rebuke damage type
      <select value={element} onChange={event => setElement(event.target.value as PaladinElement)}>
        {PALADIN_ELEMENTS.map(type => <option value={type} key={type}>{type}</option>)}
      </select>
    </label>}
    {rule === "vigilant" && <label className={styles.field}>Successful saving throw
      <select value={ability} onChange={event => setAbility(event.target.value as typeof ability)}>
        <option value="int">Intelligence</option><option value="wis">Wisdom</option><option value="cha">Charisma</option>
      </select>
    </label>}
    {(rule === "rebuke" || rule === "vigilant") && <Roll label={rule === "rebuke" ? "Rebuke · 2d10" : "Rebuke · 2d8"}
      count={2} sides={rule === "rebuke" ? 10 : 8} value={rolled} change={setRolled} />}
    {saveRequired && <label className={styles.field}>Attacker’s {rule === "violent" ? "Wisdom" : "Dexterity"} save · DC {dc}
      <select value={save} onChange={event => setSave(event.target.value)}>
        <option value="">Choose result</option><option value="failed">Failed</option><option value="saved">Saved</option>
      </select>
    </label>}
    {!onBoard && (absorb || rule === "rebuke") && <Toggle checked={apply} change={setApply}>Apply the incoming damage to my HP now</Toggle>}
    <Toggle checked={triggered} change={setTriggered}>{confirms[rule]}</Toggle>
    <ReactionUse controls={controls} reaction={reaction()} triggered={triggered} issue={issue} reset={() => {
      setTriggered(false); setRolled(""); setValue(""); setApply(false); setSave("");
    }} />
  </>;
}
