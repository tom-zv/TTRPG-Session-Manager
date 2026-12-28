import { useId, useState, type ReactNode } from "react";
import type { PcDruidActor, PcDruidBeast, PcDruidBeastChoice } from "shared/DTO/pcSheets/druid.js";
import { beastLimit, familiarAction } from "shared/domain/encounters/dnd5e/pcDruid/beastUses.js";
import { eligibleForm } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { isBeast } from "shared/domain/encounters/dnd5e/pcDruid/shapechanger.js";
import { Button } from "src/components/Button/Button.js";
import { RichText } from "../../RichText/RichText.js";
import { Use, useDruid } from "./DruidControls.js";
import { BeastRolls } from "./DruidRoll.js";
import { BeastUse } from "./BeastUse.js";
import styles from "./Druid.module.css";

export const rating = (cr: number) => cr === 0.125 ? "⅛" : cr === 0.25 ? "¼" : cr === 0.5 ? "½" : String(cr);
export const movement = (speeds: PcDruidBeast["speeds"]) => Object.entries(speeds).filter(([, n]) => n > 0)
  .map(([mode, n]) => `${mode} ${n} ft.`).join(" · ");
const title = (beast: PcDruidBeastChoice) =>
  `${beast.name} · CR ${rating(beast.cr)} · ${beast.handbook ? "Handbook" : beast.source}`;

export function BeastDetails({ beast, familiar, active, summon }: {
  beast: PcDruidBeast; familiar?: boolean; active?: boolean; summon?: number;
}) {
  const actor: PcDruidActor | undefined = active ? "form" : familiar ? "familiar"
    : summon === 0 || summon === 1 || summon === 2 || summon === 3 ? summon : undefined;
  const bonuses = (values?: Record<string, string>) => Object.entries(values ?? {}).map(([key, n]) => `${key} ${n}`).join(", ");
  return (
    <div className={styles.stack}>
      {!active && <>
        <p>{beast.size} · AC {beast.ac} · {movement(beast.speeds)}</p>
        <p className={styles.stats}>{Object.entries(beast.abilityScores).map(([key, score]) =>
          <span key={key}>{key.toUpperCase()} <b>{score}</b></span>)}</p>
        {!!beast.skills && <p>Skills · {bonuses(beast.skills)}</p>}
        {!!beast.saves && <p>Saves · {bonuses(beast.saves)}</p>}
        {!!beast.senses?.length && <p>{beast.senses.join(" · ")}</p>}
      </>}
      {beast.traits?.map((trait, i) => <div key={i}>
        <p><b>{trait.name}.</b> <RichText inline text={trait.description} /></p>
        {actor !== undefined && beastLimit(trait.name) && <BeastUse name={trait.name} entry={{ actor, part: "trait", index: i }} />}
      </div>)}
      {!familiar && beast.spellcasting?.map((block, i) => (
        <div key={i}>
          <b>{block.name}</b>
          {block.descriptions.map((line, j) => <p key={j}><RichText inline text={line} /></p>)}
          {!block.hideSpellList && block.levels?.map((level, j) => <p key={j}>Level {level.level}
            {level.slots && ` · ${level.slots} slots`} · {level.spells.map(spell => spell.name).join(", ")}</p>)}
          {!block.hideSpellList && block.frequencyGroups?.map((group, j) => <p key={j}>{group.count} {group.frequency}
            {group.each && " each"} · {group.spells.map(spell => spell.name).join(", ")}</p>)}
        </div>
      ))}
      {beast.actions?.map((action, i) => (!familiar || familiarAction(action)) && (
        <div key={i}>
          <b>{action.name}</b> <small>{action.actionType}</small>
          <p><RichText inline text={action.description} /></p>
          {actor !== undefined && beastLimit(action.name) && <BeastUse name={action.name} entry={{ actor, part: "action", index: i }} />}
          <BeastRolls action={action} active={active} />
        </div>
      ))}
    </div>
  );
}

