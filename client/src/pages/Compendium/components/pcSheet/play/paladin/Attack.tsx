import { useState } from "react";
import type { PaladinAttack, PaladinMastery } from "shared/DTO/pcSheets/paladin.js";
import { attackWeapons, type AttackWeapon } from "shared/domain/encounters/dnd5e/pcPaladin/armory.js";
import { attackLimit, attacksSpent, attackStats, markDetail } from "shared/domain/encounters/dnd5e/pcPaladin/attack.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../../adapter.js";
import { Amount, Commit, Name, Roll, Toggle, type Controls } from "./controls.js";
import { Target } from "./Targets.js";
import styles from "./Paladin.module.css";

const signed = (n: number) => n < 0 ? `−${-n}` : `+${n}`;
const grips = { one: "One hand", two: "Two hands", throw: "Throw", shoot: "Ranged" };

function GrappleDamage({ controls }: { controls: Controls }) {
  const [target, setTarget] = useState("");
  const [rolled, setRolled] = useState("");
  const [start, setStart] = useState(false);
  return <div className={styles.group}>
    <strong>Unarmed Fighting · start of turn</strong>
    <Name label="Grappled creature" value={target} change={setTarget} />
    <Toggle checked={start} change={setStart}>I’m grappling this creature at the start of my turn</Toggle>
    <Roll label="Bludgeoning" sides={4} value={rolled} change={setRolled} />
    <Commit controls={controls} action={{ kind: "grappleDamage", target, start, rolled: Number(rolled) }}
      issue={!target.trim() ? "Name the creature." : !rolled ? "Roll 1d4." : undefined}
      onDone={() => { setStart(false); setRolled(""); }}>Deal grapple damage</Commit>
  </div>;
}

export function MasteryEffects({ controls }: { controls: Controls }) {
  return controls.state.marks?.map(({ kind, target, rounds }) => <div key={`${kind}:${target}`} className={styles.group}>
    <strong>{target}</strong>
    <p>{kind === "Vex" && rounds === 1 ? "Vex · Advantage on your next attack against this creature this turn" : markDetail(kind)}</p>
    <Commit controls={controls} action={{ kind: "removeMark", target, property: kind }} secondary>End {kind}</Commit>
  </div>);
}

function AttackRoll({ stats }: { stats: ReturnType<typeof attackStats> }) {
  const { rollDie } = usePcSheetAdapter();
  const [rolled, setRolled] = useState<number[]>([]);
  const { attack, advantage, disadvantage } = stats;
  const better = advantage.length && !disadvantage.length;
  const worse = disadvantage.length && !advantage.length;
  const selected = better ? Math.max(...rolled) : worse ? Math.min(...rolled) : rolled[0];
  return <div className={styles.result}>
    <strong>{signed(attack)} to hit{stats.sacredBonus > 0 && ` · includes Sacred Weapon +${stats.sacredBonus}`}</strong>
    {advantage.length > 0 && <p>Advantage · {advantage.join(", ")}</p>}
    {disadvantage.length > 0 && <p>Disadvantage · {disadvantage.join(", ")}</p>}
    {rollDie && <Button size="sm" onClick={() => setRolled(Array.from({ length: better || worse ? 2 : 1 }, () => rollDie(20)))}>
      Roll {better ? "with Advantage" : worse ? "with Disadvantage" : "d20"}
    </Button>}
    {!!rolled.length && <strong role="status">{rolled.join(", ")} → {selected + attack}
      {selected === 20 ? " · Natural 20" : selected === 1 ? " · Natural 1" : ""}</strong>}
  </div>;
}

