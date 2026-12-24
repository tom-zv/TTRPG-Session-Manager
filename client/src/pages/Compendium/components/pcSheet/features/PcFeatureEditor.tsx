import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogSectionInput } from "shared/DTO/pcCatalog/types.js";
import type { PcFeature, PcManualPoolId, PcTiming } from "shared/DTO/pcSheets/types.js";
import { importedAsWords } from "shared/domain/dnd5e/richText.js";
import { pcIsAcquiredText, pcSectionText } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { sameJson } from "shared/domain/sameJson.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { usePcSheetAdapter } from "../adapter.js";
import { FEATURE_CATEGORY_LABELS, splitRunIn } from "../play/FeaturePreview.js";
import {
  configFromPool, isRedactedCatalogFeature, namesUnavailableLink, OPTIONAL_TIMING_OPTIONS, replaceFeature, useBuildSave,
  type BuildSave, type ResourceConfig,
} from "./buildChanges.js";
import { usePickRefusal } from "./useAcquirePreview.js";
import { RemovesNote, SlotTablesNote } from "../build/choiceDecisions.js";
import { ChoiceFields } from "./ChoiceFields.js";
import { FollowerChoices } from "./FollowerChoices.js";
import { useHeldChoices } from "./useHeldChoices.js";
import { useHeldVitals } from "./useHeldVitals.js";
import { NO_ANSWERS } from "./acquireDraft.js";
import { VitalsPreview } from "../build/VitalsPreview.js";
import { FeatureEditor, filledSections, useDiscard } from "./FeatureEditor.js";
import { applyUses, featureManualPools, poolScaling, poolSharers } from "./featureUses.js";
import { draftFromConfig, ResourceConfigFields, resourceFromDraft, type ResourceDraft } from "./ResourceConfigFields.js";
import styles from "./FeatureEditor.module.css";

type Category = PcFeature["category"];
const CATEGORY_OPTIONS = (Object.keys(FEATURE_CATEGORY_LABELS) as Category[]).map(value => ({ value, label: FEATURE_CATEGORY_LABELS[value] }));

/** The stored paragraph behind each section as it was opened: a section left or typed back as it was is saved exactly as stored. */
type RulesDraft = { sections: PcCatalogSectionInput[]; stored: { opened: PcCatalogSectionInput; paragraph: string }[] };

/** `acquired` paragraphs show the links their import wrote as words. A paragraph the player wrote shows every tag. */
function rulesDraft(paragraphs: string[], acquired: string[] = []): RulesDraft {
  const stored = paragraphs.map(paragraph => {
    const text = acquired.includes(paragraph) ? importedAsWords(paragraph) : paragraph;
    const runIn = splitRunIn(text);
    return { opened: runIn ? { title: runIn.title, text: runIn.body } : { text }, paragraph };
  });
  return { sections: stored.map(({ opened }) => opened), stored };
}

const rulesParagraphs = ({ sections, stored }: RulesDraft): string[] => sections.flatMap(section => {
  const original = stored.find(({ opened }) => opened === section)
    ?? stored.find(({ opened }) => opened.title === section.title && opened.text === section.text);
  if (original) return [original.paragraph];
  const title = section.title?.trim().replace(/\.$/, "");
  const text = section.text.trim();
  return title || text ? [pcSectionText({ title, text })] : [];
});

/** Custom text over a catalog feature keeps the acquired text beside it. The catalog entry is never written. */
function withRules(feature: PcFeature, paragraphs: string[]): PcFeature {
  const { sourceParagraphs, ...rest } = feature;
  if (feature.source.catalogId === undefined && !isRedactedCatalogFeature(feature)) return { ...rest, paragraphs };
  const acquired = sourceParagraphs ?? feature.paragraphs;
  return pcIsAcquiredText(paragraphs, acquired) ? { ...rest, paragraphs: acquired } : { ...rest, paragraphs, sourceParagraphs: acquired };
}

