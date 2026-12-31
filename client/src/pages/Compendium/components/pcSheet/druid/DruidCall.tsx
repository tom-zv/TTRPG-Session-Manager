import { calledCreature } from "shared/domain/encounters/dnd5e/pcDruid/calledCreature.js";
import { CompanionHealth, Use, useDruid } from "./DruidControls.js";
import { bonus, Roll } from "./DruidRoll.js";
import styles from "./Druid.module.css";

/** The body of a summoning spell, from its paid slot and the caster's numbers. */
export function DruidCall() {
  const { druid, state } = useDruid();
  const { called } = state;
  if (!called) return <p>The spirit is gone.</p>;
  const body = calledCreature(called);
  const { hp, rank } = called;
  const mighty = druid.circle === "shepherd" && druid.level >= 6 && (body.type === "Beast" || body.type === "Fey");
  return <section className={styles.stack}>
    <div className={styles.row}>
      <h3>{body.name} · AC {body.ac}</h3>
      <Use action={{ kind: "endCalled" }} result={`${body.name} is gone.`}>Dismiss spirit</Use>
    </div>
    <p>{body.size} {body.type} · level {rank} · Speed {body.speed}</p>
    <CompanionHealth name={body.name} hp={hp} max={body.max} update={value => ({ kind: "calledHp", hp: value })} />
    {body.defenses && <p>{body.defenses}</p>}
    {body.trait && <p>{body.trait}</p>}
    {mighty && <p>Mighty Summoner · natural weapons count as magical. This form has no printed Hit Dice to increase HP.</p>}
    <details>
      <summary>Abilities, saves and senses</summary>
      <div className={styles.stack}>
        <p>PB {bonus(called.proficiency)} · {body.senses && `${body.senses} · `}Passive Perception {body.perception}</p>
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
    {body.advantage && <p>Advantage · {body.advantage}</p>}
    {body.attacks.map(action => <section key={action.name} className={styles.active}>
      <b>{action.name} · {action.reach}</b>
      <div className={styles.row}>
        <Roll name={`${action.name} attack`} dice={`1d20${bonus(called.attack)}`} />
        <Roll name={action.type} dice={action.damage} critical />
      </div>
      {action.effect && <p>{action.effect}</p>}
      {action.extra && <Roll name={`${action.extra.when} · ${action.extra.type}`} dice={action.extra.damage} critical />}
    </section>)}
    {body.bonus && <p><b>Bonus Action</b> · {body.bonus}</p>}
  </section>;
}
