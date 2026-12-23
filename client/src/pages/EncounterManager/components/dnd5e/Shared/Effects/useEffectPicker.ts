import { createContext, useEffect, useRef, useState } from "react";
import type { EffectSuggestion, LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectOverrides, EffectPreset } from "shared/DTO/effects/types.js";
import { heldConcentration, type HeldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { ApplicationSource } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { boardSeen } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { controlsEntity, effectNameFor, type EncounterViewer } from "shared/domain/encounters/dnd5e/view.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { useEffects, useEffectSuggestions } from "src/pages/Compendium/api/query/useEffectQueries.js";
import { subscribePcSheetUpdates } from "src/services/SocketService/pcSheetUpdates.js";
import { useCombatTargets } from "../../../../hooks/useCombatTargets.js";
import type { LiveEncounterController } from "../../LiveEncounter/useLiveEncounterController.js";
import { startingSource } from "../PlayerActions/playerSource.js";

export type EffectPick = {
  actorScope?: string;
  installed?: LibraryEffect;
  suggestion?: EffectSuggestion;
  variantKey?: string;
  overrides: EffectOverrides;
  custom?: EffectPreset;
  usePresetDefaults?: boolean;
  saveName?: string;
  concentration?: "replace" | "without";
  /** What the GM was shown when choosing "replace". A player's choice names nothing. */
  replaces?: HeldConcentration;
};

export type Editor = {
  tab: "Conditions" | "Effects";
  source: ApplicationSource;
  search: string;
  pick?: EffectPick;
  quickName?: string;
};

export type Board = ReturnType<typeof useEffectPicker>;
export const EffectBoard = createContext<Board | null>(null);

export const memberLabel = (member: DnD5eEntity, gm: boolean) =>
  (gm && member.privateLabel) || member.displayName || member.name;

/** The name of an effect application as the viewer is shown it. Display only: matching keeps the stored name. */
export function shownEffectName(viewer: EncounterViewer, members: DnD5eEntity[],
  app: { source: ApplicationSource; formerSources?: number[]; snapshot: { name: string } }, name = app.snapshot.name) {
  return effectNameFor(viewer, { ...app, snapshot: { name } }, id => members.find(m => m.instanceId === id));
}

export function warnings(members: DnD5eEntity[], conditions: string[], gm: boolean) {
  if (!gm) return [];
  return members.flatMap(member => (member.conditionImmunities ?? [])
    .filter(rule => conditions.includes(rule.conditionName.toLowerCase()))
    .map(rule => [memberLabel(member, gm), rule.conditionName, rule.conditionNote].filter(Boolean).join(" · ")));
}

/** A disguised combatant as a player has it: nothing may be read or offered from its template. */
const isMasked = (member: DnD5eEntity | undefined, gm: boolean) => !gm && !!member?.identity?.disguised;

/** What replacing a source's concentration would end, for the GM's choice to show and name. A player's
 * choice names nothing and holds for the board it was made on, so it cannot tell them about a creature they do not see. */
export function replacedHold({ effects, viewer, members }: Board, source: ApplicationSource, except?: number) {
  if (!effects || !viewer.isGm) return undefined;
  const held = heldConcentration(effects, source, except);
  if (!held.manual && !held.applications.length) return undefined;
  const name = (instanceId: number) => {
    const member = members.find(m => m.instanceId === instanceId);
    return member ? memberLabel(member, true) : `#${instanceId}`;
  };
  const ends = held.applications.map(({ id, recipients }) => {
    const app = effects.applications.find(candidate => candidate.id === id)!;
    return `${app.snapshot.name} on ${app.recipients.filter(r => recipients.includes(r.id)).map(r => name(r.instanceId)).join(", ")}`;
  });
  return { held, ends: `Replacing ends ${[...(held.manual ? ["manual concentration"] : []), ...ends].join(" and ")}.` };
}

// Keep the editor beside the board draft during transient roster/template reloads.
/** `controlRevoked` is the controller's own `hideHpActions`, for a host that hides the picker for other reasons too. */
export function useEffectPicker(controller: LiveEncounterController & { controlRevoked?: boolean }) {
  const { isPlayerBoard, isGm, campaignId, currentUser, encounter, actions, actionSource,
    headingRef, orderedEntities, sourceCombatants, canAdjustHpOf, isHistory, hideHpActions, isBootstrapping, lastSendUnconfirmed, lastSendUnsent, connectionLost } = controller;
  const userId = currentUser?.id ?? 0;
  const player = isPlayerBoard && !controller.checkingRun && !isHistory && !hideHpActions && !isBootstrapping;
  const playerTargets = useCombatTargets({
    scope: controller.boardScope, active: controller.sheetRoute.boardActive,
    members: player ? orderedEntities.filter(canAdjustHpOf) : undefined,
    phase: encounter?.phase, seen: boardSeen(encounter), actions, actionSource, heading: headingRef, lastSendUnconfirmed, lastSendUnsent,
    syncs: controller.syncs, recheck: controller.refreshBoard, readFailed: controller.readFailed, showActivity: controller.showActivity,
  });
  // A player who loses control of the combatant they acted as keeps no draft that could come back.
  const controlLost = isPlayerBoard && !isHistory && !isBootstrapping && !controller.checkingRun && (controller.controlRevoked ?? hideHpActions);
  const noteRetired = controller.noteRetired;
  const revokePlayerTargets = playerTargets.revoke;
  const hasPlayerTargets = !!playerTargets.draft || !!playerTargets.held || playerTargets.ids.length > 0;
  const playerDraftPending = !!playerTargets.draft?.pending;
  const draftUnconfirmed = !!playerTargets.draft?.unconfirmed;
  const hadDraftOrHeld = !!playerTargets.draft || !!playerTargets.held;
  const headingNode = headingRef;
  useEffect(() => {
    // A send without an answer stays: it may have applied, and its draft still has to be checked.
    if (!controlLost || !hasPlayerTargets || playerDraftPending || draftUnconfirmed) return;
    revokePlayerTargets();
    if (hadDraftOrHeld) {
      noteRetired("You no longer control a combatant here. Your unsent action was canceled.");
      headingNode.current?.focus();
    }
  }, [controlLost, hasPlayerTargets, playerDraftPending, draftUnconfirmed, hadDraftOrHeld, revokePlayerTargets, noteRetired, headingNode]);
  // A dropped connection retires what a player had not sent, and what they set aside. A send that got no
  // answer stays: it may have applied, and its draft still has to be checked.
  const retiring = isPlayerBoard && !isHistory && connectionLost && !playerDraftPending && !playerTargets.draft?.unconfirmed &&
    (!!playerTargets.draft || !!playerTargets.held || playerTargets.ids.length > 0);
  const hadWork = !!playerTargets.draft || !!playerTargets.held;
  useEffect(() => {
    if (!retiring) return;
    revokePlayerTargets();
    if (hadWork) noteRetired("Connection lost. Your unsent action was canceled.");
  }, [retiring, hadWork, revokePlayerTargets, noteRetired]);
  const selection = controller.targets ?? (player ? playerTargets : undefined);
  // Both application and inspector previews use these targets. Keep the full templates elsewhere.
  const targets = selection && encounter?.settings.automation.immunityWarnings === false
    ? { ...selection, members: selection.members.map(member => ({ ...member, conditionImmunities: undefined })) }
    : selection;
  const [editor, setEditor] = useState<Editor>({ tab: "Conditions", source: "manual", search: "" });
  // Suggestions come from the source's real template, so one chosen before a disguise goes with it.
  if (editor.pick?.suggestion && isMasked(sourceCombatants.find(m => m.instanceId === editor.source), isGm)) {
    setEditor({ ...editor, pick: undefined });
  }
  const open = (row?: number) => {
    if (!targets || targets.draft) return;
    const actor = targets.nomination?.source ?? actionSource;
    const source = actor.kind === "combatant" ? actor.instanceId
      : actor.kind === "environment" ? "environment" : "manual";
    setEditor({ tab: "Conditions", source, search: "" });
    targets.begin("effect", row);
  };
  useKeyboardShortcuts({
    id: "gm-roster-actions", title: isGm ? "GM roster" : "Roster actions", priority: 11,
    enabled: (isGm || player) && controller.isRunning && controller.sheetRoute.boardActive &&
      // The sheet a selected PC opens by itself in the GM's inspector is part of the board, not a panel over it.
      (!controller.quickSheetShown || controller.restored) && !!targets && !targets.draft,
    shortcuts: (["damage", "heal", "effect"] as const).map(action => ({
      id: `enc-${action}`,
      bindings: [{ key: action[0] }],
      label: `${action === "damage" ? "Damage" : action === "heal" ? "Heal" : "Effect"} · selection or focused name / tile number`,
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
        if (action === "effect") open(row);
        else if (isGm) targets.begin(action, row);
        else {
          const chosen = targets.members.filter(member => row === undefined ? targets.selected.includes(member.instanceId) : member.instanceId === row);
          targets.begin(action, row, "", targets.seen, undefined,
            startingSource(action, chosen, id => chosen.some(member => member.instanceId === id && controlsEntity(controller.viewer, member)), controller.actionSource));
        }
      },
    })),
  });
  useKeyboardShortcuts({
    id: "player-effect-targets", title: "Effect targets", priority: 11, enabled: player,
    shortcuts: player && (playerTargets.draft || playerTargets.selected.length) ? [{
      id: "cancel-player-effects", label: "Cancel targeting", bindings: [{ key: "Escape", allowInInput: true }],
      section: "view", action: playerTargets.cancel,
    }] : [],
  });
  return {
    targets, editor, setEditor, open, lastSendUnconfirmed,
    // How often the board was read whole, for a send without an answer to be compared with it, and in which run.
    reads: { count: controller.syncs, run: controller.run?.runId, failed: controller.readFailed, again: () => { void Promise.resolve(controller.refreshBoard()).catch(() => {}); } },
    selected: controller.selectedEntity, members: controller.visibleEntities,
    actors: sourceCombatants, effects: encounter?.effects,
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
  const authorized = !!actor && ready && suggestions.isFetchedAfterMount && suggestions.isSuccess
    && suggestions.fetchStatus === "idle";
  // The last loaded list stays on screen while it refreshes. Only a first load with nothing cached waits.
  return {
    authorized,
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
