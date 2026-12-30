import { useState } from "react";
import { UNDEAD_FORMS, type MasteryAction, type PaladinTarget, type UndeadSpirit } from "shared/DTO/pcSheets/paladin.js";
import { attacksSpent } from "shared/domain/encounters/dnd5e/pcPaladin/attack.js";
import { paladinMagic, paladinSpells, revisedSpell } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { runicEffect } from "shared/domain/encounters/dnd5e/pcPaladin/deathKnight.js";
import { masterySlots, spiritStats } from "shared/domain/encounters/dnd5e/pcPaladin/runicMastery.js";
import { paladinPool } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { Button } from "src/components/Button/Button.js";
import { formatModifier } from "../AbilitiesAndSkills.js";
import { Amount, Commit, Roll, Toggle, type Controls } from "./controls.js";
import { usePayment } from "./payment.js";
import { Target } from "./Targets.js";
import { Reaction } from "./Reaction.js";
import styles from "./Paladin.module.css";

type SavedTarget = PaladinTarget & { saved: boolean };
export function SaveTargets({ targets, setTargets, range }: {
  targets: SavedTarget[]; setTargets: (targets: SavedTarget[]) => void; range: number;
}) {
  return <>
    {targets.map((row, index) => {
      const change = (next: SavedTarget) => setTargets(targets.map((held, i) => index === i ? next : held));
      return <div className={styles.row} key={index}>
        <Target label={`Creature ${index + 1}`} target={row} change={target => change({ ...row, ...target })} range={range} />
        <Toggle checked={row.saved} change={saved => change({ ...row, saved })}>Saved</Toggle>
        <Button size="sm" variant="ghost" aria-label={`Remove creature ${index + 1}`}
          onClick={() => setTargets(targets.filter((_, i) => index !== i))}>Remove</Button>
      </div>;
    })}
    {targets.length < 80 && <Button size="sm" onClick={() => setTargets([...targets, { name: "", feet: 5, saved: false }])}>Add creature</Button>}
  </>;
}

function FrostMastery({ controls }: { controls: Controls }) {
  const [cone, confirm] = useState(false);
  const [rolled, setRoll] = useState("");
  const [targets, setTargets] = useState<SavedTarget[]>([]);
  const { sheet, paladin, state } = controls;
  const left = Math.max(0, sheet.calculated.attacksPerAction - attacksSpent(controls));
  return <div className={styles.group}>
    <strong>Runic Mastery · Frost</strong>
    <p>Replace one attack. {state.turn && `${left} left. `}30 ft. cone · DEX DC {paladinMagic(sheet, paladin).dc} for half damage.</p>
    <Toggle checked={cone} change={confirm}>I take the Attack action on my turn and place the cone</Toggle>
    <SaveTargets targets={targets} setTargets={setTargets} range={30} />
    <Roll label="Cold damage" value={rolled} change={setRoll} count={8} sides={6} />
    <Commit controls={controls} action={{ kind: "frostMastery", cone, roll: Number(rolled), targets }}
      issue={!rolled ? "Roll 8d6." : targets.some(row => !row.name.trim()) ? "Name each target." : undefined}
      onDone={() => { confirm(false); setRoll(""); setTargets([]); }}>Exhale frost · Replace attack</Commit>
  </div>;
}

function Call({ controls }: { controls: Controls }) {
  const { sheet, paladin, state } = controls;
  const spell = controls.spell ?? paladinSpells(sheet, paladin).find(row => revisedSpell(row, "Summon Undead", 3));
  const { cast, picker, rank } = usePayment(controls, spell);
  const [form, setForm] = useState<UndeadSpirit["form"]>("Ghostly");
  const [feet, setFeet] = useState("30");
  const [empty, confirm] = useState(false);
  const [skull, setSkull] = useState(false);
  const [enhance, setEnhance] = useState(false);
  const canUse = paladin.traits.runicMastery && runicEffect(state, "Unholy");
  const mastery = !!canUse && enhance;
  const focus = state.spells?.find(row => row.focus)?.name;
  if (!spell) return null;
  const stats = rank && spiritStats(form, rank);
  return <div className={styles.group}>
    <strong>Summon Undead · Magic action</strong>
    {picker}
    <div className={styles.row}>
      <label className={styles.field}>Spirit
        <select value={form} onChange={event => setForm(event.target.value as typeof form)}>
          {UNDEAD_FORMS.map(name => <option key={name}>{name}</option>)}
        </select>
      </label>
      <Amount label="Distance (ft.)" value={feet} change={setFeet} max={90} />
    </div>
    {stats && <p>AC {stats.ac} · {stats.max} HP · {stats.attacks} × {stats.name}</p>}
    <Toggle checked={empty} change={confirm}>I see the space and it is unoccupied</Toggle>
    <Toggle checked={skull} change={setSkull}>I have a gilded skull worth at least 300 GP</Toggle>
    {canUse && <Toggle checked={enhance} change={setEnhance}>Use Unholy Runic Mastery</Toggle>}
    {mastery ? <p>1 minute · No concentration · {sheet.calculated.abilities.cha.modifier + paladin.entry.level} temporary HP ·
      +{Math.ceil(paladin.entry.level / 2)} necrotic on the first hit each turn</p>
      : <p>Concentration · Up to 1 hour{focus ? ` · Ends ${focus}` : ""}</p>}
    {cast && <Commit controls={controls} action={{ kind: "undeadSpirit", form, cast, feet: Number(feet),
      visible: empty, unoccupied: empty, skull, mastery }} issue={!feet ? "Enter the distance." : undefined}
      onDone={() => { confirm(false); setEnhance(false); }}>Summon spirit{mastery && " · Spend Runic Mastery"}</Commit>}
  </div>;
}

