import { useCreationReceipt, type CreationReceipt } from "./creationReceipt.js";

interface Duplicate extends CreationReceipt {
  /** The ended fight it copies. */
  sourceId: number;
  sourceName: string;
  /** What the copy was named. */
  name: string;
}

/** Apart from the receipts of an ordinary and a Library creation, so none of them can answer for another. */
export function usePendingDuplicate(userId: number, campaignId: number) {
  return useCreationReceipt<Duplicate>(["duplicateEncounter", userId, campaignId],
    value => "sourceId" in value && Number.isSafeInteger(value.sourceId) && "sourceName" in value && typeof value.sourceName === "string"
      && "name" in value && typeof value.name === "string");
}
