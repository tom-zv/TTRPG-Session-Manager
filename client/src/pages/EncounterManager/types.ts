/** The campaign is sent separately, and the server assigns the ID and timestamps. */
export type CreatePayload<T> = Omit<T, 'id' | 'createdAt' | 'updatedAt' | 'campaignId' | 'difficulty'>;
