import { SpeedValue } from "src/pages/Compendium/components/ArmorCard/SpeedValue.js";
import { fullHpOf } from "shared/domain/encounters/dnd5e/entity.js";
import { ArmorValue } from "src/pages/Compendium/components/ArmorCard/ArmorCard.js";
import { capitalize } from "src/utils/text.js";
import { CreatureMark } from "../DnD5eEntityRow/CreatureMark.js";
import React, { createContext, useContext, useMemo } from "react";
import type {
  DnD5eEntity,
  DnD5eEntityDetails,
  EntitySpellcasting,
  SpellEntry,
} from "shared/domain/encounters/dnd5e/entity.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import {
  ABILITY_FULL_NAMES,
  ABILITY_KEYS,
  ABILITY_LABELS,
  AbilityKey,
  buildEntityInfoLines,
  buildEntitySections,
  EntityCardEntry,
  EntityCardSection,
  EntryOrigin,
  entryParts,
  formatAc,
  formatCr,
  formatCreatureSummary,
  formatHp,
  formatInitiative,
  formatSignedNumber,
  formatSignedValue,
  formatSpeedLine,
  formatSpellFrequencyGroup,
  formatSpellLevelLabel,
  titleCase,
} from "./DnD5eEntityCard.utils.js";
import styles from "./DnD5eEntityCard.module.css";
// Monster text keeps its reference tags ({@spell}, {@item}, …); they render as links with a preview.
import { RichText, type ItemTokenRenderer, type ReferenceTokenRenderer, type SpellTokenRenderer } from "src/pages/Compendium/components/RichText/RichText.js";
import { useReferenceLinks } from "src/pages/Compendium/components/RichText/ReferenceLinks.js";
import { SpellLink, renderSpellLink } from "src/pages/Compendium/components/spells/SpellLink.js";
import { useItemLinks } from "src/pages/Compendium/components/items/ItemLink.js";

// The item links of the sections being shown, resolved once for all their text.
export const ItemLinks = createContext<ItemTokenRenderer | undefined>(undefined);
// Likewise their option, creature and condition links.
const ReferenceLinks = createContext<ReferenceTokenRenderer | undefined>(undefined);
// How spell mentions and spell lists render. Without a renderer they are plain text, as the
// Compendium's edit mode needs, where a click on the text means edit.
export const SpellLinks = createContext<SpellTokenRenderer | undefined>(renderSpellLink);

type EntitySectionProps = {
  entity: DnD5eEntityDetails;
};

export const EntityHeader = ({ entity }: { entity: DnD5eEntityDetails | DnD5eEntity }) => (
  <div className={styles.header}>
    <div className={styles.headerText}>
      <h3>{entity.name}</h3>
      <div className={styles.typeLine}>{formatCreatureSummary(entity)}</div>
    </div>
    <CreatureMark iconKey={entity.iconKey} affiliation={"identity" in entity && entity.identity ? undefined : entity.role} />
    {entity.imageUrl && (
      <img
        className={styles.tokenImage}
        src={entity.imageUrl}
        alt={`${entity.name} token`}
        loading="lazy"
      />
    )}
  </div>
);

/** A PC's speed is calculated on its sheet, which this block does not have; the stored one leaves out features and gear. */
export const StatSummary: React.FC<{ entity: DnD5eEntityDetails | DnD5eEntity }> = ({ entity }) => {
  return (
    <div className={styles.statline}>
      <div className={styles.statlineRow}>
        <StatItem label="AC" value={"armorCard" in entity && entity.armorCard ? <ArmorValue ac={entity.ac} card={entity.armorCard} /> : formatAc(entity)} />
        <StatItem label="HP" value={formatHp(entity)} />
      </div>
      <div className={styles.statlineRow}>
        {"liveSpeeds" in entity && entity.liveSpeeds
          ? <StatItem label="Speed" value={<SpeedValue speeds={entity.liveSpeeds} card={entity.speedCard} printed={entity.role !== "pc" ? formatSpeedLine(entity) : undefined} />} />
          : entity.role !== "pc" && <StatItem label="Speed" value={formatSpeedLine(entity)} />}
        <StatItem label="Initiative" value={formatInitiative(entity)} />
      </div>
      <div className={styles.statlineRow}>
        <StatItem label="CR" value={formatCr(entity)} />
        <StatItem label="Role" value={titleCase(entity.role)} />
      </div>
    </div>
  );
};

/** What a player reads of a disguised combatant whose HP the table shows exactly. */
export const PublicVitals: React.FC<{ entity: DnD5eEntity }> = ({ entity: { ac, currentHp, tempHp, ...member } }) => (
  <div className={styles.statline}>
    <div className={styles.statlineRow}>
      <StatItem label="AC" value={String(ac)} />
      <StatItem label="HP" value={`${currentHp} / ${fullHpOf(member)}${tempHp > 0 ? ` (+${tempHp} temp)` : ""}`} />
    </div>
  </div>
);

