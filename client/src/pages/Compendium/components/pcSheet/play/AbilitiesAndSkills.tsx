import type { PcAbility, PcCalculatedModifier, PcRank, PcSkill } from "shared/DTO/pcSheets/types.js";
import { PC_SKILL_ABILITIES } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { MicroBadge } from "../ui/MicroBadge.js";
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

/** Six hero ability cards: top label + raw score, center modifier, bottom Save strip. */
export function AbilitiesAndSaves() {
  const { sheet } = usePcSheetAdapter();
  const { abilities, saves } = sheet.calculated;
  return (
    <ul className={styles.abilityGrid}>
      {ABILITY_ORDER.map(ability => {
        const save = saves[ability];
        const proficient = save.rank !== "none";
        return (
          <li key={ability} className={styles.abilityTile}>
            <div className={styles.abilityTop}>
              <abbr title={ABILITY_NAMES[ability]} className={styles.abilityName}>{ability.toUpperCase()}</abbr>
              <span className={styles.abilityRaw} aria-label={`${ABILITY_NAMES[ability]} score ${abilities[ability].score}`}>
                {abilities[ability].score}
              </span>
            </div>
            <strong className={styles.abilityMod}>{formatModifier(abilities[ability].modifier)}</strong>
            <div className={styles.abilitySave} data-proficient={proficient || undefined}>
              <span className={styles.abilitySaveLabel}>
                <RankMark rank={save.rank} />
                Save
              </span>
              <span className={styles.abilitySaveTotal}>{formatModifier(save.total)}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function ModifierExplanation({ title, value }: { title: string; value: PcCalculatedModifier }) {
  const rank = RANK_MARKS[value.rank];
  return (
    <article className={styles.grantPreview}>
      <header>
        <strong>{title} {formatModifier(value.total)}</strong>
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
        {value.override !== undefined && (
          <>
            <dt>Manual total (derived {formatModifier(value.derived)})</dt>
            <dd>{value.overrideText ?? formatModifier(value.override)}</dd>
          </>
        )}
      </dl>
      {value.conditional.map((bonus, index) => (
        <p key={index} className={styles.muted}>
          {formatModifier(bonus.amount)} {bonus.condition} ({bonus.source})
        </p>
      ))}
    </article>
  );
}

const isTrained = (rank: PcRank) => rank === "proficient" || rank === "expertise";

/** Skills with ability badge, total and rank mark; each opens its derivation (surfaces U4 item 2). */
export function SkillList({ proficientOnly = false }: { proficientOnly?: boolean }) {
  const { sheet } = usePcSheetAdapter();
  const { skills, customSkills } = sheet.calculated;
  const visible = proficientOnly
    ? SKILL_ORDER.filter(skill => isTrained(skills[skill].rank))
    : SKILL_ORDER;
  return (
    <>
      {visible.length === 0 ? (
        <p className={styles.muted}>No proficient skills.</p>
      ) : (
        <ul className={styles.skillList}>
          {visible.map(skill => {
            const value = skills[skill];
            const name = skillName(skill);
            const trained = isTrained(value.rank);
            return (
              <li key={skill} className={styles.skillRow} data-trained={trained || undefined}>
                <SheetPreview
                  label={`${name} ${formatModifier(value.total)}`}
                  closeLabel={`Close ${name}`}
                  preview={<ModifierExplanation title={name} value={value} />}
                >
                  <RankMark rank={value.rank} />
                  <span className={styles.skillName}>{name}</span>
                  <MicroBadge tone="neutral">{value.ability.toUpperCase()}</MicroBadge>
                  <span className={styles.skillTotal}>{formatModifier(value.total)}</span>
                </SheetPreview>
              </li>
            );
          })}
        </ul>
      )}
      {Object.keys(customSkills).length > 0 && (
        <p className={styles.muted}>
          Other: {Object.entries(customSkills).map(([name, total]) => `${name} ${total}`).join(", ")}
        </p>
      )}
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
        : trained.map(skill => `${skillName(skill)} ${formatModifier(sheet.calculated.skills[skill].total)}`).join(", ")}
    </p>
  );
}
