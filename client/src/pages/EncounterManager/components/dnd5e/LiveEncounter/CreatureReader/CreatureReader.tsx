import { SpeedValue } from "src/pages/Compendium/components/ArmorCard/SpeedValue.js";
import { fullHpOf } from "shared/domain/encounters/dnd5e/entity.js";
import { chosen, type RoleEvidence } from "shared/domain/encounters/dnd5e/catalog.js";
import { useOutsidePress } from "src/hooks/useOutsidePress.js";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { DnD5eEntity, DnD5eEntityDetails, EntitySpellcasting } from "shared/domain/encounters/dnd5e/entity.js";
import { creatureRules, TRAIT_SECTION } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { listedSpell, listedSpells, sourceNames } from "shared/domain/encounters/dnd5e/useAction/creatureSpells.js";
import type { UsePick } from "../../Shared/UseAction/useDraft.js";
import { creatureNumber } from "shared/domain/encounters/dnd5e/combat/creatureHits.js";
import { rollNotes, rollNumber, rollText } from "shared/domain/dnd5e/rollNumbers.js";
import { printedBonus, type BoardRolls } from "shared/domain/encounters/dnd5e/combat/rollsNow.js";
import { PC_SKILL_ABILITIES } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { pcSkillOf } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import { ArmorValue } from "src/pages/Compendium/components/ArmorCard/ArmorCard.js";
import { FullHp } from "src/pages/Compendium/components/ArmorCard/HpCard.js";
import { CreatureMark } from "../../Shared/DnD5eEntityRow/CreatureMark.js";
import { renderSpellLink } from "src/pages/Compendium/components/spells/SpellLink.js";
import { SpellLookupStatus } from "src/pages/Compendium/components/spells/SpellLookupStatus.js";
import { InspectionConditions } from "../../Shared/DnD5eEntityCard/DnD5eEntityCard.js";
import { EntrySections, SpellLinks, type EntryAnnotator } from "../../Shared/DnD5eEntityCard/DnD5eEntityCardSections.js";
import type { PrintedHit } from "../../Shared/printedDamage.js";
import { actionLabel, numberedAction } from "./actionNumbers.js";
import { addedParts, attackNow, damageNow, NumberNow } from "./NumberNow.js";
import { rollDie, rollExtra } from "../../Shared/dice.js";
import type { AttackCard, HitReason } from "shared/domain/dnd5e/hitNumbers.js";
import {
  ABILITY_KEYS, ABILITY_LABELS, buildEntityInfoLines, buildEntitySections,
  formatAc, formatCr, formatCreatureSummary, formatHp, formatInitiative, formatSignedNumber, formatSignedValue, formatSpeedLine,
} from "../../Shared/DnD5eEntityCard/DnD5eEntityCard.utils.js";
import { reactionsShown, useWantedReactions } from "../../Shared/Reactions/reactionDesk.js";
import styles from "./CreatureReader.module.css";
import cardStyles from "../../Shared/DnD5eEntityCard/DnD5eEntityCard.module.css";

function emphasize(text: string) {
  return text.split(/(\bDC\s*\d+\b|[+−-]\d+(?=\s+to hit\b)|(?<=Spell Attack |Attack(?: Roll)?: )[+−-]\d+|\b\d*d\d+(?:\s*[+−-]\s*\d+)?\b)/gi)
    .map((part, index) => index % 2 ? <strong key={index} className={styles.value}>{part}</strong> : part);
}

const primary = ["trait", "action", "bonus action", "reaction"];
const details = new Set(["Skills", "Gear", "Senses", "Languages", "Proficiency Bonus"]);

/**
 * `onOpenDamage` turns the numbers of the creature's actions into controls, and `onUse` gives each action or trait that can be
 * worked out, and each block of spells, its Use by the name. A block of several spells leaves the choice to the picker. Only the GM's running board passes them.
 */
