import { RelatedEffects } from "../effects/RelatedEffects.js";
import React from "react";
import {
  formatSpellComponents,
  formatSpellLevelSchool,
  HOMEBREW_SPELL_SOURCE,
  type Spell,
  type SpellSummary,
} from "shared/domain/dnd5e/spell.js";
import { addedSpellTags } from "shared/domain/dnd5e/spellTags.js";
import { useCampaignList } from "src/app/contexts/CampaignSelectionContext.js";
import { RichText, type SpellTokenRenderer } from "../RichText/RichText.js";
import { useReferenceLinks } from "../RichText/ReferenceLinks.js";
import { useItemLinks } from "../items/ItemLink.js";
import { itemScopeLine } from "../items/itemFormat.js";
import { capitalize } from "src/utils/text.js";
import { useSpellEdit } from "./editor/SpellEditContext.js";
import {
  SpellCastingTimeField,
  SpellComponentsField,
  SpellDescriptionField,
  SpellDurationField,
  SpellHeaderField,
  SpellHigherLevelsField,
  SpellNameField,
  SpellRangeField,
  SpellSourceField,
  SpellTagRows,
} from "./editor/SpellSheetFields.js";
import { SpellCastFields } from "./editor/SpellCastFields.js";
import { UseRulesLines } from "../useRules/UseRulesLines.js";
import styles from "./SpellCard.module.css";

type SpellCardProps = {
  /** Always available from the index, so the header renders at once. */
  summary: SpellSummary;
  /** Full text; a skeleton shows until it arrives. */
  spell?: Spell;
  error?: string;
  variant?: "full" | "compact";
  renderSpell?: SpellTokenRenderer;
  /** The record's origin sentence, read after the printed entry. */
  provenance?: React.ReactNode;
  /** Extra content below the card, such as the GM's "Cast by" list. */
  footer?: React.ReactNode;
  /** Small control in the header's corner, e.g. the GM's options menu. */
  headerAction?: React.ReactNode;
  headingId?: string;
  /** Shown under the header, e.g. the rename warning while editing. */
  notice?: React.ReactNode;
  /** Edit mode: puts the title in the editor's toolbar row. */
  renderEditHeading?: (title: React.ReactNode) => React.ReactNode;
};

