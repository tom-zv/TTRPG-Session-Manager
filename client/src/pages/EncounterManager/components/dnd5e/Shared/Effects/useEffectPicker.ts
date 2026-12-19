import { createContext, useEffect, useRef, useState } from "react";
import type { EffectSuggestion, LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectOverrides, EffectPreset } from "shared/DTO/effects/types.js";
import { heldConcentration, type HeldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { ApplicationSource } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { effectNameFor, type EncounterViewer } from "shared/domain/encounters/dnd5e/view.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { useEffects, useEffectSuggestions } from "src/pages/Compendium/api/query/useEffectQueries.js";
import { subscribePcSheetUpdates } from "src/services/SocketService/pcSheetUpdates.js";
import { useCombatTargets } from "../../../../hooks/useCombatTargets.js";
import type { LiveEncounterController } from "../../LiveEncounter/useLiveEncounterController.js";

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

type Editor = {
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
  app: { source: ApplicationSource; snapshot: { name: string } }, name = app.snapshot.name) {
  return effectNameFor(viewer, { source: app.source, snapshot: { name } }, id => members.find(m => m.instanceId === id));
}

export function warnings(members: DnD5eEntity[], conditions: string[], gm: boolean) {
  if (!gm) return [];
  return members.flatMap(member => (member.conditionImmunities ?? [])
    .filter(rule => conditions.includes(rule.conditionName.toLowerCase()))
    .map(rule => [memberLabel(member, gm), rule.conditionName, rule.conditionNote].filter(Boolean).join(" · ")));
}

/** What replacing a source's concentration would end, for the GM's choice to show and name. A player's
 * choice names nothing and holds for one exact board version, so it cannot tell them about a creature they do not see. */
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
  const { isPlayerBoard, isGm, campaignId, currentUser, encounterId, encounter, actions, actionSource,
    headingRef, orderedEntities, sourceCombatants, canAdjustHpOf, isHistory, hideHpActions, isBootstrapping, lastSendUnconfirmed } = controller;
  const userId = currentUser?.id ?? 0;
  const player = isPlayerBoard && !isHistory && !hideHpActions && !isBootstrapping;
  const playerTargets = useCombatTargets({
    scope: `${userId}/${isGm}/${campaignId}/${encounterId}/${isHistory}`,
    members: player ? orderedEntities.filter(canAdjustHpOf) : undefined,
    phase: encounter?.phase, version: encounter?.version ?? 0, actions, actionSource, heading: headingRef, lastSendUnconfirmed,
  });
  // A player who loses control of the combatant they acted as keeps no draft that could come back.
  const controlLost = isPlayerBoard && !isHistory && !isBootstrapping && (controller.controlRevoked ?? hideHpActions);
  const cancelPlayerTargets = playerTargets.cancel;
  const hasPlayerTargets = !!playerTargets.draft || playerTargets.ids.length > 0;
  const playerDraftPending = !!playerTargets.draft?.pending;
  useEffect(() => {
    if (controlLost && hasPlayerTargets) cancelPlayerTargets();
  }, [controlLost, hasPlayerTargets, playerDraftPending, cancelPlayerTargets]);
  const selection = controller.targets ?? (player ? playerTargets : undefined);
  // Both application and inspector previews use these targets. Keep the full templates elsewhere.
  const targets = selection && encounter?.settings.automation.immunityWarnings === false
    ? { ...selection, members: selection.members.map(member => ({ ...member, conditionImmunities: undefined })) }
    : selection;
  const [editor, setEditor] = useState<Editor>({ tab: "Conditions", source: "manual", search: "" });
  const open = (row?: number) => {
    if (!targets || targets.draft) return;
    const source = actionSource.kind === "combatant" ? actionSource.instanceId
      : actionSource.kind === "environment" ? "environment" : "manual";
    setEditor({ tab: "Conditions", source, search: "" });
    targets.begin("effect", row);
  };
  useKeyboardShortcuts({
    id: "player-effect-targets", title: "Effect targets", priority: 11, enabled: player,
    shortcuts: player && (playerTargets.draft || playerTargets.selected.length) ? [{
      id: "cancel-player-effects", label: "Cancel targeting", bindings: [{ key: "Escape", allowInInput: true }],
      section: "view", action: playerTargets.cancel,
    }] : [],
  });
  return {
    targets, editor, setEditor, open, lastSendUnconfirmed, selected: controller.selectedEntity, members: controller.visibleEntities,
    actors: sourceCombatants, effects: encounter?.effects,
    impliedConditions: encounter?.settings.automation.impliedConditions !== false,
    viewer: { userId, isGm, campaignId },
  };
}

let nextRead = 0;

export function usePickerLibrary(board: ReturnType<typeof useEffectPicker>, actor?: DnD5eEntity) {
  const { viewer } = board;
  const list = useEffects(viewer, { reuse: true });
  const [watch, setWatch] = useState(0);
  const [read, setRead] = useState<number | "denied">();
  const { campaignId } = viewer;
  const entityId = actor?.templateId;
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
      else if (actor) void suggestions.refetch();
    },
  };
}
