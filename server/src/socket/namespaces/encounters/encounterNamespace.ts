import { onGalleryChange } from "src/api/gallery/galleryChanges.js";
import { emitGalleryChange } from "./encounterBroadcasts.js";
import { Namespace } from "socket.io";
import { registerEncounterRequestHandlers } from "./encounterRequestHandlers.js";
import { registerEncounterLifecycleHandlers } from "./encounterLifecycleHandlers.js";

import { initPcSheetWatchHandlers } from "./pcSheetWatchHandlers.js";

export const initEncounterHandlers = (namespace: Namespace): void => {
  initPcSheetWatchHandlers(namespace);
  onGalleryChange(change => emitGalleryChange(namespace, change));
  namespace.on("connection", (socket) => {
    console.log(`User ${socket.data.user?.username} connected to encounters`);
    
    registerEncounterLifecycleHandlers(socket);
    registerEncounterRequestHandlers(namespace, socket);
  });
};
