import type { PcBuild, PcFeatureGrant, PcGrantId } from "shared/DTO/pcSheets/types.js";
import { usePcSheetAdapter } from "../adapter.js";
import { GrantPreview } from "./GrantPreview.js";
import { PlayChooser } from "./PlayChooser.js";
import { grantsInAttacks } from "./playEntries.js";
import { SheetPreview } from "./SheetPreview.js";
import styles from "./PlayTab.module.css";

/** Species and background traits never appear on Play; the Features tab keeps them. */
const PLAY_CATEGORIES: PcFeatureGrant["category"][] = ["class", "subclass", "feat", "item", "other"];

const GROUPS: { label: string; categories: PcFeatureGrant["category"][] }[] = [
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

export const playEligible = (grant: PcFeatureGrant) => PLAY_CATEGORIES.includes(grant.category);

/**
 * Whether Play suggests a grant when the player has not chosen. Leaves out what the header or another
 * module already shows: identity-only entries ("Wizard", "Diviner"), timed entries and those an attack
 * stands for (listed under Actions), spellcasting and class spell lists (Spells tab) and Ability Score Improvement (in the scores).
 */
export function playSuggested(grant: PcFeatureGrant, build: PcBuild): boolean {
  if (!playEligible(grant) || grant.timing || grantsInAttacks(build).has(grant.id)) return false;
  const name = grant.name.trim().toLowerCase();
  const identities = build.classes.flatMap(entry => [entry.origin.name, entry.subclass?.name])
    .filter((value): value is string => !!value)
    .map(value => value.trim().toLowerCase());
  if (identities.includes(name) || COVERED_NAMES.has(name) || PLACEHOLDER.test(name)) return false;
  // A class or subclass spell list ("Oath of Devotion Spells") is read on Spells; a feat that grants
  // spells (Magic Initiate) is still the player's own pick and stays suggested.
  if (grant.category !== "class" && grant.category !== "subclass") return true;
  return (!/ spells$/.test(name) || SPELL_MECHANICS.has(name)) && !build.spellSources.some(source => source.grantId === grant.id);
}

/** `pinned` is the player's choice when set (true shows, false hides); otherwise the suggestion. */
export const playShown = (grant: PcFeatureGrant, build: PcBuild) =>
  playEligible(grant) && (grant.pinned ?? playSuggested(grant, build));

/** The build with each eligible grant's `pinned` set only where the choice differs from the suggestion. */
export function withPlayChoices(build: PcBuild, shown: ReadonlySet<string>): PcBuild {
  return {
    ...build,
    features: build.features.map(grant => {
      if (!playEligible(grant)) return grant;
      const want = shown.has(grant.id);
      const next = { ...grant };
      if (want === playSuggested(grant, build)) delete next.pinned;
      else next.pinned = want;
      return next;
    }),
  };
}

type PlayFeaturesProps = {
  /** Every acquired grant: structured features, then legacy stat-block rows. */
  grants: PcFeatureGrant[];
  onOpenInFeatures?: (grantId: PcGrantId) => void;
};

/** Grants the player keeps in sight on Play; the chooser decides which (structured grants only). */
export function usePlayFeatures(grants: PcFeatureGrant[]): PcFeatureGrant[] {
  const { sheet } = usePcSheetAdapter();
  const structured = new Set(sheet.build.features.map(grant => grant.id));
  return grants.filter(grant => structured.has(grant.id)
    ? playShown(grant, sheet.build)
    : playEligible(grant) && !grant.timing);
}

/** Picks which structured grants Play keeps in sight. */
export function ChooseFeatures() {
  const { sheet } = usePcSheetAdapter();
  const { build } = sheet;
  const inAttacks = grantsInAttacks(build);
  return (
    <PlayChooser
      noun="features"
      note="Species and background stay in Features."
      empty="No class, feat, item or custom features yet."
      groups={GROUPS.map(group => ({
        label: group.label,
        entries: build.features.filter(grant => group.categories.includes(grant.category)).map(grant => ({
          key: grant.id,
          label: grant.name,
          hint: grant.timing || inAttacks.has(grant.id) ? "in Actions" : undefined,
          suggested: playSuggested(grant, build),
          shown: playShown(grant, build),
        })),
      }))}
      apply={withPlayChoices}
    />
  );
}

/** The chosen grants as preview chips, in category order. */
export function PlayFeatureChips({ grants, onOpenInFeatures }: PlayFeaturesProps) {
  const shown = usePlayFeatures(grants);
  if (shown.length === 0) return <p className={styles.muted}>No features chosen for Play.</p>;
  const order = (grant: PcFeatureGrant) => GROUPS.findIndex(group => group.categories.includes(grant.category));
  const sorted = [...shown].sort((a, b) => order(a) - order(b));
  return (
    <ul className={styles.nameList}>
      {sorted.map(grant => (
        <li key={grant.id} className={styles.nameChip} data-category={grant.category}>
          <SheetPreview
            label={grant.name}
            closeLabel={`Close ${grant.name}`}
            preview={<GrantPreview grant={grant} onOpenInFeatures={onOpenInFeatures} />}
          >
            {grant.name}
          </SheetPreview>
        </li>
      ))}
    </ul>
  );
}
