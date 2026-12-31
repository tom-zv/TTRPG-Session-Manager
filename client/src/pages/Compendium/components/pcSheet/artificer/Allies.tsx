import { useState } from "react";
import { CANNON_MODES, MODIFICATIONS, type ArtificerCompanion, type Modification } from "shared/DTO/pcSheets/artificer.js";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import { ALLY_NAMES, allyStats, cannonEffect, companionMax } from "shared/domain/encounters/dnd5e/artificer/companions.js";
import { modCount, modsFit, signed } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { Act, Check, Entry, fits, NumberField, OwnerReaction, Pick, poolOf, SlotPicker, slots, uses, type Desk } from "./Controls.js";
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
      {ally.kind === "cannon" && injured && <p>Mending, cast by touch over 1 minute, restores 2d6 HP.</p>}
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

function Ally({ desk, ally, index, cannonNumber }: Companion & { cannonNumber?: number }) {
  const stats = allyStats(ally, desk.owner, desk.casting);
  const title = cannonNumber ? `${stats.name} ${cannonNumber}` : stats.name;
  const defender = ally.kind === "defender";
  const cannon = ally.kind === "cannon";
  const servant = ally.kind === "homunculus";
  const base = { type: "companion", index } as const;
  return (
    <Entry title={title} named={!!cannonNumber} meta={`AC ${stats.ac} · ${ally.hp}/${stats.max} HP`}>
      <p>{stats.type} · {stats.speed}{cannon && " · 1 hour"}{ally.modifications?.length ? ` · ${ally.modifications.join(", ")}` : ""}</p>
      <details>
        <summary>Statistics and traits</summary>
        {!!stats.scores.length && <p>{stats.scores.map((score, at) => `${["STR", "DEX", "CON", "INT", "WIS", "CHA"][at]} ${score} (${signed(stats.checks[at])})`).join(" · ")}</p>}
        <p>{stats.senses}</p>
        {stats.burst && <p>{stats.burst}</p>}
        {ally.modifications?.map(mod => <p key={mod}>{modifications[mod]}{mod === "Gaunt" ? ` DC ${desk.casting.dc} Wisdom save.`
          : mod === "Moist" && ` ${Math.max(0, desk.casting.int)} Acid.`}</p>)}
        {!cannon && <p>{servant ? "Acts immediately after you. Command without an action. Otherwise Dodges." :
          "Acts on your turn. Dodges unless commanded or you’re Incapacitated. Can move and react on its own."}</p>}
      </details>
      {stats.attack && <p>{stats.attack}{defender && desk.owner.has("Extra Attack") && " It can replace one of your attacks."}</p>}
      {stats.reaction && <p>{stats.reaction}</p>}
      {cannon && CANNON_MODES.map(mode => <p key={mode}>{mode} · {cannonEffect(mode, desk.owner.level, desk.casting)}</p>)}
      <Health desk={desk} ally={ally} index={index} />
      {(ally.kind === "companion" || cannon) && <div className={styles.line}>
        {cannon && desk.owner.has("Explosive Cannon") &&
          <OwnerReaction desk={desk} action={{ ...base, operation: "detonate" }} danger confirm={`Reaction when ${title} takes damage within 60 ft. Destroy it for a 20 ft. explosion · DC ${desk.casting.dc} Dexterity save for half of 3d10 Force?`}>Detonate</OwnerReaction>}
        {!cannon && desk.owner.has("Refined Reanimation") &&
          <OwnerReaction desk={desk} action={{ ...base, operation: "transfer" }} danger confirm={`Reaction when you or the companion takes damage. Kill it, triggering Death Burst, to regain ${ally.hp} HP?`}>Life Transfer</OwnerReaction>}
        <Act desk={desk} action={{ ...base, operation: "dismiss" }} confirm={`Dismiss ${title} harmlessly?`}>Dismiss · Magic action</Act>
      </div>}
    </Entry>
  );
}

export function Allies({ desk, servant = false }: { desk: Desk; servant?: boolean }) {
  const { owner, state, casting } = desk;
  const held = state.companions ?? [];
  const cannons = held.filter(ally => ally.kind === "cannon");
  const defender = held.some(ally => ally.kind === "defender");
  const build = !state.builtDefender && (!defender || (state.rest === "long" && !desk.quick));
  return (
    <>
      {!servant && owner.has("Arcane Jolt") && <Entry title="Arcane Jolt" meta={uses(desk, "arcane-jolt")}>
        <p>Once per turn on a hit with a magic weapon or by your defender · {owner.has("Improved Defender") ? 4 : 2}d6 extra Force damage,
          or that many HP restored to a creature or object within 30 ft. of the target.</p>
      </Entry>}
      {!servant && owner.has("Reanimator's Skill Set") && <Entry title="Jolt to Life" meta={uses(desk, "jolt-to-life")}>
        <p>Cast Spare the Dying on a creature at 0 HP to restore {owner.level} HP. Chosen creatures within 10 ft. of it make a DC {casting.dc} Dexterity
          save for half of {owner.level >= 17 ? 4 : owner.level >= 11 ? 3 : 2}d4 Lightning.</p>
      </Entry>}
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
