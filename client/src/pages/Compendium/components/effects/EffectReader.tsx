import { useState } from "react";
import { Link } from "react-router-dom";
import type { EffectSourceKind, LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectRules } from "shared/DTO/effects/types.js";
import { useCampaignParty } from "src/api/query/useCampaignQueries.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useCampaignList, useSelectedCampaign } from "src/app/contexts/CampaignSelectionContext.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { statChangeTexts } from "shared/domain/dnd5e/statChange.js";
import { ABILITY_NAMES } from "shared/domain/dnd5e/effects/words.js";
import { ConditionIcon } from "src/components/CombatEffects/ConditionIcon.js";
import { CONDITION_REMINDERS } from "src/components/CombatEffects/conditionIcons.js";
import { capitalize } from "src/utils/text.js";
import { itemScopeLine } from "../items/itemFormat.js";
import { OriginBadge } from "../provenance/OriginBadge.js";
import { EffectEmblem } from "./EffectIcon.js";
import {
  dcText, describeSource, durationText, ENDINGS, originNote, REMINDER_TIMES, SAVE_FAILURE, SAVE_SUCCESS,
  splitEffectName, timingText,
} from "./effectText.js";
import browser from "../browser/Browser.module.css";
import styles from "./EffectReader.module.css";

type Props = {
  effect: LibraryEffect;
  /** Runs when a source link is followed, for a dialog to close. */
  onNavigate?: () => void;
  /** The rules alone, under a caller's own title. */
  compact?: boolean;
  /** The effect's actions, in the header's corner. */
  headerAction?: React.ReactNode;
  /** Shown under the header, e.g. a failed change. */
  notice?: React.ReactNode;
};

