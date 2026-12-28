import { useState } from "react";
import { CANNON_MODES, MODIFICATIONS, type ArtificerCompanion, type CannonMode, type Modification, type TempHpChoice } from "shared/DTO/pcSheets/artificer.js";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import { ALLY_NAMES, allyStats, cannonDice, cannonEffect, companionCantrip, companionMax, joltDice } from "shared/domain/encounters/dnd5e/artificer/companions.js";
import { modCount, modsFit, signed } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { Act, Check, Entry, fits, NumberField, OwnerReaction, Pick, poolOf, SlotPicker, slots, TempHpPicker, uses, type Desk } from "./Controls.js";
import { useArtificerCast } from "./Casting.js";
import styles from "./Workshop.module.css";

type Companion = { desk: Desk; ally: ArtificerCompanion; index: number };
type Size = "Small" | "Tiny";

const modifications: Record<Modification, string> = {
  "Arcane Conduit": "Cast from its space with your senses. Within 120 ft., add INT to one Evocation or Necromancy damage roll per turn.",
  Ferocity: "Swipe deals 1d6 instead of 1d4.",
  Bloated: "Large · Swipe pushes up to 10 ft. · Add INT to Death Burst.",
  Gaunt: "Walk and climb 45 ft., including ceilings. Frighten a creature starting its turn within 10 ft.",
  Moist: "Swim at walking speed and squeeze through a 1-inch gap. Deal Acid damage when hit from within 10 ft.",
};

function Create({ desk, kind }: { desk: Desk; kind: "cannon" | "companion" }) {
  const { state, owner } = desk;
  const [selected, setSelected] = useState<Modification[]>([]);
  const [slot, setSlot] = useState<PcPoolId>();
  const [secondSlot, setSecondSlot] = useState<PcPoolId>();
  const [both, setBoth] = useState(false);
  const [size, setSize] = useState<Size>("Small");
  const [carried, setCarried] = useState(false);
  const [secondSize, setSecondSize] = useState<Size>("Tiny");
  const [secondCarried, setSecondCarried] = useState(false);
  const cannon = kind === "cannon";
  const key = cannon ? "eldritch-cannon" : "reanimated-companion";
  const free = !!poolOf(desk, key)?.current;
  const limit = cannon && owner.has("Fortified Position") ? 2 : 1;
  const count = state.companions?.filter(ally => ally.kind === kind).length ?? 0;
  if (count >= limit) return null;
  const twin = both && limit === 2 && count === 0;
  const canPay = free || (slots(desk).some(pool => pool.id === slot) && (!twin || slots(desk, false, slot).some(pool => pool.id === secondSlot)));
  const choose = modCount(owner.level);
  return (
    <Entry title={`Create ${ALLY_NAMES[kind]}`} meta={free ? "Free · once per Long Rest" : twin ? "Spend one slot per cannon" : "Spend a spell slot"}>
      <p>Magic action · Unoccupied space within 5 ft. · {cannon ? "Horizontal surface · Smith’s or Woodcarver’s Tools" : "Tinker’s Tools or proficient Artisan’s Tools"}</p>
      {cannon ? <>
        {limit === 2 && count === 0 && <Check checked={twin} change={setBoth}>Build two together</Check>}
        <div className={styles.fields}>
          <Pick<Size> label="Cannon size" value={size} change={setSize} choices={[["Small", "Small"], ["Tiny", "Tiny"]]} />
          <Check checked={carried} change={setCarried}>Carried</Check>
          {twin && <>
            <Pick<Size> label="Second size" value={secondSize} change={setSecondSize} choices={[["Small", "Small"], ["Tiny", "Tiny"]]} />
            <Check checked={secondCarried} change={setSecondCarried}>Second carried</Check>
          </>}
        </div>
      </> : !!choose && <>
        <h4>Choose {choose} {choose === 1 ? "modification" : "modifications"}</h4>
        {MODIFICATIONS.slice(0, owner.level >= 9 ? MODIFICATIONS.length : 2).map(mod => (
          <Check key={mod} checked={selected.includes(mod)} disabled={!selected.includes(mod) && selected.length >= choose}
            change={checked => setSelected(checked ? [...selected, mod] : selected.filter(value => value !== mod))}>
            <strong>{mod}</strong> · {modifications[mod]}
          </Check>
        ))}
      </>}
      {!free && <div className={styles.fields}>
        <SlotPicker desk={desk} value={slot} change={setSlot} />
        {twin && <SlotPicker desk={desk} other={slot} value={secondSlot} change={setSecondSlot} label="Second spell slot" />}
      </div>}
      <Act desk={desk} action={canPay && (cannon || modsFit(selected, owner.level)) && {
        type: "createCompanion", tools: true, kind, slot: free ? undefined : slot,
        ...(cannon ? { size, carried } : { modifications: selected }),
        ...(twin ? { twin: true, secondSlot: free ? undefined : secondSlot, secondSize, secondCarried } : {}),
      }}>{twin ? "Create both" : "Create"}</Act>
    </Entry>
  );
}

