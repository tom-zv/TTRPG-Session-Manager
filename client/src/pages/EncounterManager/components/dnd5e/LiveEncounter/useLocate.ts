import { useEffect, useState, type RefObject } from "react";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import { unfoldGrave } from "../Shared/GraveSection/GraveSection.js";
import { reserveEntryOf } from "shared/domain/encounters/dnd5e/combat/reserves.js";

interface Found { id: number; place: "roster" | "reserve" | "grave"; count: number }

/** Takes the GM to a combatant where it already is. It changes nothing on the board. The host opens the tool
 * that `found` names, and focus follows once that tool is drawn. */
export function useLocate(encounter: DnD5eEncounter | null | undefined, root: RefObject<HTMLElement | null>, select: (id: number) => void) {
  const [found, setFound] = useState<Found>();
  const show = useStableCallback((id: number, place: Found["place"]) => {
    if (!encounter) return;
    const entry = reserveEntryOf(rosterState({ ...encounter, entityStates: encounter.entities }), id);
    const group = encounter.roster?.groups.find(item => item.memberIds.includes(id));
    const target = (place === "reserve" ? [`button[data-entry="${entry?.id}"]`] : [
      `[data-roster-member="${id}"] button[aria-pressed]`, `[data-entity-instance-id="${id}"]`,
      // Its shared turn is folded.
      `[data-turn-group="${group?.id}"] button[aria-expanded]`,
    ]).map(selector => root.current?.querySelector<HTMLElement>(selector)).find(element => element);
    target?.scrollIntoView?.({ block: "nearest" });
    target?.focus({ preventScroll: true });
  });
  useEffect(() => {
    if (!found) return;
    // A dialog that closes gives focus back to what opened it, in a timer set before this one.
    const timer = window.setTimeout(() => show(found.id, found.place), 0);
    return () => window.clearTimeout(timer);
  }, [found, show]);
  const locate = (id: number) => {
    const member = encounter?.entities.find(row => row.instanceId === id);
    if (!member) return;
    const place = member.inGrave ? "grave" : member.inReserve ? "reserve" : "roster";
    if (place === "grave") unfoldGrave(encounter!.id);
    if (place !== "reserve") select(id);
    setFound({ id, place, count: (found?.count ?? 0) + 1 });
  };
  return { found, locate };
}
