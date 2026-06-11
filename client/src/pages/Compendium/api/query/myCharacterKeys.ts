// My Characters is scoped to the signed-in user and the selected campaign: one account never reads
// another's cache, and a character in one campaign's party is never drawn for another campaign.
export const MY_CHARACTER_KEYS = {
  all: ["compendium", "dnd5e", "myCharacters"] as const,
  user: (userId: number) => [...MY_CHARACTER_KEYS.all, userId] as const,
  campaign: (userId: number, campaignId: number) => [...MY_CHARACTER_KEYS.user(userId), "campaign", campaignId] as const,
  list: (userId: number, campaignId: number) => [...MY_CHARACTER_KEYS.campaign(userId, campaignId), "list"] as const,
  detail: (userId: number, campaignId: number, id: number) =>
    [...MY_CHARACTER_KEYS.campaign(userId, campaignId), "detail", id] as const,
};
