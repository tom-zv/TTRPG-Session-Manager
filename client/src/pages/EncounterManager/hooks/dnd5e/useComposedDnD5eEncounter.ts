import { speed, speedConditions } from "shared/domain/dnd5e/speed.js";
import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { 
  DnD5eEncounter, 
  DnD5eEncounterDetails,
  DnD5eEncounterState,
} from "shared/domain/encounters/dnd5e/encounter.js";
import { isArmorChange } from "shared/domain/dnd5e/statChange.js";
import { creatureRolls } from "shared/domain/encounters/dnd5e/combat/rollsNow.js";
import { hitPoints } from "shared/domain/dnd5e/hitPoints.js";
import { fullHpNow } from "shared/domain/encounters/dnd5e/combat/hitPointsNow.js";
import { boardHits, changesNow } from "shared/domain/encounters/dnd5e/combat/changesNow.js";
import { creatureArmor } from "shared/domain/encounters/dnd5e/combat/armorNow.js";
import { boardDefenses } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import type { DnD5eEntity, DnD5eEntityDetails, DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { disguisedDetails, needsRecordedRoles, playerIdentities, playerIconKey } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { controlsEntity, effectsForPlayer, isVisibleTo, reasonReader, type NamedCombatant } from "shared/domain/encounters/dnd5e/view.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { ENCOUNTER_KEYS } from "../../api/dnd5e/encounters/query/keys.js";
import { useEncounterNumbers } from "../../api/dnd5e/encounters/query/useEncounterNumbers.js";
import { 
  useDnD5eEncounterSummaries,
  useDnD5eEncounterState,
  useEncounterEntityTemplates 
} from "../../api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { getEncounterStats } from "../../api/dnd5e/stats/encounterStatsApi.js";
import type { BoardHold } from "../useGenericLiveEncounter.js";
import { takesAway, type CompleteBoard, type TemplateMap } from "./boardHold.js";

const templateIds = (state: DnD5eEncounterState | undefined) =>
  [...new Set(state?.entityStates.map(entity => entity.templateId))].sort((a, b) => a - b);

/**
 * Compose DnD5e encounter from caches
 * Fetches and combines: encounter details, encounter state, and entity details + state
 *
 * The GM opens with validated details. Players receive only their current or historical board. Pass the cached object: a
 * new one on every render would compose, and remember, a new board on every render.
 *
 * A state whose details are still loading, or could not be read, does not take the last complete board away: `hold`
 * then says that `encounter` is that board, one step behind. It is never a mix of both. `refused` drops it.
 */
export function useComposedDnD5eEncounter(encounterId: number, campaignId: number, isGm: boolean, details?: DnD5eEncounterDetails,
  refused = false) {
  // The state is written by the encounter session; it is absent until the session has joined.
  const { data } = useDnD5eEncounterState(encounterId);
  const encounterState = data?.encounterState;
  const {
    data: encounterSummaries,
    isError: summariesError,
    isLoading: summariesLoading,
  } = useDnD5eEncounterSummaries(isGm && !details ? campaignId : null);
  
  const entityIds = useMemo(() => templateIds(encounterState), [encounterState]);
  
  // Batch fetch missing entity details in a single query
  // Only fetches entities not already in cache
  const { 
    data: entityTemplatesById,
    isError: entityTemplatesError,
    isLoading: entitiesLoading,
    refetch: readTemplates,
  } = useEncounterEntityTemplates(encounterId, entityIds, { 
    enabled: !!encounterState && entityIds.length > 0
  });
  
  // An older fight kept no identities at End. Only its records can tell a player that a nickname belongs to a PC.
  const profiles = useMemo(() => new Map(entityIds.flatMap(id => {
    const template = entityTemplatesById?.[id];
    return template ? [[id, template] as const] : [];
  })), [entityIds, entityTemplatesById]);
  const { currentUser, sessionToken } = useAuth();
  const userId = currentUser?.id;
  const characters = !refused && encounterState && (encounterState.phase === "running" || isGm && encounterState.phase === "setup")
    && (encounterState.entityStates.some(row => profiles.get(row.templateId)?.role === "pc" && isVisibleTo({ isGm, userId }, row))
      || encounterState.effects?.applications.some(app => app.snapshot.changes?.some(row => "reach" in row)))
    ? String(encounterState.version) : "";
  const numbers = useEncounterNumbers(encounterId, campaignId, characters);
  const wantsRecords = !isGm && userId !== undefined && !!encounterState && profiles.size === entityIds.length &&
    needsRecordedRoles(encounterState, profiles);
  const { data: records, isLoading, errorUpdateCount } = useQuery({
    queryKey: ENCOUNTER_KEYS.statsForUser(encounterId, userId ?? 0, "dnd5e"),
    queryFn: ({ signal }) => getEncounterStats("dnd5e", encounterId, signal),
    enabled: wantsRecords,
    // Without them the board opens with everyone uncertain protected.
    retry: false,
  });
  // The statistics summary shares this query. Reading it again must not take the open board away.
  const recordsLoading = wantsRecords && isLoading && errorUpdateCount === 0;

  const encounterDetails = details ?? encounterSummaries?.find(row => row.id === encounterId);
  
  // Compose full encounter from caches 
  const complete = useMemo(() => {
    if (!encounterDetails || !encounterState || entitiesLoading || recordsLoading) {
      return null;
    }

    if (entityIds.length > 0 && !entityTemplatesById) {
      return null;
    }

    // Query keeps the old details when reading them again fails. The board must not go on as if they were current.
    if (entityTemplatesError) return null;

    const missingTemplate = encounterState.entityStates.find(
      (entityState) => !entityTemplatesById?.[entityState.templateId]
    );

    if (missingTemplate) {
      // A player may read this, and the missing one can be hidden from them.
      console.error("A combatant has no cached template. This indicates a cache synchronization issue.");
      return null;
    }

    const shown = isGm ? undefined
      : playerIdentities(encounterState, profiles,
        id => records?.recordedPcs?.includes(id) ? "pc" : undefined);
    const running = encounterState.phase === "running";
    const ofCharacters = new Map(characters ? numbers?.members.map(member => [member.instanceId, member]) : []);
    const members = new Map(encounterState.entityStates.map(member => [member.instanceId, member]));
    const templateNameOf = (id: number) => entityTemplatesById![members.get(id)?.templateId ?? -1]?.name ?? encounterState.formerNames?.[id];
    const combatantOf = (id: number): NamedCombatant | undefined => {
      const member = members.get(id);
      return member && { ...member, name: templateNameOf(id) ?? "", identity: shown?.get(id) };
    };
    const readerOf = reasonReader({ isGm, userId }, combatantOf, templateNameOf);
    const nameOf = (id: number) => {
      const member = members.get(id);
      if (!isGm) return member && isVisibleTo({ isGm, userId }, member) ? shown?.get(id)?.name : undefined;
      return member && (member.privateLabel || member.displayName || templateNameOf(id));
    };
    /** A creature has no private sheet: whoever runs it works its numbers out from the board. */
    const numbersOf = (template: DnD5eEntityDetails, { instanceId, typedAc, exhaustion, conditions }: DnD5eEntityState): Partial<Pick<DnD5eEntity, "ac" | "armorCard" | "liveSpeeds" | "speedCard" | "hits" | "rolls" | "ownsSheet">> => {
      const known = ofCharacters.get(instanceId);
      if (known) return { ac: known.ac, armorCard: known.card, liveSpeeds: known.speeds, speedCard: known.speedCard, rolls: known.rolls, ...(known.bound && { ownsSheet: true }) };
      if (!running && encounterState.phase !== "setup" || template.role === "pc" || !controlsEntity({ isGm, userId }, template)) return {};
      const nearby = numbers?.nearby?.[instanceId] ?? [];
      const changes = [...changesNow(encounterState.effects, instanceId, { readerOf, nameOf }), ...nearby];
      const armorCard = creatureArmor(template, changes.map(change => ({ ...change, rows: change.rows.filter(isArmorChange) })), typedAc);
      const movement = speed(template.speeds ?? {}, [...changes, ...speedConditions(conditions, exhaustion)]);
      return { liveSpeeds: movement.modes, speedCard: movement.card, ac: armorCard.total, armorCard, hits: boardHits(changes), rolls: creatureRolls(template, changes, exhaustion) };
    };
    /** Everybody gets the maximum in use. What it is made of goes where the Armor Class shows its reasons. */
    const maximumOf = (template: DnD5eEntityDetails, member: DnD5eEntityState): Pick<DnD5eEntity, "fullHp" | "hpCard"> => {
      const fullHp = fullHpNow(member, encounterState.effects);
      const known = ofCharacters.get(member.instanceId);
      if (known ? !known.card : !controlsEntity({ isGm, userId }, template)) return { fullHp };
      const { card } = hitPoints(member.maxHp, changesNow(encounterState.effects, member.instanceId, { readerOf, nameOf }));
      return { fullHp, ...((card.counts.length || card.calls.length) && { hpCard: card }) };
    };
    const entities = encounterState.entityStates.map((entityState): DnD5eEntity => {
      const template = entityTemplatesById![entityState.templateId]!;
      const entityDetails = { ...template, ...numbersOf(template, entityState), ...maximumOf(template, entityState) };
      if (!shown) return { ...entityDetails, ...boardDefenses(entityDetails, encounterState.effects, entityState.instanceId), ...entityState };

      const { privateLabel, ...publicState } = entityState;
      void privateLabel; // The GM's own note about this copy.
      const { role = "npc", ...identity } = shown.get(entityState.instanceId)!;
      const { catalog, ...details } = entityDetails;
      void catalog; // GM evidence must not reach either player layout.
      return {
        ...(identity.disguised ? { ...disguisedDetails(details, identity.name), fullHp: details.fullHp, liveSpeeds: details.liveSpeeds } : details),
        iconKey: playerIconKey({ identity, iconKey: details.iconKey }),
        // The role of a past fight stays too: HP visibility follows it.
        role,
        ...publicState,
        displayName: identity.name,
        identity,
      };
    });

    // Compose full encounter object
    const { entityStates, ...stateWithoutEntityStates } = encounterState;
    void entityStates; // Composed into `entities` above.
    
    return {
      ...encounterDetails,
      ...stateWithoutEntityStates,
      ...(!isGm && encounterState.effects && {
        effects: effectsForPlayer(encounterState.effects, combatantOf, templateNameOf),
      }),
      entities,
    } as DnD5eEncounter;
  }, [isGm, encounterDetails, encounterState, entitiesLoading, entityIds, entityTemplatesById, entityTemplatesError, profiles, records, recordsLoading, numbers, characters, userId]);
  
  const scope = JSON.stringify([encounterId, campaignId, isGm, userId, sessionToken]);
  const [last, setLast] = useState<CompleteBoard>();
  // The held board keeps following its own creatures, so an edit or a lost assignment is seen while others load.
  const { data: lastTemplates } = useEncounterEntityTemplates(encounterId, useMemo(() => templateIds(last?.state), [last?.state]), {
    enabled: !!last && last.scope === scope && last.state.entityStates.length > 0,
  });
  const templates: TemplateMap | undefined = entityIds.length ? entityTemplatesById : {};
  const viewer = { userId, isGm };
  const held = !complete && last && encounterState && encounterDetails && !refused && last.scope === scope &&
    !takesAway(last, encounterState, lastTemplates ?? last.templates, viewer) ? last : undefined;
  // A board without one before it counts too: nobody compared what came between.
  const [losses, setLosses] = useState(0);
  if (complete && encounterState && templates && !refused) {
    if (last?.encounter !== complete || last.scope !== scope) {
      if (last?.scope !== scope || takesAway(last, encounterState, templates, viewer)) setLosses(losses + 1);
      setLast({ scope, state: encounterState, templates, encounter: complete });
    }
  } else if (last && !held) {
    setLosses(losses + 1);
    setLast(undefined);
  }

  const failed = !complete && entityTemplatesError;
  const retry = useCallback(() => { void readTemplates(); }, [readTemplates]);
  const drop = useCallback(() => setLast(undefined), []);
  const hold = useMemo((): BoardHold | undefined => held && { failed, retry, drop }, [held, failed, retry, drop]);

  return {
    encounter: complete ?? held?.encounter ?? null,
    hold,
    /** How often a newer board took something away from this viewer. Whatever was read for an earlier count may name it. */
    losses,
    /** Present once the details could not be read, whether or not a board is still shown. Reads only them again. */
    retryDetails: failed ? retry : undefined,
    isLoading: !held && ((!encounterDetails && (summariesLoading || (!encounterSummaries && !summariesError))) ||
      entitiesLoading || recordsLoading ||
      (entityIds.length > 0 && !entityTemplatesById && !entityTemplatesError)),
  };
}
