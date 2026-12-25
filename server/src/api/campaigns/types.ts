export type CampaignDB = {
  id: number;
  name: string;
  description: string | null;
  drive_url: string | null;
  /** Null while the campaign is active. */
  archived_at: string | Date | null;
  created_by: number | null;
  created_at: string | Date;
  /** Selected by the GM list only. COUNT() can arrive as a string. */
  member_count?: number | string;
};

export type CampaignMemberDB = {
  campaign_id: number;
  user_id: number;
  username: string;
  added_at: string | Date;
};

export type InvitationDB = {
  id: number;
  campaign_id: number;
  created_at: string | Date;
  expires_at: string | Date;
};

export type CampaignUpdateDB = {
  name?: string;
  description?: string;
  /** null clears the link. */
  drive_url?: string | null;
};

export type CampaignPartyMemberDB = {
  entity_id: number;
  name: string;
  /** JSON array of { userId, username, member }; NULL when nobody runs the character. */
  controllers: unknown;
};
