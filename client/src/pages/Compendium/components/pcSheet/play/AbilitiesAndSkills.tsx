import { rollNotes, rollText } from "shared/domain/dnd5e/rollNumbers.js";
import { hitAmountText } from "shared/domain/dnd5e/statChange.js";
import { Fragment } from "react";
import { FiChevronDown, FiChevronUp } from "react-icons/fi";
import type { PcAbility, PcCalculatedModifier, PcRank, PcSkill } from "shared/DTO/pcSheets/types.js";
import { PC_SKILL_ABILITIES } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { infinitusSaves } from "shared/domain/encounters/dnd5e/pcWizard/volumes.js";
import { pcArmorDisadvantage } from "shared/domain/encounters/dnd5e/pcArmorTraining.js";
import { ArmorRoll } from "../ArmorTraining.js";
import { SheetPreview } from "./SheetPreview.js";
import { usePcSheetAdapter } from "../adapter.js";
import styles from "./PlayTab.module.css";

export const ABILITY_ORDER: PcAbility[] = ["str", "dex", "con", "int", "wis", "cha"];
export const ABILITY_NAMES: Record<PcAbility, string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};
export const SKILL_ORDER = Object.keys(PC_SKILL_ABILITIES).sort() as PcSkill[];

const RANK_MARKS: Record<PcRank, { mark: string; label: string } | null> = {
  none: null,
  half: { mark: "½", label: "Half proficiency" },
  proficient: { mark: "●", label: "Proficient" },
  expertise: { mark: "◆", label: "Expertise" },
};

export const skillName = (skill: PcSkill) => skill.replace(/\b(?!of\b)\w/g, letter => letter.toUpperCase());

export function formatModifier(value: number | string): string {
  if (typeof value === "string") return value;
  return value < 0 ? `−${Math.abs(value)}` : `+${value}`;
}

export const modifierText = (value: PcCalculatedModifier) => typeof value.total === "string" ? value.total : rollText(value.card);

function RankMark({ rank }: { rank: PcRank }) {
  const mark = RANK_MARKS[rank];
  if (!mark) return <span className={styles.mark} aria-hidden="true" />;
  return (
    <span className={styles.mark}>
      <span aria-hidden="true">{mark.mark}</span>
      <span className="visually-hidden">{mark.label}</span>
    </span>
  );
}

export function RankLegend() {
  return (
    <p className={styles.rankLegend} aria-hidden="true">
      <span className={styles.markInline}>●</span> Proficient · <span className={styles.markInline}>◆</span> Expertise ·{" "}
      <span className={styles.markInline}>½</span> Half
    </p>
  );
}

/**
 * One column per ability: name, modifier, score, then its saving throw. The saves share one row
 * under a single "Saving throws" heading, so no cell repeats the word.
 */
export function AbilitiesAndSaves() {
  const { sheet } = usePcSheetAdapter();
  const { abilities, saves, checks } = sheet.calculated;
  return (
    <table className={styles.abilityTable}>
      <thead>
        <tr>
          {ABILITY_ORDER.map(ability => (
            <th key={ability} scope="col" className={styles.abilityName}><abbr title={ABILITY_NAMES[ability]}>{ability.toUpperCase()}</abbr></th>
          ))}
        </tr>
      </thead>
      <tbody>
        <tr>
          {ABILITY_ORDER.map(ability => <td key={ability} className={styles.abilityMod}>{formatModifier(abilities[ability].modifier)}<ArmorRoll ability={ability} /></td>)}
        </tr>
        <tr>
          {ABILITY_ORDER.map(ability => (
            <td key={ability} className={styles.abilityScore}><span><span className="visually-hidden">Score </span>{abilities[ability].score}</span></td>
          ))}
        </tr>
      </tbody>
      <tbody>
        {ABILITY_ORDER.some(key => checks[key].total !== abilities[key].modifier || checks[key].card.dice.length || checks[key].card.calls.length) &&
          <tr><td colSpan={6}>Checks · {ABILITY_ORDER.map(key => `${key.toUpperCase()} ${modifierText(checks[key])}`).join(" · ")}</td></tr>}
        {infinitusSaves(sheet.build, sheet.inventory.items) && <tr>
          <td colSpan={ABILITY_ORDER.length} className={styles.muted}>Grimoire Infinitus · Advantage against spells and magical effects</td>
        </tr>}
        <tr>
          <th scope="rowgroup" colSpan={ABILITY_ORDER.length} className={styles.savesHeading}><span>Saving throws</span></th>
        </tr>
        <tr>
          {ABILITY_ORDER.map(ability => {
            const save = saves[ability];
            return (
              <td key={ability} className={styles.abilitySave} data-proficient={save.rank !== "none" || undefined}>
                {save.rank !== "none" && <RankMark rank={save.rank} />} {modifierText(save)}<ArmorRoll ability={save.ability} />
              </td>
            );
          })}
        </tr>
        {["Checks", "Saves"].map((label, index) => {
          const rows = index ? saves : checks;
          const notes = Map.groupBy(ABILITY_ORDER, key => rollNotes(rows[key].card));
          return [...notes].map(([text, keys]) => text && <tr key={label + text}><td colSpan={6} className={styles.muted}>
            {label}{keys.length < 6 && ` (${keys.join(", ").toUpperCase()})`} · {text}
          </td></tr>);
        })}
      </tbody>
    </table>
  );
}

