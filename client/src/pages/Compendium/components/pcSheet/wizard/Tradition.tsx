import { wizardTradition, type WizardTradition } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import type { WizardPanel } from "./controls.js";
import { Abjurer, Diviner, Evoker, Illusionist } from "./Schools.js";
import { Conjurer, Enchanter, Necromancer } from "./Arcana.js";
import { Transmuter } from "./Transmuter.js";
import { Bladesinger, WarMagic, Chronurgy, Graviturgy, Scribes } from "./OtherTraditions.js";

const panels = {
  abjurer: Abjurer, diviner: Diviner, evoker: Evoker, illusionist: Illusionist, bladesinger: Bladesinger,
  conjurer: Conjurer, enchanter: Enchanter, necromancer: Necromancer, transmuter: Transmuter,
  war: WarMagic, chronurgy: Chronurgy, graviturgy: Graviturgy, scribes: Scribes,
} satisfies Record<WizardTradition, (props: { panel: WizardPanel }) => React.ReactNode>;

export function Tradition({ panel }: { panel: WizardPanel }) {
  const key = wizardTradition(panel.entry);
  if (!key) return null;
  const Powers = panels[key];
  return <Powers panel={panel} />;
}
