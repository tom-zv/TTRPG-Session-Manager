import { useState } from "react";
import type { PcDruidTotem } from "shared/DTO/pcSheets/druid.js";
import { druidSummonHp, druidUnableToAct, wildfireHp } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { BeastDetails, SummonChoices } from "./BeastChoices.js";
import { CompanionHealth, Pool, TempChoice, Use, useDruid } from "./DruidControls.js";
import { Roll, bonus } from "./DruidRoll.js";
import styles from "./Druid.module.css";

export function Dreams() {
  const { druid: { level }, sheet, pool } = useDruid();
  const [count, setCount] = useState(1);
  const [roll, setRoll] = useState("");
  const [self, setSelf] = useState(false);
  const max = Math.min(Math.floor(level / 2), pool("balm-of-the-summer-court")?.current ?? 0);
  const dice = Math.min(count, max);
  const valid = Number.isInteger(Number(roll)) && Number(roll) >= dice && Number(roll) <= 6 * dice;
  return <>
    <section className={styles.stack}>
      <h3>Balm of the Summer Court <Pool name="balm-of-the-summer-court" /></h3>
      <p>Bonus Action · heal one visible creature within 120 ft. It gains one temporary HP per die.</p>
      {dice > 0 && <>
        <div className={styles.row}>
          <label className={styles.field}>Dice to spend
            <select value={dice} onChange={event => { setCount(Number(event.target.value)); setRoll(""); }}>
              {Array.from({ length: max }, (_, i) => <option key={i} value={i + 1}>{i + 1}d6</option>)}
            </select>
          </label>
          <Roll name="Heal" dice={`${dice}d6`} onRoll={n => setRoll(String(n))} />
        </div>
        <label className={styles.check}><input type="checkbox" checked={self} onChange={event => setSelf(event.target.checked)} />Apply to me</label>
        {self ? <>
          <label className={styles.field}>Total rolled
            <input type="number" min={dice} max={6 * dice} value={roll} onChange={event => setRoll(event.target.value)} />
          </label>
          <TempChoice amount={dice}>{keepTemp => <Use action={{ kind: "balm", dice, self: { roll: Number(roll), keepTemp } }}
            after={() => setRoll("")} disabled={!valid}>{`Heal up to ${sheet.vitals.maxHp} HP · spend ${dice}d6`}</Use>}</TempChoice>
        </> : <Use action={{ kind: "balm", dice }} after={() => setRoll("")}
          result={`Give the recipient ${valid ? roll : `${dice}d6`} HP and ${dice} temporary HP.`}>{`Spend ${dice}d6 on another creature`}</Use>}
      </>}
    </section>
    {level >= 6 && <p>Hearth of Moonlight and Shadow · during rests, allies in your sheltered area gain +5 to Stealth and Perception.</p>}
    {level >= 10 && <section className={styles.stack}>
      <h3>Hidden Paths <Pool name="hidden-paths" /></h3>
      <p>Teleport to a vacant space you can see.</p>
      <div className={styles.row}>
        <Use action={{ kind: "hiddenPaths" }}>Bonus Action · self 60 ft.</Use>
        <Use action={{ kind: "hiddenPaths" }}>Action · willing creature touched 30 ft.</Use>
      </div>
    </section>}
    {level >= 14 && <p>Walker in Dreams · choose a free spell at the end of a Short Rest.</p>}
  </>;
}

