import { useCallback, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CombatEventSource } from "shared/DTO/combatStats.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { SessionChangedError } from "src/api/campaignsApi.js";
import { isFreshRead } from "src/api/query/useCampaignQueries.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { EncounterApiError } from "../../../encounterApi.js";
import { DamagePreviewRunError, getDamagePreview } from "../damagePreviewApi.js";

export interface DamagePreviewInput {
  campaignId: number;
  encounterId: number;
  /** The run on the board, null when none is recorded. Undefined until known, and nothing is asked. */
  runId: string | null | undefined;
  /** Undefined when no source is resolved. Environment and Unattributed are deliberate, so they are asked. */
  source: CombatEventSource | undefined;
  /** Instance IDs in the order shown. */
  targetIds: readonly number[];
  /** What a player's view of the facts rests on. A GM's does not depend on it. */
  access: {
    /** The combatants in play that the viewer controls. A player without one cannot ask. */
    actors: readonly Pick<DnD5eEntity, "instanceId" | "templateId" | "controllerRevision">[];
    /** The PCs whose sheets the viewer may read in this campaign. */
    sheetTemplateIds: readonly number[];
  };
}

export type DamagePreviewState =
  /** Nothing to ask: no hit, no known run or source, or a viewer who cannot act. */
  | { status: "idle" }
  | { status: "pending" }
  | { status: "ready"; preview: DamagePreview }
  /**
   * `session` and `access` cannot be retried here. `run` needs the board's current run first.
   * `conflict` means a target, the source or the phase changed, and it was already asked twice.
   */
  | { status: "failed"; reason: "session" | "access" | "run" | "conflict" | "error"; error: Error };

const LOST_ACCESS = [401, 403, 404];

function failureReason(error: Error): Extract<DamagePreviewState, { status: "failed" }>["reason"] {
  if (error instanceof SessionChangedError) return "session";
  if (error instanceof DamagePreviewRunError) return "run";
  if (!(error instanceof EncounterApiError)) return "error";
  if (LOST_ACCESS.includes(error.status)) return "access";
  return error.status === 409 ? "conflict" : "error";
}

/** One more try, and only where the same request can be answered differently. `fetch` fails with a TypeError. */
function mayRetry(failures: number, error: Error): boolean {
  if (failures > 0) return false;
  return error instanceof TypeError || (error instanceof EncounterApiError && (error.status === 409 || error.status >= 500));
}

let reviews = 0;
const nextReview = () => ++reviews;

/**
 * The defenses this viewer may use for one hit, null when there is no hit to review. Every change of
 * session, viewer, access, run, source or targets starts a new review, also when it returns to an
 * earlier hit, so an older answer or refusal is never shown for the current one.
 *
 * Defenses can change without any of these changing, or the board version. The caller calls
 * `refresh` on such a change. A preview permits nothing: Apply checks everything again.
 */
export function useDamagePreview(input: DamagePreviewInput | null): DamagePreviewState & { refresh: () => void } {
  const { currentUser, sessionToken } = useAuth();
  const isGm = currentUser?.isGm === true;
  const request = input && input.runId !== undefined && input.source && input.targetIds.length > 0
    && currentUser && sessionToken !== null && (isGm || input.access.actors.length > 0)
    ? {
        campaignId: input.campaignId,
        encounterId: input.encounterId,
        runId: input.runId,
        sourceId: input.source.kind === "combatant" ? input.source.instanceId : null,
        targetIds: input.targetIds,
      }
    : null;
  const scope = JSON.stringify(request && [
    sessionToken, currentUser?.id, isGm, request, input?.source?.kind,
    isGm ? null : [
      input?.access.actors.map(actor => `${actor.instanceId}/${actor.templateId}/${actor.controllerRevision}`).sort(),
      [...input?.access.sheetTemplateIds ?? []].sort((a, b) => a - b),
    ],
  ]);

  const [review, setReview] = useState(() => ({ scope, id: nextReview() }));
  const isCurrent = review.scope === scope;
  if (!isCurrent) setReview({ scope, id: nextReview() });
  const refresh = useCallback(() => setReview(last => ({ ...last, id: nextReview() })), []);

  // The review number stands for the whole scope, so the token and grants stay out of the key.
  const queryFn = ({ signal }: { signal: AbortSignal }) => getDamagePreview(request!, sessionToken!, signal);
  const query = useQuery({
    queryKey: ["damagePreview", review.id],
    queryFn,
    enabled: request !== null && isCurrent,
    // Private facts leave the cache with their review.
    gcTime: 0,
    retry: mayRetry,
    retryDelay: (_failures, error) => (failureReason(error) === "conflict" ? 0 : 1000),
  });

  const state = ((): DamagePreviewState => {
    if (!request) return { status: "idle" };
    if (!isCurrent || query.fetchStatus !== "idle") return { status: "pending" };
    if (query.isError) return { status: "failed", reason: failureReason(query.error), error: query.error };
    return isFreshRead(query) && query.data ? { status: "ready", preview: query.data } : { status: "pending" };
  })();
  return { ...state, refresh };
}