function ModifierExplanation({ title, value }: { title: string; value: PcCalculatedModifier }) {
  const { sheet } = usePcSheetAdapter();
  const rank = RANK_MARKS[value.rank];
  return (
    <article className={styles.featurePreview}>
      <header>
        <strong>{title} {modifierText(value)}</strong>
        <span className={styles.muted}>{ABILITY_NAMES[value.ability]}</span>
      </header>
      <dl className={styles.breakdown}>
        <dt>{ABILITY_NAMES[value.ability]} modifier</dt>
        <dd>{formatModifier(value.abilityModifier)}</dd>
        <dt>{rank ? rank.label : "Not proficient"}</dt>
        <dd>{formatModifier(value.proficiency)}</dd>
        {value.adjustment !== 0 && (
          <>
            <dt>Adjustment</dt>
            <dd>{formatModifier(value.adjustment)}</dd>
          </>
        )}
        {value.card.counts.map((bonus, index) => (
          <Fragment key={index}>
            <dt>{bonus.source}</dt>
            <dd>{hitAmountText(bonus.amount)}</dd>
          </Fragment>
        ))}
        {value.override !== undefined && (
          <>
            <dt>Manual total (derived {formatModifier(value.derived)})</dt>
            <dd>{value.overrideText ?? formatModifier(value.override)}</dd>
          </>
        )}
      </dl>
      {value.card.calls.map(({ key, source, amount, when }) => <p key={key}>{source} {amount !== undefined && hitAmountText(amount)} {when}</p>)}
      {value.card.lost.map(({ source, why }, index) => <p key={index}>{source} · {why}</p>)}
      {pcArmorDisadvantage(sheet.calculated, value.ability) && <p>Disadvantage from untrained armor.</p>}
      {value.conditional.map((bonus, index) => (
        <p key={index} className={styles.muted}>
          {formatModifier(bonus.amount)} {bonus.condition} ({bonus.source})
        </p>
      ))}
    </article>
  );
}

const isTrained = (rank: PcRank) => rank === "proficient" || rank === "expertise";

export type SkillView = "all" | "ability" | "proficient";

function SkillRow({ skill, showAbility }: { skill: PcSkill; showAbility: boolean }) {
  const { sheet } = usePcSheetAdapter();
  const value = sheet.calculated.skills[skill];
  const name = skillName(skill);
  const disadvantage = pcArmorDisadvantage(sheet.calculated, value.ability);
  const trained = isTrained(value.rank);
  return (
    <li className={styles.skillRow} data-trained={trained || undefined} data-rank={value.rank} data-grouped={!showAbility || undefined}>
      <SheetPreview
        label={`${name} ${modifierText(value)}${disadvantage ? ", Disadvantage from untrained armor" : ""}`}
        closeLabel={`Close ${name}`}
        preview={<ModifierExplanation title={name} value={value} />}
      >
        <RankMark rank={value.rank} />
        <span className={styles.skillName}>{name}<ArmorRoll ability={value.ability} /></span>
        {showAbility
          ? <span className={styles.skillAbility}>{value.ability.toUpperCase()}</span>
          : <span className="visually-hidden">{ABILITY_NAMES[value.ability]}</span>}
        <span className={styles.skillTotal}>{modifierText(value)}</span>
      </SheetPreview>
    </li>
  );
}

/**
 * Two by two, so the headings of a row line up: the short physical groups stacked beside Wisdom,
 * then Intelligence beside Charisma.
 */
const SKILL_GROUP_CELLS: PcAbility[][] = [["str", "dex", "con"], ["wis"], ["int"], ["cha"]];

