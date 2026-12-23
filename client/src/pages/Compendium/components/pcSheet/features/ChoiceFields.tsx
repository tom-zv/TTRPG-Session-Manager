import { useContext, useState } from "react";
import type { PcAcquireContext } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcSelectedBranches } from "shared/domain/encounters/dnd5e/pcAcquire/branches.js";
import { pcChoiceBranch, pcHeldFeatSources } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { pcAcquireChoices, pcOpenSubstitutes, pcSubstitutesForReview } from "shared/domain/encounters/dnd5e/pcAcquire/choices.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { pcHoldsTraining, pcTypedAnswer, pcTypedLines, pcTypedMessage } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { PcSheetAdapterContext } from "../adapter.js";
import { choiceEligibility, nodeClassId, takenAnswers } from "../build/choiceDecisions.js";
import type { AcquireNode } from "./acquireDraft.js";
import { eligibilityDraft, usePcCatalogAdapter } from "../catalogAdapter.js";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcBuild, PcFeature, PcFeatureChoice } from "shared/DTO/pcSheets/types.js";
import { ChoiceChooser } from "./choosers/ChoiceChooser.js";
import type { ChoiceDraft, ChoiceDrafts } from "./choosers/draft.js";
import styles from "./FeaturesTab.module.css";

export type { ChoiceDraft, ChoiceDrafts } from "./choosers/draft.js";

const sameWeights = (a: number[], b: number[] | undefined) => !!b && a.length === b.length && a.every((weight, index) => weight === b[index]);

/** Drafts for an existing feature's answers, so Edit choices starts from them. */
export function draftsFromChoices(definitions: PcCatalogChoice[], answers: PcFeatureChoice[]): ChoiceDrafts {
  const drafts: ChoiceDrafts = {};
  for (const answer of answers) {
    const definition = definitions.find(entry => entry.key === answer.key);
    if (definition?.kind === "manual") {
      drafts[answer.key] = { picks: [], text: answer.selections.map(selection => selection.label).join("\n") };
    } else if (definition?.kind === "weightedAbility") {
      const distribution = definition.distributions.findIndex(entry => sameWeights(entry, answer.distribution));
      drafts[answer.key] = {
        picks: [],
        distribution: distribution >= 0 ? distribution : undefined,
        weighted: answer.selections.map(selection => selection.key),
      };
    } else {
      drafts[answer.key] = { picks: answer.selections };
    }
  }
  return drafts;
}

/**
 * A training substitute is asked only while its trigger holds (policy 1, 15): the character holds the primary and the option
 * did not give it. A closed one is left out. One the owner answered whose primary was since cleared stays, listed in `review`:
 * the pick is kept and flagged, never swapped for another.
 */
export function askedSubstitutes(option: PcCatalogOptionDetail, context: PcAcquireContext, choices: readonly PcCatalogChoice[]): { choices: PcCatalogChoice[]; review: string[] } {
  const substitutes = choices.filter(choice => choice.kind === "proficiency" && choice.substituteFor);
  if (substitutes.length === 0) return { choices: [...choices], review: [] };
  const open = new Set(pcOpenSubstitutes(option, context));
  const review = pcSubstitutesForReview(option, context).filter(key => !open.has(key));
  return { choices: choices.filter(choice => !substitutes.includes(choice) || open.has(choice.key) || review.includes(choice.key)), review };
}

export type ChoiceResult = { choices: PcFeatureChoice[]; errors: Record<string, string> };

/**
 * The answers to send, plus per-choice errors found before submit (counts, distinct weighted
 * picks). Unanswered choices are left out. Untouched answers from `original` are kept verbatim,
 * including selections whose link the viewer cannot see (step 05 keeps the stored pick).
 */
