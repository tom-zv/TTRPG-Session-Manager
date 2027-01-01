import { useId, useState } from "react";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { WizardBeastChoice, WizardCasting } from "shared/DTO/pcSheets/wizard.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { RichText } from "../../RichText/RichText.js";
import { activeWizardForm } from "shared/domain/encounters/dnd5e/pcWizard/shape.js";
import { Group, type WizardPanel } from "./controls.js";
import styles from "./Wizard.module.css";

const rating = (value: number) => value > 0 && value < 1 ? "1/" + (1 / value) : value;
const movement = (beast: Pick<WizardBeastChoice, "speeds">) => Object.entries(beast.speeds)
  .filter(([, value]) => value > 0).map(([kind, value]) => kind + " " + value + " ft.").join(", ");

export function ShapeChoice({ sheet, value, choose, uses }: {
  sheet: PcSheet; value: WizardCasting["shape"]; choose: (shape: WizardCasting["shape"]) => void; uses: number;
}) {
  const [query, setQuery] = useState("");
  const [pending, select] = useState<number>();
  const grant = useId();
  const { wizardBoard } = usePcSheetAdapter();
  const choices = sheet.wizardBeasts ?? [];
  const matching = choices.filter(beast => (beast.name + " " + beast.source).toLowerCase().includes(query.trim().toLowerCase()));
  const current = choices.find(beast => beast.id === (pending ?? value?.beastId));
  const hp = sheet.vitals.tempHp;
  if (!uses) return <p>Shape-Shifter is spent until a Long Rest. The free casting is tracked separately.</p>;
  if (sheet.context.authority.kind !== "persistent" && !wizardBoard) return <p>Open this character on the encounter board to use Shape-Shifter.</p>;
  if (sheet.context.authority.kind === "live" && sheet.context.authority.combat.isConcentrating) {
    return <p>End your current Concentration on the board before using Shape-Shifter.</p>;
  }
  if (!choices.length) return <p>Shape-Shifter needs a visible, imported Beast of CR {sheet.calculated.level} or less.</p>;
  return <div className={styles.stack}>
    <p>Shape-Shifter · target yourself, retain class features and mental abilities. Concentration, up to 1 hour.</p>
    {choices.length > 8 && <input type="search" aria-label="Find a Beast" placeholder="Filter by Beast or book" value={query}
      onChange={event => { setQuery(event.target.value); select(undefined); choose(undefined); }} />}
    <label className={styles.field}>Beast form · CR up to {sheet.calculated.level}
      <select value={current?.id ?? ""} onChange={event => {
        const id = Number(event.target.value);
        select(id || undefined);
        choose(id && !hp ? { beastId: id } : undefined);
      }}>
        <option value="">Do not modify Polymorph</option>
        {matching.map(beast => <option key={beast.id} value={beast.id}>
          {beast.name} ({beast.source}) · CR {rating(beast.cr)} · {beast.hp} HP
        </option>)}
      </select>
    </label>
    {current && <>
      <p>{current.size} · AC {current.ac} · {movement(current)} · equipment melds into the form.</p>
      {hp ? <Group title="Choose one Temporary HP grant">
        <label className={styles.check}>
          <input type="radio" name={grant} checked={!!value?.keepTemp} onChange={() => choose({ beastId: current.id, keepTemp: true })} />
          Keep {hp} existing Temporary HP
        </label>
        <label className={styles.check}>
          <input type="radio" name={grant} checked={!!value && !value.keepTemp} onChange={() => choose({ beastId: current.id })} />
          Replace with {current.hp} Temporary HP from Polymorph
        </label>
      </Group> : <p>Gain {current.hp} Temporary HP.</p>}
      <p>Temporary HP left when it ends will vanish.</p>
    </>}
  </div>;
}

export function ShapeShifter({ panel }: { panel: WizardPanel }) {
  const { pool, locked, run, sheet } = panel;
  const form = activeWizardForm(sheet.build, sheet.play);
  const { wizardBoard } = usePcSheetAdapter();
  const needsBoard = !wizardBoard && sheet.context.authority.kind !== "persistent";
  return <Group title={form ? "Shape-Shifter · " + form.beast.name : "Shape-Shifter"}>
    {form ? <>
      <p>{form.beast.source} · CR {rating(form.beast.cr)} · AC {sheet.calculated.ac.total} · {movement(sheet.calculated)}</p>
      <p>Retain mental scores, memories, speech, proficiencies, class features and feats. Gear is melded. Cast only Transmutations without priced or consumed materials.</p>
      <p>Concentration · up to 1 hour. The form ends when you have no Temporary HP left or are Incapacitated.{sheet.context.authority.kind === "live" && " The board then says that Polymorph is over."}</p>
      {needsBoard && <p>Use the encounter board to end this spell.</p>}
      <Button disabled={locked || needsBoard} onClick={() => void run({ kind: "endShape" }, "Shape-Shifter ended.")}>
        End form · lose {sheet.vitals.tempHp} Temporary HP
      </Button>
      {[...form.beast.traits ?? [], ...form.beast.actions ?? []].map((action, i) => <details key={i} className={styles.disclosure}>
        <summary><RichText inline text={action.name} /></summary>
        <p><RichText inline text={action.description} /></p>
      </details>)}
    </> : <p>{pool("shapeShifter")?.current ? "Choose a Beast in Wizard options when casting Polymorph on yourself." : "Modification spent until Long Rest."} The free casting has its own use.</p>}
  </Group>;
}
