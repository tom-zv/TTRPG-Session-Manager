import { sameConcentration, type HeldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { UseDefinitionKey } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { ActionDraft } from "../../../../hooks/combatDraft.js";
import { replacedHold, type Board } from "../Effects/useEffectPicker.js";
import { actionName, concentrates } from "./actionKinds.js";

const holds = (held?: HeldConcentration) => !!held && (held.manual || held.applications.length > 0);

/**
 * A new concentration cast ends what the caster holds, whatever the saves. The player confirms the exact hold before the
 * action leaves them, and a GM reviewing it can neither give nor change that answer.
 */
export function concentrationConsent({ board, definition, held, use, actorName, change }: {
  board: Board;
  definition: UseDefinitionKey;
  held: HeldConcentration | undefined;
  use: ActionDraft;
  actorName: string;
  change: (replaces: HeldConcentration | undefined) => void;
}) {
  if (!concentrates(definition)) return {};
  const reviewing = board.viewer.isGm && !!use.proposal;
  const given = reviewing ? use.proposal!.intent.replaces : use.replaces;
  const current = holds(held) ? held : undefined;
  const matches = !!given && !!current && sameConcentration(given, current);
  const stale = reviewing && (current ? !matches : !!given);
  const name = actionName(definition);
  return {
    /** For the intent. A GM sends back what was submitted, and anyone else only what they just confirmed. */
    replaces: reviewing ? given : matches ? current : undefined,
    consent: current && {
      label: `End ${board.viewer.isGm ? replacedHold(board, current.source)?.description ?? "the current concentration" : "your current concentration"} to cast ${name}, whatever the result`,
      checked: matches, disabled: reviewing, change: (checked: boolean) => change(checked ? current : undefined),
    },
    blocked: stale ? `Concentration changed since this was sent. Send it back so ${actorName} can confirm again.`
      : current && !matches ? "Confirm that the current concentration ends." : undefined,
  };
}
