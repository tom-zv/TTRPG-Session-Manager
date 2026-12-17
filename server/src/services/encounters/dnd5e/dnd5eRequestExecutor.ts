import type { SqlExecutor } from "src/db.js";
import type actionModel from "src/api/encounters/history/actionModel.js";
import type { PcEncounterAuthority } from "./pcEncounterAuthority.js";
import { BaseRequestExecutor } from "../requestExecutor.js";
import { prepareReversal } from "./history/commitReversal.js";
import { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { DnD5eEncounterEvent, isEntityEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { validateDnD5eEvent } from "./dnd5eEventValidator.js";
import { authorizeDnD5eEvent } from "./dnd5eEventAuth.js";
import { controlsEntity, hpDisplayFor } from "shared/domain/encounters/dnd5e/view.js";
import { UserDB } from "src/api/users/types.js";
import { usesDeathSaves } from "shared/domain/encounters/dnd5e/settings.js";
import { EntityCombatProfile, getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { getEncounterPartyIds } from "src/api/campaigns/campaignModel.js";

export type CombatProfileLoader = (ids: number[], transaction?: SqlExecutor) => Promise<EntityCombatProfile[]>;
const hpEvents = new Set<DnD5eEncounterEvent["type"]>(["damage", "heal", "setHp", "setCurrentHp"]);

export function isCombatRecordingEvent(event: DnD5eEncounterEvent) {
    return event.type === "damage" || event.type === "heal" || event.type === "setHp" ||
        event.type === "setCurrentHp" || event.type === "setTempHp" ||
        event.type === "setDeathSaves" || event.type === "restoreFromGrave";
}

function addEntityFromProfile(profile: EntityCombatProfile, hidden?: boolean): DnD5eEncounterEvent {
    return {
        type: "addEntity",
        values: {
            templateId: profile.id,
            name: profile.name,
            hp: profile.hp,
            ...(profile.role === "pc" && profile.currentHp !== null ? { currentHp: Math.min(profile.currentHp, profile.hp) } : {}),
            ...(hidden ? { hidden: true } : {}),
        },
    };
}

export class DnD5eRequestExecutor extends BaseRequestExecutor<DnD5eEncounterState> {
    private profiles = new Map<number, EntityCombatProfile>();
    private partyIds: number[] = [];
    private isGm = false;
    preparePcAuthority?: (ids: ReadonlySet<number>, mayStart: boolean) => Promise<PcEncounterAuthority>;
    pcAuthority?: PcEncounterAuthority;
    reversal?: Extract<Awaited<ReturnType<typeof prepareReversal>>, { ok: true }>;
    transaction?: SqlExecutor;
    actionStore?: Pick<typeof actionModel, "ensureRun" | "currentRun" | "resetRun" | "append">;

    constructor(state: DnD5eEncounterState, private readonly loadProfiles: CombatProfileLoader = getCombatProfiles) {
        super(state);
    }

    get combatProfiles(): ReadonlyMap<number, EntityCombatProfile> {
        return this.profiles;
    }

    /** Load the template facts this request depends on: rules for HP changes, ownership for players. */
    protected async prepareEvents(events: DnD5eEncounterEvent[], user: UserDB): Promise<void> {
        this.isGm = Boolean(user.is_gm);
        const history = events.find(event => event.type === "history");
        if (history) {
            if (events.length !== 1 || !this.transaction) throw new Error("History requires a separate request");
            const result = await prepareReversal(this.transaction, this.state, user, history.values);
            // Even a private refusal must not identify a hidden blocker.
            if (!result.ok) throw new Error("This correction is unavailable. Refresh activity and try again.");
            this.reversal = result;
            this.pcAuthority = result.pcAuthority;
            return;
        }
        const instanceIds = new Set<number>();
        this.partyIds = this.isGm && events.some(event => event.type === "addParty") ? await getEncounterPartyIds(this.state.id, this.transaction) : [];
        const templateIds = new Set(this.partyIds);
        for (const event of events) {
            if (event.type === "addEntity") templateIds.add(event.values.templateId);
            if (isEntityEvent(event)) instanceIds.add(event.values.targetId);
            if (event.type === "removeEntity") instanceIds.add(event.values.instanceId);
            if (event.type === "damage" || event.type === "heal" || event.type === "setTempHp") {
                const { source } = event.values;
                if (source?.kind === "combatant") instanceIds.add(source.instanceId);
            }
        }
        // Player control and turn participants can depend on the evolving roster.
        const needsRoster = !this.isGm || events.some(event =>
            event.type === "startCombat" || event.type === "endCombat" || event.type === "nextTurn");
        for (const entity of this.state.entityStates) {
            if (needsRoster || instanceIds.has(entity.instanceId)) templateIds.add(entity.templateId);
        }
        this.pcAuthority = await this.preparePcAuthority?.(templateIds, events.some(event => event.type === "startCombat"));
        const profiles = templateIds.size ? await this.loadProfiles([...templateIds], this.transaction) : [];
        this.profiles = new Map(profiles.map((profile) => [profile.id, profile]));
    }

    protected authorizeEvent(event: DnD5eEncounterEvent, user: UserDB): void {
        const viewer = { userId: user.id, isGm: Boolean(user.is_gm) };
        authorizeDnD5eEvent({
            state: this.state,
            isGm: viewer.isGm,
            controls: (instanceId) => {
                if (viewer.isGm) return true;
                const profile = this.profileOf(instanceId);
                return Boolean(profile && controlsEntity(viewer, profile));
            },
            // A player's view of the entity's HP; unknown templates count as concealed.
            hpDisplay: (instanceId) => {
                if (viewer.isGm) return "exact";
                const profile = this.profileOf(instanceId);
                return profile ? hpDisplayFor(viewer, profile, this.state.settings) : "hidden";
            },
        }, event);
    }

    private profileOf(instanceId: number): EntityCombatProfile | undefined {
        const entity = this.state.entityStates.find((candidate) => candidate.instanceId === instanceId);
        return entity && this.profiles.get(entity.templateId);
    }

    protected applyValidatedEvent(requested: DnD5eEncounterEvent): DnD5eEncounterEvent[] {
        this.assertAllowedInPhase(requested);
        if (requested.type === "history") {
            if (!this.reversal) throw new Error("Missing history preview");
            const event: DnD5eEncounterEvent = { type: "restoreCombat", values: this.reversal.restore };
            this.applyEvent(event);
            return [event];
        }
        if (requested.type === "addParty") return this.addParty();
        const event = this.resolveFromTemplate(requested);
        const entity = isEntityEvent(event) ? this.findEntity(event.values.targetId) : undefined;
        const previousHp = entity?.currentHp;
        const profile = entity && this.profiles.get(entity.templateId);
        // A player only touches the death saves of a character that is making them, clearing included.
        if (event.type === "setDeathSaves" && (event.values.successes || event.values.failures || !this.isGm)) {
            if (!entity || entity.inGrave || entity.currentHp !== 0 || !profile || !usesDeathSaves(profile)) {
                throw new Error("Death saves require an active PC or opted-in NPC at 0 HP");
            }
        }
        if (entity && hpEvents.has(event.type) && !profile) {
            throw new Error(`Entity template ${entity.templateId} not found`);
        }
        this.pcAuthority?.before(this.state, event);
        this.applyEvent(event);
        const applied = [event, ...this.applyAuthorityEvents(event)];
        if (entity && hpEvents.has(event.type) && previousHp !== undefined && previousHp > 0 && entity.currentHp === 0 &&
            !entity.inGrave && this.state.settings.automation.zeroHpTransfer === "auto" &&
            profile && !usesDeathSaves(profile) && (profile.role === "npc" || profile.role === "creature")) {
            const burial: DnD5eEncounterEvent = { type: "moveToGrave", values: { targetId: entity.instanceId } };
            this.applyEvent(burial);
            applied.push(burial);
        }
        return applied;
    }

    private addParty(): DnD5eEncounterEvent[] {
        const present = new Set(this.state.entityStates.map(entity => entity.templateId));
        const added: DnD5eEncounterEvent[] = [];
        for (const id of this.partyIds) {
            const profile = this.profiles.get(id);
            if (present.has(id) || profile?.role !== "pc") continue;
            const event = addEntityFromProfile(profile);
            this.applyEvent(event);
            added.push(event, ...this.applyAuthorityEvents(event));
        }
        return added;
    }

    private applyAuthorityEvents(event: DnD5eEncounterEvent): DnD5eEncounterEvent[] {
        const generated = this.pcAuthority?.after(this.state, event) ?? [];
        for (const applied of generated) this.applyEvent(applied);
        return generated;
    }

    /** Turn flow only makes sense in the matching phase; everything else is allowed throughout. */
    private assertAllowedInPhase(event: DnD5eEncounterEvent): void {
        const { phase } = this.state;
        if (event.type === "startCombat") {
            if (phase !== "setup") throw new Error("Combat has already started");
            if (this.state.initiativeOrder.length === 0) throw new Error("Add at least one entity before starting combat");
        }
        if (event.type === "endCombat" && phase !== "running") throw new Error("Combat is not running");
        if (event.type === "nextTurn" && phase !== "running") throw new Error("Combat is not running");
        if (event.type === "addParty" && phase !== "setup") throw new Error("Add party is only available during setup");
    }

    /**
     * A new entity takes its name and HP from the stored template, not from the client. A player
     * character also brings the HP it left its last combat with.
     */
    private resolveFromTemplate(event: DnD5eEncounterEvent): DnD5eEncounterEvent {
        if (event.type !== "addEntity") return event;
        const profile = this.profiles.get(event.values.templateId);
        if (!profile) throw new Error(`Entity template ${event.values.templateId} not found`);
        return addEntityFromProfile(profile, event.values.hidden);
    }

    protected validateEvent(event: DnD5eEncounterEvent): DnD5eEncounterEvent {
        return validateDnD5eEvent(event);
    }

    protected applyEvent(event: DnD5eEncounterEvent): void {
        DnD5eEventProcessor.applyEvent(this.state, event);
    }

    protected findEntity(entityId: number) {
        const entity = this.state.entityStates.find((e) => e.instanceId === entityId);
        if (!entity) throw new Error(`Entity ${entityId} not found`);
        return entity;
    }
}
