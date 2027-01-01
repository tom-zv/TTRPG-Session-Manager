import { RelatedEffects } from "../effects/RelatedEffects.js";
import React from "react";
import type { Item, ItemLink, ItemMember, ItemMemberRelation } from "shared/domain/dnd5e/item.js";
import { joinHitTexts } from "shared/domain/dnd5e/statChange.js";
import { fitsReferenceTag, formatReferenceTag } from "shared/domain/dnd5e/richText.js";
import { useItemMembers } from "../../api/query/useItemQueries.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { useVocabulary } from "../../api/query/useLibrary.js";
import { RichText } from "../RichText/RichText.js";
import { SpellLink, renderSpellLink } from "../spells/SpellLink.js";
import { useReferenceLinks } from "../RichText/ReferenceLinks.js";
import { useItemLinks } from "./ItemLink.js";
import { CompendiumLink } from "../RichText/CompendiumLink.js";
import { capitalize } from "src/utils/text.js";
import {
  describeEffect,
  EFFECT_REQUIREMENT_TEXT,
  effectRequirement,
  formatAttunement,
  formatItemLink,
  formatItemType,
  formatItemValue,
  formatItemWeight,
  formatRecharge,
  itemScopeLine,
} from "./itemFormat.js";
import { useCampaignList } from "src/app/contexts/CampaignSelectionContext.js";
import { useItemEdit } from "./editor/ItemEditContext.js";
import {
  ItemAliasesField,
  ItemBaseRow,
  ItemDescriptionField,
  ItemNameField,
  ItemSourceField,
  ItemSpellsField,
  ItemStatsField,
  ItemSubtitleField,
} from "./editor/ItemSheetFields.js";
import { ItemEffectsField } from "./editor/EffectsEditor.js";
import { ItemUsesField } from "./editor/UsesField.js";
import { UseRulesLines } from "../useRules/UseRulesLines.js";
import { termsOfItemUse } from "shared/domain/dnd5e/itemUse.js";
import effectStyles from "./editor/Effects.module.css";
import browserStyles from "../browser/Browser.module.css";
import styles from "./Items.module.css";

type ItemCardProps = {
  item: Item;
  viewer: ItemViewer;
  /** Follow a family, base or member link to that item's page. */
  onSelect: (id: number) => void;
  /** Small control in the header's corner, e.g. the GM's actions menu. */
  headerAction?: React.ReactNode;
  /** Shown under the header, e.g. a failed visibility change. */
  notice?: React.ReactNode;
  /** Edit mode: puts the title in the editor's toolbar row. */
  renderEditHeading?: (title: React.ReactNode) => React.ReactNode;
  /** The record's origin sentence, read after the printed entry. */
  provenance?: React.ReactNode;
  /** Extra content below the card, such as the GM's "Used by" panel. */
  footer?: React.ReactNode;
};

const RELATION_TITLES: Record<ItemMemberRelation, string> = {
  specific: "Specific items",
  group_member: "Items in this group",
  pack_content: "Contents",
};

type StatLine = {
  key: string;
  label: string;
  text: string;
  /** `text` with each name mentioning its rule; the page reads this, the editor reads `text`. */
  mentions?: string;
};

/** Property and mastery names as mentions of their rules. A name a tag cannot hold stays words. */
const ruleMentions = (kind: "itemProperty" | "itemMastery", names: readonly string[]) => names.map(name => {
  // "Two-Handed (unless mounted)" opens the rule of "Two-Handed".
  const rule = name.replace(/\s*\(.*\)$/, "");
  return fitsReferenceTag(name) ? formatReferenceTag({ type: "rule", kind, name: rule, display: name }) : name;
}).join(", ");

/** The stats that apply, as the sheet reads them. Keys are the editor's stat keys (`model/fields.ts`). */
const statLines = (item: Item): StatLine[] => {
  const { details } = item;
  const lines: StatLine[] = [];
  const add = (key: string, label: string, text: string, mentions?: string) => lines.push({ key, label, text, mentions });
  if (item.valueCp !== undefined) add("valueCp", "Value", formatItemValue(item.valueCp));
  if (item.weightLb !== undefined) add("weightLb", "Weight", formatItemWeight(item.weightLb));
  if (details.damage) {
    add("damage", "Damage", [
      details.damage.dice,
      details.damage.type,
      details.damage.versatileDice && `(versatile ${details.damage.versatileDice})`,
    ].filter(Boolean).join(" "));
  }
  if (details.weaponCategory) add("weaponCategory", "Weapon", `${capitalize(details.weaponCategory)} weapon`);
  if (details.range) add("range", "Range", `${details.range} ft.`);
  if (details.armorClass !== undefined) add("armorClass", "Armor Class", String(details.armorClass));
  if (details.strength !== undefined) add("strength", "Strength", `Str ${details.strength}`);
  if (details.stealthDisadvantage) add("stealth", "Stealth", "Disadvantage");
  // A character sheet counts an item's effects, not these two stats; with effects, say so beside them.
  const counted = details.effects?.length ? " (sheets count the effects)" : "";
  if (details.bonusWeapon) add("bonusWeapon", "Attack and damage", `${details.bonusWeapon}${counted}`);
  if (details.bonusAc) add("bonusAc", "AC bonus", `${details.bonusAc}${counted}`);
  if (details.charges !== undefined) add("charges", "Charges", String(details.charges));
  const recharge = formatRecharge(details);
  if (recharge) add("recharge", "Recharge", recharge);
  if (details.properties?.length) add("properties", "Properties", details.properties.join(", "), ruleMentions("itemProperty", details.properties));
  if (details.mastery?.length) add("mastery", "Mastery", details.mastery.join(", "), ruleMentions("itemMastery", details.mastery));
  return lines;
};