export function CreatureReader({ entity, choosingUse, turnMarks, onOpenDamage, onUse }: {
  entity: DnD5eEntity; choosingUse?: boolean; turnMarks?: ReactNode; onOpenDamage?: (hit: PrintedHit) => void; onUse?: (pick?: UsePick) => void;
}) {
  const pc = entity.role === "pc";
  const roles = chosen(entity.catalog?.roles);
  const revealing = useWantedReactions(entity.instanceId) && !pc;
  const [rolled, setRolled] = useState<AttackRoll>();
  const roll: RollAttack = (action, { total: bonus, dice }) => setRolled(last => {
    const die = rollDie(20), more = rollExtra(dice);
    return { action, die, bonus, dice: more.text, total: die + bonus + more.total, ...(last?.action === action && { before: last.total }) };
  });
  return (
    <div className={styles.reference}>
      <header className={styles.head}>
        <CreatureMark iconKey={entity.iconKey} affiliation={entity.affiliation ?? entity.role} />
        <div className={styles.title}>
          <h3>{entity.privateLabel || entity.displayName || entity.name}</h3>
          {!pc && <div>{formatCreatureSummary(entity)}{(entity.cr || entity.printedDetails?.cr) && ` · CR ${formatCr(entity)}`}
            {!!roles?.length && <Tactics key={entity.instanceId} roles={roles} />}</div>}
        </div>
      </header>
      <div className={styles.vitals}>
        <span>AC <b>{entity.armorCard ? <ArmorValue ac={entity.ac} card={entity.armorCard} /> : formatAc(entity)}</b></span>
        <span>HP <b>{entity.currentHp} / <FullHp fullHp={fullHpOf(entity)} card={entity.hpCard} /></b>{entity.tempHp > 0 && <em> +{entity.tempHp} temp</em>}</span>
        {entity.liveSpeeds ? <span>Speed <SpeedValue speeds={entity.liveSpeeds} card={entity.speedCard} printed={!pc ? formatSpeedLine(entity) : undefined} /></span>
          : !pc && <span>Speed <b>{formatSpeedLine(entity)}</b></span>}
        {!pc && <span>Initiative <b>{formatInitiative(entity)}</b></span>}
      </div>
      {turnMarks && <div className={styles.turn}>{turnMarks}</div>}
      <InspectionConditions />
      {!pc && <SpellLinks.Provider value={choosingUse ? undefined : renderSpellLink}>
        <StatBlock entity={entity} revealing={revealing} onOpenDamage={onOpenDamage} onUse={onUse} onRoll={roll} hits={entity.hits} rolls={entity.rolls} />
      </SpellLinks.Provider>}
      {!pc && onOpenDamage && <output className={styles.strip}>{rolled && <AttackResult {...rolled} />}</output>}
    </div>
  );
}

type AttackRoll = { action: string; die: number; bonus: number; dice: string; total: number; before?: number };

type RollAttack = (action: string, number: Pick<AttackCard, "total" | "dice">) => void;

/** A roll of this reader alone. Nothing sends it. */
function AttackResult({ action, die, bonus, dice, total, before }: AttackRoll) {
  return <>
    {actionLabel(action)} to hit · <b>{total}</b> ({die} {bonus < 0 ? "−" : "+"} {Math.abs(bonus)}{dice})
    {die === 20 && " · natural 20"}{die === 1 && " · natural 1"}
    {before !== undefined && ` · before that ${before}`}
    <div>Against Blade Ward, subtract a fresh 1d4 at the table.</div>
  </>;
}

/** A template before it is on any board: its printed numbers, and no conditions. Its host words the source and the rating. */
export function TemplateReader({ entity, source, rating }: { entity: DnD5eEntityDetails; source: string; rating: string }) {
  const roles = chosen(entity.catalog?.roles);
  return <div className={`${styles.reference} ${styles.template}`}>
    <header className={styles.head}>
      <CreatureMark iconKey={entity.iconKey} />
      <div className={styles.title}>
        <h2>{entity.name}</h2>
        <div>{[source, formatCreatureSummary(entity), rating].filter(Boolean).join(" · ")}</div>
      </div>
    </header>
    <div className={styles.vitals}>
      <span>AC <b>{formatAc(entity)}</b></span>
      <span>HP <b>{entity.printedDetails?.hp ?? entity.hp}</b></span>
      <span>Speed <b>{formatSpeedLine(entity)}</b></span>
      {!!roles?.length && <Tactics key={entity.templateId} roles={roles} inline />}
    </div>
    <StatBlock entity={entity} jumps={false} />
  </div>;
}

