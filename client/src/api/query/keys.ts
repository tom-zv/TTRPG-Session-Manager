// Query keys for app-wide data
export const USER_KEYS = {
  all: ['users'] as const,
  preferences: (userId: number) => [...USER_KEYS.all, userId, 'preferences'] as const,
  list: () => [...USER_KEYS.all, 'list'] as const,
};

// Campaign answers depend on the account (a GM sees every campaign, a player their memberships), so
// they are keyed by user: another account in the same tab never reads the previous one's answer.
export const CAMPAIGN_KEYS = {
  all: ['campaigns'] as const,
  list: (userId: number) => [...CAMPAIGN_KEYS.all, userId, 'list'] as const,
  automation: (userId: number, campaignId: number) => [...CAMPAIGN_KEYS.all, userId, 'automation', campaignId] as const,
  /** A player's campaigns to join. */
  joinable: (userId: number) => [...CAMPAIGN_KEYS.all, userId, 'joinable'] as const,
  /** Every campaign's roster this account read. */
  rosters: (userId: number) => [...CAMPAIGN_KEYS.all, userId, 'members'] as const,
  members: (userId: number, campaignId: number) => [...CAMPAIGN_KEYS.rosters(userId), campaignId] as const,
  /** Every campaign's open invitations this GM read. */
  invitationLists: (userId: number) => [...CAMPAIGN_KEYS.all, userId, 'invitations'] as const,
  invitations: (userId: number, campaignId: number) => [...CAMPAIGN_KEYS.invitationLists(userId), campaignId] as const,
  /** Every campaign's party this account read. */
  parties: (userId: number) => [...CAMPAIGN_KEYS.all, userId, 'party'] as const,
  /** The party's player characters (GM). Template, controller and roster changes invalidate it. */
  party: (userId: number, campaignId: number) => [...CAMPAIGN_KEYS.parties(userId), campaignId] as const,
  /** What the campaign's players are shown. Re-read on every change signal and after a (re)watch. */
  currentEncounter: (userId: number, campaignId: number) => [...CAMPAIGN_KEYS.all, userId, 'currentEncounter', campaignId] as const,
  /**
   * The campaign's ended encounters. Re-read on mount, on each change signal and whenever a board
   * of this campaign sees a phase change.
   */
  encounterHistory: (userId: number, campaignId: number) => [...CAMPAIGN_KEYS.all, userId, 'encounterHistory', campaignId] as const,
  stats: (userId: number, campaignId: number, includeRunning = false) =>
    [...CAMPAIGN_KEYS.all, userId, 'stats', campaignId, includeRunning] as const,
};

/** Every account's party keys, for entity template changes that can rename or retire a party character. */
export const isCampaignPartyKey = (queryKey: readonly unknown[]): boolean =>
  queryKey[0] === CAMPAIGN_KEYS.all[0] && queryKey[2] === 'party';

/** Every account's history key of one campaign, for code that does not know the account. */
export const isEncounterHistoryKey = (queryKey: readonly unknown[], campaignId: number): boolean =>
  queryKey[0] === CAMPAIGN_KEYS.all[0] && queryKey[2] === 'encounterHistory' && queryKey[3] === campaignId;

/** Both includeRunning variants for each account that has read this campaign. */
export const isCampaignStatsKey = (queryKey: readonly unknown[], campaignId: number, includeRunning?: boolean): boolean =>
  queryKey[0] === CAMPAIGN_KEYS.all[0] && queryKey[2] === 'stats' && queryKey[3] === campaignId
  && (includeRunning === undefined || queryKey[4] === includeRunning);