export const AbilityGrid: React.FC<EntitySectionProps> = ({ entity }) => entity.printedDetails?.abilities ? (
  <div className={styles.infoBlock}><InfoLine label="Abilities" items={[entity.printedDetails.abilities]} /></div>
) : (
  <div className={styles.abilityGrid}>
    <div className={`${styles.gridHead} ${styles.empty}`} />
    <div className={styles.gridHead}>MOD</div>
    <div className={styles.gridHead}>SAVE</div>
    <div className={`${styles.gridHead} ${styles.empty}`} />
    <div className={styles.gridHead}>MOD</div>
    <div className={styles.gridHead}>SAVE</div>
    <div className={`${styles.gridHead} ${styles.empty}`} />
    <div className={styles.gridHead}>MOD</div>
    <div className={styles.gridHead}>SAVE</div>

    {ABILITY_KEYS.map((ability) => (
      <AbilityScore key={ability} ability={ability} entity={entity} />
    ))}
  </div>
);

export const EntityInfoBlock: React.FC<EntitySectionProps> = ({ entity }) => (
  <div className={styles.infoBlock}>
    {buildEntityInfoLines(entity).map(line => (
      <InfoLine key={line.label} label={line.label} items={line.items} />
    ))}
  </div>
);

type EntityEntrySectionsProps = EntitySectionProps & {
  /** Show only entries of these kinds, e.g. ["spellcasting"]; sections left empty are dropped. */
  kinds?: readonly EntityCardEntry["kind"][];
};

export const EntityEntrySections: React.FC<EntityEntrySectionsProps> = ({ entity, kinds }) => {
  const sections = useMemo(() => {
    const all = buildEntitySections(entity);
    if (!kinds) return all;
    return all
      .map(section => ({ ...section, entries: section.entries.filter(entry => kinds.includes(entry.kind)) }))
      .filter(section => section.entries.length > 0);
  }, [entity, kinds]);
  return <EntrySections entity={entity} sections={sections} />;
};

type TextDecorator = (text: string) => React.ReactNode;
const DecorateText = createContext<TextDecorator | undefined>(undefined);
/**
 * Rewrites one trait or action before its text is split, with the decorator that reads the rewriting back.
 * Null leaves it to the sections' own decorator.
 */
export type EntryAnnotator = (entry: { name: string; description: string; source: EntryOrigin }) => { text: string; decorate?: TextDecorator; control?: React.ReactNode } | null;
/** Stands beside the name of a spellcasting block. */
type SpellcastingControl = (spellcasting: EntitySpellcasting) => React.ReactNode;
const ControlSpellcasting = createContext<SpellcastingControl | undefined>(undefined);
const AnnotateEntry = createContext<EntryAnnotator | undefined>(undefined);

export function EntrySections({ entity, sections, decorate, annotate, spellcastingControl }: EntitySectionProps & {
  sections: EntityCardSection[];
  decorate?: TextDecorator;
  annotate?: EntryAnnotator;
  spellcastingControl?: SpellcastingControl;
}) {
  const texts = sectionTexts(entity, sections);
  const renderItem = useItemLinks(texts);
  const renderReference = useReferenceLinks(texts);

  return (
    <ItemLinks.Provider value={renderItem}>
      <ReferenceLinks.Provider value={renderReference}>
        <DecorateText.Provider value={decorate}>
          <AnnotateEntry.Provider value={annotate}>
            <ControlSpellcasting.Provider value={spellcastingControl}>
              {sections.map((section) => (
                <EntrySection key={section.key} section={section} entity={entity} />
              ))}
            </ControlSpellcasting.Provider>
          </AnnotateEntry.Provider>
        </DecorateText.Provider>
      </ReferenceLinks.Provider>
    </ItemLinks.Provider>
  );
}

// Every text the sections render through MonsterText.
const sectionTexts = (entity: DnD5eEntityDetails, sections: EntityCardSection[]): string[] => [
  ...(sections.some(section => section.key === "legendary") ? entity.legendaryHeader ?? [] : []),
  ...sections.flatMap(section => section.entries.flatMap(entry =>
    entry.kind === "spellcasting" ? entry.spellcasting.descriptions ?? [] : [entry.description])),
];

type StatItemProps = {
  label: string;
  value: React.ReactNode;
};

const StatItem: React.FC<StatItemProps> = ({ label, value }) => (
  <span>
    <strong>{label}</strong> {value}
  </span>
);

