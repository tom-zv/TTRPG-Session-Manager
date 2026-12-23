import { useState, type ComponentProps } from "react";
import { CauseDialog } from "src/pages/EncounterManager/components/dnd5e/Shared/Effects/CauseDialog.js";
import { StatusBadges } from "src/pages/EncounterManager/components/dnd5e/Shared/Effects/StatusBadges.js";
import { EffectBoard, type Board } from "src/pages/EncounterManager/components/dnd5e/Shared/Effects/useEffectPicker.js";

/** One combatant's badges on a bare board, with the cause view they open. */
export function BadgesWithView({ board: base, ...badges }: { board: Board } & ComponentProps<typeof StatusBadges>) {
  const [managing, setManaging] = useState<Board["managing"]>();
  const board: Board = { ...base, managing, closeManaging: () => setManaging(undefined),
    manage: (instanceId, trigger, first, app) => setManaging(last => ({ instanceId, trigger, first, app, opening: (last?.opening ?? 0) + 1 })) };
  return <EffectBoard value={board}><StatusBadges {...badges} /><CauseDialog board={board} /></EffectBoard>;
}
