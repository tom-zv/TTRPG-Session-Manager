import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { monkKit, monkPrice } from "shared/domain/encounters/dnd5e/pcMonk/kit.js";
import { addLongDeath } from "shared/domain/encounters/dnd5e/pcMonk/martialPaths.js";
import { Button } from "src/components/Button/Button.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";

const prevent = (sheet: PcSheet, incoming: number): PcSheetCommand =>
  ({ kind: "monk", action: "masteryDeath", option: "prevent", incoming, expected: sheet.revisions });

/** Offer the replacement beside Damage, so accepting the hit never briefly drops the Monk to zero. */
export function MasteryOfDeath({ amount, send, blocked }: {
  amount?: number; send: (request: typeof prevent) => Promise<void>; blocked: boolean;
}) {
  const { sheet, context } = usePcSheetAdapter();
  const { currentHp, tempHp } = sheet.vitals;
  if (!amount || !currentHp || amount < currentHp + tempHp || !canRun(context, "monk") || !canRun(context, "damage")) return null;
  const kit = monkKit(sheet);
  if (!kit?.persistent || !kit.has("masteryDeath")) return null;
  addLongDeath(kit);
  const action = kit.actions.find(row => row.id === "masteryDeath");
  if (!action || monkPrice(kit, action, action.options[0]).blocked) return null;
  return (
    <Button size="sm" disabled={blocked} onClick={() => void send(prevent)}
      aria-label={`Mastery of Death · take ${amount} damage and stay at 1 HP for 1 Focus`}>
      Stay at 1 HP · 1 Focus
    </Button>
  );
}