function CannonActivation({ desk, cannons }: { desk: Desk; cannons: ArtificerCompanion[] }) {
  const [first, setFirst] = useState<CannonMode | "Skip">(cannons[0].mode ?? "Force Ballista");
  const [second, setSecond] = useState<CannonMode | "Skip">(cannons[1]?.mode ?? "Skip");
  const [rolls, setRolls] = useState<{ roll?: number; tempHp?: TempHpChoice }[]>([{}, {}]);
  const [self, setSelf] = useState(false);
  const [source, setSource] = useState<1 | 2>();
  const [tempHp, setTempHp] = useState<TempHpChoice>();
  const existing = desk.sheet.context.authority.kind === "persistent" ? desk.sheet.vitals.tempHp : 0;
  const pair = cannons.length === 2;
  const selected = pair ? [first, second] : [first];
  const modes = selected.filter(mode => mode !== "Skip");
  const dice = cannonDice(desk.owner.level) - 1;
  const modesAvailable: readonly (CannonMode | "Skip")[] = pair ? [...CANNON_MODES, "Skip"] : CANNON_MODES;
  const choices = modesAvailable.map(mode => [mode, mode] as const);
  const bursts = ([1, 2] as const).filter(number => selected[number - 1] === "Protector");
  const protector = bursts.flatMap(number => {
    const { roll, tempHp } = rolls[number - 1];
    return fits(roll, dice, dice * 8) && (!cannons[number - 1].tempHp || tempHp) ? [{ roll, tempHp }] : [];
  });
  const include = self && !!bursts.length;
  const cannon = bursts.length === 1 ? bursts[0] : source;
  const grant = (at: number) => {
    const roll = rolls[at].roll;
    return fits(roll, dice, dice * 8) ? roll + desk.casting.bonus : 0;
  };
  const ownGrant = cannon && grant(cannon - 1);
  const ready = !!modes.length && protector.length === bursts.length && (!include || (!!cannon && (!existing || !!tempHp)));
  return (
    <Entry title="Activate Cannon" meta="Bonus Action · within 60 ft.">
      <p>Move each active cannon up to 15 ft. before or after its effect.</p>
      {selected.map((mode, at) => <div className={styles.panel} key={at}>
        <Pick<CannonMode | "Skip"> label={pair ? `Cannon ${at + 1}` : "Mode"} choices={choices} value={mode}
          change={next => {
            if (at) setSecond(next);
            else setFirst(next);
            setRolls(rolls.map((row, index) => index === at ? {} : row));
            setTempHp(undefined);
            setSource(undefined);
          }} />
        {mode !== "Skip" && <p>{cannonEffect(mode, desk.owner.level, desk.casting)}</p>}
        {mode === "Protector" && <>
          <NumberField label={`Protector · roll ${dice}d8`} min={dice} max={dice * 8} value={rolls[at].roll}
            change={roll => {
              setRolls(rolls.map((row, index) => index === at ? { roll } : row));
              if (cannon === at + 1) setTempHp(undefined);
            }} />
          {!!grant(at) && (cannons[at].tempHp ?
            <TempHpPicker recipient={`Cannon ${at + 1}`} current={cannons[at].tempHp} grant={grant(at)} value={rolls[at].tempHp}
              change={tempHp => setRolls(rolls.map((row, index) => index === at ? { ...row, tempHp } : row))} /> :
            <p>{grant(at)} temporary HP for the cannon and chosen creatures within 10 ft.</p>)}
        </>}
      </div>)}
      {!!bursts.length && <Check checked={self} change={setSelf}>Include me within 10 ft.</Check>}
      {include && bursts.length === 2 && <Pick<1 | 2> label="My Protector" value={source} change={next => { setSource(next); setTempHp(undefined); }}
        choices={bursts.map(number => [number, `Cannon ${number}${grant(number - 1) ? ` · ${grant(number - 1)} temporary HP` : ""}`])} />}
      {include && !!existing && !!ownGrant && <TempHpPicker recipient="You" current={existing} grant={ownGrant} value={tempHp} change={setTempHp} />}
      <Act desk={desk} action={ready && { type: "activate", modes,
        ...(first === "Skip" && { second: true }), ...(bursts.length && { protector }), ...(include && cannon && { self: { cannon, tempHp } }) }}>
        {modes.length === 2 ? "Activate both" : "Activate"}
      </Act>
    </Entry>
  );
}

