import { useRef, useState } from "react";
import { FiCheck, FiRotateCcw, FiSliders } from "react-icons/fi";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { ActionMenu } from "src/pages/Compendium/components/ActionMenu/ActionMenu.js";
import { EncounterSettingsPanel } from "../LiveEncounter/EncounterSettingsPanel.js";
import type { SettingsProps } from "../LiveEncounter/useEncounterSettingsDrafts.js";
import type { LiveEncounterController } from "../LiveEncounter/useLiveEncounterController.js";
import { RowTrayHeader } from "../Shared/RowTray/RowTray.js";
import { useProposals } from "../../../api/dnd5e/encounters/query/useProposals.js";
import { LifecycleDialog } from "./LifecycleDialog.js";
import styles from "./EncounterMenu.module.css";

/** The menu's heading: what it is about, over its name, as on the combatant and group menus. */
const look = {
  menu: styles.menu, item: styles.item, itemIcon: styles.itemIcon, danger: styles.danger, rule: styles.rule,
  header: <>
    <RowTrayHeader context="This encounter" title="Encounter" />
    <hr className={styles.rule} />
  </>,
};

/**
 * The Encounter menu: Settings, End combat and Reset to setup. Add combatants and Stats stay in the header.
 * Without `settings` (a board that may not edit them) the menu holds the lifecycle entries alone.
 */
export function EncounterLifecycle({ controller, name, settings }: {
  controller: LiveEncounterController;
  name: string;
  settings?: SettingsProps;
}) {
  const { campaignId, encounterId, isRunning, confirmLifecycle, run, phase, canReset } = controller;
  const campaign = useCampaignSelection().allCampaigns?.find(({ id }) => id === campaignId)?.name;
  const [action, setAction] = useState<"endCombat" | "resetEncounter">();
  const { proposals } = useProposals({ campaignId, encounterId, runId: action === "endCombat" && isRunning ? run?.runId : undefined });
  const [showSettings, setShowSettings] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return <div data-encounter-lifecycle>
    <ActionMenu floating label="Encounter" icon="Encounter ▾" triggerClassName="btn btn-secondary" triggerRef={trigger} look={look}
      items={[
        ...(settings ? [{ label: "Settings…", icon: <FiSliders />, onSelect: () => setShowSettings(true) }] : []),
        ...(canReset && isRunning ? [{ label: "End combat…", icon: <FiCheck />, ruleBefore: Boolean(settings), onSelect: () => setAction("endCombat") }] : []),
        ...(canReset ? [{ label: "Reset to setup…", icon: <FiRotateCcw />, danger: true, ruleBefore: Boolean(settings) && !isRunning, onSelect: () => setAction("resetEncounter") }] : []),
      ]} />
    {settings && <EncounterSettingsPanel {...settings} encounterName={name}
      menu={{ open: showSettings, close: () => setShowSettings(false), returnTo: trigger }} />}
    {action && <LifecycleDialog name={name} action={action} campaignId={campaignId} encounterId={encounterId}
      waiting={proposals.filter(({ status }) => status === "pending").length} round={controller.encounter?.currentRound} campaign={campaign} phase={phase} runId={isRunning ? run?.runId : undefined}
      checking={controller.checkingRun || controller.lifecycleRead === "reading" || controller.lifecycleRead === "failed"}
      close={() => setAction(undefined)} commit={review => confirmLifecycle(action, review)} />}
  </div>;
}