export function BeastChoice({ label, choices, children }: {
  label: string;
  choices: readonly PcDruidBeastChoice[];
  children(selected: PcDruidBeastChoice): ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<number>();
  const available = choices.filter(beast => `${beast.name} ${beast.size} ${beast.creatureType ?? "beast"} ${beast.source} ${movement(beast.speeds)}`
    .toLowerCase().includes(query.trim().toLowerCase()));
  const chosen = available.find(beast => beast.id === picked) ?? available[0];
  return (
    <div className={styles.stack}>
      {choices.length > 6 && (
        <search className={styles.row}>
          <label className={styles.field}>Filter {label.toLowerCase()}
            <input type="search" value={query} placeholder="Name, size, fly, swim…" onChange={event => setQuery(event.target.value)} />
          </label>
          <small>{available.length} found</small>
        </search>
      )}
      {chosen ? <>
        <label className={styles.field}>{label}
          <select value={chosen.id} onChange={event => setPicked(Number(event.target.value))}>
            {available.map(beast => <option key={beast.id} value={beast.id}>{title(beast)}</option>)}
          </select>
        </label>
        <p>{chosen.size} · AC {chosen.ac} · {movement(chosen.speeds)}</p>
        {children(chosen)}
      </> : <p role="status">{query ? "No match. Try a different filter." : "No eligible form is available here."}</p>}
    </div>
  );
}

export function LearnForms() {
  const { sheet, druid, state } = useDruid();
  const [other, setOther] = useState(false);
  const [position, setPosition] = useState<number>();
  const unlearned = (sheet.druidBeasts ?? []).filter(beast => eligibleForm(druid, beast)
    && !state.known.some(known => known.name === beast.name && known.source === beast.source));
  const choices = other ? unlearned : unlearned.filter(beast => beast.handbook);
  const full = state.known.length >= druid.knownLimit;
  const replacements = state.known.flatMap((known, i) => state.shape?.form === i ? [] : [{ name: known.name, i }]);
  const replace = full ? replacements.find(row => row.i === position) ?? replacements[0] : undefined;
  const id = useId();
  return (
    <section aria-labelledby={id} className={styles.stack}>
      <h3 id={id}>Known forms · {state.known.length} / {druid.knownLimit}</h3>
      <p>Beasts through CR {rating(druid.maxCr)} · {druid.level >= 8 ? "flight allowed" : "no Fly Speed before level 8"}</p>
      <p className={styles.note}>{state.known.map(beast => beast.name).join(" · ") || "Choose a Beast to begin."}</p>
      {full && sheet.context.authority.kind === "live"
        ? <p>Keep your known forms until this encounter ends.</p>
        : full && !state.replace
        ? <p>After a Long Rest you can replace one known form.</p>
        : <>
          {full && <label className={styles.field}>Replace one after this Long Rest
            <select value={replace?.i ?? ""} onChange={event => setPosition(Number(event.target.value))}>
              {replacements.map(row => <option key={row.i} value={row.i}>{row.name}</option>)}
            </select>
          </label>}
          {unlearned.length > 0 && <label className={styles.check}>
            <input type="checkbox" checked={other} onChange={event => setOther(event.target.checked)} />
            The DM allows Beasts outside the Player’s Handbook
          </label>}
          {!unlearned.length && sheet.druidBeasts?.length ? <p>You know every eligible Beast in this campaign.</p> :
            <BeastChoice label="New form" choices={choices}>
              {beast => <Use primary disabled={full && !replace} result={`Learned ${beast.name}.`}
                action={{ kind: "learn", beastId: beast.id, ...replace && { replace: replace.i }, ...!beast.handbook && { dmApproved: true } }}>
                {replace ? `Replace ${replace.name} with ${beast.name}` : `Learn ${beast.name}`}
              </Use>}
            </BeastChoice>}
          {!choices.length && !sheet.druidBeasts?.length && <p>Ask the GM to make official Beast entries available in this campaign.</p>}
        </>}
    </section>
  );
}

export function SummonChoices() {
  const { sheet } = useDruid();
  const [picks, setPicks] = useState<number[]>([]);
  const candidates = sheet.druidBeasts?.filter(beast => isBeast(beast) && beast.cr <= 2) ?? [];
  return <>
    <BeastChoice label="Beast for Faithful Summons" choices={candidates}>
      {beast => <div className={styles.row}>
        <Button size="sm" disabled={picks.length >= 4} onClick={() => setPicks([...picks, beast.id])}>Add {beast.name}</Button>
        <Button size="sm" onClick={() => setPicks([beast.id, beast.id, beast.id, beast.id])}>Choose four of this Beast</Button>
      </div>}
    </BeastChoice>
    <p>{picks.map(id => candidates.find(beast => beast.id === id)?.name ?? "Unavailable").join(" · ") || "Choose four Beasts, each CR 2 or lower."}</p>
    <div className={styles.row}>
      <Button size="sm" variant="ghost" disabled={!picks.length} onClick={() => setPicks(picks.slice(0, -1))}>Remove last</Button>
      <Use action={{ kind: "summons", beasts: picks }} disabled={picks.length !== 4 || picks.some(id => !candidates.some(beast => beast.id === id))}>
        Call four Beasts
      </Use>
    </div>
  </>;
}
