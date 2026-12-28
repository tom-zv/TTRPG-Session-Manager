import { useState } from "react";
import { PALADIN_ELEMENTS, type PaladinElement } from "shared/DTO/pcSheets/paladin.js";
import { auraActive, auraElement, auraFor, auraRadius, type AuraRecipient } from "shared/domain/encounters/dnd5e/pcPaladin/aura.js";
import { activeSpellAura } from "shared/domain/encounters/dnd5e/pcPaladin/spellAuras.js";
import { SpellAuras } from "./SpellAuras.js";
import { Amount, Commit, Name, Toggle, type Controls } from "./controls.js";
import styles from "./Paladin.module.css";

export function Aura({ controls }: { controls: Controls }) {
  const { sheet, paladin, state } = controls;
  const { traits } = paladin;
  const current = auraElement(paladin, state);
  const [element, setElement] = useState<PaladinElement>(current ?? "acid");
  const [role, setRole] = useState<AuraRecipient["role"]>("self");
  const [feet, setFeet] = useState("5");
  const [checks, setChecks] = useState<Omit<AuraRecipient, "role" | "feet">>({});
  const [name, setName] = useState(state.protection?.name ?? "");
  const [bonus, setBonus] = useState(state.protection?.bonus.toString() ?? "");
  const active = auraActive(paladin, sheet);
  const radius = auraRadius(paladin);
  const target = { ...checks, role, feet: role === "self" ? 0 : Number(feet) };
  const spell = activeSpellAura(state);
  const valid = role === "self" || feet && Number(feet) >= 0;
  const results = valid ? auraFor(sheet, paladin, target) : [];
  const check = (key: keyof typeof checks, label: string) => (
    <Toggle checked={!!checks[key]} change={value => setChecks({ ...checks, [key]: value })}>{label}</Toggle>
  );
  return <>
    <div className={styles.line}><strong>Aura of Protection · {radius} ft.</strong><span>{active ? "Active" : "Inactive"}</span></div>
    {!active && <p>Incapacitated suspends the aura. Its suppressed conditions stay on the sheet.</p>}
    <div className={styles.row}>
      <label className={styles.field}>Recipient
        <select value={role} onChange={event => { setRole(event.target.value as AuraRecipient["role"]); setChecks({}); }}>
          <option value="self">Myself</option><option value="ally">Ally</option>
          <option value="enemy">Enemy</option><option value="other">Other creature</option>
        </select>
      </label>
      {role !== "self" && <Amount label="Distance (ft.)" value={feet} change={setFeet} />}
    </div>
    {role !== "self" && <div className={styles.choices}>
      {check("totalCover", "Total cover")}
      {role === "ally" && check("otherAura", "Uses another Paladin’s save bonus")}
      {traits.hate && check("fiendOrUndead", "Fiend or Undead")}
      {(traits.conquestAura || state.effects?.dread) && check("frightenedOfYou", "Frightened of me")}
      {state.effects?.dread && check("chosen", "Sheltered in my shadow")}
      {traits.sentinelAura && check("chosen", "I choose this creature for initiative")}
      {traits.lightbringer && check("bloodied", "Bloodied")}
    </div>}
    {spell && (role === "self" || role === "ally" && valid && target.feet <= 30 && !target.totalCover) &&
      <div className={styles.choices}>
        {check("sameSpell", `Already using another ${spell.name}`)}
        {!checks.sameSpell && role === "ally" && spell.name === "Aura of Life" && check("startsAtZero", "Turn starts here at 0 HP")}
        {!checks.sameSpell && spell.name === "Circle of Power" && check("savedForHalf", "Successful save for half damage against magic")}
      </div>}
    <div className={styles.result} aria-live="polite">
      {results.length ? results.map(line => <p key={line}>{line}</p>) : !valid ? "Enter a distance."
        : target.feet > radius ? "Outside your aura." : "No aura benefit for this recipient."}
    </div>
    <SpellAuras controls={controls} />
    {traits.shielding && <div className={styles.group}>
      <label className={styles.field}>Elemental Shielding · {current ?? "Choose an element"}
        <select value={element} onChange={event => setElement(event.target.value as PaladinElement)}>
          {PALADIN_ELEMENTS.map(option => <option value={option} key={option}>{option}</option>)}
        </select>
      </label>
      {current !== element && <Commit controls={controls} action={{ kind: "element", element }}>Switch at turn start · No action</Commit>}
    </div>}
    {role === "self" && <details className={styles.details} open={!!state.protection || undefined}>
      <summary>Overlapping auras {state.protection ? `· Using ${state.protection.name}` : "· Using mine"}</summary>
      <div className={styles.group}>
        <p>Choose one save bonus while in both auras. Switch back when you leave.</p>
        <div className={styles.row}>
          <Name label="Other Paladin" value={name} change={setName} />
          <Amount label="Save bonus" value={bonus} change={setBonus} min={1} max={10} />
        </div>
        <div className={styles.row}>
          <Commit controls={controls} action={{ kind: "protection", from: { name: name.trim(), bonus: Number(bonus) } }}
            issue={!name.trim() || !bonus ? "Enter the Paladin and bonus." : undefined} secondary>Use their bonus</Commit>
          {state.protection && <Commit controls={controls} action={{ kind: "protection" }} secondary>Use mine</Commit>}
        </div>
      </div>
    </details>}
  </>;
}
