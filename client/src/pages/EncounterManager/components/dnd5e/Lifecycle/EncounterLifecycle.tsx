import { useRef, useState } from "react";
import { ActionMenu } from "src/pages/Compendium/components/ActionMenu/ActionMenu.js";
import { EncounterSettingsPanel } from "../LiveEncounter/EncounterSettingsPanel.js";
import type { SettingsProps } from "../LiveEncounter/useEncounterSettingsDrafts.js";
import type { LiveEncounterController } from "../LiveEncounter/useLiveEncounterController.js";
import { LifecycleDialog } from "./LifecycleDialog.js";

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
  const [action, setAction] = useState<"endCombat" | "resetEncounter">();
  const [showSettings, setShowSettings] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return <div data-encounter-lifecycle>
    <ActionMenu floating label="Encounter" icon="Encounter ▾" triggerClassName="btn btn-secondary" triggerRef={trigger}
      items={[
        ...(settings ? [{ label: "Settings…", onSelect: () => setShowSettings(true) }] : []),
        ...(canReset && isRunning ? [{ label: "End combat…", onSelect: () => setAction("endCombat") }] : []),
        ...(canReset ? [{ label: "Reset to setup…", onSelect: () => setAction("resetEncounter") }] : []),
      ]} />
    {settings && <EncounterSettingsPanel {...settings}
      menu={{ open: showSettings, close: () => setShowSettings(false), returnTo: trigger }} />}
    {action && <LifecycleDialog name={name} action={action} campaignId={campaignId} encounterId={encounterId}
      phase={phase} runId={isRunning ? run?.runId : undefined}
      checking={controller.checkingRun || controller.lifecycleRead === "reading" || controller.lifecycleRead === "failed"}
      close={() => setAction(undefined)} commit={review => confirmLifecycle(action, review)} />}
  </div>;
}