export function EffectReader({ effect, onNavigate, compact = false, headerAction, notice }: Props) {
  const { preset, sourceLinks } = effect;
  const [key, setKey] = useState("");
  const variant = preset.variants?.find(entry => entry.key === key);
  const rules: EffectRules = { ...preset, ...variant?.rules };
  const { conditions = [], saves = [], reminders = [], endsWhen = [] } = rules;
  const { length, clock } = durationText(rules.duration);
  const changed = (...fields: (keyof EffectRules)[]) =>
    (variant && fields.some(field => JSON.stringify(rules[field]) !== JSON.stringify(preset[field]))) || undefined;

  return (
    <article className={styles.reader}>
      {!compact && <Header effect={effect} action={headerAction} />}
      {notice}
      {!!preset.variants?.length && (
        <div className={styles.variants} role="group" aria-label="Variant">
          <span className={styles.variantsLabel} aria-hidden="true">Variant</span>
          {[{ key: "", name: "Base" }, ...preset.variants].map(entry => (
            <button key={entry.key} type="button" aria-pressed={entry.key === (variant?.key ?? "")}
              className={`${browser.chip} ${entry.key === (variant?.key ?? "") ? browser.chipActive : ""}`}
              onClick={() => setKey(entry.key)}>{entry.name}</button>
          ))}
        </div>
      )}

      <dl className={styles.facts}>
        <div data-changed={changed("duration")}>
          <dt>Duration</dt>
          <dd>{length}{clock && <span className={styles.clock}>{clock}</span>}</dd>
        </div>
        {rules.concentration && <div data-changed={changed("concentration")}><dt>Concentration</dt><dd>Required</dd></div>}
        {rules.changes?.length ? <div data-changed={changed("changes")}><dt>Defenses</dt><dd>{statChangeTexts(rules.changes).join(", ")}</dd></div> : null}
        {rules.extraAction && <div data-changed={changed("extraAction")}><dt>Gives</dt><dd>One more action a turn</dd></div>}
        {endsWhen.length > 0 && (
          <div data-changed={changed("endsWhen")}>
            <dt>Ends early</dt>
            <dd>If the source {endsWhen.map(ending => ENDINGS[ending]).join(" or ")}</dd>
          </div>
        )}
        {rules.reference && <div data-changed={changed("reference")}><dt>Reference</dt><dd>{rules.reference}</dd></div>}
      </dl>

      {(preset.description || reminders.length > 0) && (
        <section className={styles.section} data-changed={changed("reminders")}>
          <h3>Rules</h3>
          <ul className={styles.prose}>
            {preset.description && <li>{preset.description}</li>}
            {reminders.map(({ context, text }, index) => (
              <li key={index}>
                {context !== "active" && <Badge className={styles.when}>{REMINDER_TIMES[context]}</Badge>}
                {text}
              </li>
            ))}
          </ul>
        </section>
      )}

      {conditions.length > 0 && (
        <section className={styles.section} data-changed={changed("conditions")}>
          <h3>Conditions</h3>
          <ul className={styles.conditions}>
            {conditions.map(({ name, dependsOn }) => (
              <li key={name} className={styles.condition}>
                <ConditionIcon code={name} size={36} decorative />
                <div>
                  <strong>{capitalize(name)}</strong>
                  {dependsOn && <p className={styles.while}>Only while {dependsOn}.</p>}
                  <p>{CONDITION_REMINDERS[name]}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {saves.length > 0 && (
        <section className={styles.section} data-changed={changed("saves")}>
          <h3>Repeat saves</h3>
          {saves.map((save, index) => (
            <div key={index} className={styles.save}>
              <span className={styles.saveMark} aria-hidden="true">{save.ability.toUpperCase()}</span>
              <div>
                <strong>{ABILITY_NAMES[save.ability]} save, {dcText(save.dc)}</strong>
                <p>{capitalize(timingText(save))}. Success {SAVE_SUCCESS[save.onSuccess]}. Failure {SAVE_FAILURE[save.onFailure]}.</p>
              </div>
            </div>
          ))}
        </section>
      )}

      <Sources sources={preset.sources ?? []} links={sourceLinks} onNavigate={onNavigate} />
    </article>
  );
}

function Header({ effect, action }: { effect: LibraryEffect; action: React.ReactNode }) {
  const { preset, origin, gm, basedOn, sharing } = effect;
  const { owner, title } = splitEffectName(preset.name);
  const user = useAuth().currentUser;
  const party = useCampaignParty(useSelectedCampaign()?.id ?? null, { enabled: !!sharing?.characterIds.length }).data;
  const campaigns = useCampaignList();
  const scopeLine = gm && itemScopeLine({ ...gm, hiddenByFamily: false },
    id => campaigns.find(campaign => campaign.id === id)?.name ?? `campaign ${id}`);
  return (
    <header className={styles.header}>
      <EffectEmblem {...preset} condition={preset.conditions?.[0]?.name} large />
      <div className={styles.titles}>
        <h2 className={styles.name}>
          {owner && <span className={styles.owner}>{owner}<span className="visually-hidden"> — </span></span>}
          {title}
        </h2>
        {preset.category && <p className={styles.subtitle}>{preset.category} effect</p>}
        <p className={styles.origin}>
          <OriginBadge origin={origin} />
          {user && originNote(effect, user, id => party?.find(member => member.entityId === id)?.name ?? "a character")}
        </p>
        {basedOn && <p className={styles.origin}>Based on <Link to={`/compendium?effect=${basedOn.id}`}>{basedOn.name}</Link></p>}
        {scopeLine && <p className={styles.scope} role="status">{scopeLine}</p>}
      </div>
      {action && <div className={styles.headerAction}>{action}</div>}
    </header>
  );
}

const KIND_NAMES: Record<EffectSourceKind, string> = { spell: "spell", item: "item", option: "option", entity: "entity" };
/** A weapon mastery comes from every weapon that has it: a couple of hundred. */
const FIRST_SOURCES = 12;

function Sources({ sources, links, onNavigate }: {
  sources: NonNullable<LibraryEffect["preset"]["sources"]>; links: LibraryEffect["sourceLinks"]; onNavigate?: () => void;
}) {
  const [all, setAll] = useState(false);
  // An effect links the record and each part of it that matters, which all open the same page.
  const rows = new Map<string, { label: string; detail?: string; to?: string }>();
  sources.forEach((source, index) => {
    const link = links?.[index];
    const known = describeSource(source);
    const label = source.reference ?? known?.name ?? (link ? `Open ${KIND_NAMES[link.kind]} #${link.id}` : source.candidateId);
    const id = `${link ? `${link.kind}:${link.id}` : known ? `${known.name}|${known.detail}` : source.candidateId}|${source.reference ?? ""}`;
    if (rows.has(id)) return;
    rows.set(id, {
      label, detail: source.reference ? undefined : known?.detail,
      ...(link && { to: `/compendium?${link.kind}=${link.id}${link.kind === "entity" ? "&view=browse" : ""}` }),
    });
  });
  if (rows.size === 0) return null;
  const shown = [...rows].slice(0, all ? undefined : FIRST_SOURCES);
  return (
    <section className={styles.section}>
      <h3>{rows.size === 1 ? "Comes from" : `Comes from ${rows.size} records`}</h3>
      <ul className={styles.sources}>
        {shown.map(([id, { label, detail, to }]) => (
          <li key={id}>
            {to ? <Link to={to} onClick={onNavigate}>{label}</Link> : label}
            {detail && <span className={styles.sourceDetail}>{detail}</span>}
          </li>
        ))}
      </ul>
      {shown.length < rows.size && <div><Button size="sm" variant="ghost" onClick={() => setAll(true)}>Show all {rows.size}</Button></div>}
    </section>
  );
}
