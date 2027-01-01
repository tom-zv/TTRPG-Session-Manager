export enum EncounterSocketEvents {
    // Lifecycle
    JOIN = 'encounter:join',
    LEAVE = 'encounter:leave',
    /** The encounter was deleted; nothing more will arrive for it. */
    END = 'encounter:end',
    // Data sync
    REQUEST = 'encounter:request',
    OPERATION = 'encounter:operation',
    TEMPLATE_UPDATED = 'encounter:templateUpdated',
    /** A character's reactions may have changed; receivers read them again. It carries nothing. */
    REACTIONS_CHANGED = 'encounter:reactionsChanged',
    /** A visible character's sheet changed; receivers read the numbers of their board again. It carries nothing. */
    NUMBERS_CHANGED = 'encounter:numbersChanged',
    PROPOSALS_CHANGED = "encounter:proposalsChanged",
}

export enum PcSheetSocketEvents {
    WATCH = "pc-sheet:watch",
    UNWATCH = "pc-sheet:unwatch",
    CHANGED = "pc-sheet:changed",
}

export interface PcSheetWatchRequest {
    watchId: string;
    campaignId: number;
    entityId: number;
}

export interface PcSheetChanged {
    reason: "sheet" | "live-vitals";
}

export type PcSheetWatchAck =
    | { success: true }
    | { success: false; error: string; unavailable?: true };
