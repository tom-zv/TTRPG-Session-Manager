import { createContext, useEffect, useState } from "react";
import type { EffectSuggestion, LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectOverrides, EffectPreset } from "shared/DTO/effects/types.js";
import type { ApplicationSource } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { useEffects, useEffectSuggestions } from "src/pages/Compendium/api/query/useEffectQueries.js";
import { subscribePcSheetUpdates } from "src/services/SocketService/pcSheetUpdates.js";
import { useCombatTargets } from "../../../../hooks/useCombatTargets.js";
import type { LiveEncounterController } from "../../LiveEncounter/useLiveEncounterController.js";

export type EffectPick = {
  installed?: LibraryEffect;
  suggestion?: EffectSuggestion;
  variantKey?: string;
  overrides: EffectOverrides;
  custom?: EffectPreset;
  usePresetDefaults?: boolean;
  saveName?: string;
  concentration?: "replace" | "without";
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

export function warnings(members: DnD5eEntity[], conditions: string[], gm: boolean) {
  if (!gm) return [];
  return members.flatMap(member => (member.conditionImmunities ?? [])
    .filter(rule => conditions.includes(rule.conditionName.toLowerCase()))
    .map(rule => [memberLabel(member, gm), rule.conditionName, rule.conditionNote].filter(Boolean).join(" · ")));
}

// Keep the editor beside the board draft during transient roster/template reloads.
export function useEffectPicker(controller: LiveEncounterController) {
  const { isPlayerBoard, isGm, campaignId, currentUser, encounterId, encounter, actions, actionSource,
    headingRef, orderedEntities, sourceCombatants, canAdjustHpOf, isHistory, hideHpActions, isBootstrapping } = controller;
  const userId = currentUser?.id ?? 0;
  const player = isPlayerBoard && !isHistory && !hideHpActions && !isBootstrapping;
  const playerTargets = useCombatTargets({
    scope: `${userId}/${isGm}/${campaignId}/${encounterId}/${isHistory}`,
    members: player ? orderedEntities.filter(canAdjustHpOf) : undefined,
    phase: encounter?.phase, version: encounter?.version ?? 0, actions, actionSource, heading: headingRef,
  });
  const targets = controller.targets ?? (player ? playerTargets : undefined);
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
    targets, editor, setEditor, open, selected: controller.selectedEntity, members: controller.visibleEntities,
    actors: sourceCombatants, effects: encounter?.effects,
    viewer: { userId, isGm, campaignId },
  };
}

export function usePickerLibrary(board: ReturnType<typeof useEffectPicker>, actor?: DnD5eEntity) {
  const { viewer } = board;
  const list = useEffects(viewer);
  const suggestions = useEffectSuggestions(viewer, actor?.templateId, actor?.controllerRevision);
  const { refetch } = suggestions;
  const { campaignId } = viewer;
  const entityId = actor?.templateId;
  const pc = actor?.role === "pc";
  useEffect(() => {
    if (!pc || entityId === undefined) return;
    return subscribePcSheetUpdates({ campaignId, entityId }, {
      refresh: () => refetch(), onReadyChange: () => {},
      onUnavailable: () => void refetch(), onError: () => void refetch(),
    });
  }, [campaignId, entityId, pc, refetch, viewer.userId, viewer.isGm]);
  return {
    library: list.isSuccess && !list.isFetching ? list.data : [],
    suggested: actor && suggestions.isSuccess && !suggestions.isFetching ? suggestions.data : [],
    loading: list.isFetching || suggestions.isFetching,
    failed: list.isError,
    refresh: () => { void list.refetch(); if (actor) void suggestions.refetch(); },
  };
}
