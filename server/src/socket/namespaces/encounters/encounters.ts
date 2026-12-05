import { Namespace } from "socket.io";
import { registerEncounterRequestHandlers } from "./encounterRequestHandlers.js";
import { registerEncounterLifecycleHandlers } from "./encounterLifecycleHandlers.js";

import { initPcSheetUpdates } from "./pcSheetUpdates.js";

export const initEncounterHandlers = (namespace: Namespace): void => {
  initPcSheetUpdates(namespace);
  namespace.on("connection", (socket) => {
    console.log(`User ${socket.data.user?.username} connected to encounters`);
    
    registerEncounterLifecycleHandlers(socket);
    registerEncounterRequestHandlers(namespace, socket);
  });
};
