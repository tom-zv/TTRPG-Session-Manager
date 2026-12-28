import { Button } from "src/components/Button/Button.js";
import { isCounter, paidCast } from "shared/domain/encounters/dnd5e/pcWizard/cast.js";
import { wizardTradition, type WizardTradition } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { type WizardPanel, Group } from "./controls.js";
import { Abjurer, Diviner, Evoker, Illusionist } from "./Schools.js";
import { Conjurer, Enchanter, Necromancer } from "./Arcana.js";
import { Transmuter } from "./Transmuter.js";
import { Bladesinger, WarMagic, Chronurgy, Graviturgy, Scribes } from "./OtherTraditions.js";
import styles from "./Wizard.module.css";

const panels = {
  abjurer: Abjurer, diviner: Diviner, evoker: Evoker, illusionist: Illusionist, bladesinger: Bladesinger,
  conjurer: Conjurer, enchanter: Enchanter, necromancer: Necromancer, transmuter: Transmuter,
  war: WarMagic, chronurgy: Chronurgy, graviturgy: Graviturgy, scribes: Scribes,
} satisfies Record<WizardTradition, (props: { panel: WizardPanel }) => React.ReactNode>;

function ResolveCast({ panel }: { panel: WizardPanel }) {
  const { state, sheet, has, locked, run } = panel;
  const cast = state.cast;
  const spell = sheet.calculated.spells.find(row => row.id === cast?.spell);
  if (!cast || !spell || !isCounter(spell) || cast.resolved) return null;
  const refund = has("spellBreaker") && paidCast(sheet, state);
  const gain = has("surge");
  if (!refund && !gain) return null;
  return <Group title={"Did " + spell.name + " stop the spell?"}>
    <div className={styles.row}>
      <Button disabled={locked} onClick={() => void run({ kind: "resolveSpell", stopped: true }, spell.name + " stopped the spell.")}>
        {gain ? "Yes · gain a surge up to your limit" : "Yes · keep slot spent"}
      </Button>
      <Button disabled={locked} onClick={() => void run({ kind: "resolveSpell", stopped: false }, refund ? "Slot restored." : "No surge gained.")}>
        {refund ? "No · restore level " + cast.rank + " slot" : "No · no surge"}
      </Button>
    </div>
  </Group>;
}

export function Tradition({ panel }: { panel: WizardPanel }) {
  const { entry, state, run, locked } = panel;
  const key = wizardTradition(entry);
  if (!key) return null;
  const Powers = panels[key];
  return <>
    <ResolveCast panel={panel} />
    {state.usedThisTurn && <div className={styles.row}>
      <span>{state.usedThisTurn === "portent" ? "Portent" : "Power Surge"} used this turn.</span>
      <Button disabled={locked} onClick={() => void run({ kind: "nextTurn" }, "Ready on the next turn.")}>Next turn</Button>
    </div>}
    <Powers panel={panel} />
  </>;
}