export const SpellCard: React.FC<SpellCardProps> = ({
  summary,
  spell,
  error,
  variant = "full",
  renderSpell,
  provenance,
  footer,
  headerAction,
  headingId,
  notice,
  renderEditHeading,
}) => {
  const compact = variant === "compact";
  // A compact card is a preview, which never edits.
  const editing = useSpellEdit() !== null && !compact && spell !== undefined;
  const HeadingTag = compact ? "h3" : "h2";
  const SubheadingTag = compact ? "h4" : "h3";
  // A compact card is a preview: its other mentions stay plain text, so previews never nest.
  const texts = [spell?.description, spell?.higherLevels];
  const renderItem = useItemLinks(texts, { enabled: !compact && !editing });
  const renderReference = useReferenceLinks(texts, { enabled: !compact && !editing });
  const levelSchool = `${formatSpellLevelSchool(summary.level, summary.school)}${summary.ritual ? " (ritual)" : ""}`;
  const source = `${summary.source}${spell?.page !== undefined ? `, page ${spell.page}` : ""}`;
  const higherLevelsHeading = summary.level === 0 ? "Cantrip Upgrade" : "Using a Higher-Level Spell Slot";
  const title = <HeadingTag id={headingId} className={styles.name}>{editing ? <SpellNameField name={summary.name} /> : summary.name}</HeadingTag>;
  // What the lines about the cast leave unsaid.
  const added = spell && addedSpellTags(spell);
  const tags = added ? [
    ...added.damageTypes.map(type => `${capitalize(type)} damage`),
    ...added.saves.map(save => `${capitalize(save)} save`),
    ...added.conditions.map(capitalize),
  ] : [];
  // Blocks while editing: a narrow editor expands inside the line, which a paragraph cannot hold.
  const Line = editing ? "div" : "p";
  // The GM's campaigns and visibility line, worded as for items.
  const campaigns = useCampaignList();
  const campaignName = (id: number) => campaigns.find(campaign => campaign.id === id)?.name ?? `campaign ${id}`;
  const gm = spell?.gm ?? summary.gm;
  const scopeLine = gm ? itemScopeLine({ ...gm, hiddenByFamily: false }, campaignName) : null;

  return (
    <article className={`${styles.spellCard} ${compact ? styles.compact : ""}`} aria-labelledby={headingId}>
      {editing && renderEditHeading?.(title)}
      <header className={styles.header}>
        {headerAction && <div className={styles.headerAction}>{headerAction}</div>}
        {!(editing && renderEditHeading) && title}
        <Line className={styles.subtitle}>{editing ? <SpellHeaderField text={levelSchool} /> : levelSchool}</Line>
        {!compact && (
          <Line className={styles.source}>
            {editing ? <SpellSourceField text={source} /> : source}
            {/* Spells made in the app are always "edited"; flag only imported spells that were changed. */}
            {spell?.locallyEdited && summary.source !== HOMEBREW_SPELL_SOURCE && " · edited"}
          </Line>
        )}
        {scopeLine && <p className={styles.visibility} role="status">{scopeLine}</p>}
      </header>
      {notice}

      {error ? (
        <p className={styles.error} role="alert">{error}</p>
      ) : !spell ? (
        <div className={styles.skeleton} aria-busy="true" aria-label="Loading spell">
          <span /><span /><span />
        </div>
      ) : editing ? (
        <>
          <dl className={styles.stats}>
            <div>
              <dt>Casting Time</dt>
              <dd>
                <SpellCastingTimeField
                  label={[spell.castingTime, spell.castingTrigger].filter(Boolean).join(", ")}
                  text={<>{spell.castingTime}{spell.castingTrigger && <span className={styles.muted}>, {spell.castingTrigger}</span>}</>}
                />
              </dd>
            </div>
            <div>
              <dt>Range</dt>
              <dd><SpellRangeField text={spell.range} /></dd>
            </div>
            <div>
              <dt>Components</dt>
              <dd><SpellComponentsField text={formatSpellComponents(spell.components, spell.material)} /></dd>
            </div>
            <div>
              <dt>Duration</dt>
              <dd><SpellDurationField text={spell.duration} /></dd>
            </div>
          </dl>
          <SpellCastFields />
          <SpellDescriptionField />
          <SpellHigherLevelsField heading={higherLevelsHeading} />
          <SpellTagRows />
        </>
      ) : (
        <>
          <dl className={styles.stats}>
            <div>
              <dt>Casting Time</dt>
              <dd>
                {spell.castingTime}
                {spell.castingTrigger && <span className={styles.muted}>, {spell.castingTrigger}</span>}
              </dd>
            </div>
            <div>
              <dt>Range</dt>
              <dd>{spell.range}</dd>
            </div>
            <div>
              <dt>Components</dt>
              <dd>{formatSpellComponents(spell.components, spell.material)}</dd>
            </div>
            <div>
              <dt>Duration</dt>
              <dd>{spell.duration}</dd>
            </div>
          </dl>
          <UseRulesLines rules={spell.cast} level={spell.level} owner="spell" />

          <RichText text={spell.description} renderSpell={renderSpell} renderItem={renderItem} renderReference={renderReference} className={styles.description} />

          {spell.higherLevels && (
            <section className={styles.higherLevels}>
              <SubheadingTag>{higherLevelsHeading}</SubheadingTag>
              <RichText text={spell.higherLevels} renderSpell={renderSpell} renderItem={renderItem} renderReference={renderReference} />
            </section>
          )}

          {!compact && summary.classes.length > 0 && <p className={styles.spellLists}>Spell lists · {summary.classes.join(", ")}</p>}

          {!compact && tags.length > 0 && <p className={styles.tags}>{tags.join(" · ")}</p>}
        </>
      )}

      {provenance}
      {!editing && !compact && spell && <RelatedEffects kind="spell" id={spell.id} name={spell.name} concentration={spell.concentration} />}
      {footer}
    </article>
  );
};