export function choicesFromDrafts(definitions: PcCatalogChoice[], drafts: ChoiceDrafts, original: PcFeatureChoice[] = [], canAuthor = false): ChoiceResult {
  const answered = new Map<string, PcFeatureChoice | null>();
  const errors: Record<string, string> = {};
  for (const definition of definitions) {
    const draft = drafts[definition.key];
    if (!draft?.dirty) continue;
    const answer = (choice: PcFeatureChoice | null) => answered.set(definition.key, choice);
    switch (definition.kind) {
      case "manual": {
        // A typed training fallback is one selection per real, distinct value (09-R1, R2), each under its own stable key as the
        // server needs (a repeated key is refused): `Horn` and `horn` are one value, and the quota counts only those.
        // Other text is one note.
        if (definition.training) {
          const { entries, invalid } = pcTypedAnswer(definition.training.kind, pcTypedLines(draft.text), definition.training.count);
          if (invalid.length > 0) errors[definition.key] = pcTypedMessage(definition.training.kind);
          else answer(entries.length > 0 ? { key: definition.key, selections: entries.map(({ text, key }) => ({ key, label: text })) } : null);
          break;
        }
        const text = draft.text?.trim() ?? "";
        answer(text ? { key: definition.key, selections: [{ key: "manual", label: text }] } : null);
        break;
      }
      case "weightedAbility": {
        const weights = draft.distribution === undefined ? undefined : definition.distributions[draft.distribution];
        if (!weights) {
          answer(null);
          break;
        }
        const chosen = weights.flatMap((weight, index) => {
          const value = definition.values.find(entry => entry.value === draft.weighted?.[index]);
          return value ? [{ key: value.value, label: value.label, weight }] : [];
        });
        if (chosen.length !== weights.length) {
          errors[definition.key] = `Choose an ability for each increase (${weights.map(weight => `+${weight}`).join(", ")}).`;
        } else if (new Set(chosen.map(pick => pick.key)).size !== chosen.length) {
          errors[definition.key] = "Each increase must go to a different ability.";
        } else {
          answer({ key: definition.key, distribution: [...weights], selections: chosen });
        }
        break;
      }
      default: {
        if (canAuthor && draft.picks.length > 0 && "options" in definition) {
          const hidden = definition.options.filter(option => option.hidden);
          if (hidden.length && definition.options.length - hidden.length < definition.count) {
            errors[definition.key] = `${hidden.map(option => option.name).join(", ")} ${hidden.length === 1 ? "is" : "are"} hidden from players. Show enough options to choose ${definition.count} or clear this answer.`;
            break;
          }
        }
        if (definition.kind === "ability" && draft.picks.some(pick => !definition.values.some(value => value.value === pick.key))) {
          errors[definition.key] = "Choose an eligible ability.";
          break;
        }
        if (draft.picks.length > definition.count) errors[definition.key] = `Choose at most ${definition.count}.`;
        else answer(draft.picks.length > 0 ? { key: definition.key, ...(definition.kind === "expertise" ? { rank: "expertise" as const } : {}), selections: draft.picks } : null);
      }
    }
  }
  // Stored answers keep their order. Untouched ones (and any whose definition this viewer does not
  // get: removed by a reimport, or left out because too few linked targets are visible) go back
  // exactly as stored; a cleared answer is dropped. New answers follow in definition order.
  const choices = original.flatMap(answer => {
    if (!answered.has(answer.key)) return [answer];
    const next = answered.get(answer.key);
    return next ? [next] : [];
  });
  for (const definition of definitions) {
    const next = answered.get(definition.key);
    if (next && !original.some(answer => answer.key === definition.key)) choices.push(next);
  }
  return { choices, errors };
}

type ChoiceFieldsProps = {
  node?: AcquireNode;
  proposed?: PcBuild;
  definitions: PcCatalogChoice[];
  value: ChoiceDrafts;
  onChange: (value: ChoiceDrafts) => void;
  errors?: Record<string, string>;
  /** The character's scores before these choices, so ability tiles show what they become. */
  scores?: Partial<Record<PcAbility, number>>;
  /** The option the choices are on (`ChoiceChooser`'s `owner`). */
  owner?: PcCatalogOptionDetail;
  /**
   * The held feature the choices are on, for an option that can be held twice. Only an editor of a held feature passes it: its
   * substitutes are then asked from the saved sheet. A plan's choices (acquiring, a stop) are already the preview's own.
   */
  feature?: Pick<PcFeature, "id" | "classId">;
  /** The plan's substitutes kept for review (`AcquireNode.review`) when the choices come from a preview. */
  review?: readonly string[];
};

/**
 * A catalog option's choices (surfaces U9), each under its legend as the chooser for its kind. It only
 * presents them; the save's validators and the server decide what is accepted.
 */