function MendCannon({ desk, index }: Pick<Companion, "desk" | "index">) {
  const [roll, setRoll] = useState<number>();
  const cast = useArtificerCast(desk.sheet, companionCantrip(desk.sheet, desk.owner, "Mending"));
  return (
    <details>
      <summary>Repair with Mending · 1 minute</summary>
      {cast ? <>
        <p>Touch the cannon and cast Mending to restore 2d6 HP.</p>
        {cast.control}
        <div className={styles.fields}>
          <NumberField label="Mending · roll 2d6" min={2} max={12} value={roll} change={setRoll} />
          <Act desk={desk} action={fits(roll, 2, 12) && { type: "mendCannon", index, roll, cast: cast.input }}>Cast Mending</Act>
        </div>
      </> : <p>Mending is missing from your Artificer spells.</p>}
    </details>
  );
}

function injuredConstruct({ state, owner }: Desk, kind: "defender" | "homunculus") {
  const ally = state.companions?.find(entry => entry.kind === kind);
  return ally && ally.hp > 0 && ally.hp < companionMax(ally, owner.level);
}

function Health({ desk, ally, index }: Companion) {
  const [amount, setAmount] = useState<number>();
  const [slot, setSlot] = useState<PcPoolId>();
  const { max, dice, die } = allyStats(ally, desk.owner, desk.casting);
  const injured = ally.hp < max;
  const defender = ally.kind === "defender";
  const left = 3 - (ally.repairs ?? 0);
  const hitDice = dice - (ally.hitDiceSpent ?? 0);
  if (!ally.hp && defender) return <>
    <p>Magic action · Touch within an hour of death. Returns after 1 minute at full HP.</p>
    <SlotPicker desk={desk} value={slot} change={setSlot} />
    <Act desk={desk} action={slot && slots(desk).some(pool => pool.id === slot) &&
      { type: "companion", index, operation: "revive", slot, withinHour: true }}>Revive defender</Act>
  </>;
  const base = { type: "companion", index, amount } as const;
  const entered = fits(amount, 1, 100000);
  return (
    <>
      <NumberField label="HP change or dice rolled" min={1} max={100000} value={amount} change={setAmount} />
      <div className={styles.line}>
        <Act desk={desk} action={entered && { ...base, operation: "damage" }}>Damage</Act>
        <Act desk={desk} action={entered && injured && { ...base, operation: "heal" }}>Heal</Act>
        {ally.kind === "companion" && <Act desk={desk} action={entered && injured && { ...base, operation: "lightning" }}>Absorb Lightning</Act>}
        {desk.state.rest === "short" && hitDice > 0 && <Act desk={desk} action={injured && fits(amount, 1, die) && { ...base, operation: "hitDie" }}>
          {`Spend d${die} · ${hitDice} left`}
        </Act>}
      </div>
      {ally.kind === "cannon" && injured && <MendCannon key={desk.sheet.revisions.play} desk={desk} index={index} />}
      {defender && <>
        <p>Repair · Roll 2d8 before INT · {left}/3 today</p>
        <div className={styles.line}>
          <Act desk={desk} action={injured && !!left && fits(amount, 2, 16) && { ...base, operation: "repair" }}>Repair defender</Act>
          {injuredConstruct(desk, "homunculus") && <Act desk={desk}
            action={!!left && fits(amount, 2, 16) && { ...base, operation: "repairServant" }}>Repair servant within 5 ft.</Act>}
          <Act desk={desk} action={!!left && fits(amount, 2, 16) && { ...base, operation: "repairOther" }}>Repair nearby object or Construct</Act>
        </div>
      </>}
    </>
  );
}

