import { useQuery } from "@tanstack/react-query";
import {
  playlistApi,
  sfxApi,
  ambienceApi,
  macroApi,
  CollectionApi,
} from "./collectionApi.js";
import { CollectionType } from "shared/audio/types.js";
import { AudioCollection } from "../../types/AudioItem.js";

/* useCollectionQueries.ts
 * hook utilising React Query to handle fetching, caching, syncing and updating Audio data from the server DB.
 ****************************************************************************************************************/

// Add a new type for parent collection information
export type ParentCollectionInfo = {
  type: CollectionType;
  id: number;
};

export const getApiForType = (type: CollectionType): CollectionApi => {
  switch (type) {
    case "playlist":
      return playlistApi;
    case "sfx":
      return sfxApi;
    case "ambience":
      return ambienceApi;
    case "macro":
      return macroApi;
    default:
      throw new Error(`Unsupported collection type: ${type}`);
  }
};

/* Query keys, organized in a hierarchical structure,
 *
 *     all                 specific type               specific collection    
 * ['collections'] --> ['collections', 'type'] --> ['collections', 'type', 'id'] 
 */
export const collectionListWriteKey = ["audioCollectionListWrite"] as const;

export const collectionKeys = {
  all: ["collections"] as const,
  type: (type: CollectionType) => [...collectionKeys.all, type] as const,
  collection: (type: CollectionType, id: number) =>
    [...collectionKeys.type(type), id] as const,
};

export const listQueryFn = (type: CollectionType) => async (): Promise<AudioCollection> => {
  const collections = await getApiForType(type).getAllCollections();
  // Transform the array of collections into a virtual collection object
  return {
    id: -1,
    type: 'collection',
    audioType: type,
    name: `All ${type}s`,
    items: collections,
  } as AudioCollection;
};

// Fetch all collections of a specific type
export const useGetCollectionsOfType = (type: CollectionType, options = {}) => {
  return useQuery({
    queryKey: collectionKeys.type(type),
    queryFn: listQueryFn(type),
    ...options,
  });
};

// Fetch all items in a specific collection
export const useGetCollectionById = (
  type: CollectionType,
  id: number,
  options = {}
) => {
  return useQuery<AudioCollection>({
    queryKey: collectionKeys.collection(type, id),
    queryFn: () => getApiForType(type).getCollectionById(id, true),
    enabled: id > 0,
    ...options,
  });
};

/**
 * The list of all collections of a type (id -1) or one collection. Subscribes to the displayed
 * query only, so a list view does not keep every detail fresh and a detail view does not refetch
 * the list.
 */
export function useCollectionQuery(
  type: CollectionType,
  id: number,
  options = {}
) {
  return useQuery<AudioCollection>(
    id === -1
      ? { queryKey: collectionKeys.type(type), queryFn: listQueryFn(type), ...options }
      : {
          queryKey: collectionKeys.collection(type, id),
          queryFn: () => getApiForType(type).getCollectionById(id, true),
          enabled: id > 0,
          ...options,
        }
  );
}
