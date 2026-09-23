import { Namespace } from "socket.io";
import { registerEncounterRequestHandlers } from "./encounterRequestHandlers.js";
import { registerEncounterLifecycleHandlers } from "./encounterLifecycleHandlers.js";

import { initPcSheetWatchHandlers } from "./pcSheetWatchHandlers.js";

export const initEncounterHandlers = (namespace: Namespace): void => {
  initPcSheetWatchHandlers(namespace);
  namespace.on("connection", (socket) => {
    console.log(`User ${socket.data.user?.username} connected to encounters`);
    
    registerEncounterLifecycleHandlers(socket);
    registerEncounterRequestHandlers(namespace, socket);
  });
};