function MacabreEffects({ desk, ally }: Pick<Companion, "desk" | "ally">) {
  const [target, setTarget] = useState("");
  const [save, setSave] = useState<number>();
  const gaunt = ally.modifications?.includes("Gaunt");
  const moist = ally.modifications?.includes("Moist");
  if (!gaunt && !moist) return null;
  const name = target.trim();
  return (
    <details>
      <summary>Within 10 ft. · {gaunt && moist ? "Gaunt and Moist" : gaunt ? "Gaunt" : "Moist"}</summary>
      <label className={styles.input}>Nearby creature
        <input maxLength={80} value={target} onChange={event => setTarget(event.target.value)} />
      </label>
      {gaunt && <>
        <p>When a chosen creature starts its turn here, it must save or be Frightened until its next turn.</p>
        <div className={styles.fields}>
          <NumberField label={`Wisdom save · DC ${desk.casting.dc}`} min={-100} max={1000} value={save} change={setSave} />
          <Act desk={desk} action={!!name && fits(save, -100, 1000) && {
            type: "gaunt", startsWithin10: true, target: name, save,
          }}>Resolve Gaunt at turn start</Act>
        </div>
      </>}
      {moist && <>
        <p>When an attack from here hits the companion, the attacker takes {Math.max(0, desk.casting.int)} Acid damage.</p>
        <Act desk={desk} action={!!name && { type: "moist", hitWithin10: true, target: name }}>Resolve Moist on hit</Act>
      </>}
    </details>
  );
}

function Ally({ desk, ally, index, cannonNumber }: Companion & { cannonNumber?: number }) {
  const stats = allyStats(ally, desk.owner, desk.casting);
  const title = cannonNumber ? `${stats.name} ${cannonNumber}` : stats.name;
  const defender = ally.kind === "defender";
  const cannon = ally.kind === "cannon";
  const servant = ally.kind === "homunculus";
  const base = { type: "companion", index } as const;
  return (
    <Entry title={title} named={!!cannonNumber} meta={`AC ${stats.ac} · ${ally.hp}/${stats.max} HP${ally.tempHp ? ` + ${ally.tempHp} temp` : ""}`}>
      <p>{stats.type} · {stats.speed}{cannon && " · 1 hour"}{ally.modifications?.length ? ` · ${ally.modifications.join(", ")}` : ""}</p>
      <details>
        <summary>Statistics and traits</summary>
        {!!stats.scores.length && <p>{stats.scores.map((score, at) => `${["STR", "DEX", "CON", "INT", "WIS", "CHA"][at]} ${score} (${signed(stats.checks[at])})`).join(" · ")}</p>}
        <p>{stats.senses}</p>
        {stats.burst && <p>{stats.burst}</p>}
        {ally.modifications?.map(mod => <p key={mod}>{modifications[mod]}</p>)}
        {!cannon && <p>{servant ? "Acts immediately after you. Command without an action. Otherwise Dodges." :
          "Acts on your turn. Dodges unless commanded or you’re Incapacitated. Can move and react on its own."}</p>}
      </details>
      {ally.hp > 0 && stats.attack && <>
        <p>{stats.attack}</p>
        <div className={styles.line}>
          <Act desk={desk} action={{ ...base, operation: "attack" }}>{servant ? "Command strike" : "Command · Bonus Action"}</Act>
          {defender && desk.owner.has("Extra Attack") && <Act desk={desk} action={{ ...base, operation: "rend" }}>Rend in place of one attack</Act>}
          {stats.reaction && <Act desk={desk} action={{ ...base, operation: defender ? "deflect" : "channel" }}>
            {defender ? "Deflect Attack" : "Channel Magic"}
          </Act>}
        </div>
      </>}
      {ally.kind === "companion" && ally.hp > 0 && <MacabreEffects desk={desk} ally={ally} />}
      <Health desk={desk} ally={ally} index={index} />
      {(ally.kind === "companion" || cannon) && <div className={styles.line}>
        {cannon && desk.owner.has("Explosive Cannon") &&
          <OwnerReaction desk={desk} action={{ ...base, operation: "detonate" }} danger confirm={`Reaction when ${title} takes damage within 60 ft. Destroy it for a 20 ft. explosion?`}>Detonate</OwnerReaction>}
        {!cannon && desk.owner.has("Refined Reanimation") &&
          <OwnerReaction desk={desk} action={{ ...base, operation: "transfer" }} danger confirm={`Reaction when you or the companion takes damage. Kill it, triggering Death Burst, to regain ${ally.hp} HP?`}>Life Transfer</OwnerReaction>}
        <Act desk={desk} action={{ ...base, operation: "dismiss" }} confirm={`Dismiss ${title} harmlessly?`}>Dismiss · Magic action</Act>
      </div>}
    </Entry>
  );
}

