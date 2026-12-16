import { deriveCombatEventsFromStep, type DerivedCombatEvent } from "shared/domain/encounters/dnd5e/combatEvents.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { BaseEncounterEngine } from "../encounterEngine.js";
import dnd5eEncounterSnapshotsModel from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { type CombatProfileLoader, DnD5eRequestExecutor, isCombatRecordingEvent } from "./dnd5eRequestExecutor.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import combatEventsModel, { type InsertCombatEventRow } from "src/api/encounters/stats/combatEventsModel.js";
import type { UserDB } from "src/api/users/types.js";
import type { SqlExecutor } from "src/db.js";

import { PcEncounterAuthority, type PcEncounterChanges } from "./pcEncounterAuthority.js";
import { lockCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import { notifyPcSheetChanges } from "src/api/pcSheets/pcSheetChanges.js";

async function afterPcCommit({ sheetChanges, templateIds }: PcEncounterChanges) {
    if (!templateIds.length) return sheetChanges.length ? () => notifyPcSheetChanges(sheetChanges) : undefined;
    // The broadcaster imports the engine registry. Resolve it lazily, keeping publication synchronous.
    const { notifyEntityTemplateUpdated } = await import("src/socket/namespaces/encounters/encounterBroadcasts.js");
    return () => {
        notifyPcSheetChanges(sheetChanges);
        for (const id of templateIds) notifyEntityTemplateUpdated(id);
    };
}

export class DnD5eEncounterEngine extends BaseEncounterEngine<DnD5eEncounterState, DnD5eRequestExecutor> {
    static async releaseCurrentEncounter(db: SqlExecutor, encounterId: number) {
        const changes = await PcEncounterAuthority.releaseCurrentEncounter(db, encounterId);
        return afterPcCommit(changes);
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
            (state) => new DnD5eRequestExecutor(state, loadProfiles)
        );
    }

    protected async persistSnapshot(state: DnD5eEncounterState, transaction?: SqlExecutor): Promise<void> {
        await dnd5eEncounterSnapshotsModel.saveSnapshot(state.id, state, transaction);
    }

    protected override prepareLinkedWrites(
        previous: DnD5eEncounterState, operation: EncounterOperation, user: UserDB, requestExecutor: DnD5eRequestExecutor,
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
            recordedBy: { userId: user.id, isGm: Boolean(user.is_gm) },
            profilesByTemplateId: requestExecutor.combatProfiles,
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

    protected override async beforeRequest(transaction: SqlExecutor, executor: DnD5eRequestExecutor): Promise<void> {
        executor.transaction = transaction;
        const campaign = await lockCampaignAndCurrentEncounter(transaction, this.campaignId);
        executor.preparePcAuthority = (ids, mayStart) =>
            PcEncounterAuthority.open(transaction, this.campaignId, campaign, this.state, ids, mayStart);
    }

    protected override async persistCurrentEncounterChange(
        db: SqlExecutor, previous: DnD5eEncounterState, draft: DnD5eEncounterState, executor: DnD5eRequestExecutor,
    ) {
        const authority = executor.pcAuthority;
        if (!authority) return super.persistCurrentEncounterChange(db, previous, draft, executor);
        if (authority.selection === authority.originalSelection) return null;
        if (authority.selection === draft.id) return this.persistSelection("select", draft.id, db);
        return this.persistSelection("clearIfCurrent", authority.originalSelection ?? draft.id, db);
    }

    protected override async afterRequest(
        transaction: SqlExecutor, draft: DnD5eEncounterState, executor: DnD5eRequestExecutor,
    ) {
        const changes = await executor.pcAuthority?.persist(transaction, draft);
        return changes && afterPcCommit(changes);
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
