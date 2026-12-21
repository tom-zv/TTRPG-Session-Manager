import { useState } from "react";
import { ActionMenu } from "src/pages/Compendium/components/ActionMenu/ActionMenu.js";
import type { LiveEncounterController } from "../LiveEncounter/useLiveEncounterController.js";
import { LifecycleDialog } from "./LifecycleDialog.js";

export function EncounterLifecycle({ controller, name }: { controller: LiveEncounterController; name: string }) {
  const { campaignId, encounterId, isRunning, confirmLifecycle, run, phase } = controller;
  const [action, setAction] = useState<"endCombat" | "resetEncounter">();
  return <div data-encounter-lifecycle>
    <ActionMenu floating label="Encounter" icon="Encounter ▾" triggerClassName="btn btn-secondary"
      items={[
        ...(isRunning ? [{ label: "End combat…", onSelect: () => setAction("endCombat") }] : []),
        { label: "Reset to setup…", onSelect: () => setAction("resetEncounter") },
      ]} />
    {action && <LifecycleDialog name={name} action={action} campaignId={campaignId} encounterId={encounterId}
      phase={phase} runId={isRunning ? run?.runId : undefined}
      checking={controller.checkingRun || controller.lifecycleRead === "reading" || controller.lifecycleRead === "failed"}
      close={() => setAction(undefined)} commit={review => confirmLifecycle(action, review)} />}
  </div>;
}
