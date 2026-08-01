import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import type { PcCatalogChoice, PcCatalogSectionInput } from "shared/DTO/pcCatalog/types.js";
import type { PcFeatureGrant, PcManualPoolId, PcTiming } from "shared/DTO/pcSheets/types.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { usePcSheetAdapter } from "../adapter.js";
import { GRANT_CATEGORY_LABELS, splitRunIn } from "../play/GrantPreview.js";
import {
  configFromPool, isRedactedCatalogGrant, namesUnavailableLink, OPTIONAL_TIMING_OPTIONS, replaceGrant, sameJson, useBuildSave,
  type BuildSave, type ResourceConfig,
} from "./buildChanges.js";
import { ChoiceFields, choicesFromDrafts, draftsFromChoices, type ChoiceDrafts } from "./ChoiceFields.js";
import { FeatureEditor, filledSections, useDiscard } from "./FeatureEditor.js";
import { applyUses, grantManualPools, poolSharers } from "./grantUses.js";
import { draftFromConfig, ResourceConfigFields, resourceFromDraft, type ResourceDraft } from "./ResourceConfigFields.js";
import styles from "./FeatureEditor.module.css";

type Category = PcFeatureGrant["category"];
const CATEGORY_OPTIONS = (Object.keys(GRANT_CATEGORY_LABELS) as Category[]).map(value => ({ value, label: GRANT_CATEGORY_LABELS[value] }));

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

/** Custom text over a catalog grant keeps the acquired text beside it. The catalog entry is never written. */
function withRules(grant: PcFeatureGrant, paragraphs: string[]): PcFeatureGrant {
  const { sourceParagraphs, ...rest } = grant;
  if (grant.source.catalogId === undefined && !isRedactedCatalogGrant(grant)) return { ...rest, paragraphs };
  const acquired = sourceParagraphs ?? grant.paragraphs;
  return sameJson(paragraphs, acquired) ? { ...rest, paragraphs } : { ...rest, paragraphs, sourceParagraphs: acquired };
}

type UsesDraft = { poolId?: PcManualPoolId; label?: string; opening?: ResourceConfig; value: ResourceDraft; error?: string };

type GrantFeatureEditorProps = {
  grant: PcFeatureGrant;
  /** The linked option's choices; empty while there is nothing to choose. */
  definitions: PcCatalogChoice[];
  renderFeedback: (save: BuildSave) => ReactNode;
  removal: ReactNode;
  onClose: () => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
};

/**
 * Edit feature on the character sheet: the shared editor over one acquired grant, saved as one build
 * change. Only fields changed since opening are written onto the latest grant, so its ID, catalog link,
 * untouched choices, pools, spells and attacks stay as they are.
 */
export function GrantFeatureEditor({ grant, definitions, renderFeedback, removal, onClose, returnFocusRef }: GrantFeatureEditorProps) {
  const { sheet } = usePcSheetAdapter();
  const save = useBuildSave();
  const nameRef = useRef<HTMLInputElement>(null);
  const ids = { timing: useId(), note: useId() };
  const [opening] = useState(() => ({
    paragraphs: grant.paragraphs,
    fields: {
      name: grant.name, source: grant.source.name, level: grant.level?.toString() ?? "",
      category: grant.category, timing: (grant.timing ?? "") as PcTiming | "", actionLabel: grant.actionLabel ?? "",
    },
  }));
  const [fields, setFields] = useState(opening.fields);
  const [rules, setRules] = useState(() => rulesDraft(opening.paragraphs));
  const [openingUses] = useState((): UsesDraft[] => {
    if (!grant.poolIds?.length) return [{ value: null }];
    return grantManualPools(sheet.build, grant).map(pool => {
      const config = configFromPool(pool);
      return { poolId: pool.id, label: pool.label, opening: config, value: draftFromConfig(config) };
    });
  });
  const [uses, setUses] = useState(openingUses);
  // The definitions stay with the answers, so a catalog refresh cannot drop a pending answer.
  const [choosing, setChoosing] = useState<{ definitions: PcCatalogChoice[]; drafts: ChoiceDrafts }>();
  const [choiceErrors, setChoiceErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const [unavailable, setUnavailable] = useState(false);

  const set = (patch: Partial<typeof fields>) => setFields(current => ({ ...current, ...patch }));
  const changed = (key: keyof typeof fields) => fields[key].trim() !== opening.fields[key];
  const linked = grant.source.catalogId !== undefined || isRedactedCatalogGrant(grant);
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
    const answers = choosing && choicesChanged ? choicesFromDrafts(choosing.definitions, choosing.drafts, grant.choices) : undefined;
    setChoiceErrors(answers?.errors ?? {});
    if (checked.some(({ config }) => config && "error" in config) || Object.keys(answers?.errors ?? {}).length > 0) return;

    const name = fields.name.trim();
    const outcome = await save.save(build => {
      const edited = replaceGrant(build, grant.id, current => {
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
        return applyUses(next, grant.id, entry.poolId, entry.config, entry.opening);
      }, edited);
    }, { describe: () => `Feature details saved for ${name}.` });
    if (outcome?.kind === "ok") onClose();
    else if (outcome?.kind === "invalid" && namesUnavailableLink(outcome.issues)) setUnavailable(true);
  };

  const { sourceParagraphs } = grant;
  return (
    <Dialog isOpen onClose={discard.request} title={`Edit feature · ${grant.name}`} className={styles.dialog}
      returnFocusRef={returnFocusRef} initialFocusRef={nameRef}>
      <FeatureEditor
        title={`Edit ${grant.name}`}
        destination={linked
          ? `Saves to this character’s copy of ${grant.source.name}${grant.source.book ? ` (${grant.source.book})` : ""}.`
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
                <span className={styles.note}>This character uses custom rules text.</span>
                <Button size="sm" variant="ghost" onClick={() => setRules(rulesDraft(sourceParagraphs))}>Restore original text</Button>
              </div>
            )}
            {rulesChanged && !sameJson(grant.paragraphs, opening.paragraphs) && (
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
              <ChoiceFields definitions={choosing.definitions} value={choosing.drafts} errors={choiceErrors}
                onChange={drafts => setChoosing({ ...choosing, drafts })} />
            ) : (
              <div className={styles.discard}>
                <span className={styles.note}>
                  {grant.choices.flatMap(choice => choice.selections.map(selection => selection.label)).join(", ") || "Nothing chosen yet."}
                </span>
                <Button size="sm" onClick={() => setChoosing({ definitions, drafts: draftsFromChoices(definitions, grant.choices) })}>Edit choices</Button>
              </div>
            )}
          </fieldset>
        )}
        {uses.map((entry, index) => {
          const sharers = entry.poolId ? poolSharers(sheet.build, entry.poolId, grant.id) : [];
          return (
            <div key={entry.poolId ?? "new"} role="group" aria-label={entry.label ? `${entry.label} uses` : "New uses"}>
              {(uses.length > 1 || sharers.length > 0) && (
                <p className={styles.note}>{entry.label}{sharers.length > 0 && `: shared with ${sharers.join(", ")}. Changes apply to all of them.`}</p>
              )}
              <ResourceConfigFields value={entry.value} error={entry.error}
                onChange={value => setUses(uses.map((other, position) => (position === index ? { ...other, value } : other)))} />
            </div>
          );
        })}
      </FeatureEditor>
      {removal}
    </Dialog>
  );
}
