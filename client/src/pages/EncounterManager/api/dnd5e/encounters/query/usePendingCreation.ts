import { useCreationReceipt, type CreationReceipt } from "./creationReceipt.js";

interface Creation extends CreationReceipt {
  name: string;
  includeParty: boolean;
}

/** A receipt survives a failed open. Only the original submitter may initiate party addition. */
export function usePendingCreation(userId: number, campaignId: number) {
  return useCreationReceipt<Creation>(["ordinaryCreation", userId, campaignId],
    value => "name" in value && typeof value.name === "string" && "includeParty" in value && typeof value.includeParty === "boolean");
}
