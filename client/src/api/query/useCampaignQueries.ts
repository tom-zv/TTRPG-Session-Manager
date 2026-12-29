import { useEffect, useEffectEvent } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient, type QueryFilters, type QueryKey, type UseQueryResult } from "@tanstack/react-query";
import type { CampaignInvitationDTO, CreateCampaignDTO, UpdateCampaignDTO } from "shared/DTO/campaigns/types.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import {
  addCampaignMember,
  archiveCampaign,
  addCampaignPartyMember,
  createCampaign,
  createInvitation,
  getCurrentEncounter,
  getEncounterHistory,
  joinCampaign,
  listCampaignMembers,
  listCampaignParty,
  listCampaigns,
  listInvitations,
  listJoinableCampaigns,
  removeCampaignMember,
  removeCampaignPartyMember,
  restoreCampaign,
  revokeInvitation,
  updateCampaign,
} from "../campaignsApi.js";
import { refreshAllEntityTemplates } from "src/pages/EncounterManager/services/dnd5e/entityTemplateCache.js";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";
import { CAMPAIGN_KEYS } from "./keys.js";

/**
 * Reads the matching queries again after a change. A first read has no data yet, so invalidating
 * alone would reuse it, although it may have read the state before the change: cancel it first.
 */
export async function readAgain(queryClient: QueryClient, filters: QueryFilters): Promise<void> {
  await queryClient.cancelQueries(filters);
  await queryClient.invalidateQueries(filters);
}

/** How often a screen reads again while somebody waits on it for another person: a player to register, the GM to add one. */
export const WAITING_READ_MS = 10_000;

/**
 * Reads the keys (each with everything under it) again whenever a part of the shell is shown. Pages stay mounted while
 * hidden, so nothing else asks about what others changed meanwhile. With `everyMs`, also at that interval while it is shown.
 */
export function useReadWhileShown(shown: boolean, queryKeys: readonly QueryKey[], everyMs?: number): void {
  const queryClient = useQueryClient();
  const read = useEffectEvent(() => {
    // A read already under way, such as the first one on mount, answers this too.
    for (const queryKey of queryKeys) void queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
  });
  useEffect(() => {
    if (!shown) return;
    read();
    if (everyMs === undefined) return;
    const timer = window.setInterval(() => read(), everyMs);
    return () => window.clearInterval(timer);
  }, [shown, everyMs]);
}

/** The last read succeeded and nothing newer is due, under way or waiting for the network. */
export const isFreshRead = (query: UseQueryResult<unknown>): boolean =>
  query.fetchStatus === "idle" && query.isSuccess && !query.isStale;

/** One campaign's encounter list (GM) and what its players see, for each account that read them. */
export function encounterListFilters(campaignId: number): QueryFilters {
  const list = ENCOUNTER_KEYS.summaries();
  return {
    predicate: ({ queryKey }) =>
      (queryKey[0] === CAMPAIGN_KEYS.all[0] && queryKey[2] === "currentEncounter" && queryKey[3] === campaignId)
      || (list.every((part, index) => queryKey[index] === part) && queryKey[list.length + 1] === campaignId),
  };
}

/** A campaign's selection is in doubt while the latest request to read it again has no successful answer. */
interface Selection {
  asked: number;
  answered: number;
  /** What the latest answer selected, null for no fight. Undefined before any answer. */
  encounterId: number | null | undefined;
  listeners: Set<() => void>;
}
const selections = new WeakMap<QueryClient, Map<number, Selection>>();

function selectionOf(queryClient: QueryClient, campaignId: number): Selection {
  let campaigns = selections.get(queryClient);
  if (!campaigns) selections.set(queryClient, campaigns = new Map());
  let selection = campaigns.get(campaignId);
  if (!selection) campaigns.set(campaignId, selection = { asked: 0, answered: 0, encounterId: undefined, listeners: new Set() });
  return selection;
}

