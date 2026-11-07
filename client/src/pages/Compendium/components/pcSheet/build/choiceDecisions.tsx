import type { PcCatalogChoice } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility } from "shared/DTO/pcSheets/types.js";
import type { AcquireAnswers, AcquireNode, AcquirePreview } from "../features/acquireDraft.js";
import type { ChoiceDraft } from "../features/choosers/draft.js";
import { ChoiceChooser } from "../features/choosers/ChoiceChooser.js";
import type { StopDecision } from "./BuildShell.js";

type ChoiceDecisionsOptions = {
  preview: AcquirePreview;
  answers: AcquireAnswers;
  onAnswers: (next: AcquireAnswers) => void;
  /**
   * Which choices become decisions (all of a node's current choices by default; `earlier` marks one
   * left over from an earlier level).
   */
  keep?: (choice: PcCatalogChoice, node: AcquireNode, earlier: boolean) => boolean;
  /** The character's scores before the increases, for the ability tiles. */
  scores?: Partial<Record<PcAbility, number>>;
  /** Ability choices offer all six abilities. */
  anyAbility?: (choice: PcCatalogChoice, node: AcquireNode) => boolean;
  /** Spells the character holds, by ID, not offered again. */
  heldSpells?: readonly number[];
  disabled?: boolean;
};

const ABILITY_NAMES: Record<string, string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};

/** The choice's picks in words, and whether it is answered in full. */
export function describeAnswer(choice: PcCatalogChoice, draft: ChoiceDraft | undefined): { text: string; done: boolean } {
  const none = { text: "Not chosen", done: false };
  if (!draft) return none;
  if (choice.kind === "manual") {
    const text = draft.text?.trim() ?? "";
    return text ? { text, done: true } : none;
  }
  if (choice.kind === "weightedAbility") {
    const weights = choice.distributions[Math.min(draft.distribution ?? 0, choice.distributions.length - 1)];
    const placed = weights.flatMap((weight, index) => {
      const key = draft.weighted?.[index];
      return key ? [`${choice.values.find(value => value.value === key)?.label ?? ABILITY_NAMES[key] ?? key} +${weight}`] : [];
    });
    return placed.length === 0 ? none : { text: placed.join(", "), done: placed.length === weights.length };
  }
  if (draft.picks.length === 0) return none;
  const labels = draft.picks.map(pick => pick.label).join(", ");
  return {
    text: choice.count > 1 ? `${labels} · ${draft.picks.length} of ${choice.count}` : labels,
    done: draft.picks.length >= choice.count,
  };
}

/**
 * One decision per choice of an acquire preview, so a choice is drawn once: the row says what was
 * chosen, and its panel holds that choice's chooser and nothing else. What the stop adds as a whole
 * is the summary's, not the panel's.
 */
export function choiceDecisions({ preview, answers, onAnswers, keep = (_choice, _node, earlier) => !earlier, scores, anyAbility, heldSpells, disabled }: ChoiceDecisionsOptions): StopDecision[] {
  return preview.nodes.flatMap(node => {
    const draw = (choices: PcCatalogChoice[], earlier: boolean) => choices.filter(choice => keep(choice, node, earlier)).map((choice): StopDecision => {
      const draft = node.drafts[choice.key];
      const answer = describeAnswer(choice, draft);
      return {
        key: `${node.id}:${choice.key}`,
        label: choice.label,
        note: node.option.name,
        answer: answer.text,
        state: answer.done ? "done" : "open",
        workspace: (
          <ChoiceChooser
            definition={choice}
            draft={draft ?? { picks: [] }}
            onChange={next => onAnswers({ ...answers, choices: { ...answers.choices, [node.id]: { ...node.drafts, [choice.key]: next } } })}
            error={node.errors[choice.key]}
            scores={scores}
            anyAbility={anyAbility?.(choice, node)}
            heldSpells={heldSpells}
            disabled={disabled}
          />
        ),
      };
    });
    return [...draw(node.choices, false), ...draw(node.earlierChoices, true)];
  });
}