function Jolt({ desk, revive }: { desk: Desk; revive: boolean }) {
  const [healing, setHealing] = useState(false);
  const [recipient, setRecipient] = useState<"You" | "defender" | "homunculus" | "other">();
  const [target, setTarget] = useState("");
  const [amount, setAmount] = useState<number>();
  const { owner, state, casting } = desk;
  const dice = owner.has("Improved Defender") ? 4 : 2;
  const key = revive ? "jolt-to-life" : "arcane-jolt";
  const spell = revive ? companionCantrip(desk.sheet, owner, "Spare the Dying") : undefined;
  const cast = useArtificerCast(desk.sheet, spell);
  const ready = !!poolOf(desk, key)?.current;
  const name = target.trim().toLowerCase() === "you" ? "You" : target.trim();
  const selected = !healing || recipient === "other" ? name : recipient === "You" ? "You"
    : recipient && injuredConstruct(desk, recipient) ? { ally: recipient } : undefined;
  return (
    <Entry title={revive ? "Jolt to Life" : "Arcane Jolt"} meta={uses(desk, key)}>
      {revive ? <>
          {cast?.control}
          <p>Cast Spare the Dying on a living creature at 0 HP and restore {owner.level} HP. Chosen creatures within 10 ft. of the target make a DC {casting.dc} Dexterity save for half of {joltDice(owner.level)}d4 Lightning.</p>
          {!cast && <p>Spare the Dying is missing from your Artificer spells.</p>}
        </> :
        <>
          <p>Once per turn on a hit with a magic weapon or by your defender.</p>
          <Check checked={healing} change={setHealing}>Restore HP to a creature or object in sight within 30 ft. of the target</Check>
        </>}
      <div className={styles.fields}>
        {healing && <Pick<NonNullable<typeof recipient>> label="Healing recipient" value={recipient} change={setRecipient}
          choices={[
            ["You", "You"],
            ...(["defender", "homunculus"] as const).flatMap(kind => injuredConstruct(desk, kind) ? [[kind, ALLY_NAMES[kind]] as const] : []),
            ["other", "Another creature or object"],
          ]} />}
        {(!healing || recipient === "other") && <label>{healing ? "Recipient name" : "Target"}
          <input value={target} onChange={event => setTarget(event.target.value)} maxLength={80} />
        </label>}
        {!revive && <NumberField label={`Roll ${dice}d6`} min={dice} max={dice * 6} value={amount} change={setAmount} />}
      </div>
      {revive ? <Act desk={desk} action={ready && !!name && cast && { type: "joltToLife", target: name, cast: cast.input }}>Cast with Jolt</Act>
        : state.joltUsed ? <Act desk={desk} action={{ type: "newTurn" }}>Start another turn</Act>
        : <Act desk={desk} action={ready && !!selected && fits(amount, dice, dice * 6) &&
          { type: "jolt", mode: healing ? "healing" : "damage", target: selected, amount }}>
          {healing ? "Restore HP" : "Deal extra Force damage"}
        </Act>}
    </Entry>
  );
}

export function Allies({ desk, servant = false }: { desk: Desk; servant?: boolean }) {
  const { owner, state } = desk;
  const held = state.companions ?? [];
  const cannons = held.filter(ally => ally.kind === "cannon");
  const defender = held.some(ally => ally.kind === "defender");
  const build = !state.builtDefender && (!defender || (state.rest === "long" && !desk.quick));
  return (
    <>
      {!servant && owner.has("Eldritch Cannon") && !!cannons.length && <CannonActivation key={desk.sheet.revisions.play} desk={desk} cannons={cannons} />}
      {!servant && owner.has("Arcane Jolt") && <Jolt desk={desk} revive={false} />}
      {!servant && owner.has("Reanimator's Skill Set") && <Jolt desk={desk} revive />}
      {held.map((ally, index) => (ally.kind === "homunculus") === servant &&
        <Ally key={`${index}:${ally.kind}:${cannons.length}`} desk={desk} ally={ally} index={index}
          cannonNumber={ally.kind === "cannon" && cannons.length > 1 ? cannons.indexOf(ally) + 1 : undefined} />)}
      {!servant && owner.has("Eldritch Cannon") && <Create desk={desk} kind="cannon" />}
      {!servant && owner.has("Reanimated Companion") && <Create desk={desk} kind="companion" />}
      {!servant && owner.has("Steel Defender") && build &&
        <Act desk={desk} confirm={defender ? "The previous defender will vanish. Create a new one with Smith’s Tools?" : undefined}
          action={{ type: "createCompanion", kind: "defender", tools: true }}>
          {defender ? "Replace defender at Long Rest" : "Create Steel Defender"}
        </Act>}
    </>
  );
}
