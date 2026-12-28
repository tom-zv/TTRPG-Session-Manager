// Every integration run builds the server first. Use that build in each fresh process.
// Keep the types tied to the source so a clean checkout can type-check before the build.
const compiled = new URL("../../dist/server/src/", import.meta.url);
const { agentTimings }: typeof import("../../src/ai/providers.js") = await import(new URL("ai/providers.js", compiled).href);
const { createServer }: typeof import("../../src/app.js") = await import(new URL("app.js", compiled).href);
const { endCleanlyOnSignals }: typeof import("../../src/shutdown.js") = await import(new URL("shutdown.js", compiled).href);
const { backUpIfDue }: typeof import("../../src/services/dataBackup/automaticBackup.js") =
  await import(new URL("services/dataBackup/automaticBackup.js", compiled).href);

if (process.env.AI_TEST_STOP_MS) agentTimings.stopMs = Number(process.env.AI_TEST_STOP_MS);
const { httpServer } = createServer();
endCleanlyOnSignals(httpServer);
httpServer.listen(0, "127.0.0.1", () => {
  const address = httpServer.address();
  if (address && typeof address !== "string") process.send!(address.port);
  // As `index.ts` does, but for a disposable database, which the start itself never backs up.
  if (process.env.TEST_BACKUP_DIR) backUpIfDue(process.env.TEST_BACKUP_DIR).catch((error: unknown) => { console.error("Backup ended:", error); });
});
