import type { QueryClient } from "@tanstack/react-query";
import { cancelPendingAmbienceActivations } from "../../api/collections/mutations/useAmbienceMutations.js";
import { collectionKeys } from "../../api/collections/useCollectionQueries.js";
import { downloadEventBus } from "src/services/EventBus/DownloadEventBus.js";
import { ambienceModule, pendingVolumeSaves, playlistModule, sfxModule } from "./playback.js";

/** Release playback, pending saves, subscriptions and cached collections when the GM leaves the workspace. */
export function endGmAudioSession(queryClient: QueryClient): void {
  pendingVolumeSaves.cancelAll();
  cancelPendingAmbienceActivations(queryClient);
  playlistModule.reset();
  ambienceModule.reset();
  sfxModule.reset();
  downloadEventBus.stop();
  void queryClient.cancelQueries({ queryKey: collectionKeys.all });
  queryClient.removeQueries({ queryKey: collectionKeys.all });
}
