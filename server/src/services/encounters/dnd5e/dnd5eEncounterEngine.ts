import { deriveCombatEventsFromStep, type DerivedCombatEvent } from "shared/domain/encounters/dnd5e/combatEvents.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { BaseEncounterEngine } from "../encounterEngine.js";
import dnd5eEncounterSnapshotsModel from "src/api/encounter/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { type CombatProfileLoader, DnD5eRequestHandler, isCombatRecordingEvent } from "./dnd5eRequestHandler.js";
import { getCombatProfiles, saveCarriedHp } from "src/api/encounter/entities/dnd5e/dnd5eEntityModel.js";
import combatEventsModel, { type InsertCombatEventRow } from "src/api/encounter/stats/combatEventsModel.js";
import type { UserDB } from "src/api/users/types.js";
import type { SqlExecutor } from "src/db.js";

/** A player character's HP as it leaves an encounter. */
export type CarriedHp = { templateId: number; maxHp: number; currentHp: number };

export class DnD5eEncounterEngine extends BaseEncounterEngine<DnD5eEncounterState, DnD5eRequestHandler> {
    protected readonly combatEventStore: Pick<typeof combatEventsModel, "insertEvents" | "deleteByEncounterId"> =
        combatEventsModel;

    constructor(
        initialState: DnD5eEncounterState,
        private readonly campaignId: number,
        private readonly loadProfiles: CombatProfileLoader = getCombatProfiles,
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

    /**
     * When combat ends, player characters keep their current and maximum HP for the next
     * encounter. Conditions, death saves and temporary HP are left behind.
     */
    protected async afterCommit(previous: DnD5eEncounterState, next: DnD5eEncounterState): Promise<void> {
        if (previous.phase === "ended" || next.phase !== "ended") return;
        const templateIds = [...new Set(next.entityStates.map((entity) => entity.templateId))];
        if (!templateIds.length) return;
        const playerCharacters = new Set(
            (await this.loadProfiles(templateIds)).filter((profile) => profile.role === "pc").map((profile) => profile.id)
        );
        const carried: CarriedHp[] = [];
        for (const entity of next.entityStates) {
            // A character normally appears once; if it was added twice, the first copy counts.
            if (!playerCharacters.delete(entity.templateId)) continue;
            carried.push({ templateId: entity.templateId, maxHp: entity.maxHp, currentHp: entity.currentHp });
        }
        if (carried.length) await this.persistCarriedHp(carried);
    }

    protected async persistCarriedHp(carried: CarriedHp[]): Promise<void> {
        for (const { templateId, maxHp, currentHp } of carried) {
            await saveCarriedHp(templateId, maxHp, currentHp);
        }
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