/**
 * An item's page: identity and source first, then the rules data that applies, then related items.
 *
 * Inside an `ItemEditor` the same page is the edit surface, rendered from the draft: in the `live`
 * presentation its values are inputs, in `targets` each opens its editor (`editor/ItemSheetFields`).
 */
export const ItemCard: React.FC<ItemCardProps> = ({ item, viewer, onSelect, headerAction, notice, renderEditHeading, provenance, footer }) => {
  const { details } = item;
  const edit = useItemEdit();
  const editing = edit !== null;
  const headingId = `item-heading-${item.id}`;
  const attunement = formatAttunement(item);
  const renderItem = useItemLinks([details.description]);
  const stats = statLines(item);
  // While editing the names are fields, so only the page looks their rules up.
  const renderReference = useReferenceLinks([details.description, ...(editing ? [] : stats.map(line => line.mentions))]);
  const itemLink = (link: ItemLink) => (
    <CompendiumLink section="items" id={link.id} className={styles.itemLink}>{formatItemLink(link)}</CompendiumLink>
  );

  // Registered categories and rarities read as their labels once the terms load.
  useVocabulary();
  const subtitle = [
    formatItemType(item),
    details.wondrous && item.category !== "wondrous item" ? ", wondrous" : "",
    attunement ? ` (${attunement.charAt(0).toLowerCase()}${attunement.slice(1)})` : "",
  ].join("");
  const source = `${item.source}${item.page !== undefined ? `, page ${item.page}` : ""}`;
  // A block while editing: a narrow editor expands inside the line, which a paragraph cannot hold.
  const SourceLine = editing ? "div" : "p";
  const title = (
    <h2 id={headingId} className={styles.name}>{editing ? <ItemNameField name={item.name} /> : item.name}</h2>
  );

  const campaigns = useCampaignList();
  const campaignName = (id: number) => campaigns.find(campaign => campaign.id === id)?.name ?? `campaign ${id}`;
  const scopeLine = item.gm ? itemScopeLine(item.gm, campaignName) : null;

  return (
    <article className={styles.itemCard} aria-labelledby={headingId}>
      {renderEditHeading?.(title)}
      <header className={styles.header}>
        {headerAction && <div className={styles.headerAction}>{headerAction}</div>}
        {!renderEditHeading && title}
        {editing ? <div className={styles.subtitle}><ItemSubtitleField text={subtitle} /></div> : <p className={styles.subtitle}>{subtitle}</p>}
        <SourceLine className={styles.source}>
          {editing ? <ItemSourceField text={source} /> : source}
          {item.origin === "homebrew" && item.source.toLowerCase() !== "homebrew" && " · homebrew"}
          {item.gm?.locallyEdited && item.origin === "imported" && " · edited"}
        </SourceLine>
        {scopeLine && <p className={styles.visibility} role="status">{scopeLine}</p>}
        {editing ? <ItemAliasesField /> : item.aliases.length > 0 && <p className={styles.aliases}>Also called {item.aliases.join(", ")}</p>}
      </header>
      {notice}
      {/* Settled for this editor: a family's page is its own; its specifics keep their own text. */}
      {editing && item.kind === "family" && (
        <p className={styles.notice} role="note">
          Editing a magic variant changes its own page only. Specific items made from it keep their current text.
        </p>
      )}

      {editing ? <ItemDescriptionField /> : details.description && (
        <RichText text={details.description} renderSpell={renderSpellLink} renderItem={renderItem} renderReference={renderReference} className={styles.description} />
      )}

      {editing ? (
        (item.family || item.kind === "concrete" || item.base) && (
          <dl className={styles.relations}>
            {item.family && (
              <div>
                <dt>Variant of</dt>
                <dd>{formatItemLink(item.family)}</dd>
              </div>
            )}
            <ItemBaseRow />
          </dl>
        )
      ) : (item.family || item.base) && (
        <dl className={styles.relations}>
          {item.family && (
            <div>
              <dt>Variant of</dt>
              <dd>{itemLink(item.family)}</dd>
            </div>
          )}
          {item.base && (
            <div>
              <dt>Base item</dt>
              <dd>{itemLink(item.base)}</dd>
            </div>
          )}
        </dl>
      )}

      {editing ? <ItemStatsField lines={stats} /> : stats.length > 0 && (
        <dl className={styles.stats}>
          {stats.map(({ key, label, text, mentions }) => (
            <div key={key}>
              <dt>{label}</dt>
              <dd>{mentions ? <RichText text={mentions} inline renderReference={renderReference} /> : text}</dd>
            </div>
          ))}
        </dl>
      )}

      {editing ? <ItemSpellsField /> : details.spells && details.spells.length > 0 && (
        <section className={styles.section} aria-label="Spells">
          <h3>Spells</h3>
          <p>
            {details.spells.map((spell, index) => (
              <React.Fragment key={`${spell.name}|${spell.source ?? ""}`}>
                {index > 0 && ", "}
                <SpellLink name={spell.name} source={spell.source}>
                  {spell.source ? `${spell.name} (${spell.source})` : spell.name}
                </SpellLink>
              </React.Fragment>
            ))}
          </p>
        </section>
      )}

      {editing ? <ItemEffectsField /> : details.effects && details.effects.length > 0 && (
        <section className={styles.section} aria-label="Effects">
          <h3>Effects</h3>
          <ul className={effectStyles.list}>
            {joinHitTexts(details.effects.map(effect => ({ text: describeEffect(effect), when: EFFECT_REQUIREMENT_TEXT[effectRequirement(effect, item.requiresAttunement)] }))).map(({ text, when }, index) => (
              <li key={index}>
                {text}{" "}
                <span className={effectStyles.when}>{when}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {editing ? <ItemUsesField /> : details.uses && details.uses.length > 0 && (
        <section className={styles.section} aria-label="Uses in a fight">
          <h3>Uses in a fight</h3>
          {details.uses.map(use => (
            <div key={use.key}>
              <p><strong>{use.name}</strong> <span className={effectStyles.when}>{[use.timing, ...termsOfItemUse(use)].filter(Boolean).join(" · ")}</span></p>
              <UseRulesLines rules={use} owner="item" />
            </div>
          ))}
        </section>
      )}

      {/* A new item has no members yet. */}
      {item.id > 0 && <ItemMembers item={item} viewer={viewer} onSelect={editing ? onSelect : undefined} />}
      {provenance}
      {!editing && <RelatedEffects kind="item" id={item.id} name={item.name} />}
      {footer}
    </article>
  );
};

const memberName = ({ item, quantity }: ItemMember) => `${quantity !== undefined && quantity !== 1 ? `${quantity} × ` : ""}${item.name}`;

/** The related items as links; `onSelect` (in the editor) selects in place instead. */
const ItemMembers: React.FC<{ item: Item; viewer: ItemViewer; onSelect?: (id: number) => void }> = ({ item, viewer, onSelect }) => {
  const { data, error, isLoading, hasNextPage, fetchNextPage, isFetchingNextPage } = useItemMembers(viewer, item.id);
  const first = data?.pages[0];

  if (isLoading) {
    return item.kind === "concrete" ? null : <p className={browserStyles.hint}>Loading related items…</p>;
  }
  if (error) return <p className={browserStyles.statusError} role="alert">{error.message}</p>;
  if (!first?.relation) return null;
  const title = RELATION_TITLES[first.relation];
  const members = (data?.pages ?? []).flatMap(page => page?.members ?? []);

  return (
    <section className={styles.section} aria-label={title}>
      <h3>{title} <span className={styles.count}>({first.total})</span></h3>
      {members.length === 0 ? (
        <p className={browserStyles.hint}>None visible.</p>
      ) : (
        <ul className={styles.members}>
          {members.map(member => (
            <li key={member.item.id}>
              {onSelect ? (
                <button type="button" className={styles.itemLink} onClick={() => onSelect(member.item.id)}>{memberName(member)}</button>
              ) : (
                <CompendiumLink section="items" id={member.item.id} className={styles.itemLink}>{memberName(member)}</CompendiumLink>
              )}
              <span className={styles.memberMeta}>
                {member.item.base && first.relation === "specific" ? formatItemLink(member.item.base) : member.item.source}
              </span>
            </li>
          ))}
        </ul>
      )}
      {hasNextPage && (
        <button type="button" className={browserStyles.secondaryButton} disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
          {isFetchingNextPage ? "Loading…" : "Show more"}
        </button>
      )}
    </section>
  );
};
