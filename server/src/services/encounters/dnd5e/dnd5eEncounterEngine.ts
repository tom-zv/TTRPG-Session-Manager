import type { DerivedCombatEvent } from "shared/domain/encounters/dnd5e/combatEvents.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { EncounterOperation, EncounterRequest } from "shared/sockets/encounters/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { validateDnD5eEvent } from "./dnd5eEventValidator.js";
import { BaseEncounterEngine } from "../encounterEngine.js";
import dnd5eEncounterSnapshotsModel from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { type CombatProfileLoader, DnD5eRequestExecutor, isCombatRecordingEvent } from "./dnd5eRequestExecutor.js";
import { deriveAction } from "./history/deriveAction.js";
import { proposalChanged } from "src/api/encounters/history/proposalChanges.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import combatEventsModel, { type InsertCombatEventRow } from "src/api/encounters/stats/combatEventsModel.js";
import type { UserDB } from "src/api/users/types.js";
import type { SqlExecutor } from "src/db.js";

import { PcEncounterAuthority, type PcEncounterChanges } from "./pcEncounterAuthority.js";
import { lockCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import { notifyPcSheetChanges } from "src/api/pcSheets/pcSheetChanges.js";

export async function afterPcCommit({ sheetChanges, templateIds }: PcEncounterChanges) {
    if (!templateIds.length) return sheetChanges.length ? () => notifyPcSheetChanges(sheetChanges) : undefined;
    // The broadcaster imports the engine registry. Resolve it lazily, keeping publication synchronous.
    const { notifyEntityTemplateUpdated } = await import("src/socket/namespaces/encounters/encounterBroadcasts.js");
    return () => {
        notifyPcSheetChanges(sheetChanges);
        for (const id of templateIds) notifyEntityTemplateUpdated(id);
    };
}

export class DnD5eEncounterEngine extends BaseEncounterEngine<DnD5eEncounterState, DnD5eRequestExecutor> {
    assertClientRequest({ requestedEvents }: EncounterRequest) {
        for (const event of requestedEvents) {
            if (event?.type !== "endCombat" && event?.type !== "resetEncounter") continue;
            if (requestedEvents.length !== 1 || typeof event.values?.review !== "string") {
                throw new Error("Review this encounter and confirm the action separately.");
            }
        }
    }

    protected override recoveryFor(request: EncounterRequest, user: UserDB) {
        const use = request.requestedEvents.find(event => event?.type === "useAction");
        if (!use) return;
        if (request.requestedEvents.length !== 1 || request.encounterId !== this.state.id) {
            throw new Error("Use one action at a time.");
        }
        validateDnD5eEvent(use);
        return async (db: SqlExecutor): Promise<EncounterOperation | undefined> => {
            const run = await actionModel.currentRun(this.state.id, db);
            if (!run || run.runId !== use.values.intent.runId) throw new Error("Reopen this encounter before using an action.");
            const saved = await actionModel.findUse(run, use.values.useId, db);
            if (!saved) return;
            if (saved.actorUserId !== user.id || !sameJson(saved.actionUse?.request, use.values)) {
                throw new Error("This action has changed. Start a new use.");
            }
            const { encounterId, operationId, version, createdAt, appliedEvents, causedByRequestId } = saved;
            return { encounterId, operationId, version, createdAt, appliedEvents, causedByRequestId };
        };
    }

    static async releaseCurrentEncounter(db: SqlExecutor, encounterId: number) {
        const changes = await PcEncounterAuthority.releaseCurrentEncounter(db, encounterId);
        return afterPcCommit(changes);
    }

    protected readonly combatEventStore: Pick<typeof combatEventsModel, "insertEvents" | "deleteByEncounterId"> =
        combatEventsModel;

    constructor(
        initialState: DnD5eEncounterState,
        private readonly campaignId: number,
        private readonly loadProfiles: CombatProfileLoader = getCombatProfiles,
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
        previous: DnD5eEncounterState, operation: EncounterOperation, user: UserDB, executor: DnD5eRequestExecutor,
    ): ((transaction: SqlExecutor) => Promise<void>) | undefined {
        const reversal = executor.reversal;
        if (reversal) return () => reversal.append(operation);
        const events = operation.appliedEvents;
        const reset = events.map(event => event.type).lastIndexOf("resetEncounter");
        const retained = events.slice(reset + 1);
        const starts = retained.some(event => event.type === "startCombat");
        if (reset < 0 && !starts && previous.phase !== "running") return;

        return async transaction => {
            const store = executor.actionStore;
            let run;
            if (reset >= 0) {
                await this.combatEventStore.deleteByEncounterId(previous.id, transaction);
                run = await store?.resetRun(previous.id, transaction);
                if (!starts) return;
                // Existing requests can reset and start together. Keep only the new run's suffix.
                previous = structuredClone(previous);
                for (const event of events.slice(0, reset + 1)) DnD5eEventProcessor.applyEvent(previous, event);
            }

            // The request loaded only the templates it needs. A later correction can name anyone on the board.
            const profiles = new Map(executor.combatProfiles);
            const others = retained.some(isCombatRecordingEvent)
                ? [...this.entityCopies(previous).keys()].filter(id => !profiles.has(id)) : [];
            if (others.length) {
                for (const profile of await this.loadProfiles(others, transaction)) profiles.set(profile.id, profile);
            }
            const { action, combatEvents } = deriveAction(previous, { ...operation, appliedEvents: retained }, {
                campaignId: this.campaignId,
                recordedBy: { userId: user.id, isGm: Boolean(user.is_gm) },
                profilesByTemplateId: profiles,
                damage: executor.reviewedDamage,
                sheetUse: executor.paidReaction,
                actionUse: executor.actionUse,
                beasts: executor.pcAuthority?.beastChanges,
            });
            if (combatEvents.length) await this.combatEventStore.insertEvents(combatEvents.map(toEventRow), transaction);
            if (!store) return;
            run ??= await store.ensureRun(previous.id, transaction);
            const authority = executor.pcAuthority;
            if (authority?.paladinChanges.length) action.paladin = authority.paladinChanges;
            if (authority?.artificerFields.length) action.artificerFields = authority.artificerFields;
            if (authority?.druidChanges.length) action.druid = authority.druidChanges;
            const selected = authority?.originalSelection;
            const outgoing = starts && selected != null && selected !== previous.id
                ? await store.currentRun(selected, transaction) : null;
            const participants = new Set(action.participants.map(entity => entity.instanceId));
            for (const change of action.paladin ?? []) participants.add(change.instanceId);
            for (const change of action.druid ?? []) participants.add(change.instanceId);
            if (authority?.beastChanges?.length) {
                action.beasts = authority.beastChanges;
                for (const change of action.beasts) participants.add(change.instanceId);
            }
            if (authority?.monkChanges?.length) {
                action.monk = authority.monkChanges;
                for (const change of action.monk) participants.add(change.instanceId);
            }
            const wizard = authority?.wizardChanges;
            for (const change of wizard ?? []) participants.add(change.instanceId);
            const pcAuthority = authority?.historyFacts(run, outgoing, participants) ?? [];
            for (const fact of pcAuthority) {
                const key = `pc:${fact.entityId}:${fact.bindingGeneration}`;
                action.readKeys.push(key);
                if (fact.kind !== "bound") action.writeKeys.push(key);
            }
            await store.append({ ...action, ...run, pcAuthority, ...(wizard?.length && { wizard }) }, transaction);
        };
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
        executor.actionStore = actionModel;
        const campaign = await lockCampaignAndCurrentEncounter(transaction, this.campaignId);
        executor.campaign = { id: this.campaignId, active: campaign.active };
        executor.canUseTemplates = ids => actionModel.canRestoreTemplates(this.campaignId, ids, transaction, { allowPartyPcs: true });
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
        const publish = changes && await afterPcCommit(changes);
        const requester = executor.actionUse?.approval?.requestedBy;
        if (requester === undefined) return publish;
        return () => {
            proposalChanged(draft.id, requester);
            publish?.();
        };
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
        target_side: event.targetSide,
        target_group: event.targetGroup,
        source_kind: event.sourceKind,
        source_instance_id: event.sourceInstanceId,
        source_entity_id: event.sourceEntityId,
        source_name: event.sourceName,
        source_role: event.sourceRole,
        source_side: event.sourceSide,
        source_group: event.sourceGroup,
        actor: event.actor,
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
