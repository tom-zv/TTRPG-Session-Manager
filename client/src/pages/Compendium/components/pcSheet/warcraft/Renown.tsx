import { useRef, useState } from "react";
import type { WarcraftAction, WarcraftFaction } from "shared/DTO/pcSheets/warcraft.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { hasRenownClass, warcraftSetting } from "shared/domain/encounters/dnd5e/pcWarcraft/identity.js";
import { factions, renown } from "shared/domain/encounters/dnd5e/pcWarcraft/renown.js";
import { rarities } from "shared/domain/encounters/dnd5e/pcWarcraft/arcana.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import { Check, Group, NumberField } from "../wizard/controls.js";
import { Training, type FactionPanel } from "./Training.js";
import { Cenarion } from "./Cenarion.js";
import { EarthenRing } from "./EarthenRing.js";
import { KirinTor } from "./KirinTor.js";
import styles from "../wizard/Wizard.module.css";

/** PHB classes can be chosen in Azeroth. Keep the setting switch with identity, away from ordinary Play. */
export function WarcraftCampaign() {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  if (!context.capabilities.editBuild || !canRun(context, "warcraft") || !hasRenownClass(sheet.build) || warcraftSetting(sheet.build)) return null;
  return <>
    <Check checked={!!sheet.play.warcraftRenown?.optedIn} disabled={command.locked} onChange={enable => void command.submit({
      kind: "warcraft", action: { kind: enable ? "enable" : "disable" }, expected: { build: sheet.revisions.build, play: sheet.revisions.play },
    })}>World of Warcraft campaign · track class Renown in Play</Check>
    <CommandNote command={command} />
  </>;
}

const classNames = { kirin: "Wizard", cenarion: "Druid", earthen: "Shaman" };

function Standing({ panel, faction }: { panel: FactionPanel; faction: WarcraftFaction }) {
  const { locked, run, standing: { held, base, score, tier, title, discount } } = panel;
  const [value, set] = useState(score);
  const valid = Number.isInteger(value) && value !== score && value >= 0 && value <= PC_LIMITS.amount;
  return <Group title={factions[faction] + " · " + title}>
    <div className={styles.row}>
      <NumberField label="Renown Score" value={value} onChange={set} max={PC_LIMITS.amount} />
      <Button disabled={locked || !valid} onClick={() => void run({ kind: "score", faction, score: value }, "Renown updated.")}>Save score</Button>
    </div>
    <p>{held ? classNames[faction] + " +3" : "Class +0"}{base > (held ? 3 : 0) && " · Bastion +1"}
      {" · Other " + (score >= base ? "+" : "") + (score - base)}</p>
    {tier < 4 && <p>Next tier at {[3, 10, 25, 50][tier]} Renown.</p>}
    {tier > 0 && <p>Faction members are Friendly by default.</p>}
    {discount > 0 && <p>{discount}% off at faction merchants for Player’s Handbook equipment and magic items up to {rarities[tier - 1]}.</p>}
  </Group>;
}

const order: WarcraftFaction[] = ["kirin", "cenarion", "earthen"];

export function Renown() {
  const { sheet, context, inGrave } = usePcSheetAdapter();
  const command = useCommand();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, display] = useState(false);
  const [choice, choose] = useState<WarcraftFaction>("kirin");
  const [notice, report] = useState("");
  if (inGrave || !canRun(context, "warcraft") || !warcraftSetting(sheet.build, sheet.play)) return null;
  const entries = order.map(faction => ({ faction, standing: renown(sheet.build, sheet.play, faction) })).filter(row => row.standing.enabled);
  if (!entries.length) return null;
  const { faction, standing } = entries.find(row => row.faction === choice) ?? entries[0];
  const run = async (action: WarcraftAction, description: string) => {
    report("");
    const outcome = await command.submit({ kind: "warcraft", action, expected: { build: sheet.revisions.build, play: sheet.revisions.play } },
      { describe: () => description });
    if (outcome?.kind !== "ok") return false;
    report(description);
    return true;
  };
  const panel = { sheet, standing, run, locked: command.locked };
  const { charm, earthenCharm } = sheet.play.warcraftRenown ?? {};
  const close = () => { display(false); command.dismiss(); report(""); };
  return <>
    <Button size="sm" ref={anchor} style={{ whiteSpace: "normal" }} aria-haspopup="dialog" onClick={() => display(true)}>
      Renown{entries.map(row => " · " + factions[row.faction] + " " + row.standing.score)}
      {charm && (earthenCharm ? " · Restoration Charm " : " · Charm ") + charm}
      {earthenCharm && " · Earthen Ring Charm " + earthenCharm}
    </Button>
    {open && <Dialog isOpen title="Warcraft Renown" onClose={close} returnFocusRef={anchor} keepScrollOnReturn>
      <div className={styles.dialog}>
        {entries.length > 1 && <div role="group" aria-label="Faction" className={styles.row}>
          {entries.map(row => <Button key={row.faction} aria-pressed={row.faction === faction} size="sm"
            variant={row.faction === faction ? "primary" : "secondary"} onClick={() => { choose(row.faction); report(""); command.dismiss(); }}>
            {factions[row.faction]} · {row.standing.score}
          </Button>)}
        </div>}
        <div className={styles.body} key={faction}>
          <Standing panel={panel} faction={faction} key={standing.score} />
          {faction === "kirin" ? <KirinTor panel={panel} /> : faction === "cenarion" ? <Cenarion panel={panel} /> : <EarthenRing panel={panel} />}
          <Training panel={panel} faction={faction} />
        </div>
        <div className={styles.footer}>
          <div role="status">{command.note ? <CommandNote command={command} /> : command.pending ? "Saving…" : notice}</div>
          <Button onClick={close}>Done</Button>
        </div>
      </div>
    </Dialog>}
  </>;
}