type AbilityScoreProps = {
  ability: AbilityKey;
  entity: DnD5eEntityDetails;
};

const AbilityScore: React.FC<AbilityScoreProps> = ({ ability, entity }) => {
  const score = entity.abilityScores[ability];
  const modifier = scoreModifier(score);
  const save = entity.saves?.[ability] ?? modifier;

  return (
    <>
      <div className={styles.ability}>
        <span className={styles.abbr}>{ABILITY_LABELS[ability]}</span>
        <span className={styles.score}>{score}</span>
      </div>
      <div className={styles.val}>{formatSignedNumber(modifier)}</div>
      <div className={styles.val}>{formatSignedValue(save)}</div>
    </>
  );
};

type InfoLineProps = {
  label: string;
  items: string[];
};

const InfoLine: React.FC<InfoLineProps> = ({ label, items }) => {
  if (items.length === 0) return null;

  return (
    <div className={styles.kv}>
      <span className={styles.k}>{label}: </span>
      <span className={styles.v}>{items.join(", ")}</span>
    </div>
  );
};

type EntrySectionProps = {
  entity: DnD5eEntityDetails;
  section: EntityCardSection;
};

const EntrySection: React.FC<EntrySectionProps> = ({ entity, section }) => (
  <section className={styles.entrySection} data-entry={section.key}>
    <h4 className={styles.sectionTitle}>{section.title}</h4>
    <div className={styles.section}>
      {section.key === "legendary" && <LegendaryIntro entity={entity} />}
      {section.entries.map((entry) => (
        <EntryRenderer key={entry.key} entry={entry} />
      ))}
    </div>
  </section>
);

const LegendaryIntro: React.FC<EntitySectionProps> = ({ entity }) => {
  if (entity.legendaryHeader && entity.legendaryHeader.length > 0) {
    return (
      <>
        {entity.legendaryHeader.map((description, index) => (
          <p key={`${index}-${description}`} className={styles.sectionIntro}>
            <MonsterText text={description} />
          </p>
        ))}
      </>
    );
  }

  if (!entity.legendaryActionCount) return null;

  return (
    <p className={styles.sectionIntro}>
      <strong>Legendary Action Uses:</strong> {entity.legendaryActionCount}
    </p>
  );
};

type EntryRendererProps = {
  entry: EntityCardEntry;
};

const EntryRenderer: React.FC<EntryRendererProps> = ({ entry }) => {
  if (entry.kind === "spellcasting") {
    return <SpellcastingEntry spellcasting={entry.spellcasting} />;
  }

  return <AnnotatedEntry entry={entry} />;
};

const AnnotatedEntry = ({ entry }: { entry: Exclude<EntityCardEntry, { kind: "spellcasting" }> }) => {
  const { name, description } = entry;
  const annotate = useContext(AnnotateEntry);
  const decorate = useContext(DecorateText);
  if (!annotate) return <TextEntry name={name} description={description} />;
  const annotated = annotate(entry);
  return <DecorateText.Provider value={annotated?.decorate ?? decorate}>
    <TextEntry name={name} description={annotated?.text ?? description} control={annotated?.control} />
  </DecorateText.Provider>;
};

/** Renders an entry's formatted name, e.g. as the button that opens its editor. */
type EntryNameRenderer = (formattedName: string) => React.ReactNode;

type TextEntryProps = {
  name: string;
  description: string;
  renderName?: EntryNameRenderer;
  /** Stands beside the name. */
  control?: React.ReactNode;
};

const TextEntry: React.FC<TextEntryProps> = ({ name, description, renderName, control }) => {
  const parts = entryParts(description);
  // The first paragraph runs on from the name, as in print; lists and tables stand under it.
  const [lead, rest] = parts[0]?.type === "text" ? [parts[0].text, parts.slice(1)] : ["", parts];
  const opening = (
    <p className={styles.entry}>
      <strong className={styles.entryName}>{renderName ? renderName(formatEntryName(name)) : formatEntryName(name)}</strong>{" "}
      {control}{control ? " " : null}
      <MonsterText text={lead} className={styles.entryText} />
    </p>
  );
  if (rest.length === 0) return opening;
  return (
    <div className={styles.entryBlock}>
      {opening}
      {rest.map((part, index) => part.type === "text"
        ? <p key={index} className={styles.entry}><MonsterText text={part.text} className={styles.entryText} /></p>
        : <MonsterText key={index} text={part.text} block className={styles.entry} />)}
    </div>
  );
};

type SpellcastingEntryProps = {
  spellcasting: EntitySpellcasting;
  renderName?: EntryNameRenderer;
};

