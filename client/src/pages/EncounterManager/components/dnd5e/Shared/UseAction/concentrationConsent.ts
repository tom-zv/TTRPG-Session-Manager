import { sameConcentration, type HeldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { UseDefinitionKey } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { ActionDraft } from "../../../../hooks/combatDraft.js";
import { memberLabel, shownEffectName, type Board } from "../Effects/useEffectPicker.js";
import { actionName, concentrates } from "./actionKinds.js";

const holds = (held?: HeldConcentration) => !!held && (held.manual || held.applications.length > 0);

/** What would end, for the GM alone. A player's hold can reach targets they may not know of. */
function heldText(board: Board, members: readonly DnD5eEntity[], held: HeldConcentration) {
  const { viewer } = board;
  const list = held.applications.map(({ id, recipients }) => {
    const app = board.effects?.applications.find(entry => entry.id === id);
    const names = recipients.flatMap(instanceId => {
      const member = members.find(row => row.instanceId === instanceId);
      return member ? [memberLabel(member, true)] : [];
    });
    const name = app ? shownEffectName(viewer, [...members], app) : "an effect";
    return names.length ? `${name} (${names.join(", ")})` : name;
  });
  if (held.manual) list.push("the concentration marked on the board");
  return list.join(" and ");
}

/**
 * A new concentration cast ends what the caster holds, whatever the saves. The player confirms the exact hold before the
 * action leaves them, and a GM reviewing it can neither give nor change that answer.
 */
export function concentrationConsent({ board, members, definition, held, use, actorName, change }: {
  board: Board;
  members: readonly DnD5eEntity[];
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
      label: `End ${board.viewer.isGm ? heldText(board, members, current) : "your current concentration"} to cast ${name}, whatever the result`,
      checked: matches, disabled: reviewing, change: (checked: boolean) => change(checked ? current : undefined),
    },
    blocked: stale ? `Concentration changed since this was sent. Send it back so ${actorName} can confirm again.`
      : current && !matches ? "Confirm that the current concentration ends." : undefined,
  };
}
