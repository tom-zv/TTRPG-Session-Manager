import { prepareSignIn } from './api/auth/authService.js';
import { createServer } from './app.js';
import { galleryCalendar, serverConfig } from './config/server-config.js';
import { keepBackupsCurrent } from './services/dataBackup/automaticBackup.js';
import { endCleanlyOnSignals } from './shutdown.js';

// A rejected promise nobody awaited must not take down the server (and every live encounter with it).
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

const { app, httpServer } = createServer();
console.log("Gallery calendar", galleryCalendar.resolvedOptions().timeZone);

await prepareSignIn();
httpServer.listen(serverConfig.port, serverConfig.host, () => {
  console.log(`Server running at http://${serverConfig.host}:${serverConfig.port}`);
  void keepBackupsCurrent();
});

endCleanlyOnSignals(httpServer);

export default app;
