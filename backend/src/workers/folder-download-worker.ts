import { createFolderDownloadWorkerComposition } from '../composition-root.js';
import {
  loadDbConfig,
  loadDotenv,
  loadFolderDownloadLimitsConfig,
  loadS3Config,
} from '../config.js';
import { createDatabase } from '../db/db-client.js';
import { createLogger } from '../shared/logging/logger.js';
import { registerGracefulShutdown, runShutdownSteps } from '../shared/runtime/graceful-shutdown.js';
import { startWorkerLoop } from '../shared/runtime/worker-loop.js';

loadDotenv();

const logger = createLogger({ service: 'folder-download-worker' });
const database = createDatabase(loadDbConfig());
const composition = createFolderDownloadWorkerComposition(database.db, loadS3Config(), {
  folderDownloadLimits: loadFolderDownloadLimitsConfig(),
  logger,
});

const folderDownloadLoop = startWorkerLoop({
  processNext: (signal) => composition.folderDownloadProcessor.processNext(signal),
  onJobProcessed: () => {
    logger.info('Folder download job processed');
  },
  onError: (error) => {
    logger.error({ error }, 'Folder download worker execution failed');
  },
});

registerGracefulShutdown({
  name: 'Folder download worker',
  logger,
  onShutdown: () =>
    runShutdownSteps([() => folderDownloadLoop.stopAndDrain(), () => database.close()]),
});

logger.info('Folder download worker started');