function StatBlock({ entity, jumps = true, revealing = false, onOpenDamage, onUse, onRoll, hits = [], rolls }: {
  entity: DnD5eEntityDetails; rolls?: BoardRolls; jumps?: boolean; revealing?: boolean;
  onOpenDamage?: (hit: PrintedHit) => void; onUse?: (pick?: UsePick) => void; onRoll?: RollAttack; hits?: readonly HitReason[];
}) {
  const sections = buildEntitySections(entity);
  const ordered = [...primary.flatMap(key => sections.filter(section => section.key === key)),
    ...sections.filter(section => !primary.includes(section.key))];
  const reasons = rolls?.reasons ?? [], number = creatureNumber(entity);
  const skills = { ...entity.skills }, keys = Object.keys(skills);
  const printed = new Set(keys.map(pcSkillOf));
  const named = new Set(reasons.flatMap(reason => reason.rows.flatMap(row => row.only?.skills ?? [])));
  for (const skill of named) if (!printed.has(skill)) keys.push(skill);
  for (const key of keys) {
    const skill = pcSkillOf(key);
    if (!skill) continue;
    const ability = PC_SKILL_ABILITIES[skill], own = printedBonus(skills[key], entity.abilityScores?.[ability]);
    if (own === undefined) continue;
    const card = rollNumber(own, { to: "check", skill, ability }, reasons, number);
    if (card.counts.length || card.calls.length) skills[key] = [rollText(card), rollNotes(card)].filter(Boolean).join(" · ");
  }
  const passivePerception = entity.passivePerception == null ? undefined : rollNumber(entity.passivePerception,
    { to: "check", ability: "wis", skill: "perception", purpose: "passive" }, reasons, number).total;
  const lines = buildEntityInfoLines({ ...entity, skills, passivePerception });
  const info = (lower: boolean) => lines.filter(line => details.has(line.label) === lower)
    .map(line => <div key={line.label}><b>{line.label}:</b> {line.items.join(", ")}</div>);
  const abilities = ABILITY_KEYS.map(key => {
    const score = entity.abilityScores[key];
    const mod = scoreModifier(score);
    const save = rolls?.saves[key];
    const check = rollNumber(mod, { to: "check", ability: key }, reasons, number);
    return { key, score, mod: formatSignedNumber(mod), check, save: save ? rollText(save) : formatSignedValue(entity.saves?.[key] ?? mod) };
  });

  const annotate: EntryAnnotator | undefined = onOpenDamage && (({ name, description, source: { list, index } }) => {
    const trait = list === "traits" ? entity.traits?.[index] : undefined;
    const numbered = trait ? null : numberedAction(name, description, emphasize, (number, text) => {
      if (number.kind === "attack") onRoll?.(name, attackNow(entity, hits, number, text));
      else onOpenDamage({ name: actionLabel(name), text, ...number.hit, parts: [...number.hit.parts, ...addedParts(damageNow(entity, hits, number, text), number.hit.parts)] });
    }, hits.length ? (number, text) => <NumberNow actor={entity} hits={hits} number={number} text={text} action={actionLabel(name)} /> : undefined);
    const action = entity.actions?.[index];
    const row = trait ? trait.use && { ...trait, section: TRAIT_SECTION } : action && { ...action, section: action.actionType };
    if (!onUse || !row || !creatureRules(row).rules.steps.length) return numbered;
    return { ...numbered ?? { text: description }, control: <button type="button" className={styles.use}
      aria-label={`Use ${row.name}`} onClick={event => { if (event.detail < 2) onUse({ kind: "creatureAction", section: row.section, name: row.name }); }}>Use</button> };
  });

  const spells = onUse && listedSpells(entity).filter(row => listedSpell(entity, sourceNames(row)));
  const useSpells = spells && ((read: EntitySpellcasting) => {
    const [first, ...others] = spells.filter(({ block }) => block === read);
    return first && <button type="button" className={styles.use} aria-label={`Use ${others.length ? first.blockName : first.entry.name}`}
      onClick={event => { if (event.detail < 2) onUse(others.length ? undefined : { kind: "creatureSpell", ...sourceNames(first) }); }}>Use</button>;
  });

  return (
    <>
      {jumps && <Jumps sections={[...ordered, { key: "details", title: "Details" }]} revealing={revealing} />}
      {entity.printedDetails?.abilities ? <div><b>Abilities:</b> {entity.printedDetails.abilities}</div> : <table aria-label="Abilities and saves">
        <thead><tr><th />{abilities.map(({ key }) => <th scope="col" key={key}>{ABILITY_LABELS[key]}</th>)}</tr></thead>
        <tbody>
          {(["score", "mod", "save"] as const).map(row => (
            <tr key={row}><th scope="row">{row[0].toUpperCase() + row.slice(1)}</th>
              {abilities.map(ability => <td key={ability.key}>{ability[row]}</td>)}
            </tr>
          ))}
        </tbody>
      </table>}
      {abilities.map(({ key, check }) => {
        const save = rolls?.saves[key];
        return <div key={key}>
          {save && rollNotes(save) && <div>{ABILITY_LABELS[key]} save · {rollText(save)} · {rollNotes(save)}</div>}
          {rollNotes(check) && <div>{ABILITY_LABELS[key]} check · {rollText(check)} · {rollNotes(check)}</div>}
        </div>;
      })}
      {info(false)}
      <SpellLookupStatus />
      <EntrySections entity={entity} sections={ordered} decorate={emphasize} annotate={annotate} spellcastingControl={useSpells} />
      <section data-entry="details">
        <h4 className={cardStyles.sectionTitle}>Details</h4>
        {entity.printedDetails?.hp && <div><b>Hit Points:</b> {formatHp(entity)}</div>}
        {info(true)}
        <div><b>Initiative:</b> {formatInitiative(entity)}</div>
        {rolls?.initiative && rollNotes(rolls.initiative) && <div>Initiative now · {rollText(rolls.initiative)} · {rollNotes(rolls.initiative)}</div>}
      </section>
    </>
  );
}

