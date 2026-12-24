import type { PcBuild, PcFeature, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { usePcSheetAdapter } from "../adapter.js";
import { FeaturePreview } from "./FeaturePreview.js";
import { PlayChooser } from "./PlayChooser.js";
import { featuresInAttacks } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { SheetPreview } from "./SheetPreview.js";
import styles from "./PlayTab.module.css";

/** Species and background traits never appear on Play; the Features tab keeps them. */
const PLAY_CATEGORIES: PcFeature["category"][] = ["class", "subclass", "feat", "item", "other"];

const GROUPS: { label: string; categories: PcFeature["category"][] }[] = [
  { label: "Class & subclass", categories: ["class", "subclass"] },
  { label: "Feats", categories: ["feat"] },
  { label: "Items", categories: ["item"] },
  { label: "Custom", categories: ["other"] },
];

/** Entries whose effect already lives elsewhere: the Spells tab, or the ability scores. */
const COVERED_NAMES = new Set(["spellcasting", "pact magic", "ability score improvement"]);

/** Class features called "… Spells" that are not a spell list but something the character does. */
const SPELL_MECHANICS = new Set([
  "absorb spells", "beast spells", "empowered spells", "psychic spells", "sculpt spells", "share spells", "signature spells",
]);

/** Progression markers from the class tables ("Wizard Subclass", "Subclass Feature"); they have no effect of their own. */
const PLACEHOLDER = / subclass$|^subclass feature$/;

const playEligible = (feature: PcFeature) => PLAY_CATEGORIES.includes(feature.category);

/**
 * Whether Play suggests a feature when the player has not chosen. Leaves out what the header or another
 * module already shows: identity-only entries ("Wizard", "Diviner"), timed entries and those an attack
 * stands for (listed under Actions), spellcasting and class spell lists (Spells tab) and Ability Score Improvement (in the scores).
 */
function playSuggested(feature: PcFeature, build: PcBuild): boolean {
  if (!playEligible(feature) || feature.timing || featuresInAttacks(build).has(feature.id)) return false;
  const name = feature.name.trim().toLowerCase();
  const identities = build.classes.flatMap(entry => [entry.origin.name, entry.subclass?.name])
    .filter((value): value is string => !!value)
    .map(value => value.trim().toLowerCase());
  if (identities.includes(name) || COVERED_NAMES.has(name) || PLACEHOLDER.test(name)) return false;
  // A class or subclass spell list ("Oath of Devotion Spells") is read on Spells; a feat that features
  // spells (Magic Initiate) is still the player's own pick and stays suggested.
  if (feature.category !== "class" && feature.category !== "subclass") return true;
  return (!/ spells$/.test(name) || SPELL_MECHANICS.has(name)) && !build.spellSources.some(source => source.featureId === feature.id);
}

/** `pinned` is the player's choice when set (true shows, false hides); otherwise the suggestion. */
const playShown = (feature: PcFeature, build: PcBuild) =>
  playEligible(feature) && (feature.pinned ?? playSuggested(feature, build));

/** The build with each eligible feature's `pinned` set only where the choice differs from the suggestion. */
function withPlayChoices(build: PcBuild, shown: ReadonlySet<string>): PcBuild {
  return {
    ...build,
    features: build.features.map(feature => {
      if (!playEligible(feature)) return feature;
      const want = shown.has(feature.id);
      const next = { ...feature };
      if (want === playSuggested(feature, build)) delete next.pinned;
      else next.pinned = want;
      return next;
    }),
  };
}

type PlayFeaturesProps = {
  /** Every acquired feature: structured features, then legacy stat-block rows. */
  features: PcFeature[];
  onOpenInFeatures?: (featureId: PcFeatureId) => void;
};

/** Features the player keeps in sight on Play; the chooser decides which (structured features only). */
export function usePlayFeatures(features: PcFeature[]): PcFeature[] {
  const { sheet } = usePcSheetAdapter();
  const structured = new Set(sheet.build.features.map(feature => feature.id));
  return features.filter(feature => structured.has(feature.id)
    ? playShown(feature, sheet.build)
    : playEligible(feature) && !feature.timing);
}

/** Picks which structured features Play keeps in sight. */
export function ChooseFeatures() {
  const { sheet } = usePcSheetAdapter();
  const { build } = sheet;
  const inAttacks = featuresInAttacks(build);
  return (
    <PlayChooser
      noun="features"
      note="Species and background stay in Features."
      empty="No class, feat, item or custom features yet."
      groups={GROUPS.map(group => ({
        label: group.label,
        entries: build.features.filter(feature => group.categories.includes(feature.category)).map(feature => ({
          key: feature.id,
          label: feature.name,
          hint: feature.timing || inAttacks.has(feature.id) ? "in Actions" : undefined,
          suggested: playSuggested(feature, build),
          shown: playShown(feature, build),
        })),
      }))}
      apply={withPlayChoices}
    />
  );
}

/** The chosen features as preview chips, in category order. */
export function PlayFeatureChips({ features, onOpenInFeatures }: PlayFeaturesProps) {
  const shown = usePlayFeatures(features);
  if (shown.length === 0) return <p className={styles.muted}>No features chosen for Play.</p>;
  const order = (feature: PcFeature) => GROUPS.findIndex(group => group.categories.includes(feature.category));
  const sorted = [...shown].sort((a, b) => order(a) - order(b));
  return (
    <ul className={styles.nameList}>
      {sorted.map(feature => (
        <li key={feature.id} className={styles.nameChip} data-category={feature.category}>
          <SheetPreview
            label={feature.name}
            closeLabel={`Close ${feature.name}`}
            preview={<FeaturePreview feature={feature} onOpenInFeatures={onOpenInFeatures} />}
          >
            {feature.name}
          </SheetPreview>
        </li>
      ))}
    </ul>
  );
}
