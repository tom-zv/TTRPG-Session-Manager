/** Forked by chatRestart.int.test.ts, which ends it in the middle of an AI answer. A whole server on a port it tells its parent. */
import { agentTimings } from "../../src/ai/providers.js";
import { createServer } from "../../src/app.js";
import { endCleanlyOnSignals } from "../../src/shutdown.js";

if (process.env.AI_TEST_STOP_MS) agentTimings.stopMs = Number(process.env.AI_TEST_STOP_MS);
endCleanlyOnSignals();
const { httpServer } = createServer();
httpServer.listen(0, "127.0.0.1", () => {
  const address = httpServer.address();
  if (address && typeof address !== "string") process.send!(address.port);
});