function Jumps({ sections, revealing }: { sections: { key: string; title: string }[]; revealing: boolean }) {
  const nav = useRef<HTMLElement>(null);
  // Reserve the bar before the parent restores a position near the end of a long reference.
  const [width, setWidth] = useState(300);
  useLayoutEffect(() => {
    const bar = nav.current!;
    const content = bar.parentElement!;
    const host = bar.closest<HTMLElement>('[role="region"]')!;
    const measure = () => {
      // Measure without the jump bar so it cannot keep itself visible as the pane grows.
      setWidth(host.scrollHeight - bar.offsetHeight > host.clientHeight + 1 ? content.clientWidth : 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  function jump(key: string) {
    const bar = nav.current!;
    const host = bar.closest<HTMLElement>('[role="region"]')!;
    if (!key) {
      host.scrollTop = 0;
      return;
    }
    const target = Array.from(host.querySelectorAll<HTMLElement>("[data-entry]")).find(node => node.dataset.entry === key);
    if (target) host.scrollTop += target.getBoundingClientRect().top - host.getBoundingClientRect().top - bar.offsetHeight;
  }

  // Passive: the reader restores its last position first.
  useEffect(() => {
    if (!revealing) return;
    reactionsShown();
    jump("reaction");
    const section = nav.current?.closest('[role="region"]')?.querySelector<HTMLElement>('[data-entry="reaction"]');
    if (!section) return;
    section.tabIndex = -1;
    section.focus({ preventScroll: true });
  }, [revealing]);

  const direct = width >= 420 ? primary : ["trait", "action"];
  const more = sections.filter(section => !direct.includes(section.key));
  return (
    <nav ref={nav} hidden={!width} className={styles.jumps} aria-label="Jump to section">
      <button type="button" onClick={() => jump("")}>Stats</button>
      {sections.filter(section => direct.includes(section.key)).map(({ key, title }) => (
        <button type="button" key={key} onClick={() => jump(key)}>{key === "bonus action" ? "Bonus" : title}</button>
      ))}
      <select aria-label="More sections" value="" onChange={event => jump(event.target.value)}>
        <option value="" disabled>More</option>
        {more.map(({ key, title }) => <option key={key} value={key}>{title}</option>)}
      </select>
    </nav>
  );
}

/** `inline` opens the reasons in the text below instead of over it. */
function Tactics({ roles, inline }: { roles: RoleEvidence[]; inline?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const id = useId();
  useOutsidePress([ref], () => setOpen(false), open);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("keydown", dismiss, true);
    return () => window.removeEventListener("keydown", dismiss, true);
  }, [open]);
  return <span ref={ref} className={inline ? styles.inline : undefined}>{!inline && " · "}<button type="button" className={styles.tactic} aria-expanded={open}
    aria-controls={id} onClick={() => setOpen(!open)}>
    {roles.map(entry => entry.role).join(" / ")}{inline && <span aria-hidden="true"> ⓘ</span>}
  </button>
    <span id={id} hidden={!open} className={styles.rationale}>{roles.map(({ role, evidence }, i) =>
      <span key={role}><b>{i ? "Secondary" : "Primary"} · {role}</b>{evidence}</span>)}</span>
  </span>;
}
