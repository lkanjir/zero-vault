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

function startFolderDownloadWorker(): void {
  loadDotenv();

  const logger = createLogger({ service: 'folder-download-worker' });

  let dbConfig;
  let s3Config;
  let folderDownloadLimits;
  try {
    dbConfig = loadDbConfig(process.env, logger);
    s3Config = loadS3Config(process.env, logger);
    folderDownloadLimits = loadFolderDownloadLimitsConfig(process.env, logger);
  } catch {
    process.exitCode = 1;
    return;
  }

  const database = createDatabase(dbConfig, logger);
  const composition = createFolderDownloadWorkerComposition(database.db, s3Config, {
    folderDownloadLimits,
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
}

startFolderDownloadWorker();
