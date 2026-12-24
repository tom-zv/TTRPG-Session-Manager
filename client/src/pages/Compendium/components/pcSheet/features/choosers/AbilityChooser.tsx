import { useId, useRef } from "react";
import type { PcCatalogChoice } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility } from "shared/DTO/pcSheets/types.js";
import { pcWastingPlacements } from "shared/domain/encounters/dnd5e/pcAcquire/scores.js";
import { ABILITY_KEYS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { fillAll, movableSlot, nextSlot, pressAbility } from "./abilityPlacement.js";
import { pressPick, type ChoiceDraft } from "./draft.js";
import styles from "./Choosers.module.css";

const NAMES: Record<PcAbility, string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};

type FiniteDefinition = Extract<PcCatalogChoice, { kind: "ability" | "skill" | "proficiency" | "expertise" }>;
type AbilityDefinition = Extract<PcCatalogChoice, { kind: "weightedAbility" }> | FiniteDefinition;

type AbilityChooserProps = {
  definition: AbilityDefinition;
  draft: ChoiceDraft;
  onChange: (draft: ChoiceDraft) => void;
  /** The character's scores before the increase, to show what each becomes. */
  scores?: Partial<Record<PcAbility, number>>;
  /** Offers all six abilities, not only the ones the choice lists (a customized background). */
  anyAbility?: boolean;
  disabled?: boolean;
};

const signed = (weight: number) => `+${weight}`;

/**
 * The six abilities as pressable tiles in rule order. Increases with weights (+2 / +1) are placed by
 * pressing: the first press takes the largest weight, a placed tile gives its weight back. Abilities
 * the choice does not list show as unavailable, so the rule ("three abilities") can be read.
 */
