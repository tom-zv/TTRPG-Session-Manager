import type { QueryClient } from "@tanstack/react-query";
import { cancelPendingAmbienceActivations } from "../../api/collections/mutations/useAmbienceMutations.js";
import { collectionKeys } from "../../api/collections/useCollectionQueries.js";
import { packKeys } from "../../api/packs/usePacks.js";
import { soundLibraryKeys } from "../../api/files/useSoundLibrary.js";
import { downloadEventBus } from "src/services/EventBus/DownloadEventBus.js";
import { ambienceModule, pendingVolumeSaves, playlistModule, previewModule, sfxModule } from "./playback.js";

/** Release playback, pending saves, subscriptions and the cached library when the GM leaves the workspace. */
export function endGmAudioSession(queryClient: QueryClient): void {
  pendingVolumeSaves.cancelAll();
  cancelPendingAmbienceActivations(queryClient);
  playlistModule.reset();
  ambienceModule.reset();
  sfxModule.reset();
  previewModule.stop();
  downloadEventBus.stop();
  for (const queryKey of [collectionKeys.all, soundLibraryKeys.all, packKeys.all]) {
    void queryClient.cancelQueries({ queryKey });
    queryClient.removeQueries({ queryKey });
  }
}
