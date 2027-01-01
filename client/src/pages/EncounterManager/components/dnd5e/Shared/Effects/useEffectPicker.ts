import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { EffectOffer, EffectSuggestion } from "shared/DTO/effects/library.js";
import type { EffectDuration, EffectOverrides, EffectPreset } from "shared/DTO/effects/types.js";
import { activeConditions, changeEffects, type EffectChange, heldConcentration, recipientEffect, type HeldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import type { ApplicationSource, EffectApplication } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { boardSeen } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { controlsEntity, effectNameFor, type EncounterViewer } from "shared/domain/encounters/dnd5e/view.js";
import { SheetActionContext, type SheetAction } from "src/app/contexts/SheetActionContext.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { useEffects, useEffectSuggestions } from "src/pages/Compendium/api/query/useEffectQueries.js";
import { subscribePcSheetUpdates } from "src/services/SocketService/pcSheetUpdates.js";
import { sortUnsent, useKeptUse } from "../../../../hooks/useKeptUse.js";
import { useCombatTargets, withoutSuggestion, type HitLink, type UseOpening } from "../../../../hooks/useCombatTargets.js";
import type { LiveEncounterController } from "../../LiveEncounter/useLiveEncounterController.js";
import type { UsePick } from "../UseAction/useDraft.js";
import { startingSource } from "../PlayerActions/playerSource.js";

export type EffectPick = {
  actorScope?: string;
  installed?: EffectOffer;
  suggestion?: EffectSuggestion;
  /** Null when the effect itself was chosen, absent while nothing was. */
  variantKey?: string | null;
  /** The slot of a spell, when it is not the spell's own level. */
  castLevel?: number;
  /** What was typed for the numbers it asks for, by the words it asks with. */
  typed?: Record<string, string>;
  /** The source was changed since, and what the new one offers for this effect is not known yet. */
  moved?: true;
  overrides: EffectOverrides;
  custom?: EffectPreset;
  /** Chosen as a condition, so it goes by that name. */
  condition?: true;
  /** The level to set, for exhaustion. */
  level?: number;
  /** What spoke against somebody, word for word, when the person chose to keep them all the same. */
  kept?: string[];
  usePresetDefaults?: boolean;
  saveName?: string;
  concentration?: "replace" | "without";
  /** What the GM was shown when choosing "replace". A player's choice names nothing. */
  replaces?: HeldConcentration;
};

export type Editor = {
  source: ApplicationSource;
  search: string;
  pick?: EffectPick;
  /** How much of the library is listed. */
  shown?: number;
  /** The advanced fields are open. */
  adjusting?: boolean;
  /** The effect chosen before could not be kept, and has to be chosen again. */
  again?: true;
  /** What was chosen before the source changed to one that has no use of it. Its name and timing can still be used. */
  unusable?: { name: string; duration?: EffectDuration };
};

/** What the draft will apply, as far as it was named. */
export const pickedName = ({ pick }: Partial<Editor> = {}) => pick?.installed?.preset.name ?? (pick?.custom?.name.trim() || undefined);

export type Board = ReturnType<typeof useEffectPicker>;
export const EffectBoard = createContext<Board | null>(null);

export const memberLabel = (member: DnD5eEntity, gm: boolean) =>
  (gm && member.privateLabel) || member.displayName || member.name;

/** The name of an effect application as the viewer is shown it. Display only: matching keeps the stored name. */
export function shownEffectName(viewer: EncounterViewer, members: DnD5eEntity[],
  app: { source: ApplicationSource; formerSources?: number[]; snapshot: { name: string } }, name = app.snapshot.name) {
  return effectNameFor(viewer, { ...app, snapshot: { name } }, id => members.find(m => m.instanceId === id));
}

/** The same where only the spell matters and not which part of it is on somebody. */
export function shownSpellName(viewer: EncounterViewer, members: DnD5eEntity[], app: EffectApplication) {
  const { name, variant } = app.snapshot, part = variant && `: ${variant.name}`;
  return shownEffectName(viewer, members, app, part && name.endsWith(part) ? name.slice(0, -part.length) : name);
}

export function warnings(members: DnD5eEntity[], conditions: string[], gm: boolean) {
  if (!gm) return [];
  return members.flatMap(member => (member.conditionImmunities ?? [])
    .filter(rule => conditions.includes(rule.conditionName.toLowerCase()))
    .map(rule => [memberLabel(member, gm), rule.conditionName, rule.conditionNote].filter(Boolean).join(" · ")));
}

/** What speaks for a second look before a condition goes on `member`: a possible immunity, which only the GM reads, and having it already. */
export function concerns({ viewer, members, effects, impliedConditions }: Board, member: DnD5eEntity, conditions: string[]) {
  const immune = viewer.isGm ? (member.conditionImmunities ?? []).filter(rule => conditions.includes(rule.conditionName.toLowerCase()))
    .map(rule => ["Possible immunity to " + rule.conditionName, rule.conditionNote].filter(Boolean).join(" · ")) : [];
  const already = conditions.filter(name => member.conditions?.some(condition => condition.name.toLowerCase() === name)).map(name => {
    const from = effects?.applications.filter(app => {
      const recipient = app.recipients.find(({ instanceId }) => instanceId === member.instanceId);
      return recipient && activeConditions(recipientEffect(app, recipient), impliedConditions).has(name as StandardCondition);
    }).map(app => shownEffectName(viewer, members, app)).filter(shown => shown.toLowerCase() !== name) ?? [];
    return `Already ${name}${from.length ? ` from ${[...new Set(from)].join(" and ")}` : ""}`;
  });
  return [...immune, ...already];
}

/** A disguised combatant as a player has it: nothing may be read or offered from its template. */
const isMasked = (member: DnD5eEntity | undefined, gm: boolean) => !gm && !!member?.identity?.disguised;

/** What replacing a source's concentration would end, for the GM's choice to show and name. A player's
 * choice names nothing and holds for the board it was made on, so it cannot tell them about a creature they do not see. */
export function replacedHold({ effects, viewer, members, basis }: Board, source: ApplicationSource, except?: number) {
  if (!effects || !viewer.isGm) return undefined;
  const held = heldConcentration(effects, source, except);
  if (!held.manual && !held.applications.length) return undefined;
  const name = (instanceId: number) => {
    const member = members.find(m => m.instanceId === instanceId) ?? basis?.entities.find(m => m.instanceId === instanceId);
    return member ? memberLabel(member, true) : "someone no longer here";
  };
  // A spell can be on its caster and, as another effect, on those it caught. It is one spell to read.
  const on = new Map<string, Set<string>>();
  for (const { id, recipients } of held.applications) {
    const app = effects.applications.find(candidate => candidate.id === id)!, spell = shownSpellName(viewer, members, app);
    on.set(spell, new Set([...on.get(spell) ?? [], ...app.recipients.filter(r => recipients.includes(r.id)).map(r => name(r.instanceId))]));
  }
  const ends = [...on].map(([spell, names]) => `${spell} on ${[...names].join(", ")}`);
  const description = [...(held.manual ? ["manual concentration"] : []), ...ends].join(" and ");
  return { held, description, ends: `Replacing ends ${description}.` };
}

const CONTROL_LOST = "You no longer control a combatant here. Your unsent action was canceled.";

// Keep the editor beside the board draft during transient roster/template reloads.
/** `covered`: a player's phone shows something else in the board's place, so no draft can be reached on it. */
export function useEffectPicker(controller: LiveEncounterController, covered = false) {
  const { isPlayerBoard, isGm, campaignId, currentUser, encounter, actions, actionSource,
    headingRef, orderedEntities, sourceCombatants, canAdjustHpOf, isHistory, hideHpActions, isBootstrapping, lastSendUnconfirmed, lastSendUnsent, connectionLost } = controller;
  const userId = currentUser?.id ?? 0;
  const player = isPlayerBoard && !controller.checkingRun && !isHistory && !hideHpActions && !isBootstrapping;
  const playerTargets = useCombatTargets({
    player: { turnName: controller.activeEntityName, connectionLost },
    scope: controller.boardScope, active: controller.sheetRoute.boardActive && !covered,
    turn: encounter && !isBootstrapping && !controller.checkingRun ? controller.board?.turnGeneration : undefined,
    members: player ? orderedEntities.filter(canAdjustHpOf) : undefined,
    phase: encounter?.phase, seen: boardSeen(encounter), actions, actionSource, heading: headingRef, lastSendUnconfirmed, lastSendUnsent, paused: !!controller.hold,
    syncs: controller.syncs, recheck: controller.refreshBoard, readFailed: controller.readFailed, showActivity: controller.showActivity,
  });
  const [editor, setEditor] = useState<Editor>({ source: "manual", search: "" });
  // Nothing outlives a board that is gone or refused, not even an action that has to be checked.
  const { retire, revoke, dismiss } = playerTargets;
  const gone = isPlayerBoard && (controller.unavailable || controller.encounterEnded);
  const anything = !!playerTargets.draft || !!playerTargets.held || playerTargets.ids.length > 0;
  useEffect(() => {
    if (gone && anything) revoke();
  }, [gone, anything, revoke]);
  // A player who loses control of the combatant they acted as keeps no draft that could come back. Without a board
  // nothing is known about it. A dropped connection retires what was not sent too, and what was set aside. A use of
  // those is put back once the board was read again, on the way a reload of the page takes. Nothing is sent by itself.
  // Apply on an expired connection keeps the open draft. A send without an answer stays: it may have applied, and its draft still has to be checked.
  const controlLost = isPlayerBoard && !!encounter && !isHistory && !isBootstrapping && !controller.checkingRun && hideHpActions;
  const retiring = !gone && playerTargets.retirable && (isPlayerBoard && !isHistory && connectionLost ? "connection" : controlLost ? "control" : undefined);
  const sorted = sortUnsent(playerTargets, connectionLost);
  const unsent = sorted.returns || sorted.drops, returns = retiring === "connection" && sorted.returns, drops = returns && sorted.drops;
  /** With `drops`, something else was canceled then. */
  const [away, setAway] = useState<{ drops: boolean }>();
  const noteRetired = controller.noteRetired;
  useEffect(() => {
    if (!retiring) return;
    retire();
    setEditor(withoutSuggestion);
    if (!unsent) return;
    if (returns) setAway({ drops });
    noteRetired(retiring === "control" ? CONTROL_LOST : returns ? `Connection lost. Your unsent action comes back once you are connected again.${drops ? " Your other unsent action was canceled." : ""}`
      : "Connection lost. Your unsent action was canceled.", returns);
    if (retiring === "control") headingRef.current?.focus();
  }, [retiring, unsent, returns, drops, retire, noteRetired, headingRef]);
  // It has nowhere to come back to.
  const stays = !!away && (gone || controlLost);
  useEffect(() => {
    if (!stays) return;
    setAway(undefined);
    noteRetired(controlLost ? CONTROL_LOST : undefined);
  }, [stays, controlLost, noteRetired]);
  // What cannot be reached any more is set aside, never canceled. With another action already waiting it stays open.
  const stranded = covered && !!playerTargets.draft && !playerTargets.draft.pending && !playerTargets.draft.blocked;
  useEffect(() => {
    if (stranded) dismiss(editor, false, true);
  }, [stranded, dismiss, editor]);
  const selection = controller.targets ?? (player ? playerTargets : undefined);
  // Both application and inspector previews use these targets. Keep the full templates elsewhere.
  const targets = selection && encounter?.settings.automation.immunityWarnings === false
    ? { ...selection, members: selection.members.map(member => ({ ...member, conditionImmunities: undefined })) }
    : selection;
  // Phone sheets unmount before the board drawer takes over. Keep only a copy reference
  // until the board is back and can check this viewer's control again.
  const transfer = useContext(SheetActionContext);
  const [fromSheet, setFromSheet] = useState<SheetAction & { scope: string }>();
  useEffect(() => {
    if (!controller.sheetRoute.boardActive || covered) return;
    const closed = controller.unavailable || controller.encounterEnded || controller.isHistory || controller.connectionLost;
    if (!closed && (controller.isBootstrapping || controller.checkingRun || controller.hold ||
      controller.isRunning && !controller.sheetAdmitted)) return;
    const request = fromSheet ?? transfer?.take();
    if (!request) return;
    if (fromSheet) setFromSheet(undefined);
    const matches = "scope" in request ? request.scope === selection?.scope :
      request.campaignId === campaignId && request.encounterId === controller.encounterId;
    const actor = controller.quickSheet.openable.find(member =>
      member.instanceId === request.instanceId && member.templateId === request.templateId);
    if (closed || !matches || !selection || selection.phase !== "running" || !actor || actor.inGrave ||
      !selection.members.some(member => member.instanceId === actor.instanceId) || !controlsEntity(controller.viewer, actor)) {
      noteRetired(controller.connectionLost ? "Connection lost. Reopen the action after reconnecting."
        : "This character can no longer act in this encounter.");
      return;
    }
    const { instanceId, templateId, controllerRevision = 0 } = actor;
    const opened = selection.beginUse({
      source: { kind: "combatant", instanceId },
      ids: selection.selected,
      use: { actor: { instanceId, templateId, controllerRevision }, pick: request.pick },
    }, selection.draft?.action === "effect" ? editor : undefined);
    if (!opened) noteRetired("Finish or cancel an open action before starting another.");
  }, [fromSheet, transfer, covered, controller, selection, campaignId, noteRetired, editor]);
  const { runId } = controller.run ?? {};
  useKeptUse(runId && selection?.phase === "running" && !covered && controller.sheetRoute.boardActive ? `openUse.${userId}.${controller.encounterId}.${runId}` : undefined, selection, !!away, found => {
    setAway(undefined);
    noteRetired(found ? away?.drops ? "Your other unsent action was canceled when the connection was lost." : undefined : "The fight changed. Your unsent action was canceled.");
  });
  // A request opened while a sheet covers a phone's board waits for the board to come back.
  const [waiting, setWaiting] = useState<{ scope: string; opening: UseOpening }>();
  useEffect(() => {
    if (!waiting || covered || !selection) return;
    setWaiting(undefined);
    if (waiting.scope === selection.scope) selection.beginUse(waiting.opening, selection.draft?.action === "effect" ? editor : undefined);
  }, [waiting, covered, selection, editor]);
  // Suggestions come from the source's real template, so one chosen before a disguise goes with it.
  if (editor.pick?.suggestion && !editor.pick.moved && isMasked(sourceCombatants.find(m => m.instanceId === editor.source), isGm)) {
    setEditor({ ...editor, pick: undefined });
  }
  const open = (row?: number) => {
    if (!targets || targets.draft) return;
    const actor = targets.nomination?.source ?? actionSource;
    const source = actor.kind === "combatant" ? actor.instanceId
      : actor.kind === "environment" ? "environment" : "manual";
    setEditor({ source, search: "" });
    targets.begin("effect", row);
  };
  /**
   * An action for `row`, or for everyone selected. A Use on the row of somebody this viewer runs says who acts and not whom it is for,
   * so it takes the selection, or nobody. A spell that reaches only its caster fills them in by itself.
   */
  const start = (action: "damage" | "heal" | "effect" | "use", row?: number, onAccepted?: () => void) => {
    if (!targets) return;
    if (action === "effect") return open(row);
    if (action === "use") {
      // Whoever it was pressed on acts, else whoever was opened to be read, on turn or not. Only the GM's own word on the next source goes before.
      const runs = (id: number | undefined) => targets.members.find(member => member.instanceId === id && (isGm || controlsEntity(controller.viewer, member)));
      const named = isGm && (targets.nomination?.source ?? (controller.sourceKey === "auto" ? undefined : actionSource));
      const own = named ? undefined : runs(row) ?? runs(controller.openedEntityId);
      const source = named || (own ? { kind: "combatant", instanceId: own.instanceId } as const : actionSource);
      const acts = source.kind === "combatant" && source.instanceId === row;
      return targets.begin("use", acts ? undefined : row, "", targets.seen, onAccepted, isGm && !own ? undefined : source);
    }
    const chosen = targets.members.filter(member => row === undefined ? targets.selected.includes(member.instanceId) : member.instanceId === row);
    targets.begin(action, row, "", targets.seen, onAccepted,
      startingSource(action, chosen, id => chosen.some(member => member.instanceId === id && controlsEntity(controller.viewer, member)), controller.actionSource));
  };
  // The effect picker's choices are kept beside the board, so they go aside and come back with their draft.
  const held = targets?.held;
  const restore = () => { if (held?.effect) setEditor(held.effect); };
  useKeyboardShortcuts({
    id: "gm-roster-actions", title: isGm ? "GM roster" : "Roster actions", priority: 11,
    enabled: (isGm || player && !covered) && controller.isRunning && controller.sheetRoute.boardActive &&
      // The sheet a selected PC opens by itself in the GM's inspector is part of the board, not a panel over it.
      (!controller.quickSheetShown || controller.restored) && !!targets && !targets.draft,
    shortcuts: (["damage", "heal", "effect", "use"] as const).map(action => ({
      id: `enc-${action}`,
      bindings: [{ key: action[0] }],
      label: `${action === "damage" ? "Damage" : action === "heal" ? "Heal" : action === "use" ? "Use" : "Effect"} · selection or focused name / tile number`,
      section: "view",
      action: (event: KeyboardEvent) => {
        if (!targets || event.repeat || (event.target instanceof Element && event.target.closest(
          controller.restored ? '[role="dialog"]:not([data-placement="inspector"])' : '[role="dialog"]'))) return;
        const focus = document.activeElement;
        const inBoard = focus instanceof HTMLElement && controller.boardAreaElement?.contains(focus);
        // A player's rows are the focusable names. The chosen combatant stands in when nothing is focused.
        const focused = inBoard ? isGm ? focus.dataset.rosterTarget ?? (focus instanceof HTMLButtonElement ? focus.dataset.entityInstanceId : undefined) : focus.closest<HTMLElement>("[data-entity-instance-id]")?.dataset.entityInstanceId : undefined;
        const id = focused !== undefined ? Number(focused) : isGm ? NaN : controller.selectedEntityId ?? NaN;
        if (!targets.selected.length && !targets.members.some(member => member.instanceId === id)) return;
        const row = targets.selected.length ? undefined : id;
        if (isGm && action !== "effect" && action !== "use") targets.begin(action, row);
        else start(action, row);
      },
    })),
  });
  useKeyboardShortcuts({
    id: "player-effect-targets", title: "Effect targets", priority: 11, enabled: player && !covered,
    shortcuts: player && (playerTargets.draft || playerTargets.selected.length) ? [{
      id: "cancel-player-effects", label: playerTargets.draft ? "Set action aside" : "Clear selection", bindings: [{ key: "Escape", allowInInput: true }],
      section: "view", action: (event: KeyboardEvent) => { if (!event.repeat) dismiss(editor); },
    }] : [],
  });
  // The cause view is one for the whole board, so it outlives the control that opened it.
  const [managing, setManaging] = useState<{ instanceId: number; first?: string; app?: number; opening: number; trigger: HTMLElement }>();
  const manageable = managing && encounter?.entities.some(({ instanceId }) => instanceId === managing.instanceId)
    && (isGm || controller.visibleEntities.some(({ instanceId }) => instanceId === managing.instanceId));
  if (managing && encounter && !manageable) setManaging(undefined);
  return {
    /** One viewer on one run of one board. */
    scope: controller.boardScope,
    encounterId: controller.encounterId,
    hpDisplay: controller.hpDisplayForEntity,
    roster: controller.board,
    openSheetUse: (entity: DnD5eEntity) => !targets || targets.draft || targets.phase !== "running" ||
      entity.inGrave || entity.inReserve || !controlsEntity(controller.viewer, entity) ? undefined : (pick?: UsePick) => {
      setFromSheet({ scope: targets.scope, instanceId: entity.instanceId, templateId: entity.templateId, pick });
      if (!controller.restored) controller.sheetRoute.close();
    },
    /** Opens a use from a request or a stat block, over a phone's sheet too. */
    openUse: (opening: UseOpening) => {
      if (!targets) return false;
      if (!covered) return targets.beginUse(opening, targets.draft?.action === "effect" ? editor : undefined);
      setWaiting({ scope: targets.scope, opening });
      if (!controller.restored) controller.sheetRoute.close();
      return true;
    },
    managing,
    /** Open everything on one combatant, at the condition or effect that was pressed. With `app` its overflow is open. */
    manage: (instanceId: number, trigger: HTMLElement, first?: string, app?: number) =>
      setManaging(last => ({ instanceId, first, app, trigger, opening: (last?.opening ?? 0) + 1 })),
    closeManaging: () => setManaging(undefined),
    heading: headingRef,
    /** The effects after a command, by the server's own rules on the board shown. Null when they refuse it. */
    dryRun: (command: EffectChange) => encounter?.effects
      ? changeEffects(encounter.effects, rosterState({ ...encounter, entityStates: encounter.entities }), command) : null,
    /** Whose turn it is. */
    acting: controller.activeMembers.map(({ instanceId }) => instanceId),
    undoOf: controller.undoOf, turnOwner: controller.turnOwner,
    targets, editor, setEditor, open, start, lastSendUnconfirmed,
    /** A player leaves the open draft: work is set aside, anything untouched closes. Answers whether it left the screen. */
    leave: () => targets?.dismiss(editor) ?? true,
    /** Opens or brings back the hit of an effect. An open draft is set aside with its choices. */
    hit: (link: Omit<HitLink, "from">) => targets?.beginLinked(link, targets.draft?.action === "effect" ? editor : undefined) ?? false,
    /** No other hit can be begun before one of the two open drafts is finished. */
    full: !!targets?.full(targets.draft?.action === "effect" ? editor : undefined),
    resume: () => { restore(); targets?.resume(); },
    swap: () => {
      restore();
      targets?.swap(targets.draft?.action === "effect" ? editor : undefined);
    },
    // How often the board was read whole, for a send without an answer to be compared with it, and in which run.
    reads: { count: controller.syncs, run: controller.run?.runId, failed: controller.readFailed, again: () => { void Promise.resolve(controller.refreshBoard()).catch(() => {}); } },
    selected: controller.selectedEntity, members: controller.visibleEntities,
    actors: sourceCombatants, effects: encounter?.effects,
    spends: encounter?.spends,
    impliedConditions: encounter?.settings.automation.impliedConditions !== false,
    viewer: { userId, isGm, campaignId },
    // Every copy and the copy numbers, for a preview of what players will be shown.
    basis: encounter?.entities ? { entities: encounter.entities, lastCopyNumber: encounter.roster?.lastCopyNumber ?? {} } : undefined,
    // The GM's inspector references: a menu pins or unpins any copy, whatever is inspected.
    pins: isGm ? {
      has: (instanceId: number) => controller.references.pins.some(pin => pin.instanceId === instanceId),
      toggle: (instanceId: number) => {
        if (controller.references.pins.some(pin => pin.instanceId === instanceId)) controller.references.remove(instanceId);
        else controller.references.pin(instanceId);
      },
    } : undefined,
  };
}

let nextRead = 0;

export function usePickerLibrary(board: ReturnType<typeof useEffectPicker>, actor?: DnD5eEntity) {
  const { viewer } = board;
  const list = useEffects(viewer, { reuse: true });
  const [watch, setWatch] = useState(0);
  const [read, setRead] = useState<number | "denied">();
  const { campaignId } = viewer;
  const entityId = isMasked(actor, viewer.isGm) ? undefined : actor?.templateId;
  const pc = actor?.role === "pc";
  // Each admitted read must be independent of any GET still in flight before the signal.
  const ready = !pc || typeof read === "number";
  // A vitals signal cannot change which effects suggest or what they resolve to. Only a new
  // admission or a sheet change earns a new read.
  const lastReason = useRef<string | undefined>(undefined);
  const suggestions = useEffectSuggestions(viewer, entityId, actor?.controllerRevision, pc ? read : 0);
  useEffect(() => {
    if (!pc || entityId === undefined) return;
    let replacing = false;
    return subscribePcSheetUpdates({ campaignId, entityId }, {
      refresh: async reason => {
        lastReason.current = reason;
        // Revocation drops the watch and sends one last sheet signal. An empty list alone
        // cannot distinguish revoked access from a character with no matching effects.
        if (reason === "sheet") {
          replacing = true;
          setRead(undefined);
          setWatch(previous => previous + 1);
        }
      },
      onReadyChange: admitted => {
        if (replacing) return;
        if (!admitted) setRead(undefined);
        else setRead(previous => lastReason.current === "live-vitals" && typeof previous === "number" ? previous : ++nextRead);
      },
      onUnavailable: () => setRead("denied"), onError: () => setRead(undefined),
    });
  }, [campaignId, entityId, pc, watch, viewer.userId, viewer.isGm]);
  const idle = ready && suggestions.isFetchedAfterMount && suggestions.fetchStatus === "idle";
  const answered = entityId === undefined || read === "denied" || idle && suggestions.isSuccess;
  const authorized = !!actor && idle && suggestions.isSuccess;
  // The last loaded list stays on screen while it refreshes. Only a first load with nothing cached waits.
  return {
    authorized,
    /** What this source may use is known: its own suggestions were answered, and the list was read at least once. */
    settled: answered && list.data !== undefined,
    /** That could not be read, and nothing is asking any more. */
    unread: !answered && idle && suggestions.isError || list.isError && !list.isFetching && list.data === undefined,
    draftLibrary: read === "denied" ? undefined : list.data,
    library: list.data ?? [],
    suggested: authorized ? suggestions.data : [],
    loading: list.isPending || suggestions.isFetching,
    refreshing: list.isFetching,
    failed: list.isError,
    refresh: () => {
      void list.refetch();
      if (pc && !ready) setWatch(previous => previous + 1);
      else if (entityId !== undefined) void suggestions.refetch();
    },
  };
}
