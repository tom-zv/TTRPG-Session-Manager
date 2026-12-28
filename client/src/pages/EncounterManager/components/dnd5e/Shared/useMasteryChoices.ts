import { useState } from "react";
import { preventsZero, type DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { Hit } from "./damageDraft.js";

export function staysAtOne(hit: Hit | undefined, id: number) {
  const chosen = hit?.masteries?.find(row => row.id === id && row.selected);
  return chosen?.regain !== undefined ? { regain: chosen.regain } : !!chosen;
}

/** Consent belongs only to this hit, after all shares and reductions. Never restore it
 * from remembered damage answers, reopened history or an earlier board revision. */
export function useMasteryChoices(hit?: Hit, preview?: DamagePreview, opening?: number): Hit | undefined {
  const [choice, setChoice] = useState<{ basis: string; ids: number[] }>();
  const eligible = preview?.recipients.flatMap(({ recipient: { instanceId: id }, masteryOffer }) => {
    if (!masteryOffer) return [];
    const result = hit?.rows.find(row => row.id === id)?.result;
    return result?.status === "damage" && preventsZero(masteryOffer, result.amount) ? [{ id, offer: masteryOffer }] : [];
  });
  const basis = eligible?.length && hit?.request ? JSON.stringify([opening, preview?.version, hit.request, eligible]) : "";
  // A sheet refresh can briefly hide an unchanged preview. Once answered, a change
  // clears the choice and the editor's ordinary changed-defenses review protects Apply.
  if (choice && (opening === undefined || preview && choice.basis !== basis)) setChoice(undefined);
  if (!basis || !eligible || !hit?.request) return hit;
  const ids = choice?.basis === basis ? choice.ids : [];
  const request = structuredClone(hit.request);
  const masteries = eligible.map(({ id, offer }) => {
    const selected = ids.includes(id);
    if (selected) {
      const entry = request.recipients.find(row => row.recipient.instanceId === id);
      if (entry && !("settledAmount" in entry)) entry.mastery = offer;
    }
    return { id, selected, regain: offer.sentinel?.regain, toggle: () => setChoice({ basis, ids: selected ? ids.filter(value => value !== id) : [...ids, id] }) };
  });
  return { ...hit, request, masteries };
}
