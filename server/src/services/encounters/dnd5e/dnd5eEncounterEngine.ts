import { deriveCombatEventsFromStep, type DerivedCombatEvent } from "shared/domain/encounters/dnd5e/combatEvents.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { BaseEncounterEngine } from "../encounterEngine.js";
import dnd5eEncounterSnapshotsModel from "src/api/encounter/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { type CombatProfileLoader, DnD5eRequestHandler, isCombatRecordingEvent } from "./dnd5eRequestHandler.js";
import { getCombatProfiles } from "src/api/encounter/entities/dnd5e/dnd5eEntityModel.js";
import combatEventsModel, { type InsertCombatEventRow } from "src/api/encounter/stats/combatEventsModel.js";
import type { UserDB } from "src/api/users/types.js";
import type { SqlExecutor } from "src/db.js";

import { PcEncounterAuthority } from "./pcEncounterAuthority.js";
import { lockEncounterSelection } from "src/api/campaigns/currentEncounterModel.js";
import { publishPcSheetChanges } from "src/api/encounter/entities/dnd5e/pcSheetService.js";

export class DnD5eEncounterEngine extends BaseEncounterEngine<DnD5eEncounterState, DnD5eRequestHandler> {
    static async finalizeSelection(db: SqlExecutor, encounterId: number) {
        const changes = await PcEncounterAuthority.finalizeSelection(db, encounterId);
        return changes.length ? () => publishPcSheetChanges(changes) : undefined;
    }

    protected readonly combatEventStore: Pick<typeof combatEventsModel, "insertEvents" | "deleteByEncounterId"> =
        combatEventsModel;

    constructor(
        initialState: DnD5eEncounterState,
        private readonly campaignId: number,
        loadProfiles: CombatProfileLoader = getCombatProfiles,
    ) {
        super(
            normalizeDnD5eEncounterState(initialState),
            (state) => new DnD5eRequestHandler(state, loadProfiles)
        );
    }

    protected async persistSnapshot(state: DnD5eEncounterState, transaction?: SqlExecutor): Promise<void> {
        await dnd5eEncounterSnapshotsModel.saveSnapshot(state.id, state, transaction);
    }

    protected override prepareCommitArtifacts(
        previous: DnD5eEncounterState, operation: EncounterOperation, user: UserDB, requestHandler: DnD5eRequestHandler,
    ): ((transaction: SqlExecutor) => Promise<void>) | undefined {
        const events = operation.appliedEvents;
        if (events.some(event => event.type === "resetEncounter")) {
            return transaction => this.combatEventStore.deleteByEncounterId(previous.id, transaction);
        }
        if (!events.some(isCombatRecordingEvent) ||
            (previous.phase !== "running" && !events.some(event => event.type === "startCombat"))) return;

        const context = {
            campaignId: this.campaignId,
            operationVersion: operation.version,
            recordedByUserId: user.id,
            profilesByTemplateId: requestHandler.combatProfiles,
        };
        const stepped = structuredClone(previous);
        const rows: InsertCombatEventRow[] = [];
        for (const event of events) {
            const target = stepped.phase === "running" && isCombatRecordingEvent(event)
                ? stepped.entityStates.find(entity => entity.instanceId === event.values.targetId)
                : undefined;
            // An older snapshot can still support a GM restore or temp-HP edit after the profile
            // is gone. Preserve the edit even when its log row has no reliable target identity.
            const beforeStep = target && context.profilesByTemplateId.has(target.templateId)
                ? structuredClone(stepped)
                : undefined;
            DnD5eEventProcessor.applyEvent(stepped, event);
            if (beforeStep) rows.push(...deriveCombatEventsFromStep(beforeStep, stepped, event, context).map(toEventRow));
        }
        if (rows.length) return transaction => this.combatEventStore.insertEvents(rows, transaction);
    }

    protected entityCopies(state: DnD5eEncounterState): Map<number, number> {
        const copies = new Map<number, number>();
        for (const entity of state.entityStates) {
            copies.set(entity.templateId, (copies.get(entity.templateId) ?? 0) + 1);
        }
        return copies;
    }

    protected override async prepareReplay(transaction: SqlExecutor, handler: DnD5eRequestHandler): Promise<void> {
        handler.transaction = transaction;
        const campaign = await lockEncounterSelection(transaction, this.campaignId);
        handler.preparePcAuthority = (ids, mayStart) =>
            PcEncounterAuthority.open(transaction, this.state.id, campaign, this.state, ids, mayStart);
    }

    protected override async persistReplaySelection(
        db: SqlExecutor, previous: DnD5eEncounterState, draft: DnD5eEncounterState, handler: DnD5eRequestHandler,
    ) {
        const authority = handler.pcAuthority;
        if (!authority) return super.persistReplaySelection(db, previous, draft, handler);
        if (authority.selection === authority.originalSelection) return null;
        if (authority.selection === draft.id) return this.persistSelection("select", draft.id, db);
        return this.persistSelection("clearIfCurrent", authority.originalSelection ?? draft.id, db);
    }

    protected override async finishReplay(
        transaction: SqlExecutor, draft: DnD5eEncounterState, handler: DnD5eRequestHandler,
    ) {
        const changes = await handler.pcAuthority?.persist(transaction, draft);
        return changes?.length ? () => publishPcSheetChanges(changes) : undefined;
    }
}

function toEventRow(event: DerivedCombatEvent): InsertCombatEventRow {
    // Legacy snapshots can contain fractional HP. Round cumulative losses for the integer log
    // so absorbed and effective damage cannot add up to more than the incoming damage.
    const absorbed = Math.round(event.tempHpAbsorbed);
    const effective = Math.round(event.tempHpAbsorbed + event.effectiveAmount) - absorbed;
    const excess = event.eventType === "damage" || event.eventType === "heal"
        ? Math.max(0, event.rawAmount - absorbed - effective)
        : event.overkillAmount;
    return {
        encounter_id: event.encounterId,
        campaign_id: event.campaignId,
        operation_version: event.operationVersion,
        round_num: event.roundNum,
        turn_index: event.turnIndex,
        event_type: event.eventType,
        target_instance_id: event.targetInstanceId,
        target_entity_id: event.targetEntityId,
        target_name: event.targetName,
        target_role: event.targetRole,
        source_kind: event.sourceKind,
        source_instance_id: event.sourceInstanceId,
        source_entity_id: event.sourceEntityId,
        source_name: event.sourceName,
        source_role: event.sourceRole,
        recorded_by_user_id: event.recordedByUserId,
        raw_amount: event.rawAmount,
        effective_amount: effective,
        temp_hp_absorbed: absorbed,
        overkill_amount: excess,
        caused_down: event.causedDown,
        caused_kill: event.causedKill,
        death_save_outcome: event.deathSaveOutcome,
    };
}
