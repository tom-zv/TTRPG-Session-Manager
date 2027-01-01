import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { fullHpOf, type DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { readOpeningHp } from "src/pages/EncounterManager/api/dnd5e/encounters/startApi.js";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";

const POLL_MS = 10_000;

/** The HP a member has on the board, with what an effect adds to the maximum, and what it was taken from or typed over. */
const boardHp = ({ pcCarryRevision, hpTypedOver: over, currentHp, maxHp, fullHp, tempHp }: DnD5eEntity) =>
  [pcCarryRevision, currentHp, maxHp, fullHpOf({ maxHp, fullHp }), tempHp, over?.currentHp, over?.maxHp, over?.tempHp].join(",");

/**
 * The board in preparation with the HP each PC would open on now. A sheet that changed after the PC was added wins over
 * the board, as it does at Start; HP the GM typed after that stays. Until the read answers, or when it fails, the
 * board's own HP shows. Starting HP and Start read for themselves and never use this copy.
 */
export function useCarriedHp(encounter: DnD5eEncounter, campaignId: number): DnD5eEncounter {
  const members = encounter.entities.filter(member => member.role === "pc");
  const pcs = members.map(member =>
    [member.instanceId, boardHp(member), member.inGrave ? "g" : "", member.inReserve ? "r" : ""].join(":")).join("|");
  const { data } = useQuery({
    queryKey: ENCOUNTER_KEYS.openingHpFor(campaignId, encounter.id, pcs),
    queryFn: async ({ signal }) => {
      const { party, others } = await readOpeningHp(campaignId, encounter.id, signal);
      return { opening: [...party, ...others], readFor: members.map(member => ({ instanceId: member.instanceId, hp: boardHp(member) })) };
    },
    enabled: encounter.phase === "setup" && pcs !== "",
    // A rest on a player's phone and hits in the fight being replaced reach this board without any signal.
    refetchOnMount: "always",
    refetchInterval: POLL_MS,
    gcTime: 0,
    placeholderData: keepPreviousData,
  });
  return useMemo(() => {
    if (!data) return encounter;
    const opening = new Map(data.opening.map(({ instanceId, reviewed }) => [instanceId, reviewed]));
    const readFor = new Map(data.readFor.map(({ instanceId, hp }) => [instanceId, hp]));
    return {
      ...encounter,
      entities: encounter.entities.map(member => {
        const reviewed = opening.get(member.instanceId);
        // HP typed since that read is newer than it. The next read confirms it.
        if (!reviewed || readFor.get(member.instanceId) !== boardHp(member)) return member;
        const { currentHp, maxHp, fullHp, tempHp } = reviewed, { hpCard } = member;
        return { ...member, currentHp, maxHp, fullHp, tempHp, ...(hpCard && { hpCard: { ...hpCard, total: fullHp, base: { ...hpCard.base, total: maxHp } } }) };
      }),
    };
  }, [data, encounter]);
}