export function Shepherd() {
  const { druid, state, sheet } = useDruid();
  const { level } = druid;
  const [spirit, setSpirit] = useState<PcDruidTotem>("bear");
  const [grantSelf, setGrantSelf] = useState(false);
  const guard = level >= 10 && state.totem;
  const guardian = Math.floor(level / 2);
  return <>
    <p>Speech of the Woods · Sylvan and limited two-way communication with Beasts.</p>
    <section className={styles.stack}>
      <h3>Spirit Totem <Pool name="spirit-totem" /></h3>
      <p>Bonus Action · summon within 60 ft. or move up to 60 ft. · 30 ft. aura for 1 minute.</p>
      <label className={styles.field}>Spirit
        <select value={spirit} onChange={event => setSpirit(event.target.value as PcDruidTotem)}>
          <option value="bear">Bear · Strength and temporary HP</option>
          <option value="hawk">Hawk · attacks and Perception</option>
          <option value="unicorn">Unicorn · detection and healing</option>
        </select>
      </label>
      {spirit === "bear" && <label className={styles.check}>
        <input type="checkbox" checked={grantSelf} onChange={event => setGrantSelf(event.target.checked)} />
        Give me {level + 5} temporary HP{sheet.vitals.tempHp > 0 && `, replacing ${sheet.vitals.tempHp}`}
      </label>}
      <Use action={{ kind: "totem", spirit, ...spirit === "bear" && grantSelf && { grantSelf: true } }}>{`Summon ${spirit} spirit`}</Use>
      {state.totem && <section className={styles.active}>
        <h3>{state.totem} spirit</h3>
        {state.totem === "bear" && <p>Grant {level + 5} temporary HP to chosen creatures on appearance. Allies inside have Advantage on STR checks and saves.</p>}
        {state.totem === "hawk" && <>
          <p>Allies inside have Advantage on Perception checks.</p>
          <Use action={{ kind: "hawk" }}>Reaction · grant Advantage against a target inside</Use>
        </>}
        {state.totem === "unicorn" && <p>Advantage on checks to detect creatures in the aura. When a slotted spell heals anyone, chosen creatures inside regain {level} HP.</p>}
        {guard && <p>Guardian Spirit · Beast and Fey allies from your spells regain {guardian} HP when ending their turn inside.</p>}
        {guard && state.familiar && !state.familiar.dismissed && state.familiar.hp < druidSummonHp(druid, state.familiar.beast)
          && <Use action={{ kind: "companionHp", hp: Math.min(state.familiar.hp + guardian, druidSummonHp(druid, state.familiar.beast)) }}>Heal companion in aura</Use>}
        <Use action={{ kind: "endTotem" }}>End totem</Use>
      </section>}
    </section>
    {level >= 6 && <p>Mighty Summoner · your spells’ Beasts and Fey gain 2 HP per Hit Die. Their natural weapons count as magical. Companion HP includes this bonus.</p>}
    {level >= 14 && <section className={styles.stack}>
      <h3>Faithful Summons <Pool name="faithful-summons" /></h3>
      <p>Immediately on dropping to 0 HP or involuntary incapacitation · within 20 ft. · 1 hour, no concentration.</p>
      {state.summons && !state.summonsExpired ? <>
        {state.summons.map(({ beast, hp }, index) => <details key={index}>
          <summary>{index + 1} · {beast.name} · {hp} HP</summary>
          {hp > 0 && <>
            <CompanionHealth name={beast.name} hp={hp} max={druidSummonHp(druid, beast)} update={value => ({ kind: "summonHp", index, hp: value })} />
            {guard && hp < druidSummonHp(druid, beast) && <Use action={{ kind: "summonHp", index, hp: Math.min(hp + guardian, druidSummonHp(druid, beast)) }}>
              Heal at turn end in aura
            </Use>}
            <BeastDetails beast={beast} summon={index} />
          </>}
        </details>)}
        <Use action={{ kind: "endSummons" }}>End summons</Use>
      </> : druidUnableToAct(sheet) && <SummonChoices />}
    </section>}
  </>;
}