function Spirit({ controls, spirit, index }: { controls: Controls; spirit: UndeadSpirit; index: number }) {
  const { form, rank, dc } = spirit;
  const [target, setTarget] = useState<PaladinTarget>({ name: "", feet: 5 });
  const [result, setResult] = useState<Extract<MasteryAction, { kind: "spiritAttack" }>["result"]>("hit");
  const [poisoned, setPoisoned] = useState(false);
  const [rolled, setRoll] = useState("");
  const [amount, setAmount] = useState("");
  const stats = spiritStats(form, rank);
  const count = stats.count * (result === "critical" ? 2 : 1);
  const hit = result !== "miss";
  return <div className={styles.group}>
    <strong>{form} spirit · AC {stats.ac} · {spirit.hp}/{stats.max} HP · {spirit.tempHp} temporary</strong>
    <p>Acts after you · Speed 30 ft. · Immune to necrotic and poison, Exhaustion, Frightened, Paralyzed and Poisoned.</p>
    {form === "Putrid" && <p>Others except you starting within 5 ft. make a CON save, DC {dc}. Failure poisons them until their next turn starts.</p>}
    {form === "Ghostly" && <p>Fly 40 ft. and hover. Creatures and objects are difficult terrain. Ending inside an object shunts it to free space for 1d10 force per 5 ft.</p>}
    <div className={styles.row}>
      <Amount label="Spirit HP change" value={amount} change={setAmount} min={1} />
      {(["damage", "heal"] as const).map(change => <Commit key={change} controls={controls} secondary
        issue={!amount ? "Enter HP." : undefined} action={{ kind: "spiritHp", index, amount: Number(amount), change }} onDone={() => setAmount("")}>
        {change === "heal" ? "Heal" : "Damage"}
      </Commit>)}
    </div>
    <strong>{stats.name} · {formatModifier(spirit.attack)} to hit · {stats.range} ft.</strong>
    <p>{controls.state.turn ? `${stats.attacks - (spirit.attacks ?? 0)} left` : `${stats.attacks} per turn`}
      {spirit.mastery && ` · +${spirit.mastery} necrotic on first hit`}</p>
    <Target label="Target" target={target} change={setTarget} range={stats.range} />
    <label className={styles.field}>Attack result
      <select value={result} onChange={event => { setResult(event.target.value as typeof result); setRoll(""); }}>
        <option value="hit">Hit</option><option value="critical">Critical hit</option><option value="miss">Miss</option>
      </select>
    </label>
    {hit && <Roll label={`${stats.type} dice before +${stats.flat}`} count={count} sides={stats.sides} value={rolled} change={setRoll} />}
    {hit && form === "Putrid" && <Toggle checked={poisoned} change={setPoisoned}>Target is Poisoned</Toggle>}
    <div className={styles.row}>
      <Commit controls={controls} action={{ kind: "spiritAttack", index, result, target,
        ...(hit && { roll: Number(rolled) }), ...(hit && poisoned && { poisoned }) }}
        issue={!target.name.trim() ? "Name the target." : hit && !rolled ? "Roll damage." : undefined}
        onDone={() => { setRoll(""); setPoisoned(false); }}>Resolve attack</Commit>
      <Commit secondary controls={controls} action={{ kind: "spiritDodge", index }}>Dodge</Commit>
      <Commit secondary controls={controls} action={{ kind: "endSpell", index }}>End summon</Commit>
    </div>
  </div>;
}

export function RunicMastery({ controls }: { controls: Controls }) {
  const { sheet, paladin, state } = controls;
  const pool = paladinPool(sheet, paladin, "runicMastery");
  const slots = masterySlots(sheet);
  return <>
    {pool && !controls.spell && <>
      <strong>Runic Mastery · {pool.current} / {pool.capacity} · Long Rest</strong>
      {!state.forging?.inscribed && <p>Inscribe a rune after your Long Rest.</p>}
      {!!pool.spent && state.effects?.horsemen && (!slots.length ? <p>No level 4 slot remains.</p> : slots.map(slot =>
        <Commit key={slot.id} controls={controls} action={{ kind: "restoreMastery", slotId: slot.id }}>
          Regain use · Spend level 4 {slot.kind === "pact" ? "Pact Magic " : ""}slot · No action
        </Commit>))}
      {runicEffect(state, "Blood") && <Reaction controls={controls} rule="runicMastery" />}
      {runicEffect(state, "Frost") && <FrostMastery controls={controls} />}
    </>}
    <Call controls={controls} />
    {state.spells?.map((spell, index) => spell.spirit && <Spirit controls={controls} spirit={spell.spirit} index={index}
      key={`${spell.name}-${spell.revision}`} />)}
  </>;
}
