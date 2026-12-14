import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogSectionInput } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireRequest, PcBuild, PcFeature, PcFeatureChoice, PcManualPoolId, PcTiming } from "shared/DTO/pcSheets/types.js";
import { pcAbilityAward, resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { pcTrainingKey } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { usePcSheetAdapter } from "../adapter.js";
import { FEATURE_CATEGORY_LABELS, splitRunIn } from "../play/FeaturePreview.js";
import {
  configFromPool, isRedactedCatalogFeature, namesUnavailableLink, OPTIONAL_TIMING_OPTIONS, replaceFeature, sameJson, useBuildSave,
  type BuildSave, type ResourceConfig,
} from "./buildChanges.js";
import { ChoiceFields, choicesFromDrafts, draftsFromChoices, type ChoiceDrafts } from "./ChoiceFields.js";
import { FeatureEditor, filledSections, useDiscard } from "./FeatureEditor.js";
import { applyUses, featureManualPools, poolScaling, poolSharers } from "./featureUses.js";
import { draftFromConfig, ResourceConfigFields, resourceFromDraft, type ResourceDraft } from "./ResourceConfigFields.js";
import styles from "./FeatureEditor.module.css";

const TRAINING_CHOICES: ReadonlySet<PcCatalogChoice["kind"]> = new Set(["skill", "expertise", "proficiency"]);

/**
 * The acquire request for a feature's changed ability and training answers (02-R5, R6): the changed answers with the plan lines of
 * their new picks, so the save applies and judges them on the server, which releases what a replaced pick gave.
 */
export function trainingAcquire(feature: PcFeature, option: PcCatalogOptionDetail, build: PcBuild, answers: readonly PcFeatureChoice[]): PcAcquireRequest | undefined {
  const optionId = feature.source.catalogId;
  if (optionId === undefined) return undefined;
  const before = (key: string) => feature.choices.find(choice => choice.key === key);
  // A typed training fallback (a manual choice with a destination) is acquired like any pick: one line per value (09-R2).
  const trains = (definition: PcCatalogChoice) => TRAINING_CHOICES.has(definition.kind) || (definition.kind === "manual" && definition.training !== undefined);
  const changed = answers.filter(answer => (pcAbilityAward(option, answer.key) || option.choices.some(definition => definition.key === answer.key && trains(definition)))
    && JSON.stringify(answer) !== JSON.stringify(before(answer.key)));
  if (changed.length === 0) return undefined;
  const lines = resolveAcquirePlan(option, {
    build, characterLevel: pcTotalLevel(build), classId: feature.classId, featureId: feature.id, selections: [...answers],
  }).lines;
  const keys = changed.flatMap(answer => {
    const prefix = `choice.${answer.key}.`;
    // A replacement can move a different weight to the same ability. Confirm the whole new award.
    const award = pcAbilityAward(option, answer.key);
    if (award) return answer.selections.flatMap(({ key }) => [
      `${optionId}:abilityIncrease:${prefix}${key}`,
      ...(award.kind === "ability" && award.linkedSave ? [`${optionId}:save:${prefix}${key}`] : []),
    ]);
    // A typed value is kept by its stable key, whichever key an older answer stored it under.
    const typed = option.choices.some(definition => definition.key === answer.key && definition.kind === "manual");
    const kept = new Set(before(answer.key)?.selections.flatMap(selection => typed ? [selection.key, pcTrainingKey(selection.label)] : [selection.key]));
    return lines.filter(line => line.apply && !line.alreadyPresent).flatMap(line => {
      const detail = line.key.slice(line.key.indexOf(":", String(optionId).length + 1) + 1);
      // A pick at Expertise has a second line, `<pick>.expertise`, which belongs to the same pick.
      return detail.startsWith(prefix) && !kept.has(detail.slice(prefix.length).replace(/\.expertise$/, "")) ? [line.key] : [];
    });
  });
  return { optionId, featureId: feature.id, selections: changed, keys };
}

type Category = PcFeature["category"];
const CATEGORY_OPTIONS = (Object.keys(FEATURE_CATEGORY_LABELS) as Category[]).map(value => ({ value, label: FEATURE_CATEGORY_LABELS[value] }));

/** The stored paragraph each untouched section came from, so it is saved back exactly as it was. */
type RulesDraft = { sections: PcCatalogSectionInput[]; stored: Map<PcCatalogSectionInput, string> };

function rulesDraft(paragraphs: string[]): RulesDraft {
  const stored = new Map(paragraphs.map((text): [PcCatalogSectionInput, string] => {
    const runIn = splitRunIn(text);
    return [runIn ? { title: runIn.title, text: runIn.body } : { text }, text];
  }));
  return { sections: [...stored.keys()], stored };
}

const rulesParagraphs = ({ sections, stored }: RulesDraft): string[] => sections.flatMap(section => {
  const original = stored.get(section);
  if (original !== undefined) return [original];
  const title = section.title?.trim().replace(/\.$/, "");
  const text = section.text.trim();
  return title || text ? [title ? `${title}. ${text}` : text] : [];
});

/** Custom text over a catalog feature keeps the acquired text beside it. The catalog entry is never written. */
function withRules(feature: PcFeature, paragraphs: string[]): PcFeature {
  const { sourceParagraphs, ...rest } = feature;
  if (feature.source.catalogId === undefined && !isRedactedCatalogFeature(feature)) return { ...rest, paragraphs };
  const acquired = sourceParagraphs ?? feature.paragraphs;
  return sameJson(paragraphs, acquired) ? { ...rest, paragraphs } : { ...rest, paragraphs, sourceParagraphs: acquired };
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
  const save = useBuildSave();
  const nameRef = useRef<HTMLInputElement>(null);
  const ids = { timing: useId(), note: useId() };
  const [opening] = useState(() => ({
    paragraphs: feature.paragraphs,
    fields: {
      name: feature.name, source: feature.source.name, level: feature.level?.toString() ?? "",
      category: feature.category, timing: (feature.timing ?? "") as PcTiming | "", actionLabel: feature.actionLabel ?? "",
    },
  }));
  const [fields, setFields] = useState(opening.fields);
  const [rules, setRules] = useState(() => rulesDraft(opening.paragraphs));
  const [openingUses] = useState((): UsesDraft[] => {
    if (!feature.poolIds?.length) return [{ value: null }];
    return featureManualPools(sheet.build, feature).map(pool => {
      const config = configFromPool(pool);
      return { poolId: pool.id, label: pool.label, opening: config, value: draftFromConfig(config) };
    });
  });
  const [uses, setUses] = useState(openingUses);
  // The definitions and their option stay with the answers, so a catalog refresh cannot drop a pending answer.
  const [choosing, setChoosing] = useState<{
    definitions: PcCatalogChoice[]; owner?: PcCatalogOptionDetail; drafts: ChoiceDrafts;
  }>();
  const [choiceErrors, setChoiceErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const [unavailable, setUnavailable] = useState(false);

  const set = (patch: Partial<typeof fields>) => setFields(current => ({ ...current, ...patch }));
  const changed = (key: keyof typeof fields) => fields[key].trim() !== opening.fields[key];
  const linked = feature.source.catalogId !== undefined || isRedactedCatalogFeature(feature);
  const paragraphs = rulesParagraphs(rules);
  const rulesChanged = !sameJson(paragraphs, opening.paragraphs);
  const usesChanged = (entry: UsesDraft, index: number) => !sameJson(entry.value, openingUses[index].value);
  const choicesChanged = Object.values(choosing?.drafts ?? {}).some(draft => draft.dirty);
  const dirty = (Object.keys(fields) as (keyof typeof fields)[]).some(changed) || rulesChanged || choicesChanged || uses.some(usesChanged);
  const discard = useDiscard(dirty, onClose);

  const submit = async () => {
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
    const answers = choosing && choicesChanged ? choicesFromDrafts(choosing.definitions, choosing.drafts, feature.choices) : undefined;
    setChoiceErrors(answers?.errors ?? {});
    if (checked.some(({ config }) => config && "error" in config) || Object.keys(answers?.errors ?? {}).length > 0) return;

    const name = fields.name.trim();
    // A changed skill, tool or Expertise answer is acquired as in Edit choices: the server grants and judges its new picks
    // and releases what a replaced pick gave (02-R13).
    const raised = answers && choosing?.owner ? trainingAcquire(feature, choosing.owner, sheet.build, answers.choices) : undefined;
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
        if (changed("timing")) {
          if (fields.timing) next.timing = fields.timing;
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
    }, { describe: () => `Feature details saved for ${name}.` }, raised ? [raised] : undefined);
    if (outcome?.kind === "ok") onClose();
    else if (outcome?.kind === "invalid" && namesUnavailableLink(outcome.issues)) setUnavailable(true);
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
              <select id={ids.timing} value={fields.timing} onChange={event => set({ timing: event.target.value as PcTiming | "" })}>
                {OPTIONAL_TIMING_OPTIONS.map(entry => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
              </select>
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
                <Button size="sm" variant="ghost" onClick={() => setRules(rulesDraft(sourceParagraphs))}>Restore original text</Button>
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
            {unavailable && <p className={styles.note} role="alert">No longer available. A chosen option was hidden or removed; nothing was saved.</p>}
            {renderFeedback(save)}
          </>
        }
        saveLabel="Save changes"
        saveDisabled={!fields.name.trim() || !dirty || save.command.locked}
        saving={save.command.pending}
        onSubmit={() => void submit()}
        discard={discard}
      >
        {(choosing || definitions.length > 0) && (
          <fieldset className={styles.group}>
            <legend>Choices</legend>
            {choosing ? (
              <ChoiceFields definitions={choosing.definitions} value={choosing.drafts} errors={choiceErrors} owner={choosing.owner} feature={feature}
                onChange={drafts => setChoosing({ ...choosing, drafts })} />
            ) : (
              <div className={styles.discard}>
                <span className={styles.note}>
                  {feature.choices.flatMap(choice => choice.selections.map(selection => selection.label)).join(", ") || "Nothing chosen yet."}
                </span>
                <Button size="sm" onClick={() => setChoosing({ definitions, owner, drafts: draftsFromChoices(definitions, feature.choices) })}>Edit choices</Button>
              </div>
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