/** The selection may have changed. Only a read that starts from now on settles it. */
export function doubtCurrentEncounter(queryClient: QueryClient, campaignId: number): void {
  selectionOf(queryClient, campaignId).asked += 1;
}

/**
 * The selected encounter as last answered, null for none, undefined while in doubt. It is known before React has drawn
 * the answer, so a board about to be replaced can tell.
 */
export function settledCurrentEncounter(queryClient: QueryClient, campaignId: number): number | null | undefined {
  const selection = selectionOf(queryClient, campaignId);
  return selection.answered === selection.asked ? selection.encounterId : undefined;
}

/** Calls `listener` after each answer that settles the selection. Returns the cleanup. */
export function onCurrentEncounterAnswer(queryClient: QueryClient, campaignId: number, listener: () => void): () => void {
  const { listeners } = selectionOf(queryClient, campaignId);
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Reads both again. Resolves when both have answered or failed. */
export function refreshEncounterLists(queryClient: QueryClient, campaignId: number): Promise<void> {
  // Said at once: the read itself starts only after the cancel.
  doubtCurrentEncounter(queryClient, campaignId);
  return readAgain(queryClient, encounterListFilters(campaignId));
}

/**
 * After a 404 for the campaign itself (archived, or this player left its roster), reads the campaign
 * list again, so the selection falls back as on the next load.
 */
export function followLostCampaign(queryClient: QueryClient, userId: number | undefined, error: unknown, signal: AbortSignal): void {
  if (signal.aborted || userId === undefined || !(error instanceof Error && "status" in error && error.status === 404)) return;
  void queryClient.invalidateQueries({ queryKey: CAMPAIGN_KEYS.list(userId), exact: true });
}

/** The campaigns this account can open. Read again on each mount: a GM may change a roster elsewhere. */
export function useCampaigns() {
  const userId = useAuth().currentUser?.id;
  return useQuery({
    queryKey: CAMPAIGN_KEYS.list(userId ?? 0),
    queryFn: ({ signal }) => listCampaigns(signal),
    enabled: userId !== undefined,
    refetchOnMount: "always",
  });
}

/** A player's campaigns to join. Read again whenever it is shown: a GM may create one meanwhile. */
export function useJoinableCampaigns(enabled = true) {
  const userId = useAuth().currentUser?.id;
  return useQuery({
    queryKey: CAMPAIGN_KEYS.joinable(userId ?? 0),
    queryFn: ({ signal }) => listJoinableCampaigns(signal),
    enabled: userId !== undefined && enabled,
    refetchOnMount: "always",
  });
}

/**
 * The player joins a campaign. Resolves once the account's campaign list has been read again, so
 * the joined campaign can be selected straight away.
 */
export function useJoinCampaign() {
  return useMutation({
    mutationFn: (campaignId: number) => joinCampaign(campaignId),
    onSuccess: useInvalidateCampaigns(),
  });
}

export function useCampaignMembers(campaignId: number) {
  const userId = useAuth().currentUser?.id;
  return useQuery({
    queryKey: CAMPAIGN_KEYS.members(userId ?? 0, campaignId),
    queryFn: ({ signal }) => listCampaignMembers(campaignId, signal),
    enabled: userId !== undefined,
    refetchOnMount: "always",
  });
}

/**
 * The campaign's party (GM). The Campaigns page and encounter prep refresh on mount. Party changes
 * from any GM screen in this tab refresh their shared answer.
 */
export function useCampaignParty(campaignId: number | null, options: { enabled?: boolean; refetchOnMount?: boolean } = {}) {
  const userId = useAuth().currentUser?.id;
  return useQuery({
    queryKey: CAMPAIGN_KEYS.party(userId ?? 0, campaignId ?? 0),
    queryFn: ({ signal }) => listCampaignParty(campaignId!, signal),
    enabled: userId !== undefined && campaignId !== null && (options.enabled ?? true),
    // Otherwise a mount reads again only after an invalidation.
    refetchOnMount: options.refetchOnMount ? "always" : true,
  });
}

/**
 * The encounter the campaign's players are shown. The stored selection is the only answer: change
 * signals and reconnects invalidate this key (`useCurrentEncounterWatch`) and never carry a value.
 * Keyed by account and campaign, so an answer for one campaign is never drawn for another.
 */
export function useCurrentEncounter(campaignId: number | null) {
  const { currentUser, sessionToken } = useAuth();
  const userId = currentUser?.id;
  // The token authorizes this request and must stay out of the shared cache key.
  const queryFn = async ({ signal, client }: { signal: AbortSignal; client: QueryClient }) => {
    const selection = selectionOf(client, campaignId!);
    const asked = selection.asked;
    try {
      const encounter = await getCurrentEncounter(campaignId!, sessionToken!, signal);
      if (!signal.aborted && asked === selection.asked) {
        selection.answered = asked;
        selection.encounterId = encounter?.id ?? null;
        for (const listener of selection.listeners) listener();
      }
      return encounter;
    } catch (error) {
      followLostCampaign(client, userId, error, signal);
      throw error;
    }
  };
  return useQuery({
    queryKey: CAMPAIGN_KEYS.currentEncounter(userId ?? 0, campaignId ?? 0),
    queryFn,
    enabled: userId !== undefined && sessionToken !== null && campaignId !== null,
    refetchOnMount: "always",
  });
}

/**
 * The campaign's past fights (ended combat), latest End first. Read on every mount and invalidated by
 * change signals and by phase changes on a board of this campaign.
 */
export function useEncounterHistory(campaignId: number) {
  const { currentUser, sessionToken } = useAuth();
  const userId = currentUser?.id;
  // The token authorizes this request and must stay out of the shared cache key.
  const queryFn = async ({ signal, client }: { signal: AbortSignal; client: QueryClient }) => {
    try {
      return await getEncounterHistory(campaignId, sessionToken!, signal);
    } catch (error) {
      followLostCampaign(client, userId, error, signal);
      throw error;
    }
  };
  return useQuery({
    queryKey: CAMPAIGN_KEYS.encounterHistory(userId ?? 0, campaignId),
    queryFn,
    enabled: userId !== undefined && sessionToken !== null,
    refetchOnMount: "always",
  });
}

/** Refresh this account's lists, plus the affected campaign when access changed. */
function useInvalidateCampaigns(campaignId?: number, change: "access" | "roster" = "access") {
  const queryClient = useQueryClient();
  const userId = useAuth().currentUser?.id;
  return async () => {
    if (userId === undefined) return;
    await readAgain(queryClient, {
      queryKey: [...CAMPAIGN_KEYS.all, userId],
      predicate: ({ queryKey }) => {
        const [, , kind, id] = queryKey;
        if (kind === "list" || kind === "joinable") return true;
        if (campaignId === undefined || id !== campaignId) return false;
        // Party controllers also show whether each player belongs to the roster.
        return change === "access" || kind === "members" || kind === "party";
      },
    });
  };
}

export function useCreateCampaign() {
  const invalidate = useInvalidateCampaigns();
  return useMutation({ mutationFn: (input: CreateCampaignDTO) => createCampaign(input), onSuccess: invalidate });
}

export function useUpdateCampaign(campaignId: number) {
  const invalidate = useInvalidateCampaigns();
  return useMutation({ mutationFn: (input: UpdateCampaignDTO) => updateCampaign(campaignId, input), onSuccess: invalidate });
}

export function useArchiveCampaign(campaignId: number) {
  const queryClient = useQueryClient();
  const invalidate = useInvalidateCampaigns(campaignId);
  return useMutation({
    mutationFn: () => archiveCampaign(campaignId),
    // Archiving finalizes the selected board, which writes the HP its PCs carried to their characters.
    // The archived campaign's own lists are closed now, so they are only marked stale.
    onSuccess: () => Promise.all([invalidate(), refreshAllEntityTemplates(queryClient, campaignId)]),
  });
}

export function useRestoreCampaign(campaignId: number) {
  const invalidate = useInvalidateCampaigns(campaignId);
  return useMutation({ mutationFn: () => restoreCampaign(campaignId), onSuccess: invalidate });
}

export function useAddCampaignMember(campaignId: number) {
  const invalidate = useInvalidateCampaigns(campaignId, "roster");
  return useMutation({ mutationFn: (userId: number) => addCampaignMember(campaignId, userId), onSuccess: invalidate });
}

export function useRemoveCampaignMember(campaignId: number) {
  const invalidate = useInvalidateCampaigns(campaignId, "roster");
  return useMutation({ mutationFn: (userId: number) => removeCampaignMember(campaignId, userId), onSuccess: invalidate });
}

/** The campaign's open invitations (GM). Others use them up, so each mount reads again. */
export function useInvitations(campaignId: number) {
  const userId = useAuth().currentUser?.id;
  return useQuery({
    queryKey: CAMPAIGN_KEYS.invitations(userId ?? 0, campaignId),
    queryFn: ({ signal }) => listInvitations(campaignId, signal),
    enabled: userId !== undefined,
    refetchOnMount: "always",
  });
}

/**
 * Settles a change to the open invitations: puts it in the list, then reads the list again. Reads from before the change
 * are cancelled, so from here on an invitation missing from the list was used, revoked or has expired.
 */
function useSettleInvitations(campaignId: number) {
  const queryClient = useQueryClient();
  const queryKey = CAMPAIGN_KEYS.invitations(useAuth().currentUser?.id ?? 0, campaignId);
  return async (change: (open: CampaignInvitationDTO[]) => CampaignInvitationDTO[]) => {
    await queryClient.cancelQueries({ queryKey, exact: true });
    // A list that was never read stays unknown.
    queryClient.setQueryData<CampaignInvitationDTO[]>(queryKey, open => open && change(open));
    // Not awaited: a slow or paused read must not hold back a new code.
    void queryClient.invalidateQueries({ queryKey, exact: true });
  };
}

/** `data` holds the code: `reset` forgets it. */
export function useCreateInvitation(campaignId: number) {
  const settle = useSettleInvitations(campaignId);
  return useMutation({
    mutationFn: () => createInvitation(campaignId),
    // After a failure too: its answer may be lost.
    onSettled: made => settle(open => (made ? [made.invitation, ...open.filter(({ id }) => id !== made.invitation.id)] : open)),
    gcTime: 0,
  });
}

export function useRevokeInvitation(campaignId: number) {
  const settle = useSettleInvitations(campaignId);
  return useMutation({
    mutationFn: (invitationId: number) => revokeInvitation(campaignId, invitationId),
    // After a failure too: the invitation may have been used meanwhile.
    onSettled: (_, error, revokedId) => settle(open => (error ? open : open.filter(({ id }) => id !== revokedId))),
  });
}

function useRefreshCampaignParty(campaignId: number) {
  const queryClient = useQueryClient();
  const userId = useAuth().currentUser?.id;
  return async () => {
    if (userId === undefined) return;
    // A mutation response or a GET started before this write can contain older membership.
    await readAgain(queryClient, { queryKey: CAMPAIGN_KEYS.party(userId, campaignId), exact: true });
  };
}

export function useAddCampaignPartyMember(campaignId: number) {
  return useMutation({
    mutationFn: (entityId: number) => addCampaignPartyMember(campaignId, entityId),
    onSuccess: useRefreshCampaignParty(campaignId),
  });
}

export function useRemoveCampaignPartyMember(campaignId: number) {
  return useMutation({
    mutationFn: (entityId: number) => removeCampaignPartyMember(campaignId, entityId),
    onSuccess: useRefreshCampaignParty(campaignId),
  });
}
