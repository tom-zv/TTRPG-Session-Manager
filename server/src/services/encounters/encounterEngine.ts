import {
    AnySystemEncounterState,
    BaseEncounterState,
    CoreEncounter,
    STATUS_BY_PHASE,
} from "shared/domain/encounters/coreEncounter.js";
import { EncounterRequest } from "shared/sockets/encounters/types.js";
import { EncounterOperation } from "shared/sockets/encounters/types.js";
import { IRequestExecutor } from "./requestExecutor.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import currentEncounterModel from "src/api/campaigns/currentEncounterModel.js";
import { UserDB } from "src/api/users/types.js";
import { corePool, type SqlExecutor, withTransaction } from "src/db.js";

/**
 * A committed operation and the campaign whose current encounter it changed: a start selects the
 * encounter, a reset of the current encounter clears it. Null for every other operation, for a
 * reset of an encounter that is no longer current, and for a repeated request ID.
 */
export type EncounterCommit = {
    operation: EncounterOperation;
    /** An earlier commit was found in history. Acknowledge privately without broadcasting it again. */
    recovered?: boolean;
    /** GM acknowledgement only, never a part of the broadcast or the saved operation. */
    privateNotes?: string[];
    currentEncounterChangedIn: number | null;
    /** Called after the committed operation is broadcast. Empty on deduplicated requests. */
    publishChanges?: () => void;
};

/** How an operation changes its campaign's current encounter. */
type SelectionChange = "select" | "clearIfCurrent" | null;
type TransactionStep = (transaction: SqlExecutor) => Promise<void>;

const selectionChange = (previous: BaseEncounterState["phase"], next: BaseEncounterState["phase"]): SelectionChange => {
    if (previous === "setup" && next === "running") return "select";
    if (previous !== "setup" && next === "setup") return "clearIfCurrent";
    return null;
};

export interface IEncounterEngine<TState extends AnySystemEncounterState = AnySystemEncounterState> {
    /** Extra requirements on incoming client intentions, before trusted engine dispatch. */
    assertClientRequest?(request: EncounterRequest): void;
    /** `commit`, returning only the operation. */
    dispatch(request: EncounterRequest, user: UserDB): Promise<EncounterOperation>;
    /** A supplied check runs in the write transaction and may reject the whole operation. */
    commit(request: EncounterRequest, user: UserDB, checkBeforeCommit?: TransactionStep): Promise<EncounterCommit>;
    snapshot(): TState;
    /** What a player's client may receive of the state and of a committed operation. */
    playerSnapshot(): TState;
    playerOperation(operation: EncounterOperation): EncounterOperation;
    cleanup(): Promise<void>;
}

export abstract class BaseEncounterEngine<
    TState extends AnySystemEncounterState & BaseEncounterState,
    TRequestExecutor extends IRequestExecutor = IRequestExecutor,