function AttackForm({ controls, weapon }: { controls: Controls; weapon: AttackWeapon }) {
  const { rollDie } = usePcSheetAdapter();
  const { sheet, state } = controls;
  const { attacks, turn } = state;
  const [target, setTarget] = useState({ name: state.effects?.vow?.targets?.[0] ?? state.hit?.target ?? "", feet: 5 });
  const [object, setObject] = useState(false);
  const [grip, setGrip] = useState<PaladinAttack["grip"]>(weapon.two && !weapon.ranged ? "two" : weapon.grips[0]);
  const [otherHeld, setOtherHeld] = useState(false);
  const [otherCopy, setOtherCopy] = useState(false);
  const [mounted, setMounted] = useState(!!state.steed?.riding);
  const [chosen, setMode] = useState<PaladinAttack["mode"]>("normal");
  const [outcome, setOutcome] = useState<PaladinAttack["result"]>();
  const [rolls, setRolls] = useState<string[]>([]);
  const [radiant, setRadiant] = useState(false);
  const [extra, setExtra] = useState("");
  const [decay, setDecay] = useState("");
  const [frost, setFrost] = useState("");
  const [favor, setFavor] = useState("");
  const [mantle, setMantle] = useState("");
  const [save, setSave] = useState("");
  const [applies, setApplies] = useState(false);
  const [dealtDamage, setDealtDamage] = useState(false);
  const [largeOrSmaller, setLargeOrSmaller] = useState(false);
  const [distance, setDistance] = useState("10");
  const [cleave, setCleave] = useState("5");
  const light = !!(weapon.light && attacks?.light?.length && !attacks.lightUsed);
  const second = attacks?.cleave?.weapon === weapon.id && !attacks.cleaved;
  const mode = chosen === "cleave" ? second ? chosen : "normal" : light ? chosen : "normal";
  const result = outcome ?? "hit";
  const stats = attackStats(controls, weapon, { target, grip, mode, result, otherHeld, object });
  const { property } = weapon;
  const canApply = property && property !== "Nick" && !object && (property === "Graze" ? result === "miss" : result !== "miss")
    && !(property === "Cleave" && (mode === "cleave" || attacks?.cleaved));
  function mastery(): PaladinMastery | undefined {
    if (!canApply || !applies) return;
    switch (property) {
      case "Push": return { kind: property, feet: Number(distance), largeOrSmaller };
      case "Topple": return { kind: property, saved: save === "saved" };
      case "Slow": case "Vex": return { kind: property, dealtDamage };
      case "Cleave": case "Graze": case "Sap": return { kind: property };
    }
  }
  const rider = mastery();
  const dice = Array.from({ length: stats.count }, (_, i) => Number(rolls[i] ?? 0));
  const action: PaladinAttack = {
    kind: "attack", weapon: weapon.id, revision: sheet.inventory.revision, target, grip, mode, result, dice,
    ...(rider && { mastery: rider }), ...(object && { object }), ...(otherHeld && { otherHeld }), ...(otherCopy && { otherCopy }),
    ...(mounted && { mounted }), ...(mode === "cleave" && { cleaveFeet: Number(cleave) }),
    ...(stats.blessed && radiant && result !== "miss" && { radiant }),
    ...(stats.decay && decay && { decayRoll: Number(decay) }),
    ...(stats.runic && extra && { runicRoll: Number(extra) }), ...(stats.frost && frost && { frostRoll: Number(frost) }),
    ...(stats.radiant && extra && { radiantRoll: Number(extra) }), ...(stats.favor && favor && { favorRoll: Number(favor) }),
    ...(stats.mantle && mantle && { mantleRoll: Number(mantle) }),
  };
  const issue = !target.name.trim() ? "Name your target." : !outcome ? "Choose the result of your attack."
    : mode === "cleave" && !cleave ? "Enter the distance between the creatures."
    : rider?.kind === "Topple" && !save ? "Choose the Constitution save result."
    : rider?.kind === "Push" && !distance ? "Choose the distance to push."
    : dice.some(n => !n) ? "Roll or enter each weapon die." : undefined;
  const resetRolls = () => { setRolls([]); setExtra(""); setFrost(""); setDecay(""); setFavor(""); setMantle(""); setApplies(false); setSave(""); setDealtDamage(false); };
  const count = attackLimit(controls, weapon);
  const spent = attacksSpent(controls);
  const range = stats.range ? `${stats.range.join("/")} ft.` : `${stats.reach} ft. reach`;
  return <>
    <div className={styles.line}>
      <span>{turn ? `${Math.max(0, count - spent)} of ${count} attacks left` : `${count} per Attack action`}</span><span>{range}</span>
    </div>
    {(light || second) && <label className={styles.field}>Attack type
      <select value={mode} onChange={e => { setMode(e.target.value as typeof mode); setOutcome(undefined); resetRolls(); }}>
        <option value="normal">Attack action</option>
        {light && weapon.property === "Nick" && <option value="nick">Nick · Extra attack in this action</option>}
        {light && <option value="light">Light · Bonus action</option>}
        {second && <option value="cleave">Cleave · After {attacks?.cleave?.first}</option>}
      </select>
    </label>}
    {mode === "cleave" && <Amount label={`Distance from ${attacks?.cleave?.first} (ft.)`} value={cleave} change={setCleave} max={5} />}
    {(mode === "light" || mode === "nick") && attacks?.light?.every(id => id === weapon.id)
      && <Toggle checked={otherCopy} change={setOtherCopy}>Use a different copy of this weapon</Toggle>}
    {weapon.grips.length > 1 && <div className={styles.row}>{weapon.grips.map(item =>
      <Button key={item} size="sm" aria-pressed={grip === item} onClick={() => { setGrip(item); resetRolls(); }}>{grips[item]}</Button>)}</div>}
    {grip === "one" && weapon.kind === "Lance" && <Toggle checked={mounted} change={setMounted}>I am mounted</Toggle>}
    {weapon.dueling && grip !== "two" && <Toggle checked={otherHeld} change={setOtherHeld}>I’m holding another weapon</Toggle>}
    <Target label="Target" target={target} range={stats.reach} change={setTarget} />
    <Toggle checked={object} change={setObject}>Target is an object</Toggle>
    <AttackRoll key={`${sheet.revisions.play}:${stats.advantage}:${stats.disadvantage}:${grip}:${mode}`} stats={stats} />
    <div className={styles.row}>{(["miss", "hit", "critical"] as const).map(result =>
      <Button size="sm" key={result} aria-pressed={outcome === result} onClick={() => { setOutcome(result); resetRolls(); }}>
        {result === "critical" ? "Critical hit" : result === "hit" ? "Hit" : "Miss"}
      </Button>)}</div>
    {outcome && result !== "miss" && <>
      <strong>{stats.count ? `${stats.count}d${stats.sides} ${signed(stats.damage)}` : Math.max(0, stats.damage)} {radiant && stats.blessed ? "radiant" : weapon.type}
        {stats.dueling ? " · Dueling" : ""}{stats.thrown ? " · Thrown Weapon Fighting" : ""}</strong>
      {stats.blessed && <Toggle checked={radiant} change={setRadiant}>Deal radiant weapon damage</Toggle>}
      {stats.great && <p>Great Weapon Fighting raises weapon dice of 1 or 2 to 3.</p>}
      {!!stats.count && <div className={styles.row}>
        {dice.map((_, i) => <Amount key={i} label={`Die ${i + 1}`} min={1} max={stats.sides} value={rolls[i] ?? ""}
          change={value => setRolls(dice.map((_, j) => i === j ? value : rolls[j] ?? ""))} />)}
        {rollDie && <Button size="sm" onClick={() => setRolls(dice.map(() => String(rollDie(stats.sides))))}>Roll {stats.count}d{stats.sides}</Button>}
      </div>}
      {!!stats.decay && <Roll label="Death and Decay · on damage" value={decay} change={setDecay} count={stats.decay} sides={6} />}
      {!!stats.runic && <Roll label="Runic Strikes" value={extra} change={setExtra} count={stats.runic} sides={8} />}
      {!!stats.frost && <Roll label="Frost rune" value={frost} change={setFrost} count={stats.frost} sides={4} />}
      {!!stats.unholy && <p>Unholy · +{stats.unholy} necrotic on this first hit</p>}
      {stats.ignore && <p>Ignore {stats.ignore} resistance</p>}
      {!!stats.radiant && <Roll label="Radiant Strikes" value={extra} change={setExtra} count={stats.radiant} sides={8} />}
      {!!stats.favor && <Roll label="Divine Favor" value={favor} change={setFavor} count={stats.favor} sides={4} />}
      {!!stats.mantle && <Roll label="Crusader’s Mantle" value={mantle} change={setMantle} count={stats.mantle} sides={4} />}
    </>}
    {outcome && canApply && <Toggle checked={applies} change={setApplies}>Apply {property}</Toggle>}
    {rider?.kind === "Topple" && <label className={styles.field}>Constitution save · DC {stats.topple}
      <select value={save} onChange={e => setSave(e.target.value)}>
        <option value="">Choose result</option><option value="saved">Saved</option><option value="failed">Failed · Prone</option>
      </select>
    </label>}
    {rider?.kind === "Push" && <>
      <Toggle checked={largeOrSmaller} change={setLargeOrSmaller}>Target is Large or smaller</Toggle>
      <Amount label="Push straight away (ft.)" value={distance} change={setDistance} max={10} />
    </>}
    {(rider?.kind === "Vex" || rider?.kind === "Slow") && <Toggle checked={dealtDamage} change={setDealtDamage}>The target took damage</Toggle>}
    <Commit controls={controls} action={action} issue={issue} onDone={() => {
      setOutcome(undefined); resetRolls(); setMode("normal"); setOtherCopy(false); setRadiant(false);
    }}>Record attack</Commit>
  </>;
}

export function Attack({ controls }: { controls: Controls }) {
  const weapons = attackWeapons(controls.sheet, controls.paladin);
  const [chosen, setChosen] = useState("");
  const selected = weapons.find(weapon => weapon.id === chosen) ?? weapons[0];
  return <>
    <label className={styles.field}>Weapon
      <select value={selected.id} onChange={e => setChosen(e.target.value)}>
        {weapons.map(weapon => <option key={weapon.id} value={weapon.id}>
          {weapon.name}{weapon.property && ` · ${weapon.property}`}{weapon.id.startsWith("item:") ? " · Equipped" : ""}
        </option>)}
      </select>
    </label>
    <AttackForm key={selected.id} controls={controls} weapon={selected} />
    {controls.state.hit && controls.state.hit.hit !== "ranged" && (controls.paladin.traits.smite || controls.paladin.traits.runicSmite)
      && <p>Open Smite to use this hit against {controls.state.hit.target}.</p>}
    <MasteryEffects controls={controls} />
    {controls.paladin.traits.unarmed && <GrappleDamage controls={controls} />}
  </>;
}