export function Spores() {
  const { druid: { level }, state, dc } = useDruid();
  const die = level >= 14 ? 10 : level >= 10 ? 8 : level >= 6 ? 6 : 4;
  const cube = state.symbiosis === "cube";
  return <>
    <section className={styles.stack}>
      <h3>{cube ? "Spreading Spores" : "Halo of Spores"}</h3>
      <p>{cube ? "For 1 minute, the cube replaces the Halo of Spores reaction. Once per turn on entry or turn start."
        : "Reaction when a visible creature enters 10 ft. or starts its turn there."} CON {dc} negates.</p>
      <div className={styles.row}>
        {!cube && <Use action={{ kind: "halo" }}>Use Halo reaction</Use>}
        <Roll name="Necrotic" dice={`${state.symbiosis ? 2 : 1}d${die}`} />
      </div>
    </section>
    <section className={styles.stack}>
      <h3>Symbiotic Entity</h3>
      <p>Action · {level * 4} temporary HP. Double Halo dice and add Necrotic to melee weapon hits for 10 minutes, until those HP are lost or you use Wild Shape again.</p>
      <TempChoice amount={4 * level}>{keepTemp =>
        <Use action={{ kind: "symbiosis", keepTemp }}>{keepTemp ? "Spend 1 Wild Shape without activating benefits" : "Awaken spores · 1 Wild Shape"}</Use>}
      </TempChoice>
      {state.symbiosis && <>
        <Roll name="Melee weapon hit · Necrotic" dice="1d6" critical />
        {level >= 10 && <Use action={{ kind: cube ? "stopSpread" : "spread" }}>
          {cube ? "Bonus Action · dismiss cube" : "Bonus Action · spread a 10 ft. cube within 30 ft."}
        </Use>}
        <Use action={{ kind: "endSpores" }}>End symbiosis</Use>
      </>}
    </section>
    {level >= 6 && <section className={styles.stack}>
      <h3>Fungal Infestation <Pool name="fungal-infestation" /></h3>
      <p>React when a Small or Medium Beast or Humanoid dies within 10 ft.</p>
      <Use action={{ kind: "infest" }}>Raise Zombie · 1 HP</Use>
      {!!state.zombies && <>
        <p>Active Zombies · {state.zombies}. Each follows your mental commands immediately after your turn for up to 1 hour. One melee attack each.</p>
        <details>
          <summary>Zombie · 1 HP · AC 8 · Speed 20 ft.</summary>
          <p>STR 13 · DEX 6 · CON 16 · INT 3 · WIS 6 · CHA 5 · Wisdom save +0</p>
          <p>Immune to Poison damage, Poisoned and Exhaustion. Darkvision 60 ft. · Passive Perception 8. Understands Common and one other language but can’t speak.</p>
          <Roll name="Slam · reach 5 ft." dice="1d20+3" />
          <Roll name="Bludgeoning" dice="1d8+1" critical />
          <p>At 0 HP from damage, save CON against 5 + damage taken to stay at 1 HP. No save against Radiant damage or a Critical Hit.</p>
          <Roll name="Undead Fortitude" dice="1d20+3" />
        </details>
        <Use action={{ kind: "loseZombie" }}>Remove one Zombie</Use>
      </>}
    </section>}
    {level >= 14 && <p>Fungal Body · while capable, a Critical Hit against you becomes a normal hit. Immune to Blinded, Deafened, Frightened and Poisoned.</p>}
  </>;
}
export function Wildfire() {
  const { druid: { level }, state, sheet, attack, wisdom, dc } = useDruid();
  const [order, setOrder] = useState("dodge");
  const [heal, setHeal] = useState(true);
  const [self, setSelf] = useState(false);
  const [healing, setHealing] = useState("");
  const [within, setWithin] = useState(false);
  const damage = `1d6${bonus(sheet.calculated.proficiency)}`;
  return <>
    <section className={styles.stack}>
      <h3>Wildfire Spirit</h3>
      <p>Action · summon within 30 ft. Others within 10 ft. save DEX {dc} to avoid Fire damage. Lasts 1 hour or until death, 0 spirit HP or replacement.</p>
      <div className={styles.row}>
        <Use action={{ kind: "wildfire" }} after={() => setOrder("dodge")}>{state.spiritHp ? "Resummon · 1 Wild Shape" : "Summon · 1 Wild Shape"}</Use>
        <Roll name="Burst" dice="2d6" />
      </div>
      {state.spiritHp !== undefined && <section className={styles.active}>
        <CompanionHealth name="Spirit" hp={state.spiritHp} max={wildfireHp(level)} update={hp => ({ kind: "spiritHp", hp })} />
        <p>Small Elemental · AC 13 · walk and hover 30 ft. · Darkvision 60 ft. · passive Perception 12</p>
        <details><summary>Spirit defenses and abilities</summary>
          <p>STR 10 · DEX 14 · CON 14 · INT 13 · WIS 15 · CHA 11</p>
          <p>Immune to Fire, Charmed, Frightened, Grappled, Prone and Restrained. Understands your languages.</p>
        </details>
        <p>Acts immediately after your turn. {druidUnableToAct(sheet) ? "It can act independently while you are incapacitated." : "It Dodges unless you use a Bonus Action to command it."}</p>
        <label className={styles.field}>Spirit action
          <select value={order} onChange={event => setOrder(event.target.value)}>
            <option value="dodge">Dodge</option><option value="seed">Flame Seed</option>
            <option value="teleport">Fiery Teleportation</option><option value="other">Another action</option>
          </select>
        </label>
        {order === "seed" && <>
          <Roll name="Flame Seed · 60 ft." dice={`1d20${bonus(attack)}`} />
          <Roll name="Fire" dice={damage} critical />
        </>}
        {order === "teleport" && <>
          <p>Teleport the spirit and willing creatures within 5 ft. up to 15 ft. Those still within 5 ft. of its former space save DEX {dc} or take Fire damage.</p>
          <Roll name="Fire" dice={damage} />
        </>}
        {level >= 6 && <>
          <p>Enhanced Bond · originate non-Self spells from the spirit. Add a d8 to one Fire or healing roll per qualifying spell.</p>
          <Roll name="Bond" dice="1d8" />
        </>}
        <Use action={{ kind: "endWildfire" }}>End summon</Use>
      </section>}
    </section>
    {level >= 10 && <section className={styles.stack}>
      <h3>Cauterizing Flames <Pool name="cauterizing-flames" /></h3>
      <p>A Small or larger creature dies within 30 ft. of you or your spirit. Within 1 minute, react to a visible creature entering that space.</p>
      <div className={styles.row}>
        <label className={styles.field}>Effect
          <select value={heal ? "heal" : "fire"} onChange={event => setHeal(event.target.value === "heal")}>
            <option value="heal">Restore HP</option><option value="fire">Fire damage</option>
          </select>
        </label>
        <Roll name={heal ? "Heal" : "Fire"} dice={`2d10${bonus(wisdom)}`}
          onRoll={heal ? value => setHealing(String(Math.max(0, value))) : undefined} />
      </div>
      {heal && <label className={styles.check}><input type="checkbox" checked={self}
        onChange={event => setSelf(event.target.checked)} />Apply healing to me</label>}
      {self && heal ? <div className={styles.row}>
        <label className={styles.field}>Total rolled<input type="number" value={healing} min={Math.max(0, 2 + wisdom)}
          max={20 + wisdom} onChange={event => setHealing(event.target.value)} /></label>
        <Use action={{ kind: "cauterize", healing: Number(healing) }} disabled={!healing} after={() => setHealing("")}>
          {`Use reaction · heal up to ${sheet.vitals.maxHp} HP`}
        </Use>
      </div> : <Use action={{ kind: "cauterize" }}>Use reaction</Use>}
    </section>}
    {level >= 14 && <section className={styles.stack}>
      <h3>Blazing Revival <Pool name="blazing-revival" /></h3>
      <p>When dropping to 0 HP knocks you unconscious, sacrifice the spirit to rise and regain half your maximum HP.</p>
      {state.spiritHp && sheet.vitals.currentHp === 0 && <>
        <label className={styles.check}><input type="checkbox" checked={within} onChange={event => setWithin(event.target.checked)} />My spirit is within 120 ft.</label>
        <Use action={{ kind: "revival" }} disabled={!within}>{`Sacrifice spirit · stand at ${Math.floor(sheet.vitals.maxHp / 2)} HP`}</Use>
      </>}
    </section>}
  </>;
}