type UsesDraft = { poolId?: PcManualPoolId; label?: string; opening?: ResourceConfig; value: ResourceDraft; error?: string };

type PcFeatureEditorProps = {
  feature: PcFeature;
  /** The linked option's choices; empty while there is nothing to choose. */
  definitions: PcCatalogChoice[];
  /**
   * The linked option the choices are on: its outright grants are left out of progression picks (`ChoiceFields`' `owner`), and
   * its plan raises a changed training answer's new picks (`trainingAcquire`, 02-R13).
   */
  owner?: PcCatalogOptionDetail;
  renderFeedback: (save: BuildSave) => ReactNode;
  removal: ReactNode;
  onClose: () => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
};

/**
 * Edit feature on the character sheet: the shared editor over one acquired feature, saved as one build
 * change. Only fields changed since opening are written onto the latest feature, so its ID, catalog link,
 * untouched choices, pools, spells and attacks stay as they are.
 */
export function PcFeatureEditor({ feature, definitions, owner, renderFeedback, removal, onClose, returnFocusRef }: PcFeatureEditorProps) {
  const { sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const save = useBuildSave();
  const nameRef = useRef<HTMLInputElement>(null);
  const ids = { timing: useId(), note: useId() };
  const [opening] = useState(() => ({
    paragraphs: feature.paragraphs,
    fields: {
      name: feature.name, source: feature.source.name, level: feature.level?.toString() ?? "",
      category: feature.category, actionLabel: feature.actionLabel ?? "",
    },
    timing: (feature.timing ?? "") as PcTiming | "",
  }));
  const [fields, setFields] = useState(opening.fields);
  const linked = feature.source.catalogId !== undefined || isRedactedCatalogFeature(feature);
  const [rules, setRules] = useState(() => rulesDraft(opening.paragraphs, linked ? feature.sourceParagraphs ?? opening.paragraphs : []));
  const [openingUses] = useState((): UsesDraft[] => {
    if (!feature.poolIds?.length) return [{ value: null }];
    return featureManualPools(sheet.build, feature).map(pool => {
      const config = configFromPool(pool);
      return { poolId: pool.id, label: pool.label, opening: config, value: draftFromConfig(config) };
    });
  });
  const [uses, setUses] = useState(openingUses);
  // The questions are the shared acquisition flow's: the held package's, at the levels reached, so a changed answer is acquired in this save.
  const held = useHeldChoices(feature, owner);
  const [choosing, setChoosing] = useState(false);
  const hitPoints = useHeldVitals(feature, owner, held);
  const [choiceErrors, setChoiceErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const refusal = usePickRefusal(held);
  const details = catalog?.useDetails(feature.source.catalogId ? [feature.source.catalogId] : []);
  const [unavailable, setUnavailable] = useState(false);

  const set = (patch: Partial<typeof fields>) => setFields(current => ({ ...current, ...patch }));
  const changed = (key: keyof typeof fields) => fields[key].trim() !== opening.fields[key];
  // Without a choice the list follows the character. A choice stays, so the form names the timing a save would replace.
  const [timingChoice, setTimingChoice] = useState<PcTiming | "">();
  const timingNow = feature.timing ?? "";
  const timing = timingChoice ?? timingNow;
  const timingChanged = timing !== timingNow;
  const timingMoved = timingNow !== opening.timing || (save.command.note?.kind === "conflict" && timingChanged);
  const timingName = OPTIONAL_TIMING_OPTIONS.find(entry => entry.value === timingNow)?.label;
  const paragraphs = rulesParagraphs(rules);
  const rulesChanged = !sameJson(paragraphs, opening.paragraphs);
  const usesChanged = (entry: UsesDraft, index: number) => !sameJson(entry.value, openingUses[index].value);
  const choicesChanged = choosing && held.dirty;
  const dirty = (Object.keys(fields) as (keyof typeof fields)[]).some(changed) || timingChanged || rulesChanged || choicesChanged || uses.some(usesChanged);
  const discard = useDiscard(dirty, onClose);

  const submit = async () => {
    if (refusal.message) return;
    setError(undefined);
    setUnavailable(false);
    const level = fields.level.trim() === "" ? undefined : Number(fields.level);
    if (level !== undefined && (!Number.isInteger(level) || level < 1 || level > PC_LIMITS.level)) {
      setError(`Level must be a whole number from 1 to ${PC_LIMITS.level}.`);
      return;
    }
    const empty = filledSections(rules.sections).findIndex(section => !section.text.trim());
    if (rulesChanged && empty >= 0) {
      setError(`Enter the text under “${filledSections(rules.sections)[empty].title}”.`);
      return;
    }
    const checked = uses.map((entry, index) => ({ ...entry, changed: usesChanged(entry, index), config: resourceFromDraft(entry.value) }));
    setUses(uses.map((entry, index) => {
      const { config } = checked[index];
      return { ...entry, error: config && "error" in config ? config.error : undefined };
    }));
    const answers = choosing && choicesChanged ? held.commit() : undefined;
    setChoiceErrors(answers?.errors ?? {});
    if (checked.some(({ config }) => config && "error" in config) || Object.keys(answers?.errors ?? {}).length > 0) return;

    const name = fields.name.trim();
    // A changed answer is acquired as in Edit choices: the server grants and judges its new picks (training, spells, uses) and
    // releases what a replaced pick gave, in this save (02-R13, 12-R4).
    const raised = answers?.requests.length ? answers.requests : undefined;
    const outcome = await save.save(build => {
      const edited = replaceFeature(build, feature.id, current => {
        const next = rulesChanged ? withRules(current, paragraphs) : { ...current };
        if (changed("name")) next.name = name;
        if (changed("category")) next.category = fields.category;
        if (changed("source") && !linked) next.source = { ...current.source, name: fields.source.trim() || "Custom" };
        if (changed("level")) {
          if (level === undefined) delete next.level;
          else next.level = level;
        }
        if (timingChanged) {
          if (timing) next.timing = timing;
          else delete next.timing;
        }
        if (changed("actionLabel")) {
          if (fields.actionLabel.trim()) next.actionLabel = fields.actionLabel.trim();
          else delete next.actionLabel;
        }
        if (answers) next.choices = answers.choices;
        return next;
      });
      return checked.reduce((next, entry) => {
        if (!entry.changed || (entry.config && "error" in entry.config)) return next;
        return applyUses(next, feature.id, entry.poolId, entry.config, entry.opening);
      }, edited);
    }, { describe: () => `Feature details saved for ${name}.` }, raised, answers ? hitPoints?.confirm : undefined);
    if (outcome?.kind === "ok") onClose();
    else if (outcome?.kind === "invalid" && namesUnavailableLink(outcome.issues)) {
      if (!refusal.record(outcome.issues, answers?.requests ?? [], answers?.choices)) setUnavailable(true);
      details?.refresh();
    } else if (outcome?.kind === "conflict") details?.refresh();
  };

  const { sourceParagraphs } = feature;
  return (
    <Dialog isOpen onClose={discard.request} title={`Edit feature · ${feature.name}`} className={styles.dialog}
      returnFocusRef={returnFocusRef} initialFocusRef={nameRef}>
      <FeatureEditor
        title={`Edit ${feature.name}`}
        destination={linked
          ? `Saves to this character’s copy of ${feature.source.name}${feature.source.book ? ` (${feature.source.book})` : ""}.`
          : "Saves to this character only."}
        identity={fields}
        onIdentityChange={set}
        classification={{ label: "Category", value: fields.category, options: CATEGORY_OPTIONS, onChange: category => set({ category }) }}
        sourceLocked={linked}
        levelLabel="Feature level"
        nameRef={nameRef}
        fields={
          <>
            <div className={styles.field}>
              <label htmlFor={ids.timing}>Action timing</label>
              <select id={ids.timing} value={timing} onChange={event => {
                const chosen = event.target.value as PcTiming | "";
                setTimingChoice(chosen === timingNow ? undefined : chosen);
              }}>
                {OPTIONAL_TIMING_OPTIONS.map(entry => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
              </select>
              {timingMoved && (timingChanged || timingChoice === undefined) && (
                <p className={styles.note} role="status">
                  This character&apos;s timing is now {timingName}. {timingChanged ? "Saving replaces it with your choice." : "It stays that way unless you choose another."}
                </p>
              )}
            </div>
            <div className={styles.field}>
              <label htmlFor={ids.note}>Action note</label>
              <input id={ids.note} value={fields.actionLabel} placeholder="e.g. 1-minute rite" onChange={event => set({ actionLabel: event.target.value })} />
            </div>
          </>
        }
        sections={rules.sections}
        onSectionsChange={sections => setRules(current => ({ ...current, sections }))}
        rulesNote={
          <>
            {sourceParagraphs && (
              <div className={styles.discard}>
                <span className={styles.note}>This character uses custom text.</span>
                <Button size="sm" variant="ghost" onClick={() => setRules(rulesDraft(sourceParagraphs, sourceParagraphs))}>Restore original text</Button>
              </div>
            )}
            {rulesChanged && !sameJson(feature.paragraphs, opening.paragraphs) && (
              <p className={styles.note} role="status">This text was changed elsewhere since you opened it. Saving replaces that change.</p>
            )}
          </>
        }
        feedback={
          <>
            {error && <p className={styles.note} role="alert">{error}</p>}
            {refusal.message && <p role="alert">{refusal.message}</p>}
            {unavailable && <p className={styles.note} role="alert">No longer available. A chosen option was hidden or removed; nothing was saved.</p>}
            {renderFeedback(save)}
          </>
        }
        saveLabel="Save changes"
        saveDisabled={!!refusal.message || !fields.name.trim() || !dirty || save.command.locked || (choosing && held.blocked)}
        saving={save.command.pending}
        onSubmit={() => void submit()}
        discard={discard}
      >
        {(choosing || definitions.length > 0 || held.definitions.length > 0) && (
          <fieldset className={styles.group}>
            <legend>Choices</legend>
            {choosing ? (
              <ChoiceFields definitions={held.definitions} value={held.drafts} errors={choiceErrors} owner={owner} feature={feature} node={held.node} review={held.node?.review}
                onChange={held.setDrafts} />
            ) : (
              <div className={styles.discard}>
                <span className={styles.note}>
                  {feature.choices.flatMap(choice => choice.selections.map(selection => selection.label)).join(", ") || "Nothing chosen yet."}
                </span>
                <Button size="sm" onClick={() => setChoosing(true)}>Edit choices</Button>
              </div>
            )}
            {choosing && <FollowerChoices held={held} errors={choiceErrors} />}
            {choosing && <RemovesNote names={held.node?.removes} checks={held.node?.checks} />}
            {choicesChanged && <SlotTablesNote tables={held.tables} />}
            {choosing && hitPoints && (
              <VitalsPreview sheet={sheet} vitals={hitPoints.vitals} answers={NO_ANSWERS} onAnswers={() => {}} disabled={save.command.locked} />
            )}
          </fieldset>
        )}
        {uses.map((entry, index) => {
          const sharers = entry.poolId ? poolSharers(sheet.build, entry.poolId, feature.id) : [];
          return (
            <div key={entry.poolId ?? "new"} role="group" aria-label={entry.label ? `${entry.label} uses` : "New uses"}>
              {(uses.length > 1 || sharers.length > 0) && (
                <p className={styles.note}>{entry.label}{sharers.length > 0 && `: shared with ${sharers.join(", ")}. Changes apply to all of them.`}</p>
              )}
              <ResourceConfigFields value={entry.value} error={entry.error} scaling={poolScaling(sheet, entry.poolId)}
                onChange={value => setUses(uses.map((other, position) => (position === index ? { ...other, value } : other)))} />
            </div>
          );
        })}
      </FeatureEditor>
      {removal}
    </Dialog>
  );
}
