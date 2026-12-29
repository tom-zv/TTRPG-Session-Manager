import { activeWizardForm } from "shared/domain/encounters/dnd5e/pcWizard/shape.js";
import { Button } from "src/components/Button/Button.js";
import { ignoreHeldEnter } from "../play/ReactionUse.js";
import { Group } from "../wizard/controls.js";
import type { FactionPanel } from "./Training.js";

export function EarthenRing({ panel }: { panel: FactionPanel }) {
  const { sheet, standing: { tier }, locked, run } = panel;
  const charges = sheet.play.warcraftRenown?.earthenCharm;
  const reason = sheet.calculated.untrainedArmor?.reason ?? (activeWizardForm(sheet.build, sheet.play) ? "Unavailable in Beast form." : undefined);
  return <>
    {tier >= 1 && <p>Elementals uncorrupted by the Old Gods are Friendly to you.</p>}
    {tier >= 2 && <>
      <p>Use the Eastern and Western Earthshrine portals for free.</p>
      <Group title={"Charm of the Earthen Ring · " + (charges ?? 0) + " / 3 charges"}>
        <p>Finish a Long Rest in an Earthen Ring sanctuary to gain a new Charm. It ends after 7 days, at 0 charges or below 10 Renown.</p>
        {charges && <>
          <p>Summon Elemental · Action · 1 charge · Concentration up to 1 hour. No spell slot or components.
            Resolve the spell level, Elemental Spirit and Concentration at the table.</p>
          {reason && <p>{reason}</p>}
          <Button disabled={locked || !!reason} onKeyDown={ignoreHeldEnter}
            onClick={() => void run({ kind: "summonElemental" }, "Summon Elemental cast.")}>
            Cast Summon Elemental
          </Button>
          <Button variant="ghost" size="sm" disabled={locked} onKeyDown={ignoreHeldEnter}
            onClick={() => void run({ kind: "endEarthenCharm" }, "Charm ended.")}>
            7 days passed · end the Charm
          </Button>
        </>}
      </Group>
    </>}
    {tier >= 3 && <p>Blessing of the Earthen Ring · Magic action · once until dawn. Summon an Air, Earth, Fire or Water Elemental
      in an empty space within 30 feet. It obeys you and acts immediately after you on your Initiative. It vanishes after 1 hour,
      on death or when you dismiss it as a Bonus Action.</p>}
    {tier >= 4 && <p>Blessing of the Farseer · Gain the benefits of a Ring of Elemental Command for one Elemental Plane.
      You can change the plane after a Long Rest.</p>}
  </>;
}