/** Skills under the ability each one uses on this sheet (an override moves it), with that modifier. */
function SkillsByAbility() {
  const { sheet } = usePcSheetAdapter();
  const { skills, abilities } = sheet.calculated;
  return (
    <div className={styles.skillGroups}>
      {SKILL_GROUP_CELLS.map(cell => (
        <div key={cell[0]} className={styles.skillGroupCell}>
          {cell.map(ability => {
            const grouped = SKILL_ORDER.filter(skill => skills[skill].ability === ability);
            if (grouped.length === 0) return null;
            return (
              <section key={ability} aria-label={`${ABILITY_NAMES[ability]} skills`}>
                <h4 className={styles.skillGroupHeading}>
                  <span>{ABILITY_NAMES[ability]}</span>
                  <span className={styles.skillGroupMod}>{formatModifier(abilities[ability].modifier)}</span>
                </h4>
                <ul className={styles.skillList} data-grouped="true">
                  {grouped.map(skill => <SkillRow key={skill} skill={skill} showAbility={false} />)}
                </ul>
              </section>
            );
          })}
          {cell.includes("cha") && <CustomSkills />}
        </div>
      ))}
    </div>
  );
}

/** Stat-block skills outside the standard eighteen, as one line. */
function CustomSkills() {
  const { sheet } = usePcSheetAdapter();
  const custom = Object.entries(sheet.calculated.customSkills);
  if (custom.length === 0) return null;
  return <p className={styles.customSkills}>Other: {custom.map(([name, total]) => `${name} ${total}`).join(", ")}</p>;
}

/** Skills with ability badge, total and rank mark; each opens its derivation (surfaces U4 item 2). */
export function SkillList({ view = "all" }: { view?: SkillView }) {
  const { sheet } = usePcSheetAdapter();
  const { skills } = sheet.calculated;
  const visible = view === "proficient"
    ? SKILL_ORDER.filter(skill => isTrained(skills[skill].rank))
    : SKILL_ORDER;
  return (
    <>
      {view === "ability" ? <SkillsByAbility /> : visible.length === 0 ? (
        <p className={styles.muted}>No proficient skills.</p>
      ) : (
        <ul className={styles.skillList}>
          {visible.map(skill => <SkillRow key={skill} skill={skill} showAbility />)}
        </ul>
      )}
      {view !== "ability" && <CustomSkills />}
    </>
  );
}

/** One line of the trained skills, shown above the closed compact disclosure. */
export function ProficientSkillSummary() {
  const { sheet } = usePcSheetAdapter();
  const trained = SKILL_ORDER.filter(skill => ["proficient", "expertise"].includes(sheet.calculated.skills[skill].rank));
  return (
    <p className={styles.summaryLine}>
      <span className={styles.muted}>Proficient: </span>
      {trained.length === 0
        ? "none"
        : trained.map(skill => `${skillName(skill)} ${modifierText(sheet.calculated.skills[skill])}${pcArmorDisadvantage(sheet.calculated, sheet.calculated.skills[skill].ability) ? " (Disadvantage)" : ""}`).join(", ")}
    </p>
  );
}

/**
 * The GM reader's saves: one row of the six saving throws that stays at the top of the scroll, and a
 * toggle that expands scores, modifiers, passive Perception and the proficient skills beneath it.
 */
export function StickySaves({ open, onToggle, detailsId }: { open: boolean; onToggle: () => void; detailsId: string }) {
  const { sheet } = usePcSheetAdapter();
  const { saves, passivePerception } = sheet.calculated;
  return (
    <>
      <div className={styles.stickySaves} data-sticky-saves>
        <strong className={styles.stickyLabel} aria-hidden="true">Saves</strong>
        <ul className={styles.stickySaveList} aria-label="Saving throws">
          {ABILITY_ORDER.map(ability => (
            <li key={ability} className={styles.stickySave} data-proficient={saves[ability].rank !== "none" || undefined}>
              <abbr title={`${ABILITY_NAMES[ability]} save`}>{ability.toUpperCase()}</abbr>
              <span>{modifierText(saves[ability])}<ArmorRoll ability={saves[ability].ability} /></span>
            </li>
          ))}
        </ul>
        <button type="button" className={styles.stickyToggle} aria-expanded={open} aria-controls={detailsId} onClick={onToggle}>
          <span className="visually-hidden">{open ? "Less" : "Scores & skills"}</span>
          {open ? <FiChevronUp aria-hidden="true" /> : <FiChevronDown aria-hidden="true" />}
        </button>
      </div>
      {open && (
        <div id={detailsId} className={styles.abilityDetails}>
          <AbilitiesAndSaves />
          <p className={styles.summaryLine}>
            <span className={styles.muted}>Passive Perception </span>{passivePerception.total}
          </p>
          <ProficientSkillSummary />
        </div>
      )}
    </>
  );
}
