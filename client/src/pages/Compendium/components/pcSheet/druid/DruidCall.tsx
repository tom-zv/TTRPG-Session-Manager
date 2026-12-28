import { useState } from "react";
import type { PcDruidCall } from "shared/DTO/pcSheets/druid.js";
import { calledCreature } from "shared/domain/encounters/dnd5e/pcDruid/calledCreature.js";
import { conjuredDamage, druidCalls } from "shared/domain/encounters/dnd5e/pcDruid/calls.js";
import { CompanionHealth, Use, useDruid } from "./DruidControls.js";
import { bonus, DruidAttack, Roll } from "./DruidRoll.js";
import { Restoration } from "./Restoration.js";
import styles from "./Druid.module.css";

function Conjuration({ call }: { call: PcDruidCall }) {
  const { state } = useDruid();
  const [element, choose] = useState("Acid");
  const damage = conjuredDamage(call);
  if (!damage) return null;
  const { kind, attack, dc } = call;
  return <section className={styles.stack}>
    {kind === "animals" && <>
      <p>Choose the appearance of a Large spectral pack within 60 ft. When moving on your turn, move it up to 30 ft. to a visible empty space.</p>
      <p>Within 5 ft. of the pack you have Advantage on STR saves. When the pack comes within 10 ft. of a visible creature,
        or one enters or ends its turn there, force DEX {dc} once per turn. A success avoids the damage.</p>
    </>}
    {kind === "feySpirit" && <>
      <p>Place a Medium Fey spirit within 60 ft. Attack a creature within 5 ft. of it on arrival. A hit causes Frightened
        of you and the spirit until your next turn starts.</p>
      <p>Bonus Action on a later turn · teleport the spirit up to 30 ft. to a visible empty space and attack again.</p>
      <DruidAttack name="Melee spell attack" modifier={attack} advantage={state.tree} />
    </>}
    {kind === "minor" && <>
      <p>Enemies treat the ground within your 15 ft. emanation as Difficult Terrain. Choose on each attack against a creature in the area.</p>
      <label className={styles.field}>Extra damage on a hit
        <select value={element} onChange={event => choose(event.target.value)}>
          {["Acid", "Cold", "Fire", "Lightning"].map(type => <option key={type}>{type}</option>)}
        </select>
      </label>
    </>}
    {kind === "woodland" && <>
      <p>When your 10 ft. emanation enters a visible creature’s space, or one enters or ends its turn there,
        force WIS {dc} once per turn. A success halves the damage.</p>
      <p>You can Disengage as a Bonus Action.</p>
    </>}
    {kind === "element" && <>
      <p>Large {druidCalls.element.choices[call.choice]} spirit within 60 ft. When a visible creature enters its space or
        starts a turn within 5 ft., force DEX {dc} if the spirit holds nobody.</p>
      <p>Failure deals damage and causes Restrained. Repeat the save at the start of each of its turns.
        Success releases it. Failure deals the repeat damage.</p>
    </>}
    <Roll name={damage.type ?? element} dice={damage.damage} critical={kind === "feySpirit" || kind === "minor"} />
    {damage.repeat && <Roll name={`Repeat ${damage.type}`} dice={damage.repeat} />}
  </section>;
}

function Spirit({ call }: { call: PcDruidCall }) {
  const { druid, state } = useDruid();
  const [advantage, setAdvantage] = useState(false);
  const body = calledCreature(call);
  if (!body || !call.hp) return null;
  const { hp, rank } = call;
  const summonedAlly = body.type === "Beast" || body.type === "Fey";
  const shepherd = summonedAlly && druid.circle === "shepherd";
  const heal = Math.floor(druid.level / 2);
  return <section className={styles.stack}>
    <h3>{body.name} · AC {body.ac}</h3>
    <p>{body.size} {body.type} · Speed {body.speed}</p>
    <CompanionHealth name={body.name} hp={hp} max={body.max} update={value => ({ kind: "callHp", hp: value })} />
    {shepherd && druid.level >= 10 && state.totem && hp < body.max &&
      <Use action={{ kind: "callHp", hp: Math.min(hp + heal, body.max) }}>{`Heal ${heal} at turn end in aura`}</Use>}
    <p>Acts after your turn. Speak commands freely. Without orders it Dodges and moves out of danger.</p>
    {body.defenses && <p>{body.defenses}</p>}
    {body.trait && <p>{body.trait}</p>}
    {shepherd && druid.level >= 6 && <p>Mighty Summoner · natural weapons count as magical. This form has no printed Hit Dice to increase HP.</p>}
    <details>
      <summary>Abilities, saves and senses</summary>
      <div className={styles.stack}>
        <p>PB {bonus(call.proficiency)} · {body.senses && `${body.senses} · `}Passive Perception {body.perception}</p>
        <p>{body.speaks && `Speaks ${body.speaks}. `}Understands your languages.</p>
        {body.tough && <p>Tough adds {body.tough} to STR and CON saves below.</p>}
        {body.scores.map((score, i) => {
          const ability = ["STR", "DEX", "CON", "INT", "WIS", "CHA"][i];
          const skill = Math.floor((score - 10) / 2);
          const extra = (i === 0 || i === 2) && body.tough;
          return <div className={styles.row} key={ability}>
            <b>{ability} {score}</b>
            <Roll name={extra ? "Check" : "Check or save"} dice={`1d20${bonus(skill)}`} />
            {extra && <Roll name={`${ability} save`} dice={`1d20${bonus(skill + extra)}`} />}
          </div>;
        })}
      </div>
    </details>
    <h3>Multiattack · {Math.floor(rank / 2)} attacks</h3>
    {body.advantage && <label className={styles.check}>
      <input type="checkbox" checked={advantage} onChange={event => setAdvantage(event.target.checked)} />
      Advantage · {body.advantage}
    </label>}
    {body.attacks.map(action => <section key={action.name} className={styles.active}>
      <b>{action.name} · {action.reach}</b>
      <div className={styles.row}>
        <Roll name={`${action.name} attack`} dice={`1d20${bonus(call.attack)}`} advantage={advantage}
          onRoll={() => { if (call.kind === "fey") setAdvantage(false); }} />
        <Roll name={action.type} dice={action.damage} critical />
      </div>
      {action.effect && <p>{action.effect}</p>}
      {action.extra && <Roll name={`${action.extra.when} · ${action.extra.type}`} dice={action.extra.damage} critical />}
    </section>)}
    {body.bonus && <p><b>Bonus Action</b> · {body.bonus}</p>}
  </section>;
}

export function DruidCall() {
  const { state } = useDruid();
  const { call } = state;
  if (!call) return <p>The spell has ended.</p>;
  return <section className={styles.stack}>
    <div className={styles.row}>
      <b>Level {call.rank} · Concentration</b>
      <Use action={{ kind: "endCall" }} result={`${druidCalls[call.kind].name} ended.`}>End concentration</Use>
    </div>
    {call.kind === "regrowth" || call.kind === "tranquility" ? <Restoration call={call} />
      : call.hp ? <Spirit key={`${call.kind}-${call.choice}`} call={call} /> : <Conjuration call={call} />}
  </section>;
}
