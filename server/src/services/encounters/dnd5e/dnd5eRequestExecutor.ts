import { lifecycleReview } from "./lifecycle.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { afterDamage, finishBoundary, resolveSaves, triggerBoundary } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import type { EffectContext } from "shared/DTO/effects/types.js";
import { effectAnchors, effectSlice, replaceEffects, type ApplicationIntent, type ApplicationReplay, type EffectKeys, type GraphReplay, type SaveResult } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import {
    changeEffects, heldConcentration, reactionsBlocked, sameConcentration, spellRiders, type EffectChange,
} from "shared/domain/encounters/dnd5e/combat/applications.js";
import { resolvePreset } from "src/api/compendium/effects/effectResolution.js";
import type { EffectsState, PendingEffect } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { linkedRecipients, settleDamage } from "shared/domain/encounters/dnd5e/combat/linkedDamage.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import type { RosterMember, RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { randomInt } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { placementRefusalText, resolvePlacement } from "shared/domain/encounters/dnd5e/combat/reserves.js";
import { advanceTurn, currentSlot, extraSlotId, scheduledSuccessor } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { changeSchedule, dueReminders, passedReminders, samePlan, scheduleClock, scheduleOf, scheduleRefusalText, type ReminderAnswer } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { hasExtraTurn } from "shared/domain/encounters/dnd5e/combat/roster.js";
import { openingPlacement, placeChange } from "shared/domain/encounters/dnd5e/combat/openingOrder.js";
import { conflictText, replaceRepresentatives, resolveMembership, timingConflict, type MembershipRefusal, type TimingConflict } from "shared/domain/encounters/dnd5e/combat/rosterSharing.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { BurialFacts } from "shared/domain/encounters/dnd5e/entity.js";
import { placementEffects } from "shared/domain/encounters/dnd5e/combat/graveMove.js";
import { finalIdentities, resolvePublicIdentity } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import type { SqlExecutor } from "src/db.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { openComposition } from "src/api/encounters/library/libraryService.js";
import type { PoolConnection } from "mysql2/promise";
import { holdsMark, movableMark, moveMark, recordMarkDrop, withoutLostMarks } from "shared/domain/encounters/dnd5e/pcRangerMark.js";
import { readRelentlessHunters } from "./rangerFocus.js";
import { payForBeast, payForMark } from "src/api/pcSheets/pcRangerUse.js";
import { payForWizard } from "src/api/pcSheets/pcWizardUse.js";
import { payForReaction } from "src/api/pcSheets/pcReactionUse.js";
import { payForArtificer } from "src/api/pcSheets/pcArtificerUse.js";
import { payForDruid } from "src/api/pcSheets/pcDruidUse.js";
import type { NewAction, SheetUse } from "./history/actionRecord.js";
import { approveProposal } from "./actionProposals.js";
import type { ActionEffect } from "./actionEffects.js";
import { assertNoSurvivalChoice, prepareActionUse, type PreparedBlast, type PreparedStrike } from "./prepareActionUse.js";
import type { PcEncounterAuthority } from "./pcEncounterAuthority.js";
import { settledOutcomes, type PreparedDamage } from "./damageRequest.js";
import { LINK_REFUSED, prepareReviewedDamage } from "./prepareReviewedDamage.js";
import { BaseRequestExecutor } from "../requestExecutor.js";
import { EncounterAuthorizationError } from "../EncounterAuthorizationError.js";
import { onlyPrivateSince } from "./history/privateWork.js";
import { prepareReversal } from "./history/commitReversal.js";
import { rosterBefore } from "./history/boardAt.js";
import { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { DnD5eEncounterEvent, isEntityEvent, type TurnAdvance } from "shared/domain/encounters/dnd5e/events/types.js";
import type { RosterRequest, ResolvedRosterChange } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { makeEntityStateful } from "shared/domain/encounters/dnd5e/events/modules/global.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { isOrdinaryRosterCommand, validateDnD5eEvent } from "./dnd5eEventValidator.js";
import { expandComposition, expandPrep, isPrepCommand } from "./prepExpansion.js";
import { authorizeDnD5eEvent } from "./dnd5eEventAuth.js";
import { controlsEntity, hpDisplayFor, isInPlay, turnAccess, turnRunId } from "shared/domain/encounters/dnd5e/view.js";
import { UserDB } from "src/api/users/types.js";
import { usesDeathSaves } from "shared/domain/encounters/dnd5e/settings.js";
import { EntityCombatProfile, getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { getEncounterPartyIds } from "src/api/campaigns/campaignModel.js";

export type CombatProfileLoader = (ids: number[], transaction?: SqlExecutor) => Promise<EntityCombatProfile[]>;
const membershipRefusals: Record<MembershipRefusal, string> = {
    unavailable: "These combatants cannot share a turn. Refresh the encounter and try again.",
    chooseScore: "Their initiative totals differ. Choose the one to keep or leave it blank.",
    score: "That initiative no longer fits these combatants. Refresh the encounter and try again.",
};
const markWaits = {
    turn: "The mark can move on the caster's turn.",
    laterTurn: "The mark can move on a later turn of the caster.",
};
const hpEvents = new Set<DnD5eEncounterEvent["type"]>(["damage", "heal", "setHp", "setCurrentHp"]);

export function isCombatRecordingEvent(event: DnD5eEncounterEvent) {
    return event.type === "damage" || event.type === "heal" || event.type === "setHp" ||
        event.type === "setCurrentHp" || event.type === "setTempHp" ||
        event.type === "setDeathSaves" || event.type === "restoreFromGrave";
}

function validateHpBatch(events: DnD5eEncounterEvent[]) {
    const type = events[0]?.type;
    if (type !== "damage" && type !== "heal" && type !== "setTempHp") return;
    // Mixed commands are ordered sequences and may revisit a target, e.g. damage followed by healing.
    const targets = new Set<number>();
    for (const event of events) {
        if (event.type !== type) return;
        targets.add(event.values.targetId);
    }
    if (events.length > 500 || targets.size !== events.length) {
        throw new Error("Choose up to 500 distinct HP targets");
    }
}

type IdOf<T> = T extends { id: infer K } ? K : T;

export function changedIds<T extends number | string | { id: number | string }>(before: T[], after: T[]) {
    const id = (row: T) => (typeof row === "object" ? row.id : row) as IdOf<T>;
    const old = new Map(before.map(row => [id(row), row]));
    const next = new Map(after.map(row => [id(row), row]));
    return [...new Set([...old.keys(), ...next.keys()])].filter(key => !isDeepStrictEqual(old.get(key), next.get(key)));
}

/** One sparse diff for both canonical replay and the journal's reversible slices. */
export function effectDelta(previous: EffectsState, next: EffectsState) {
    if (previous === next) return null;
    const dueDamage = changedIds(previous.dueDamage ?? [], next.dueDamage ?? []);
    const settlements = changedIds(previous.settlements ?? [], next.settlements ?? []);
    const markDrops = changedIds(previous.markDrops ?? [], next.markDrops ?? []);
    const keys: EffectKeys = {
        applications: changedIds(previous.applications, next.applications),
        legacy: changedIds(previous.legacy, next.legacy),
        pending: changedIds(previous.pending, next.pending),
        manualConcentration: changedIds(previous.manualConcentration, next.manualConcentration),
        fallenProne: changedIds(previous.fallenProne, next.fallenProne),
        ...(dueDamage.length && { dueDamage }), ...(settlements.length && { settlements }),
        ...(markDrops.length && { markDrops }),
    };
    if (Object.values(keys).every(ids => !ids.length) && previous.nextId === next.nextId) return null;
    return { keys, before: effectSlice(previous, keys), after: effectSlice(next, keys), nextId: next.nextId };
}

export function effectReplay(previous: EffectsState, next: EffectsState, command?: EffectChange, results?: SaveResult[]): GraphReplay | null {
    const delta = effectDelta(previous, next);
    if (!delta) return null;
    const { keys, before, after, nextId } = delta;
    const affected = new Set([...keys.fallenProne, ...keys.manualConcentration]);
    const references = new Set<number>();
    for (const prompt of [...before.pending, ...after.pending, ...(results?.map(r => r.prompt) ?? [])]) {
        affected.add(prompt.instanceId);
        const app = previous.applications.find(a => a.id === prompt.applicationId);
        if (typeof app?.source === "number") references.add(app.source);
        if (typeof prompt.save.anchor === "object") references.add(prompt.save.anchor.instanceId);
    }
    const single = command && "recipientId" in command ? command.recipientId : undefined;
    if (command?.type === "apply") {
        for (const target of command.targets) affected.add(target.instanceId);
    }
    for (const side of [before, after]) {
        for (const entry of side.legacy) affected.add(entry.instanceId);
        for (const entry of side.settlements ?? []) affected.add(entry.instanceId);
        for (const drop of side.markDrops ?? []) {
            for (const row of previous.applications.find(app => app.id === drop.id)?.recipients ?? []) affected.add(row.instanceId);
        }
        for (const app of side.applications) {
            if (typeof app.source === "number") references.add(app.source);
            for (const id of effectAnchors(app.snapshot)) references.add(id);
            const other = side === before ? after : before;
            const peer = other.applications.find(candidate => candidate.id === app.id);
            for (const recipient of app.recipients) {
                // Ignore only unchanged peers. Concentration loss may remove hidden
                // recipients even on the same application as a targeted edit.
                if ((results || single !== undefined) && recipient.id !== single &&
                    isDeepStrictEqual(app.clock, peer?.clock) &&
                    isDeepStrictEqual(recipient, peer?.recipients.find(r => r.id === recipient.id))) continue;
                affected.add(recipient.instanceId);
                for (const id of effectAnchors(recipient.overrides)) references.add(id);
            }
        }
    }
    // Explicit applications, including library picks, share the manual correction
    // checks. The resolved application itself records the installed revision.
    return { kind: command?.type === "noDamage" ? "settlement" : command ? "manual" : "placement", keys, resolved: after, nextId,
        affectedIds: [...affected], references: [...references] };
}

/** Conditions set by hand or from a sheet that stop their bearer, as an HP drop to zero does. */
export function setsIncapacity(event: DnD5eEncounterEvent, impliedConditions?: boolean) {
    return event.type === "setConditions" && event.values.conditions.some(c =>
        c.name.toLowerCase() === "incapacitated" || (impliedConditions !== false &&
            ["paralyzed", "petrified", "stunned", "unconscious"].includes(c.name.toLowerCase())));
}

export function isPlacement(event: DnD5eEncounterEvent) {
    return event.type === "startCombat" || event.type === "removeEntity" || event.type === "moveToGrave" ||
        event.type === "restoreFromGrave" || (event.type === "rosterChange" &&
            (event.values.type === "park" || event.values.type === "deploy"));
}

function isAddition(event: DnD5eEncounterEvent) {
    return event.type === "addEntity" || (event.type === "rosterChange" && event.values.type === "add");
}

/** An addition begins a turn only in a running fight where nobody was left to act. It is then a placement too.
 * The last step of one can be a second turn. */
export function opensTurn(event: DnD5eEncounterEvent, before: RosterState, after: RosterState) {
    return (isAddition(event) || (event.type === "rosterChange" && event.values.type === "addTurn")) && before.phase === "running" && !currentSlot(before) && !!currentSlot(after);
}

function checkRemoval(effects: EffectsState, id: number) {
    if (effects.applications.some(app => app.source === id || effectAnchors(app.snapshot).includes(id) ||
        app.recipients.some(recipient => effectAnchors(recipient.overrides).includes(id)))) {
        throw new Error("End or reassign linked effects before removing this combatant");
    }
}

function removeStagedRecipient(effects: EffectsState, id: number): EffectsState {
    return {
        ...effects,
        applications: effects.applications.flatMap(app => {
            const recipients = app.recipients.filter(r => r.instanceId !== id);
            if (!recipients.length) return [];
            return recipients.length === app.recipients.length ? [app] : [{ ...app, recipients, revision: app.revision + 1 }];
        }),
        legacy: effects.legacy.filter(f => f.instanceId !== id),
        manualConcentration: effects.manualConcentration.filter(source => source !== id),
        fallenProne: effects.fallenProne.filter(target => target !== id),
        pending: effects.pending.filter(p => p.instanceId !== id),
    };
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

type UseReaction = Extract<DnD5eEncounterEvent, { type: "useReaction" }>;

export class DnD5eRequestExecutor extends BaseRequestExecutor<DnD5eEncounterState> {
    private profiles = new Map<number, EntityCombatProfile>();
    private partyIds: number[] = [];
    private prep?: DnD5eEncounterEvent[];
    private isGm = false;
    private effect?: ApplicationReplay;
    private turn?: { eligible: boolean; state: RosterState; effects: GraphReplay | null };
    canUseTemplates?: (ids: ReadonlySet<number>) => Promise<boolean>;
    preparePcAuthority?: (ids: ReadonlySet<number>, mayStart: boolean) => Promise<PcEncounterAuthority>;
    pcAuthority?: PcEncounterAuthority;
    reversal?: Extract<Awaited<ReturnType<typeof prepareReversal>>, { ok: true }>;
    /** The accepted review. Private: the operation carries only the damage it causes. */
    reviewedDamage?: PreparedDamage;
    private afterHit?: ActionEffect;
    /** What the caster regains from the damage of its own hit. */
    private drain?: Extract<DnD5eEncounterEvent, { type: "heal" }>;
    private strikes?: PreparedStrike[];
    /** The save that follows the attack, for a use that asks for both. */
    private blast?: PreparedBlast;
    /** Who holds a Hunter's Mark that damage cannot end, as the request found them. No hit of a request starts another focus. */
    private relentless: ReadonlySet<number> = new Set();
    private reviewer?: UserDB;
    /** The named reaction this request paid for. Private: the operation carries only what the table may read. */
    actionUse?: NewAction["actionUse"];
    paidReaction?: SheetUse;
    private sheetEvents?: DnD5eEncounterEvent[];
    /** Applied once the mark it follows stands. */
    private markForm?: EffectChange;
    /** Takes the cost on the locked sheet. A test without a database replaces it. */
    payForReaction = payForReaction;
    /** Checks a reviewed hit against the locked board. A test without a database replaces it. */
    prepareDamage = prepareReviewedDamage;
    /** The encounter's own campaign, locked with the board. */
    campaign?: { id: number; active: boolean };
    transaction?: SqlExecutor;
    actionStore?: Pick<typeof actionModel, "ensureRun" | "currentRun" | "resetRun" | "append">;

    constructor(state: DnD5eEncounterState, private readonly loadProfiles: CombatProfileLoader = getCombatProfiles) {
        super(state);
    }

    get combatProfiles(): ReadonlyMap<number, EntityCombatProfile> {
        return this.profiles;
    }

    /** Check the request against the queued board before loading profiles or expanding events. */
    protected async prepareEvents(events: DnD5eEncounterEvent[], user: UserDB, baseVersion?: number): Promise<void> {
        validateHpBatch(events);
        if (events.every(event => event.type === "setTempHp") && (events.length > 1 || baseVersion !== undefined) && !await this.unchangedSince(baseVersion)) {
            throw new Error("The encounter changed. Review the targets and try again.");
        }
        // A correction replaces the balance the GM read, whatever travels with it.
        if (baseVersion !== undefined && events.some(event => event.type === "setTempHp" && event.values.correction) && !await this.unchangedSince(baseVersion)) {
            throw new Error("The encounter changed. Review the targets and try again.");
        }
        // A mark carries no turn identity. One sent before a turn began must not spend the reaction that turn just refreshed.
        if (events.some(event => event.type === "setReactionUsed") && !await this.unchangedSince(baseVersion)) {
            throw new Error("The encounter changed. Review the board and mark the reaction again.");
        }
        // A change can share an older board within a fight. After Reset and Start the same IDs
        // belong to a new fight, so nothing sent before it applies, whatever the event type.
        if (this.transaction && this.state.phase !== "setup" && baseVersion !== undefined &&
            baseVersion < this.state.version) {
            const start = await actionModel.currentStartVersion(this.state.id, this.transaction);
            if (start !== null && baseVersion < start) {
                throw new Error("Combat restarted. Review the board and try again.");
            }
        }
        // Both replace values someone read. A late save click can undo stabilization or record the third success twice.
        if (this.state.phase === "running" && baseVersion !== undefined &&
            events.some(event => event.type === "setCurrentHp" || event.type === "setDeathSaves") &&
            !await this.unchangedSince(baseVersion)) {
            throw new Error("The encounter changed. Review the targets and try again.");
        }
        this.isGm = Boolean(user.is_gm);
        const effect = events.find(event => event.type === "effect");
        if (effect) {
            if (events.length !== 1) throw new Error("Change effects in a separate request");
            const command = effect.values;
            // Turned away before anything is looked up, so the answer says nothing about what is due.
            if (command.type === "noDamage" && !this.isGm) this.authorizeEvent(effect, user);
            const replaces = "replaces" in command ? command.replaces : undefined;
            // A correction can restore an earlier revision. A different edit can
            // then reuse that revision number, so absolute edits need both guards.
            if (("applicationId" in command || command.type === "endConcentration" ||
                command.type === "stand" || command.type === "exhaustion" || command.type === "resolve" ||
                ("concentration" in command && command.concentration === "replace" && !replaces)) && !await this.unchangedSince(baseVersion)) {
                throw new Error("Review the current effect before replacing or ending it");
            }
            // The choice is consent to end one particular concentration, so it names it by IDs.
            if (replaces && !sameConcentration(replaces, this.concentrationToReplace(command))) {
                throw new Error("Concentration changed. Choose again.");
            }
        }
        const action = events.find(event => event.type === "useAction");
        if (action && (events.length !== 1 || this.state.phase !== "running" || !await this.unchangedSince(baseVersion))) {
            throw new Error("Review one action on the current board.");
        }
        const review = events.find(event => event.type === "reviewDamage");
        if (review && events.length !== 1) throw new Error("Apply reviewed damage in a separate request");
        if (review?.values.recipients.some(row => "mastery" in row) && !await this.unchangedSince(baseVersion)) {
            throw new Error("The hit changed. Review it and try again.");
        }
        const advancing = events.find(event => event.type === "advanceTurn");
        if (advancing && events.length !== 1) throw new Error("Advance the turn in a separate request");
        for (const event of events) {
            if (event.type !== "startCombat" || !event.values.openingHp) continue;
            if (!this.isGm) this.authorizeEvent(event, user);
            if (event.values.openingHp.expectedVersion !== this.state.version) {
                throw new Error("The encounter changed. Review starting HP before starting combat.");
            }
        }
        // The GM judged these by the turn, HP and effects of one board, which nothing else in the request names.
        // Players are turned away by the event's own check.
        const running = this.state.phase === "running";
        if (this.isGm && running && events.some(event => event.type === "moveToGrave") && !await this.unchangedSince(baseVersion)) {
            throw new Error("The encounter changed. Review the board and move this combatant again.");
        }
        for (const event of events) {
            if (event.type !== "restoreFromGrave" || !this.isGm) continue;
            const { expectedVersion } = event.values;
            if ((running || expectedVersion !== undefined) && !await this.unchangedSince(expectedVersion ?? baseVersion)) {
                throw new Error("The encounter changed. Review when this combatant acts and restore it again.");
            }
        }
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
        const sheetUse = events.find(event => event.type === "useBeast" || event.type === "useWizard" || event.type === "useMark" || event.type === "useDruid" || event.type === "useArtificer");
        if (sheetUse && (events.length !== 1 || !running || !await this.unchangedSince(baseVersion))) {
            throw new Error("Review the current board and submit this sheet action separately.");
        }
        const move = events.find(event => event.type === "moveMark");
        if (move && (events.length !== 1 || !running || !await this.unchangedSince(baseVersion))) {
            throw new Error("Review the current board and move the mark in a separate request.");
        }
        const use = events.find(event => event.type === "useReaction");
        if (use) {
            if (events.length !== 1 || !this.transaction || !this.campaign) throw new Error("Use one reaction in a separate request");
            if (!running) throw new Error("Combat is not running");
        }
        const roster = events.filter(event => event.type === "roster");
        const commands = roster.map(event => event.values.command);
        // Plain adds can also be followed by ordinary edits on the evolving draft.
        const prep = commands.some(command => !isOrdinaryRosterCommand(command));
        const references = new Set<number>();
        if (roster.length) {
            if (!this.isGm) this.authorizeEvent(roster[0], user);
            if (roster.length !== events.length || roster.length > 100) throw new Error("Invalid roster batch");
            for (const { values: { command, expectedVersion } } of roster) {
                if (expectedVersion !== this.state.version) throw new Error("Refresh the roster and try again");
                if (command.type === "add") references.add(command.templateId);
                if (command.type === "deploy") {
                    for (const member of this.state.entityStates) {
                        if (command.memberIds.includes(member.instanceId)) references.add(member.templateId);
                    }
                }
            }
        }
        const application = commands.find(command => command.type === "applyComposition");
        let composition;
        if (application) {
            if (!this.transaction || commands.length !== 1 || baseVersion !== this.state.version) {
                throw new Error("Apply one composition to the current roster");
            }
            composition = await openComposition(this.transaction, user, this.state.id, application.id, application.revision);
            for (const id of composition.ids) references.add(id);
        }
        const instanceIds = new Set<number>();
        const addParty = this.isGm && events.some(event => event.type === "addParty");
        if (addParty || (!prep && commands.some(command => command.type === "add"))) {
            if (!this.transaction && roster.length) throw new Error("Roster additions require locked templates");
            this.partyIds = await getEncounterPartyIds(this.state.id, this.transaction);
        }
        const templateIds = new Set(addParty ? this.partyIds : references);
        for (const event of events) {
            if (event.type === "addEntity") {
                const { templateId } = event.values;
                templateIds.add(templateId);
                if (this.isGm && this.transaction) references.add(templateId);
            }
            if (isEntityEvent(event)) instanceIds.add(event.values.targetId);
            if (event.type === "useReaction" || event.type === "moveMark") instanceIds.add(event.values.targetId);
            if (event.type === "useBeast" || event.type === "useWizard" || event.type === "useMark" || event.type === "useDruid" || event.type === "useArtificer") instanceIds.add(event.values.targetId);
            if (event.type === "removeEntity") instanceIds.add(event.values.instanceId);
            if (event.type === "reviewDamage") {
                const { source, recipients } = event.values;
                if (source) instanceIds.add(source.instanceId);
                for (const { recipient } of recipients) instanceIds.add(recipient.instanceId);
            }
            if (event.type === "damage" || event.type === "heal" || event.type === "setTempHp") {
                const { source } = event.values;
                if (source?.kind === "combatant") instanceIds.add(source.instanceId);
            }
        }
        // Player control and turn participants can depend on the evolving roster.
        const linked = !!this.state.roster?.groups.length || !!this.state.effects?.applications.length;
        const needsRoster = !this.isGm || !!action || !!effect || !!move || roster.length > 0 || events.some(event =>
            event.type === "startCombat" || event.type === "endCombat" || event.type === "advanceTurn" ||
            // Dexterity places a new score or a returning turn among everyone it ties with.
            event.type === "setInitiative" || event.type === "restoreFromGrave" ||
            (linked && (event.type === "reviewDamage" || event.type === "removeEntity" ||
                event.type === "moveToGrave" || isCombatRecordingEvent(event))));
        for (const entity of this.state.entityStates) {
            if (needsRoster || instanceIds.has(entity.instanceId)) templateIds.add(entity.templateId);
        }
        this.pcAuthority = await this.preparePcAuthority?.(templateIds, events.some(event => event.type === "startCombat"));
        const lifecycle = events.find(event => event.type === "endCombat" || event.type === "resetEncounter");
        if (lifecycle?.values.review !== undefined) {
            this.authorizeEvent(lifecycle, user);
            if (events.length !== 1 || !this.transaction || !this.campaign?.active || !this.pcAuthority) {
                throw new Error("Review one action in an active campaign.");
            }
            await lifecycleReview(this.transaction, this.campaign.id, this.state, this.pcAuthority,
                lifecycle.type, lifecycle.values.review);
        }
        // PcEncounterAuthority has now locked the campaign, templates and sheets in order.
        if (references.size && !await this.canUseTemplates?.(references)) throw new Error("Unavailable roster template");
        const profiles = templateIds.size ? await this.loadProfiles([...templateIds], this.transaction) : [];
        this.profiles = new Map(profiles.map((profile) => [profile.id, profile]));
        if (this.transaction && (action || review || events.some(event => event.type === "damage"))) {
            this.relentless = await readRelentlessHunters(this.transaction, this.state);
        }
        if (action) {
            this.authorizeEvent(action, user);
            if (!this.transaction || !this.campaign?.active || !this.pcAuthority) throw new Error("No active encounter.");
            if (action.values.intent.source.kind === "creatureAction" &&
                (!this.isGm || !await this.canUseTemplates?.(new Set([action.values.intent.actor.templateId])))) {
                throw new Error("Choose an available creature action.");
            }
            const db = this.transaction as PoolConnection;
            if (action.values.proposalRevision !== undefined && !this.isGm) throw new Error("The GM resolves this action.");
            // Direct uses are asked too, so none can take the ID of somebody's pending submission.
            const approval = await approveProposal(db, this.state, this.profiles, this.campaign.id, action.values);
            const viewer = { isGm: this.isGm, userId: user.id, campaignId: this.campaign.id };
            const prepared = await prepareActionUse(db, this.state, this.profiles, this.pcAuthority, viewer, action.values, approval);
            this.actionUse = prepared.record;
            this.paidReaction = prepared.sheetUse;
            if ("benefits" in prepared) {
                for (const benefit of prepared.benefits) this.authorizeEvent(benefit, user);
                this.sheetEvents = prepared.benefits;
                if (prepared.lasting) this.effect = this.resolveLasting(prepared.lasting);
            } else if ("stabilize" in prepared) {
                // Only the locked Use review can authorize this benefit on another player's ally.
                this.sheetEvents = [prepared.stabilize];
            } else if ("fall" in prepared) {
                this.authorizeEvent(prepared.fall, user);
                this.sheetEvents = [prepared.fall];
            } else if ("grants" in prepared) {
                this.sheetEvents = prepared.grants;
            } else if ("strikes" in prepared) {
                this.reviewer = user;
                this.strikes = prepared.strikes;
                this.blast = prepared.blast;
            } else if (prepared.hit) {
                this.reviewer = user;
                this.reviewedDamage = await this.prepareDamage(this.transaction, this.state,
                    { userId: user.id, isGm: this.isGm }, this.campaign, prepared.hit);
                if (action.values.intent.source.kind === "pcSpell") await assertNoSurvivalChoice(db, viewer, this.reviewedDamage);
                this.afterHit = prepared.lasting;
                this.drain = prepared.drain;
            } else if (prepared.lasting) {
                // A miss that still leaves an effect resolves it once the attack's riders are spent.
                if (prepared.record.attack) this.afterHit = prepared.lasting;
                else this.effect = this.resolveLasting(prepared.lasting);
            }
        }
        if (sheetUse) {
            this.authorizeEvent(sheetUse, user);
            const member = this.findEntity(sheetUse.values.targetId);
            if (!this.transaction || !this.campaign?.active || !this.pcAuthority?.isBound(member.templateId, member.instanceId)
                || member.inGrave || member.inReserve) throw new Error("Use the character's active, bound copy.");
            const viewer = { isGm: this.isGm, userId: user.id, campaignId: this.campaign.id };
            if (sheetUse.type === "useMark") {
                // The player saw what this cast ends. Refuse to end anything else.
                const { targetId, quarryId, replaces, command } = sheetUse.values;
                const effects = normalizeEffects(rosterState(this.state));
                const held = heldConcentration(effects, targetId);
                // Off the board it can still bring temporary HP. Then only a mark of its own stands in the way.
                const apart = quarryId === undefined && !replaces && !!command.winter && !holdsMark(effects, held);
                if (!apart && (held.manual || held.applications.length ? !replaces || !sameConcentration(held, replaces) : replaces)) {
                    throw new Error("Concentration changed. Choose again.");
                }
                if (!apart && quarryId === undefined && !holdsMark(effects, held)) throw new Error("There is no mark to replace.");
            }
            const before = this.pcAuthority.commandRow(member);
            const paid = sheetUse.type === "useBeast"
                ? await payForBeast(this.transaction as PoolConnection, viewer, member, sheetUse.values, before, rosterState(this.state))
                : sheetUse.type === "useDruid"
                ? await payForDruid(this.transaction as PoolConnection, viewer, member, sheetUse.values, before)
                : sheetUse.type === "useWizard"
                ? await payForWizard(this.transaction as PoolConnection, viewer, member, sheetUse.values, before,
                    normalizeEffects(rosterState(this.state)).nextId)
                : sheetUse.type === "useMark"
                ? await payForMark(this.transaction as PoolConnection, viewer, member, sheetUse.values, before)
                : await payForArtificer(this.transaction as PoolConnection, viewer, member, sheetUse.values, before);
            if ("effect" in paid && paid.effect) this.effect = this.resolveEffect(paid.effect);
            const ownEffect = (event: DnD5eEncounterEvent) => sheetUse.type === "useMark" && event.type === "effect";
            if (sheetUse.type === "useMark") this.authorizeMark(paid.events.filter(ownEffect), sheetUse.values.targetId, user);
            for (const event of paid.events) if (!ownEffect(event)) this.authorizeEvent(event, user);
            if (paid.payment.kind === "reaction") this.paidReaction = { entityId: member.templateId, ...paid.payment.reaction };
            this.pcAuthority.stageCommand(member, before, paid.after, paid.payment);
            this.sheetEvents = paid.events;
            if ("form" in paid) this.markForm = paid.form;
        }
        if (move) {
            this.authorizeEvent(move, user);
            this.effect = this.resolveMarkMove(move.values, user);
            this.pcAuthority?.moveBeastMark(this.findEntity(move.values.targetId));
        }
        if (use) {
            this.authorizeEvent(use, user);
            await this.useReaction(use.values, user, baseVersion);
        }
        if (review) {
            if (!this.transaction || !this.campaign) throw new Error("Reviewed damage requires a locked encounter");
            this.authorizeEvent(review, user);
            this.reviewer = user;
            this.reviewedDamage = await this.prepareDamage(
                this.transaction, this.state, { userId: user.id, isGm: this.isGm }, this.campaign, review.values);
        }
        if (composition) {
            if (!this.transaction || !this.pcAuthority) throw new Error("Missing composition authority");
            const data = await composition.resolve();
            const { events, effects } = await expandComposition(this.transaction, this.state, user, data, this.pcAuthority);
            if (effects) {
                const values = effectReplay(effects.before, effects.after);
                if (!values) throw new Error("Missing starting effects");
                events.push({ type: "effectChange", values });
            }
            this.prep = events;
        } else if (prep) {
            if (!this.transaction || !this.pcAuthority || !commands.every(isPrepCommand)) {
                throw new Error("Prepare copies or roll initiative in a separate request");
            }
            this.prep = await expandPrep(this.transaction, this.state, commands, this.pcAuthority);
        }
        if (effect) {
            const command = effect.values;
            if (command.type === "resolve") {
                const effects = normalizeEffects(rosterState(this.state));
                const choices = "resolutions" in command ? command.resolutions : [command];
                const resolved = resolveSaves(effects, choices, this.state.settings.automation.concentrationLoss);
                const replay = resolved && effectReplay(effects, resolved.state, undefined, resolved.results);
                if (this.state.phase !== "running" || !replay || !resolved) throw new Error("Review the current saves");
                this.effect = { ...replay, kind: "resolution", results: resolved.results };
            } else if (command.type === "preset") {
                if (!this.transaction) throw new Error("A preset requires a locked encounter");
                const actor = typeof command.source === "number" ? this.findEntity(command.source) : undefined;
                if (actor && !this.isGm) {
                    const profile = this.profiles.get(actor.templateId);
                    if (!isInPlay(actor) || !profile || !controlsEntity({ isGm: false, userId: user.id }, profile)) {
                        throw new Error("Unavailable effect source");
                    }
                }
                const { change, context } = await resolvePreset(this.transaction, this.state.id, user, command, actor?.templateId);
                this.effect = this.resolveEffect(change, context);
            } else if (command.type === "exhaustion") {
                const member = this.findEntity(command.instanceId);
                if (this.state.phase === "ended" || member.inReserve || member.inGrave) throw new Error("Unavailable combatant");
                this.effect = { kind: "exhaustion", affectedIds: [member.instanceId], references: [], level: command.level };
            } else this.effect = this.resolveEffect(command);
        }
        if (advancing) {
            const access = turnAccess(rosterState(this.state), { isGm: this.isGm, userId: user.id },
                id => this.profiles.get(id));
            if (!access) throw new Error("No active turn");
            const run = this.transaction && await this.actionStore?.currentRun(this.state.id, this.transaction);
            const { token, controllers, resolutions, pendingIds } = advancing.values;
            const board = rosterState(this.state);
            const next = advanceTurn(board, turnRunId(this.state.id, run?.runId ?? null), token);
            // The usual cause is two people ending the same turn: it moved on once, as both wanted.
            if (!next) throw new Error("Turn changed already, so this did nothing. The board shows whose turn it is.");
            if (!isDeepStrictEqual(controllers, access.controllers) ||
                baseVersion === undefined || !Number.isSafeInteger(baseVersion) || baseVersion < 0 || baseVersion > board.version ||
                (pendingIds.length && !await this.unchangedSince(baseVersion))) {
                throw new Error("Turn changed. Refresh the encounter and try again.");
            }
            // Deployment, a burial or a new score can replace the scheduled successor without changing
            // the acting position's token. Unrelated intervening hits still permit advance.
            if (baseVersion !== board.version) {
                // A fight without a journal cannot show what was next at that version.
                const intervening = run && this.transaction ? await actionModel.listAfter(run, baseVersion, this.transaction) : null;
                if (intervening?.some(action => action.appliedEvents.some(event =>
                    event.type === "rosterChange" && (event.values.type === "deploy" || event.values.type === "park")))) {
                    throw new Error("Deployment changed. Refresh the encounter and try again.");
                }
                // Compare who is really next then and now, whatever moved them.
                const shown = intervening && rosterBefore(board, intervening);
                if (!shown || scheduledSuccessor(shown)?.id !== scheduledSuccessor(board)?.id) {
                    throw new Error("The next turn changed. Refresh the encounter and try again.");
                }
            }
            // Whatever the GM settles or puts off must be exactly what this advance passes.
            if (this.isGm) {
                const due = passedReminders(scheduleOf(board), scheduleClock(board), scheduleClock(next.state));
                const answers = this.reminderAnswers(advancing.values);
                if (answers.length !== due.length || due.some((item, index) => !samePlan(answers[index], item))) {
                    throw new Error("The reminders for this turn changed. Review them before advancing.");
                }
            }
            this.turn = { eligible: access.eligible, state: next.state,
                effects: this.turnEffects(board, next, advancing.values, user) };
            // Explicit outcomes require control in addition to the outgoing grant.
            if (resolutions && this.turn.effects) this.effect = this.turn.effects;
        }
    }

    private turnEffects(board: RosterState, turn: NonNullable<ReturnType<typeof advanceTurn>>,
        { pendingIds, resolutions = [], defer }: TurnAdvance, user: UserDB): GraphReplay | null {
        const [end, start] = scheduledBoundaries(board, { type: "advance", turn });
        const effects = normalizeEffects(board);
        const finished = finishBoundary(effects, end, pendingIds, resolutions, defer);
        // Listing a check defers it, so a stale client must not list one its player no longer runs.
        const listed = new Set(pendingIds);
        const mayList = ({ id, instanceId }: PendingEffect) => {
            if (this.isGm || !listed.has(String(id)) || end.slot.memberIds.includes(instanceId)) return true;
            const member = this.findEntity(instanceId);
            const profile = this.profiles.get(member.templateId);
            return isInPlay(member) && !!profile && controlsEntity({ isGm: false, userId: user.id }, profile);
        };
        if (!finished?.projected.pending.every(mayList)) {
            throw new Error("Pending saves changed. Refresh the encounter and try again.");
        }
        const next = triggerBoundary(finished.state, start, turn.state);
        const { projected, explicit, results } = finished;
        const replay = effectReplay(effects, next, undefined, results);
        if (!replay) return null;
        const explicitIds = new Set<number>();
        if (results.length) {
            const choices = effectReplay(projected, explicit, undefined, results);
            if (!choices) throw new Error("Review the current saves");
            for (const id of choices.affectedIds) explicitIds.add(id);
        }
        return { ...replay, kind: "turn", results, explicitIds: [...explicitIds] };
    }

    protected authorizeEvent(event: DnD5eEncounterEvent, user: UserDB): void {
        const viewer = { userId: user.id, isGm: Boolean(user.is_gm) };
        authorizeDnD5eEvent({
            state: this.state,
            isGm: viewer.isGm,
            mayEndTurn: this.turn?.eligible,
            effect: this.effect,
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
        const applied = this.applyBoardStep(requested);
        // Record the server's own consequences before the base executor copies them.
        this.pcAuthority?.recordConsequences(applied);
        return applied;
    }

    private applyBoardStep(requested: DnD5eEncounterEvent): DnD5eEncounterEvent[] {
        this.assertAllowedInPhase(requested);
        const opening = this.state.phase === "setup" ? { ...rosterState(this.state) } : undefined;
        const clock = scheduleClock(this.state);
        // Snapshot the roster once. Vitals can change in place during a hit.
        const processConsequences = requested.type !== "history" && requested.type !== "reviewDamage" &&
            !(requested.type === "useAction" && (this.reviewedDamage || this.strikes || this.actionUse?.attack));
        const tracked = this.pcAuthority && processConsequences ? rosterState(this.state) : undefined;
        const before = tracked && { ...tracked, entityStates: tracked.entityStates.map(member => ({ ...member })) };
        const applied = this.applyRequested(requested);
        if (before) this.pcAuthority?.updateWizards(this.state, applied, before, (targetId, { effect, clearHp }) => {
            const generated: DnD5eEncounterEvent[] = [];
            if (effect) {
                const replay: DnD5eEncounterEvent = { type: "effectChange", values: this.resolveEffect(effect) };
                this.applyEvent(replay);
                generated.push(replay);
            }
            if (clearHp) {
                const clear: DnD5eEncounterEvent = { type: "setTempHp", values: { targetId, tempHp: 0 } };
                this.applyEvent(clear);
                generated.push(clear);
            }
            applied.push(...generated);
            return generated;
        });
        // Whatever began a turn, what it passed is recorded with it. A correction puts back what was recorded.
        // Each reviewed hit already came through this method. Its settlement only records
        // the outcomes. Running this pass on the outer request would add a second save.
        if (processConsequences) {
            if (before) for (const expired of this.pcAuthority?.updateDruids(this.state, applied, before) ?? []) {
                this.applyEvent(expired);
                applied.push(expired);
            }
            if (before) this.pcAuthority?.updateMonks(this.state, applied, before);
            // After the Druid pass, whose expiry can itself clear the temporary HP a Defensive Field gave.
            this.pcAuthority?.updateArtificers(this.state, applied);
            if (before) this.pcAuthority?.updatePaladins(this.state, applied, before);
            if (before) this.pcAuthority?.updateBeasts(this.state, applied, before);
            const passed = passedReminders(scheduleOf(this.state), clock, scheduleClock(this.state));
            const answers = requested.type === "advanceTurn" ? this.reminderAnswers(requested.values) : [];
            if (passed.length) {
                const event: DnD5eEncounterEvent = { type: "remindersDue",
                    values: { due: dueReminders(this.state, passed, answers) } };
                this.applyEvent(event);
                applied.push(event);
            }
        }
        // A total typed in preparation is saved with its place. A manual order is already the GM's own.
        const order = opening && !(requested.type === "roster" && requested.values.command.type === "order") &&
            openingPlacement(opening, rosterState(this.state), this.profiles);
        if (order) {
            const event: DnD5eEncounterEvent = { type: "rosterChange", values: order };
            this.applyEvent(event);
            applied.push(event);
        }
        return applied;
    }

    /** Whether the board is the one of that version, apart from private work of the GM. */
    private async unchangedSince(version: number | undefined) {
        const passed = this.state.version - (version ?? NaN);
        if (version === undefined || passed === 0) return passed === 0;
        if (!(passed > 0 && passed <= (this.state.schedule?.edits ?? 0)) || !this.transaction) return false;
        const run = await this.actionStore?.currentRun(this.state.id, this.transaction);
        const since = run ? await actionModel.listAfter(run, version, this.transaction) : [];
        return onlyPrivateSince(version, this.state.version, since);
    }

    /** Whether nobody touched this combatant's reaction since that version: no mark, no use and no turn of its own that
     * refreshed it, also not by a correction. A hit or somebody else's turn in between does not matter. */
    private async reactionUntouchedSince(version: number | undefined, instanceId: number) {
        const passed = this.state.version - (version ?? NaN);
        if (version === undefined || passed === 0) return passed === 0;
        const run = passed > 0 && this.transaction && await this.actionStore?.currentRun(this.state.id, this.transaction);
        if (!run || !this.transaction) return false;
        const since = await actionModel.listAfter(run, version, this.transaction);
        if (since.length !== passed) return false;
        const key = `reaction:${instanceId}`;
        const touches = (action: typeof since[number]) => action.readKeys.includes(key) || action.writeKeys.includes(key);
        const corrected = new Set(since.flatMap(action => action.reversal?.targets.map(target => target.operationId) ?? []));
        const originals = corrected.size ? await actionModel.listAfter(run, 0, this.transaction) : [];
        return !since.some(touches) && !originals.some(action => corrected.has(action.operationId) && touches(action));
    }

    private checkReaction(targetId: number) {
        if (reactionsBlocked(this.state.effects, targetId)) throw new Error("This combatant cannot take Reactions right now.");
    }

    /** Pays for a named reaction before the mark is set. Whatever fails later takes the payment back with it. */
    private async useReaction({ targetId, ...request }: UseReaction["values"], user: UserDB, baseVersion?: number) {
        const { transaction, campaign, pcAuthority } = this;
        if (!transaction || !campaign || !pcAuthority) throw new Error("A named reaction requires a locked encounter");
        const member = this.findEntity(targetId);
        if (member.inGrave || member.inReserve) throw new Error("This combatant is not in play.");
        if (!pcAuthority.isBound(member.templateId, targetId)) {
            throw new Error("This copy does not share the character's sheet. Mark its reaction by hand.");
        }
        this.checkReaction(targetId);
        const spent = member.reactionUsed;
        if (request.expected.reactionUsed !== spent || request.override !== spent || !await this.reactionUntouchedSince(baseVersion, targetId)) {
            throw new Error("This reaction changed since you looked. Nothing was spent. Review it and try again.");
        }
        // The engine runs every request in one transaction on a pooled connection.
        const before = pcAuthority.commandRow(member);
        const { changed, after, ...paid } = await this.payForReaction(transaction as PoolConnection,
            { isGm: this.isGm, userId: user.id, campaignId: campaign.id }, member.templateId, request, before,
            currentSlot(rosterState(this.state))?.memberIds.includes(targetId) ? "own" : "other");
        if (changed) pcAuthority.stageCommand(member, before, after, { kind: "reaction", reaction: paid });
        this.paidReaction = { entityId: member.templateId, ...paid };
    }

    /** A player's request says nothing about reminders and is never refused over one. */
    private reminderAnswers({ reminders = [] }: TurnAdvance): ReminderAnswer[] {
        return this.isGm ? reminders : [];
    }

    private applyRequested(requested: DnD5eEncounterEvent): DnD5eEncounterEvent[] {
        if (requested.type === "useBeast") {
            if (!this.pcAuthority?.beastChanges.some(row => row.pools)) throw new Error("Missing companion payment");
            return [];
        }
        if (requested.type === "useWizard" || requested.type === "useMark" || requested.type === "useDruid" || requested.type === "useArtificer") {
            if (!this.sheetEvents?.length) throw new Error("Missing live sheet payment");
            const applied = this.sheetEvents.flatMap(event => this.applyRequested(event));
            if (this.markForm) {
                // Resolved on the new board, so that it follows the casting just made and no earlier one.
                this.effect = this.resolveEffect(this.markForm);
                applied.push(...this.applyRequested({ type: "effect", values: this.markForm }));
            }
            return applied;
        }
        if (requested.type === "effect" || requested.type === "moveMark") {
            if (!this.effect) throw new Error("Missing resolved effect");
            const replay: DnD5eEncounterEvent = { type: "effectChange", values: this.effect };
            this.applyEvent(replay);
            const applied: DnD5eEncounterEvent[] = [replay];
            if (this.effect.kind === "exhaustion" && this.effect.level === PC_LIMITS.exhaustion) {
                this.checkConcentration(this.effect.affectedIds[0], 0, true, applied);
            }
            return applied;
        }
        if (requested.type === "advanceTurn") {
            if (!this.turn) throw new Error("Missing turn grant");
            Object.assign(this.state, this.turn.state);
            const applied: DnD5eEncounterEvent[] = [{ type: "nextTurn", values: {} }];
            this.applyEffects(this.turn.effects, applied);
            return applied;
        }
        if (requested.type === "schedule") {
            const next = changeSchedule(this.state, requested.values);
            if ("refusal" in next) throw new Error(scheduleRefusalText[next.refusal]);
            this.applyEvent(requested);
            return [requested];
        }
        if (requested.type === "useReaction") {
            if (!this.paidReaction) throw new Error("Missing payment");
            const { targetId } = requested.values;
            const event: DnD5eEncounterEvent = { type: "namedReaction",
                values: { targetId, ...(!this.findEntity(targetId).hidden && { use: this.paidReaction.use }) } };
            this.applyEvent(event);
            // Blood pays with HP, not damage. Use the normal zero-HP and concentration consequences
            // while leaving temporary HP, resistance and damage-save triggers alone.
            if (this.paidReaction.bloodLoss) {
                const hp = Math.max(0, this.findEntity(targetId).currentHp - this.paidReaction.bloodLoss);
                return [event, ...this.applyRequested({ type: "setCurrentHp", values: { targetId, hp } })];
            }
            return [event];
        }
        if (requested.type === "history") {
            if (!this.reversal) throw new Error("Missing history preview");
            const event: DnD5eEncounterEvent = { type: "restoreCombat", values: this.reversal.restore };
            this.applyEvent(event);
            return [event];
        }
        if (requested.type === "addParty") return this.addParty();
        if (requested.type === "useAction") {
            if (!this.actionUse) throw new Error("Missing action outcome.");
            const applied: DnD5eEncounterEvent[] = [];
            if (this.actionUse.attack || this.strikes) {
                const { actor, targets } = this.actionUse.request.intent;
                this.spendAttackRider("viciousMockery", actor.instanceId, applied);
                if (this.strikes) {
                    applied.push(...this.applySpellAttacks(this.actionUse, this.strikes));
                    const damage = this.blast?.(id => this.findEntity(id));
                    if (damage) {
                        this.actionUse.blast = { command: damage.history, outcomes: damage.results };
                        applied.push(...this.applyReviewedDamage(damage));
                    }
                    return applied;
                }
                this.spendAttackRider("guidingBolt", targets[0].instanceId, applied);
                if (this.actionUse.attack === "miss" && !this.afterHit && !this.reviewedDamage) return applied;
            }
            if (this.reviewedDamage || this.actionUse.attack === "miss") {
                // Casting ends the earlier concentration before the save, even if everyone saves
                // or this damage buries every creature the new effect was meant for.
                const { actor, replaces } = this.actionUse.request.intent;
                if (replaces) {
                    const change = { type: "endConcentration", instanceId: actor.instanceId } as const;
                    this.effect = this.resolveEffect(change);
                    applied.push(...this.applyBoardStep({ type: "effect", values: change }));
                }
                if (this.reviewedDamage) applied.push(...this.applyReviewedDamage());
                // Whatever stops the caster from regaining HP leaves the damage and the spell alone.
                if (this.drain && !spellRiders(this.state.effects, actor.instanceId, "chillTouch").length) {
                    applied.push(...this.applyBoardStep(this.drain));
                }
                const rider = this.afterHit;
                if (rider?.change.type === "apply") {
                    // Damage can bury the recipient or allocate other effects. A hit still
                    // delivers its rider even when a defense prevented all the damage.
                    const targets = rider.change.targets.filter(({ instanceId }) => !this.findEntity(instanceId).inGrave);
                    if (targets.length) {
                        const change = { ...rider.change, targets };
                        this.effect = this.resolveEffect(change, rider.context);
                        applied.push(...this.applyBoardStep({ type: "effect", values: change }));
                    }
                }
                return applied;
            }
            // Successful saves can leave only a slot and an Activity entry.
            const benefits = this.sheetEvents?.flatMap(event => this.applyRequested(event)) ?? [];
            if (!this.effect) return benefits;
            const replay: DnD5eEncounterEvent = { type: "effectChange", values: this.effect };
            this.applyEvent(replay);
            return [...benefits, replay];
        }
        if (requested.type === "reviewDamage") return this.applyReviewedDamage();
        if (requested.type === "roster" && this.prep) {
            // The base executor visits every intention. Consume the whole ordered
            // expansion once, including the seeds already issued by this authority.
            const applied = this.prep.splice(0);
            const before = { ...rosterState(this.state) };
            for (const event of applied) this.applyEvent(event);
            // Only the finished slot can start a turn. A composition with effects has already counted it.
            const added = applied.find(isAddition);
            if (added && opensTurn(added, before, rosterState(this.state)) && !applied.some(event => event.type === "effectChange")) {
                this.reconcilePlacement(before, added, applied);
            }
            return applied;
        }
        if (requested.type === "roster") this.checkSecondTurn(requested.values.command);
        if (requested.type === "roster") {
            const { command } = requested.values;
            const board = rosterState(this.state);
            if (command.type === "group" || command.type === "join" || command.type === "split") {
                const resolved = resolveMembership(board, command, this.profiles);
                if ("conflict" in resolved) throw this.timingRefusal(board, resolved.conflict);
                if ("refusal" in resolved) throw new Error(membershipRefusals[resolved.refusal]);
                return resolved.changes.map(values => {
                    const change: DnD5eEncounterEvent = { type: "rosterChange", values };
                    this.applyEvent(change);
                    return change;
                });
            }
            // A shared turn lists its members in the order they act, so that is membership too.
            const conflict = command.type === "editGroup" && command.memberIds &&
                timingConflict(board, { type: "group", memberIds: command.memberIds, groupId: command.groupId });
            if (conflict) throw this.timingRefusal(board, conflict);
        }
        // What a move out of or into reserve needs first: part of a turn on its own, and its new score.
        const lead = requested.type === "roster" ? this.resolvePlacement(requested.values.command) : [];
        const placement = lead.pop();
        for (const change of lead) this.applyEvent(change);
        const event: DnD5eEncounterEvent = placement ?? (requested.type === "roster"
            ? { type: "rosterChange", values: this.resolveRoster(requested.values.command) }
            : this.resolveFromTemplate(requested));
        const entity = isEntityEvent(event) ? this.findEntity(event.values.targetId) : undefined;
        if (entity?.inReserve && event.type !== "setInitiative" && event.type !== "setHidden") {
            throw new Error("Deploy this member before targeting it");
        }
        // Both manual marks and paid class actions reach this step. Clearing a
        // mistaken mark is still possible and does not lift the restriction.
        if (event.type === "namedReaction" || (event.type === "setReactionUsed" && event.values.used)) {
            this.checkReaction(event.values.targetId);
        }
        // Heal, Use and bound sheet commands reach this step inside the same transaction
        // as their costs. Exact HP corrections and temporary HP are separate events.
        if (event.type === "heal" && spellRiders(this.state.effects, event.values.targetId, "chillTouch").length) {
            throw new Error("A target cannot regain HP right now.");
        }
        // Read after the locks, so a maximum lowered on the sheet counts too.
        if (event.type === "restoreFromGrave" && entity?.inGrave && event.values.hp > entity.maxHp) {
            throw new Error(`Maximum ${entity.maxHp} HP. Change maximum HP separately.`);
        }
        // HP typed in preparation is newer than whatever the sheet changed before it, so it lands on the sheet's HP of now.
        const refresh = entity && (event.type === "setHp" || event.type === "setCurrentHp") &&
            this.pcAuthority?.refreshBeforeEdit(this.state, entity);
        if (refresh) {
            this.applyEvent(refresh);
            lead.push(refresh);
        }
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
        if (event.type === "setConditions") {
            const incoming = event.values.conditions.flatMap(c => c.carry ?? []);
            const actual = entity?.conditions?.flatMap(c => c.carry ?? []) ?? [];
            const effects = this.state.effects;
            if ((event.values.exhaustion === PC_LIMITS.exhaustion && entity?.exhaustion !== PC_LIMITS.exhaustion) ||
                (incoming.length && !isDeepStrictEqual(incoming, actual)) ||
                effects?.applications.some(app => app.recipients.some(r => r.instanceId === event.values.targetId)) ||
                effects?.fallenProne.includes(event.values.targetId)) {
                throw new Error("Use the individual effect or sheet controls");
            }
        }
        if (event.type === "removeEntity" && this.state.effects) checkRemoval(this.state.effects, event.values.instanceId);
        const before = isPlacement(event) || isAddition(event) ? { ...rosterState(this.state) } : undefined;
        const prepared = this.state.phase === "setup" && isPlacement(event) ? before : undefined;
        this.pcAuthority?.before(this.state, event);
        // A client can only send its review, so the recorded End is resolved here from the locked templates.
        const end = event.type === "endCombat" &&
            { type: event.type, values: { identities: finalIdentities(this.state.entityStates, this.profiles) } };
        this.applyEvent(event.type === "startCombat" ? { type: "startCombat", values: { ...event.values, blanksLast: true } } : end || event);
        const generated = this.applyAuthorityEvents(event);
        // Starting HP is resolved into the seeds, so the recorded Start stays the plain one.
        const recorded: DnD5eEncounterEvent = event.type === "startCombat" ? { type: "startCombat", values: { blanksLast: true } }
            : end || (event.type === "resetEncounter" ? { type: event.type, values: {} } : event);
        const applied = [...lead, recorded, ...generated];
        // Keep the actual save in replay for statistics, then clear the counters in a separate step.
        if (event.type === "setDeathSaves" && event.values.successes === 3 && event.values.failures < 3) {
            const stable = { type: "stabilize", values: { targetId: event.values.targetId } } as const;
            this.applyEvent(stable);
            applied.push(stable);
        }
        if (before && (isPlacement(event) || opensTurn(event, before, rosterState(this.state)))) {
            this.reconcilePlacement(before, event, applied);
        }
        // A group in preparation whose representative left still rolls as the creature the GM chose.
        for (const values of prepared ? replaceRepresentatives(prepared, rosterState(this.state), this.profiles) : []) {
            const change: DnD5eEncounterEvent = { type: "rosterChange", values };
            this.applyEvent(change);
            applied.push(change);
        }
        if (event.type === "startCombat") {
            // Choosing 0 crosses it, which ends concentration as any other drop to 0 does.
            for (const { instanceId, hp, reviewed } of event.values.openingHp?.choices ?? []) {
                if (hp === 0 && reviewed.currentHp > 0) this.checkConcentration(instanceId, 0, true, applied);
            }
        }
        const fell = !!entity && hpEvents.has(event.type) && previousHp !== undefined && previousHp > 0 && entity.currentHp === 0;
        // Judged on the turn of the fall, before a burial can pass it.
        const effects = this.state.effects;
        const marked = fell && this.state.phase === "running" && effects
            ? recordMarkDrop(effects, entity.instanceId, rosterState(this.state)) : undefined;
        if (fell && !entity.inGrave && this.state.settings.automation.zeroHpTransfer === "auto" &&
            profile && !usesDeathSaves(profile) && (profile.role === "npc" || profile.role === "creature")) {
            const burial = this.resolveFromTemplate({ type: "moveToGrave", values: { targetId: entity.instanceId } }, true);
            const living = { ...rosterState(this.state) };
            this.applyEvent(burial);
            applied.push(burial);
            this.reconcilePlacement(living, burial, applied, marked);
        } else if (entity && !entity.inGrave && (event.type === "damage" || event.type === "setCurrentHp" ||
            event.type === "setHp" || event.type === "setDeathSaves" || event.type === "setConditions")) {
            const incapacitated = setsIncapacity(event, this.state.settings.automation.impliedConditions);
            this.checkConcentration(entity.instanceId, event.type === "damage" ? event.values.amount : 0,
                entity.currentHp === 0 || incapacitated, applied, marked);
        } else if (marked && effects) {
            const values = effectReplay(effects, marked);
            if (values) this.applyEffects({ ...values, kind: "hit" }, applied);
        }
        return applied;
    }

    /** The roll spends every matching cast, even on a miss or a prevented hit. Resolve it
     * before damage so a new Guiding Bolt cannot spend its own mark. */
    private spendAttackRider(name: "viciousMockery" | "guidingBolt", instanceId: number, applied: DnD5eEncounterEvent[]) {
        for (const app of spellRiders(this.state.effects, instanceId, name)) {
            const change = { type: "remove", applicationId: app.id, revision: app.revision } as const;
            this.effect = this.resolveEffect(change);
            applied.push(...this.applyBoardStep({ type: "effect", values: change }));
        }
    }

    /** Each hit runs the whole board step before the next attack, including concentration and class effects.
     * A later strike at 0 HP would need a death or death-save ruling, even without automatic burial. */
    private applySpellAttacks(use: NonNullable<NewAction["actionUse"]>, strikes: PreparedStrike[]) {
        const applied: DnD5eEncounterEvent[] = [];
        const actorId = use.request.intent.actor.instanceId;
        use.strikes = [];
        for (const strike of strikes) {
            const { targetId, attack } = strike;
            const actor = this.findEntity(actorId);
            const target = this.findEntity(targetId);
            if (actor.currentHp <= 0 || actor.inGrave || actor.inReserve || target.currentHp <= 0 || target.inGrave || target.inReserve) {
                throw new Error("An attack needs a ruling at 0 HP or after a combatant left play. Cast from the sheet and use Damage.");
            }
            this.spendAttackRider("guidingBolt", targetId, applied);
            if (attack === "miss") {
                use.strikes.push({ targetId, attack });
                continue;
            }
            const damage = strike.resolve(target);
            use.strikes.push({ targetId, attack, damage: { command: damage.history, outcomes: damage.results } });
            applied.push(...this.applyReviewedDamage(damage));
        }
        return applied;
    }

    /** A review that every recipient prevented still commits, as an operation without events. */
    private applyReviewedDamage(reviewedDamage = this.reviewedDamage): DnD5eEncounterEvent[] {
        const { reviewer } = this;
        if (!reviewedDamage || !reviewer) throw new Error("Missing reviewed damage");
        const { actionSource, guardedDamageTargetId, link } = reviewedDamage.history;
        const outcomes = settledOutcomes(reviewedDamage);
        // Read before the hit, which can end the effect it comes from.
        const recipients = link && linkedRecipients(this.state.effects, this.state, link, [...outcomes.keys()]);
        if (link && !recipients) throw new Error(LINK_REFUSED);
        const applied = reviewedDamage.hits.flatMap(({ targetId, amount }) => {
            const mastery = reviewedDamage.masteries?.get(targetId);
            const hit: DnD5eEncounterEvent = { type: "damage", values: {
                targetId, amount, source: targetId === guardedDamageTargetId ? { kind: "unknown" } : actionSource,
                ...(mastery && { stayAtOne: mastery.offer.sentinel ? { regain: mastery.offer.sentinel.regain } : true }),
            } };
            // As in an amount-only batch and its Undo, an earlier burial can end a player's part in the fight.
            this.authorizeEvent(hit, reviewer);
            if (mastery) {
                if (!this.pcAuthority) throw new Error("Missing character authority");
                this.pcAuthority.useMastery(targetId, mastery);
            }
            return this.applyBoardStep(hit);
        });
        const effects = this.state.effects;
        if (link && recipients && effects) {
            const values = effectReplay(effects, settleDamage(effects, link, this.state.currentRound,
                recipients.map(recipient => ({ recipient, outcome: outcomes.get(recipient.instanceId)! }))));
            if (values) this.applyEffects({ ...values, kind: "settlement" }, applied);
        }
        return applied;
    }

    private concentrationToReplace(command: ApplicationIntent) {
        const effects = normalizeEffects(rosterState(this.state));
        const edited = command.type === "edit"
            ? effects.applications.find(app => app.id === command.applicationId) : undefined;
        const source = ("source" in command ? command.source : undefined) ?? edited?.source ?? "manual";
        return heldConcentration(effects, source, edited?.id);
    }

    /** As any other replacement, except that the caster's own mark may be on a creature that has died or been hidden since. */
    private authorizeMark(events: DnD5eEncounterEvent[], casterId: number, user: UserDB) {
        const { effect } = this;
        if (this.isGm || !effect || effect.kind === "exhaustion") return;
        const board = rosterState(this.state);
        const effects = normalizeEffects(board);
        const next = replaceEffects(effects, effect.keys, effect.resolved, effect.nextId);
        const judged = effectReplay(withoutLostMarks(effects, casterId, board.entityStates), next);
        if (!judged) return;
        try {
            this.effect = judged;
            for (const event of events) this.authorizeEvent(event, user);
        } catch (error) {
            if (!(error instanceof EncounterAuthorizationError)) throw error;
            // The quarry was checked before, so this is about what ends. Why is for the GM alone.
            throw new Error("The GM has to end the current concentration first.", { cause: error });
        } finally {
            this.effect = effect;
        }
    }

    /** Everything about the mark is read from the locked board. What a player is not shown is refused as no mark at all. */
    private resolveMarkMove({ targetId, applicationId, quarryId }: Extract<DnD5eEncounterEvent, { type: "moveMark" }>["values"], user: UserDB): ApplicationReplay {
        const member = this.findEntity(targetId);
        if (!this.campaign?.active || !this.pcAuthority?.isBound(member.templateId, targetId)) {
            throw new Error("Use the character's active, bound copy.");
        }
        const board = rosterState(this.state);
        const effects = normalizeEffects(board);
        const mark = movableMark(board, targetId, { userId: user.id, isGm: this.isGm }, row => this.profiles.get(row.templateId)?.role);
        if (mark?.applicationId !== applicationId || mark.quarryId === quarryId) {
            throw new Error("There is no mark to move. Review the board and try again.");
        }
        if (mark.wait) throw new Error(markWaits[mark.wait]);
        const replay = effectReplay(effects, moveMark(effects, applicationId, quarryId));
        if (!replay) throw new Error("There is no mark to move. Review the board and try again.");
        return { ...replay, kind: "moveMark", affectedIds: [quarryId], references: [targetId, mark.quarryId] };
    }

    /** What a use leaves. A first save can end the caster's own new concentration at once. */
    private resolveLasting({ change, context, endsHold }: ActionEffect) {
        const board = rosterState(this.state);
        const prior = normalizeEffects(board);
        const free = endsHold && change.type === "apply" && typeof change.source === "number"
            ? changeEffects(prior, board, { type: "endConcentration", instanceId: change.source }) : prior;
        const next = free && changeEffects(free, board, change, context);
        if (!next) throw new Error("Review the current effect and its timing.");
        return effectReplay(prior, next, change) ?? undefined;
    }

    private resolveEffect(command: EffectChange, context?: EffectContext): ApplicationReplay {
        const board = rosterState(this.state);
        const effects = normalizeEffects(board);
        const next = changeEffects(effects, board, command, context);
        const values = next && effectReplay(effects, next, command);
        const available = (id: number) => board.entityStates.some(row => row.instanceId === id &&
            !row.inGrave && (board.phase === "setup" || !row.inReserve));
        if (!values || (command.type === "apply" && !values.resolved.applications.some(app => app.id === effects.nextId))) {
            if (command.type === "noDamage") throw new Error(LINK_REFUSED);
            throw new Error("Effect unavailable. Refresh the encounter and try again.");
        }
        if (command.type === "apply" || command.type === "edit" || command.type === "recipient") {
            const rules = command.type === "apply"
                ? [values.resolved.applications.find(app => app.id === effects.nextId)?.snapshot,
                    ...command.targets.map(t => t.overrides)] : [];
            if ([...rules, command.overrides].some(rule => rule && effectAnchors(rule).some(id => !available(id)))) {
                throw new Error("Choose an available effect anchor");
            }
        }
        return values;
    }

    private reconcilePlacement(before: RosterState, event: DnD5eEncounterEvent, applied: DnD5eEncounterEvent[], marked?: EffectsState) {
        const board = rosterState(this.state);
        const effects = normalizeEffects(board);
        const next = board.phase === "setup" && event.type === "removeEntity"
            ? removeStagedRecipient(effects, event.values.instanceId)
            : placementEffects(marked ?? effects, before, board, event.type === "startCombat" ? "start" : "roster");
        this.applyEffects(effectReplay(effects, next), applied);
    }

    private checkConcentration(id: number, damage: number, down: boolean, applied: DnD5eEncounterEvent[], marked?: EffectsState) {
        const effects = this.state.effects;
        if (this.state.phase !== "running" || !effects) return;
        // Damage that cannot end the mark asks for no check. Dropping to 0 HP still ends it.
        const values = effectReplay(effects, afterDamage(marked ?? effects, id, this.relentless.has(id) ? 0 : damage, down, this.state.settings.automation));
        if (values) this.applyEffects({ ...values, kind: "hit" }, applied);
    }

    private applyEffects(values: GraphReplay | null, applied: DnD5eEncounterEvent[]) {
        if (!values) return;
        const replay: DnD5eEncounterEvent = { type: "effectChange", values };
        this.applyEvent(replay);
        applied.push(replay);
    }

    private timingRefusal(board: RosterState, conflict: TimingConflict) {
        const { title, reason } = conflictText(board, conflict, id => this.names(board.entityStates.filter(member => member.instanceId === id)));
        return new Error(`${title}. ${reason}`);
    }

    private names(members: readonly RosterMember[]) {
        return members.map(member => member.privateLabel || member.displayName ||
            this.profiles.get(member.templateId)?.name || `#${member.instanceId}`).join(", ");
    }

    /** Only someone on their own turn can take two, and neither of the two can be shared. */
    private checkSecondTurn(command: RosterRequest) {
        const board = rosterState(this.state);
        const named = (ids: readonly number[]) => this.names(board.entityStates.filter(member => ids.includes(member.instanceId)));
        if (command.type === "addTurn") {
            const { instanceId } = command;
            const group = board.roster.groups.find(entry => entry.memberIds.includes(instanceId));
            if (group) throw new Error(`${named([instanceId])} shares a turn with ${group.name}. Split them before adding a second turn.`);
            if (hasExtraTurn(board, [instanceId])) throw new Error(`${named([instanceId])} already has a second turn.`);
        }
        if (command.type === "removeTurn" && currentSlot(board)?.id === extraSlotId(command.instanceId)) {
            throw new Error(`Finish the turn of ${named([command.instanceId])} first. Then remove it.`);
        }
        if (command.type === "group" || command.type === "join") {
            const twice = command.memberIds.filter(id => hasExtraTurn(board, [id]));
            if (twice.length) throw new Error(`Two turns each round: ${named(twice)}. Remove the second turn before sharing one.`);
        }
    }

    /** One accepted move, with its dice rolled here once. Empty for every other command. */
    private resolvePlacement(command: RosterRequest): DnD5eEncounterEvent[] {
        if (command.type !== "deploy" && command.type !== "park") return [];
        const board = rosterState(this.state);
        const resolved = resolvePlacement(board, command, this.profiles,
            sides => randomInt(1, sides + 1));
        if ("refusal" in resolved) {
            throw new Error(placementRefusalText(resolved.refusal, this.names(board.entityStates.filter(member => command.memberIds.includes(member.instanceId)))));
        }
        return resolved.changes.map(values => ({ type: "rosterChange", values }));
    }

    private resolveRoster(command: RosterRequest): ResolvedRosterChange {
        if (command.type === "applyComposition") throw new Error("Missing resolved composition");
        if (command.type === "identity") {
            const { type, instanceId, ...edit } = command;
            void type;
            const change = resolvePublicIdentity(rosterState(this.state), instanceId, edit, this.profiles);
            if (!change) throw new Error("This name or disguise does not fit the combatant. Refresh the encounter and try again.");
            return change;
        }
        if (command.type === "initiative" || command.type === "addTurn") {
            if ("roll" in command) throw new Error("Missing resolved roll");
            return placeChange(rosterState(this.state), command, this.profiles);
        }
        if (command.type === "deploy" || command.type === "park") throw new Error("Missing resolved placement");
        if (command.type !== "add") return command;
        const { templateId, hidden, inReserve } = command;
        const profile = this.profiles.get(templateId);
        if (!profile) throw new Error("Unavailable roster template");
        const member = makeEntityStateful(templateId, this.state.nextInstanceId, profile.hp, undefined, hidden);
        return { type: "add", member, name: profile.name, partyMember: this.partyIds.includes(templateId), inReserve };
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
            const affiliation: DnD5eEncounterEvent = { type: "rosterChange", values: {
                type: "edit", instanceId: this.state.entityStates.at(-1)!.instanceId, affiliation: "party",
            } };
            this.applyEvent(affiliation);
            added.push(affiliation);
        }
        return added;
    }

    private applyAuthorityEvents(event: DnD5eEncounterEvent): DnD5eEncounterEvent[] {
        if (event.type === "startCombat" && event.values.openingHp && !this.pcAuthority) {
            throw new Error("Starting HP requires locked characters");
        }
        const generated = this.pcAuthority?.after(this.state, event, ({ templateId, displayName }) =>
            displayName ?? this.profiles.get(templateId)?.name ?? "a character") ?? [];
        for (const applied of generated) this.applyEvent(applied);
        return generated;
    }

    /**
     * End locks the final board, so only Reset is accepted until the fight returns to setup. This
     * reads the evolving draft: an End or Reset earlier in the same request already counts.
     * Replaying recorded operations does not pass through here.
     */
    private assertAllowedInPhase(event: DnD5eEncounterEvent): void {
        const { phase } = this.state;
        if (phase === "ended" && event.type !== "resetEncounter") {
            throw new Error("Combat has ended. Reset the encounter to change it.");
        }
        if (event.type === "startCombat") {
            if (phase !== "setup") throw new Error("Combat has already started");
            if (this.state.initiativeOrder.length === 0) throw new Error("Add at least one entity before starting combat");
        }
        if (event.type === "endCombat" && phase !== "running") throw new Error("Combat is not running");
        if (event.type === "advanceTurn" && phase !== "running") throw new Error("Combat is not running");
        if (event.type === "addParty" && phase !== "setup") throw new Error("Add party is only available during setup");
    }

    /**
     * A new entity takes its name and HP from the stored template, not from the client. A player
     * character also brings the HP it left its last combat with.
     */
    private resolveFromTemplate(event: DnD5eEncounterEvent, automatic = false): DnD5eEncounterEvent {
        if (event.type === "restoreFromGrave") {
            const { targetId, hp } = event.values;
            const { positions } = placeChange(rosterState(this.state), { type: "restore", instanceId: targetId }, this.profiles);
            return { type: event.type, values: { targetId, hp, ...(positions && { positions }) } };
        }
        if (event.type === "moveToGrave") {
            const { targetId } = event.values;
            const { shown } = placeChange(rosterState(this.state), { type: "bury", instanceId: targetId }, this.profiles);
            const { version, phase, currentRound } = this.state;
            // The operation being built commits as the next version.
            const burial: BurialFacts = { version: version + 1, ...(phase === "running" && { round: currentRound }), automatic };
            return { type: event.type, values: { targetId, ...(shown && { shown }), burial } };
        }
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