> implements IEncounterEngine<TState> {
    protected state: TState;
    private operationsByRequestId = new Map<string, { operation: EncounterOperation; effective: boolean }>();
    private readonly MAX_DEDUPED_REQUESTS = 500;
    
    constructor(
        initialState: TState,
        private readonly createRequestExecutor: (state: TState) => TRequestExecutor
    ) {
        this.state = structuredClone(initialState);
    }
    
    async dispatch(request: EncounterRequest, user: UserDB): Promise<EncounterOperation> {
        const commit = await this.commit(request, user);
        commit.publishChanges?.();
        return commit.operation;
    }

    async commit(request: EncounterRequest, user: UserDB, checkBeforeCommit?: TransactionStep): Promise<EncounterCommit> {
        const recover = this.recoveryFor(request, user);
        const existingOperation = !recover && this.operationsByRequestId.get(request.requestId);
        if (existingOperation && existingOperation.effective) {
            if (checkBeforeCommit) await this.inTransaction(checkBeforeCommit);
            return { operation: existingOperation.operation, currentEncounterChangedIn: null };
        }

        const previous = this.state;
        const draft = structuredClone(previous);
        const requestExecutor = this.createRequestExecutor(draft);
        const result = await this.inTransaction<EncounterCommit>(async transaction => {
            await this.beforeRequest(transaction, requestExecutor);
            await checkBeforeCommit?.(transaction);
            const saved = await recover?.(transaction);
            if (saved) return { operation: saved, currentEncounterChangedIn: null, recovered: true };
            const appliedEvents = await requestExecutor.applyRequest(request, user);
            draft.version = previous.version + 1;
            const operation: EncounterOperation = {
                encounterId: request.encounterId,
                operationId: crypto.randomUUID(),
                causedByRequestId: request.requestId,
                version: draft.version,
                createdAt: new Date().toISOString(),
                appliedEvents,
            };

            await this.persistSnapshot(draft, transaction);
            if (!sameCopies(this.entityCopies(previous), this.entityCopies(draft))) {
                await this.persistMembership(draft, transaction);
            }
            await this.prepareLinkedWrites(previous, operation, user, requestExecutor)?.(transaction);
            const publishChanges = await this.afterRequest(transaction, draft, requestExecutor);
            const currentEncounterChangedIn = await this.persistCurrentEncounterChange(transaction, previous, draft, requestExecutor);
            const privateNotes = user.is_gm && requestExecutor.privateNotes;
            return { operation, currentEncounterChangedIn, publishChanges, ...(privateNotes && privateNotes.length && { privateNotes }) };
        });
        if (result.recovered) return result;
        this.state = draft;
        // The encounter queue serializes retries with reversals. Only change the cache once
        // the transaction commits. Keep undone entries within the same limit for a possible redo.
        const { reversal } = requestExecutor;
        if (reversal) {
            for (const entry of this.operationsByRequestId.values()) {
                if (reversal.operationIds.has(entry.operation.operationId)) entry.effective = reversal.redo;
            }
        }
        if (!recover) this.rememberOperation(request.requestId, result.operation);

        if (draft.phase !== previous.phase) {
            try {
                await this.persistStatus(STATUS_BY_PHASE[draft.phase]);
            } catch (error) {
                console.error(`Status update failed for encounter ${draft.id}`, error);
            }
        }
        return result;
    }

    /** Commands with durable identities bypass the short-lived transport request cache. */
    protected recoveryFor(
        _request: EncounterRequest, _user: UserDB,
    ): ((db: SqlExecutor) => Promise<EncounterOperation | undefined>) | undefined {
        return undefined;
    }

    /** Prepare to replay against the same transaction that will store the result. */
    protected async beforeRequest(_db: SqlExecutor, _executor: TRequestExecutor): Promise<void> {}

    /** Finish system-specific writes and collect any post-commit signals. */
    protected async afterRequest(
        _db: SqlExecutor, _draft: TState, _executor: TRequestExecutor,
    ): Promise<(() => void) | undefined> {
        return undefined;
    }

    protected async persistCurrentEncounterChange(
        db: SqlExecutor, previous: TState, draft: TState, _executor: TRequestExecutor,
    ): Promise<number | null> {
        const change = selectionChange(previous.phase, draft.phase);
        return change === null ? null : this.persistSelection(change, draft.id, db);
    }

    snapshot(): TState {
        return structuredClone(this.state);
    }

    playerSnapshot(): TState {
        return this.snapshot();
    }

    playerOperation(operation: EncounterOperation): EncounterOperation {
        return operation;
    }

    /**
     * Called when the encounter is being unloaded. The state is already stored after every
     * operation; this write is a final safety net.
     */
    async cleanup(): Promise<void> {
        await this.persistSnapshot(this.state);
        await this.persistMembership(this.state);
    }

    private rememberOperation(requestId: string, operation: EncounterOperation): void {
        // Reapplying an undone request starts its lifetime over.
        this.operationsByRequestId.delete(requestId);
        if (this.operationsByRequestId.size >= this.MAX_DEDUPED_REQUESTS) {
            const firstRequestId = this.operationsByRequestId.keys().next().value;
            if (firstRequestId) {
                this.operationsByRequestId.delete(firstRequestId);
            }
        }

        this.operationsByRequestId.set(requestId, { operation, effective: true });
    }

    /** `transaction`: given when the snapshot must commit together with other changes. */
    protected abstract persistSnapshot(state: TState, transaction?: SqlExecutor): Promise<void>;

    /** How many copies of each entity (by entity ID) the state contains. */
    protected abstract entityCopies(state: TState): Map<number, number>;

    /** Keep core.encounter_entities in step with the state's membership. */
    protected async persistMembership(state: TState, transaction?: SqlExecutor): Promise<void> {
        await encounterModel.replaceEncounterEntities(state.id, this.entityCopies(state), transaction);
    }

    /** Prepare any system-specific writes that must commit with the snapshot. */
    protected prepareLinkedWrites(
        _previous: TState, _operation: EncounterOperation, _user: UserDB, _requestExecutor: TRequestExecutor,
    ): TransactionStep | undefined {
        return undefined;
    }

    /** One transaction on the core pool; the system schemas are on the same server. */
    protected inTransaction<T>(task: (transaction: SqlExecutor) => Promise<T>): Promise<T> {
        return withTransaction(corePool, task, "READ COMMITTED");
    }

    /** Returns the campaign whose selection changed, or null. */
    protected async persistSelection(
        change: Exclude<SelectionChange, null>,
        encounterId: number,
        transaction: SqlExecutor,
    ): Promise<number | null> {
        return change === "select"
            ? currentEncounterModel.setCurrentEncounter(transaction, encounterId)
            : currentEncounterModel.clearIfCurrent(transaction, encounterId);
    }

    protected async persistStatus(status: CoreEncounter["status"]): Promise<void> {
        await encounterModel.updateEncounter(this.state.id, { status });
    }
}

function sameCopies(a: Map<number, number>, b: Map<number, number>): boolean {
    if (a.size !== b.size) return false;
    for (const [entityId, copies] of a) {
        if (b.get(entityId) !== copies) return false;
    }
    return true;
}