export function ChoiceFields({ node, proposed, definitions: listed, value, onChange, errors = {}, scores, owner, feature, review: reviewed = [] }: ChoiceFieldsProps) {
  const sheet = useContext(PcSheetAdapterContext)?.sheet;
  const catalog = usePcCatalogAdapter();
  const [initial] = useState(value);
  // Feature editors receive the raw definitions. A held answer stays selectable when editing its own award.
  const sources = owner && sheet ? pcHeldFeatSources(owner, sheet.build) : [];
  const details = catalog?.useDetails(sources);
  // The owner is the saved copy of the feature being edited: a new copy, or a plan's own choices, were asked by the preview (09-R4).
  const asked = owner && sheet && feature && !node
    ? askedSubstitutes(owner, { build: sheet.build, characterLevel: pcTotalLevel(sheet.build), classId: feature?.classId, featureId: feature?.id }, listed)
    : { choices: listed, review: [...reviewed] };
  // A held feature asks only what its selected spell package, or other alternative, holds. The alternative is the stored answer's
  // ID, never its label; one that is not answered asks none of its group's choices (the stops ask the group first).
  const stored = owner?.metadata.groups?.length && sheet && feature && !node ? sheet.build.features.find(entry => entry.id === feature.id)?.choices : undefined;
  const selected = owner && stored ? pcSelectedBranches(owner, [], stored) : undefined;
  const inSelectedPackage = (choice: PcCatalogChoice) => {
    const branch = owner && selected ? pcChoiceBranch(owner, choice) : undefined;
    return !branch || selected?.get(branch.groupId) === branch.alternativeId;
  };
  const definitions = asked.choices.filter(inSelectedPackage);
  const eligible = (choice: PcCatalogChoice): PcCatalogChoice => {
    // Two training substitutes never take the same value: what the other holds is left out of this list.
    if (choice.kind === "proficiency" && choice.substituteFor) {
      const taken = new Set(definitions.filter(other => other.key !== choice.key && other.kind === "proficiency" && other.substituteFor)
        .flatMap(other => value[other.key]?.picks.map(pick => pick.key) ?? []));
      return { ...choice, values: choice.values.filter(entry => !taken.has(entry.value)) };
    }
    if (!sheet || choice.kind !== "ability") return choice;
    if (choice.key === "dragonmark-ability" && owner && choice.values.length > 1) {
      const choices = pcAcquireChoices(owner, { build: sheet.build, characterLevel: pcTotalLevel(sheet.build), options: details?.options });
      return choices.find(entry => entry.key === choice.key) ?? choice;
    }
    if (choice.linkedSave !== "untrained") return choice;
    const original = initial[choice.key];
    return { ...choice, values: choice.values.filter(entry => !pcHoldsTraining(sheet.build, "save", entry.value)
      || (!original?.dirty && original?.picks.some(pick => pick.key === entry.value))) };
  };
  // Held editors expose the reached node but save the feature directly. Overlay only its edited answers.
  const build = proposed ?? sheet?.build;
  const context = build && node && !proposed ? {
    ...build,
    features: build.features.map(entry => entry.id === feature?.id
      ? { ...entry, choices: choicesFromDrafts(definitions, value, entry.choices).choices } : entry),
  } : build;
  if (definitions.length === 0) return null;
  return (
    <div className={styles.choices}>
      {definitions.map(definition => {
        const error = errors[definition.key];
        const count = "count" in definition ? definition.count : undefined;
        return (
          <fieldset key={definition.key} className={styles.fieldset} aria-invalid={error ? true : undefined}>
            <legend>
              {definition.label}
              {count !== undefined && <span className={styles.muted}> · choose {count}</span>}
              {definition.level !== undefined && <span className={styles.muted}> · level {definition.level}</span>}
              {asked.review.includes(definition.key) && <span className={styles.muted}> · needs review</span>}
            </legend>
            {asked.review.includes(definition.key) && (
              <p className={styles.muted}>The character no longer holds the training this replaces. The pick stays until you change or clear it.</p>
            )}
            <ChoiceChooser
              definition={eligible(definition)}
              draft={value[definition.key] ?? { picks: [] }}
              onChange={(draft: ChoiceDraft) => onChange({ ...value, [definition.key]: { ...draft, dirty: true } })}
              error={error}
              scores={scores}
              owner={owner}
              classId={context && node && nodeClassId(context, node)}
              eligibility={context && (node ? choiceEligibility(context, node, definition) : eligibilityDraft(context))}
              taken={context && node && takenAnswers(context, node, definition)}
              // A kept pick whose trigger is gone is left as it is until the trigger returns (policy 1): no replacement.
              disabled={asked.review.includes(definition.key)}
              // The chooser leaves the choice's own picks out of what reads as held, so a saved pick being changed stays pickable
              // while every other value is still checked against the build.
              build={sheet?.build}
              saved={initial[definition.key]?.picks}
            />
          </fieldset>
        );
      })}
    </div>
  );
}
