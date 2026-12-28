import { useState } from "react";
import type { RestorationSpell } from "shared/DTO/pcSheets/warcraft.js";
import { endsWithCharm } from "shared/domain/encounters/dnd5e/pcWarcraft/renown.js";
import { payForWriting } from "shared/domain/encounters/dnd5e/pcWizard/writing.js";
import { activeWizardForm } from "shared/domain/encounters/dnd5e/pcWizard/shape.js";
import { Button } from "src/components/Button/Button.js";
import { Check, Group } from "../wizard/controls.js";
import { ignoreHeldEnter } from "../play/ReactionUse.js";
import type { FactionPanel } from "./Training.js";
import styles from "../wizard/Wizard.module.css";

function Restoration({ panel, spell }: { panel: FactionPanel; spell: RestorationSpell }) {
  const { sheet, locked, run } = panel;
  const [target, select] = useState("");
  const greater = spell === "greater";
  const cost = greater ? 2 : 1;
  const charges = sheet.play.warcraftRenown?.charm ?? 0;
  const allowed = endsWithCharm[spell];
  const name = greater ? "Greater Restoration" : "Lesser Restoration";
  const reason = sheet.calculated.untrainedArmor?.reason ?? (activeWizardForm(sheet.build, sheet.play) ? "Unavailable in Beast form." : undefined);
  const persistent = sheet.context.authority.kind === "persistent";
  const conditions = persistent ? sheet.play.conditions.filter(row => allowed.some(name => row.name.trim().toLowerCase() === name.toLowerCase())) : [];
  const exhaustion = persistent && greater && !!sheet.play.exhaustion && !sheet.play.wizards?.some(row => (row.future ?? 0) >= sheet.play.exhaustion);
  const condition = conditions.find(row => target === "end-" + row.id);
  const selected = condition || (exhaustion && target === "exhaustion");
  return <details className={styles.disclosure}>
    <summary>{name} · {greater ? "Action · 2 charges" : "Bonus Action · 1 charge"}</summary>
    <div className={styles.stack}>
      <p>{greater ? "End one curse, Charmed, Petrified, an ability score or maximum HP reduction, or remove one Exhaustion level."
        : "End Blinded, Deafened, Paralyzed or Poisoned."}</p>
      {(exhaustion || conditions.length > 0) && <label className={styles.stack}>Apply to
        <select value={selected ? target : ""} onChange={event => select(event.target.value)}>
          <option value="">Resolve at the table</option>
          {exhaustion && <option value="exhaustion">Me · remove 1 Exhaustion</option>}
          {conditions.map(row => <option key={row.id} value={"end-" + row.id}>Me · end {row.name}{row.source && " · " + row.source}</option>)}
        </select>
      </label>}
      {!selected && <p>Apply the effect to the touched creature{persistent ? "" : " on the board"}.</p>}
      {reason && <p>{reason}</p>}
      <Button disabled={locked || !!reason || charges < cost} onKeyDown={ignoreHeldEnter}
        onClick={() => void run({ kind: "restoration", spell, ...(condition && { conditionId: condition.id }),
          ...(exhaustion && target === "exhaustion" && { exhaustion: true }) }, name + " cast.")}>
        Cast {name}
      </Button>
    </div>
  </details>;
}

export function Cenarion({ panel }: { panel: FactionPanel }) {
  const { sheet, standing: { tier }, locked, run } = panel;
  const [purse, pay] = useState(false);
  const short = purse && !payForWriting(sheet.play, 2_000, "purse");
  const { charm, mount, lastRestoration } = sheet.play.warcraftRenown ?? {};
  return <>
    {(tier >= 2 || charm || lastRestoration) && <Group title={"Charm of Restoration · " + (charm ?? 0) + " / 3 charges"}>
      {tier >= 2 && <p>Select the Cenarion sanctuary when finishing a Long Rest to receive the Charm.</p>}
      {charm ? <>
        <p>Touch · no spell slot or components. The Charm vanishes with the last charge.</p>
        <Restoration panel={panel} spell="lesser" />
        <Restoration panel={panel} spell="greater" />
      </> : lastRestoration && <p>The Charm vanished after {lastRestoration === "greater" ? "Greater" : "Lesser"} Restoration.</p>}
    </Group>}
    {tier >= 3 && <p>Wildguard Blessing · Advantage on saving throws against spells.</p>}
    {(mount || tier >= 4) && <Group title={tier >= 4 ? "Guardian of Cenarius" : "War hippogryph"}>
      {mount ? <p>{tier >= 4 ? "Your Cenarion war hippogryph obeys you. Use the Hippogriff stat block."
        : "You lost the title. Your mount no longer obeys you while Renown is below 50."}</p> : <>
        <Check checked={purse} onChange={pay}>Pay 2,000 GP from my coins</Check>
        {short && <p role="status">You need 2,000 GP. Add coins in Gear or arrange separate payment.</p>}
        <Button disabled={locked || short} onKeyDown={ignoreHeldEnter} onClick={() => void run({ kind: "mount", payment: purse ? "purse" : "paid" }, "Mount purchased.")}>
          Buy war hippogryph · 2,000 GP{!purse && " · paid separately"}
        </Button>
      </>}
    </Group>}
  </>;
}