export function AbilityChooser({ definition, draft, onChange, scores, anyAbility = false, disabled = false }: AbilityChooserProps) {
  const reasonId = useId();
  // The ability pressed last: the weight that moves when another ability is pressed with every weight placed.
  const lastPlaced = useRef<string | undefined>(undefined);
  const weightedDefinition = definition.kind === "weightedAbility" ? definition : undefined;
  const plain = definition.kind === "weightedAbility" ? undefined : definition;
  const weighted = weightedDefinition !== undefined;
  const listed = new Set<string>(definition.values.map(value => value.value));
  const labels = new Map(definition.values.map(value => [value.value, value.label]));
  const offered = ABILITY_KEYS.filter(key => anyAbility || listed.has(key));

  // Weighted: slots by weight, the first distribution preselected. Plain: `count` slots without a weight.
  const distribution = weightedDefinition ? Math.min(draft.distribution ?? 0, weightedDefinition.distributions.length - 1) : 0;
  const weights = weightedDefinition ? weightedDefinition.distributions[distribution] : Array.from({ length: plain?.count ?? 0 }, () => 0);
  const placed = weighted ? weights.map((_, index) => draft.weighted?.[index] ?? "") : draft.picks.map(pick => pick.key);
  const amount = plain?.amount;

  const emit = (next: ChoiceDraft) => onChange({ ...next, dirty: true });
  // No placement fits whole: these waste the fewest points, and only they can be made past the maximum. The server
  // judges a customized background's increases as one that must fit.
  const wasting = weightedDefinition && !anyAbility ? pcWastingPlacements(weightedDefinition, weights, scores ?? {}) : [];
  const wastes = (placement: readonly string[]) => wasting.some(best => placement.every((ability, index) => !ability || best[index] === ability));
  const place = (ability: PcAbility) => {
    if (plain) {
      const pick = { key: ability, label: labels.get(ability) ?? NAMES[ability] };
      emit({ ...draft, picks: pressPick(draft.picks, pick, plain.count) });
      return;
    }
    const next = pressAbility(weights, placed, ability, lastPlaced.current);
    lastPlaced.current = next.includes(ability) ? ability : undefined;
    emit({ ...draft, distribution, weighted: next });
  };
  const chooseDistribution = (index: number) => {
    const next = weightedDefinition?.distributions[index] ?? [];
    // As many weights as abilities offered: the rule leaves no choice, so choosing it places them all.
    const placedAll = !anyAbility && next.length === offered.length ? fillAll(next, offered) : [];
    emit({ ...draft, distribution: index, weighted: placedAll });
  };

  const slotOf = (ability: string) => placed.indexOf(ability);
  const full = weighted ? nextSlot(weights, placed) === -1 : draft.picks.length >= (plain?.count ?? 0);
  const nextWeight = weighted ? weights[nextSlot(weights, placed)] : undefined;
  const result = weighted
    ? placed.map((ability, index) => (ability ? `${NAMES[ability as PcAbility] ?? ability} ${signed(weights[index])}` : "")).filter(Boolean).join(", ")
    : draft.picks.map(pick => pick.label).join(", ");
  // Every weight placed and an offered ability left: pressing it moves the latest weight there.
  const movable = weighted && full && offered.some(ability => !placed.includes(ability));
  const movedWeight = movable ? weights[movableSlot(placed, lastPlaced.current)] : undefined;
  const prompt = movedWeight !== undefined ? `${result}. Press another ability to move ${signed(movedWeight)}` : full ? result : nextWeight !== undefined ? `Place ${signed(nextWeight)}` : `${draft.picks.length} of ${plain?.count ?? 0} chosen`;

  return (
    <div className={styles.abilityChooser}>
      {weightedDefinition && weightedDefinition.distributions.length > 1 && (
        <div role="group" aria-label="Distribution" className={styles.segmented}>
          {weightedDefinition.distributions.map((entry, index) => (
            <button
              key={index}
              type="button"
              className={styles.segment}
              aria-pressed={distribution === index}
              disabled={disabled}
              onClick={() => chooseDistribution(index)}
            >
              {entry.map(signed).join(" / ")}
            </button>
          ))}
        </div>
      )}
      <ul className={styles.tiles} aria-label={definition.label}>
        {ABILITY_KEYS.map(ability => {
          const slot = slotOf(ability);
          const isPlaced = slot !== -1;
          const weight = isPlaced ? (weighted ? weights[slot] : amount) : undefined;
          const unlisted = !anyAbility && !listed.has(ability);
          const name = labels.get(ability) ?? NAMES[ability];
          const score = scores?.[ability];
          const increase = movedWeight ?? nextWeight ?? amount ?? 1;
          const over = definition.ceiling !== undefined && score !== undefined && score + increase > definition.ceiling
            && !(!isPlaced && wastes(pressAbility(weights, placed, ability, lastPlaced.current)));
          const blocked = !isPlaced && (unlisted || over || (full && !weighted && plain?.count !== 1));
          const maximum = definition.ceiling !== undefined && wastes(placed) ? definition.ceiling : 30;
          const becomes = score !== undefined && weight !== undefined ? Math.max(score, Math.min(maximum, score + weight)) : undefined;
          // The weight is in the name; so is the score, and what it becomes.
          const label = `${name}${weight ? `, ${signed(weight)}` : ""}${score !== undefined ? `, score ${score}${becomes !== undefined ? ` becomes ${becomes}` : ""}` : ""}`;
          return (
            <li key={ability}>
              <button
                type="button"
                className={styles.tile}
                aria-label={label}
                aria-pressed={isPlaced}
                aria-disabled={blocked || disabled || undefined}
                aria-describedby={unlisted ? reasonId : undefined}
                data-offered={(!unlisted && (!over || isPlaced)) || undefined}
                onClick={() => {
                  if (blocked || disabled) return;
                  place(ability);
                }}
              >
                <span className={styles.tileAbbr} aria-hidden="true">{ability.toUpperCase()}</span>
                <span className={styles.tileName}>{name}</span>
                {weight ? <span className={styles.tileWeight}>{signed(weight)}</span> : null}
                {score !== undefined && (
                  <span className={styles.tileScore}>
                    {score}
                    {becomes !== undefined && ` → ${becomes}`}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <span id={reasonId} hidden>Not offered by this choice</span>
      <p className={styles.prompt} role="status">
        {prompt}{definition.ceiling && ` · Maximum score ${definition.ceiling}`}
        {plain?.linkedSave === "untrained" && " · Choose a saving throw you lack"}
      </p>
    </div>
  );
}