const SpellcastingEntry: React.FC<SpellcastingEntryProps> = ({ spellcasting, renderName }) => {
  const decorate = useContext(DecorateText);
  const control = useContext(ControlSpellcasting)?.(spellcasting);
  const meta = formatSpellcastingMeta(spellcasting);
  const descriptions = spellcasting.descriptions ?? [];
  // A hidden list is already named in the descriptions ("The mage casts Misty Step...").
  const levels = spellcasting.hideSpellList
    ? []
    : [...(spellcasting.levels ?? [])].sort((left, right) => left.level - right.level);
  const frequencyGroups = spellcasting.hideSpellList ? [] : spellcasting.frequencyGroups ?? [];

  return (
    <div className={styles.entryBlock}>
      <p className={styles.entry}>
        <strong className={styles.entryName}>
          {renderName ? renderName(formatEntryName(spellcasting.name)) : formatEntryName(spellcasting.name)}
        </strong>
        {control && <> {control}</>}
        {descriptions.length > 0 && (
          <>
            {" "}
            <MonsterText text={descriptions[0]} className={styles.entryText} />
          </>
        )}
      </p>
      {descriptions.slice(1).map((description, index) => (
        <p key={`${index}-${description}`} className={styles.entryText}>
          <MonsterText text={description} />
        </p>
      ))}
      {meta && <p className={styles.spellcastingMeta}>{decorate ? decorate(meta) : meta}</p>}
      {(levels.length > 0 || frequencyGroups.length > 0) && (
        <div className={styles.spellList}>
          {levels.map((level) => (
            <SpellListLine
              key={level.level}
              label={formatSpellLevelLabel(level)}
              spells={level.spells}
            />
          ))}
          {frequencyGroups.map((group, index) => (
            <SpellListLine
              key={`${index}-${group.frequency}-${group.count ?? ""}`}
              label={formatSpellFrequencyGroup(group)}
              spells={group.spells}
            />
          ))}
        </div>
      )}
    </div>
  );
};

type SpellListLineProps = {
  label: string;
  spells: SpellEntry[];
};

const SpellListLine: React.FC<SpellListLineProps> = ({ label, spells }) => {
  const linked = useContext(SpellLinks) !== undefined;
  if (spells.length === 0) return null;

  return (
    <div className={styles.spellListLine}>
      <span className={styles.spellListLabel}>{label}:</span>{" "}
      {spells.map((spell, index) => (
        <React.Fragment key={`${index}-${spell.name}`}>
          {index > 0 && ", "}
          <span className={styles.spellListSpells}>
            {linked ? <SpellLink name={spell.name} source={spell.source} spellId={spell.spellId} note={spell.note}>{capitalize(spell.name)}</SpellLink> : capitalize(spell.name)}
          </span>
          {spell.note && <span className={styles.spellNote}> ({spell.note})</span>}
        </React.Fragment>
      ))}
    </div>
  );
};

/** `block` is the source of a list or a table; everything else is running text. */
const MonsterText: React.FC<{ text: string; block?: boolean; className?: string }> = ({ text, block = false, className }) => {
  const renderItem = useContext(ItemLinks);
  const renderReference = useContext(ReferenceLinks);
  const renderSpell = useContext(SpellLinks);
  const decorate = useContext(DecorateText);
  if (block) return <RichText text={text} renderText={decorate} renderSpell={renderSpell} renderItem={renderItem} renderReference={renderReference} className={className} />;
  // Leave tagged references whole for RichText, including numbers in names or display text.
  if (decorate) return (
    <span className={className}>
      {text.split(/(\{@[^{}]*\})/g).map((part, index) => index % 2
        ? <RichText key={index} inline text={part} renderSpell={renderSpell} renderItem={renderItem} renderReference={renderReference} />
        : <React.Fragment key={index}>{decorate(part)}</React.Fragment>)}
    </span>
  );
  return <RichText inline text={text} renderSpell={renderSpell} renderItem={renderItem} renderReference={renderReference} className={className} />;
};

const formatEntryName = (name: string): string =>
  /[.!?]$/.test(name.trim()) ? name.trim() : `${name.trim()}.`;

const formatSpellcastingMeta = (spellcasting: EntitySpellcasting): string => {
  const meta = [
    spellcasting.ability
      ? `Spellcasting Ability ${ABILITY_FULL_NAMES[spellcasting.ability as AbilityKey] ?? titleCase(spellcasting.ability)}`
      : undefined,
    spellcasting.saveDc != undefined ? `Save DC ${spellcasting.saveDc}` : undefined,
    spellcasting.spellAttackBonus != undefined
      ? `Spell Attack ${formatSignedNumber(spellcasting.spellAttackBonus)}`
      : undefined,
  ].filter(Boolean);

  return meta.join("; ");
};
