import { createObjectDeletionWorkerComposition } from '../composition-root.js';
import { loadDbConfig, loadDotenv, loadS3Config } from '../config.js';
import { createDatabase } from '../db/db-client.js';
import { createLogger } from '../shared/logging/logger.js';
import { registerGracefulShutdown, runShutdownSteps } from '../shared/runtime/graceful-shutdown.js';
import { startWorkerLoop } from '../shared/runtime/worker-loop.js';

function startObjectDeletionWorker(): void {
  loadDotenv();

  const logger = createLogger({ service: 'object-deletion-worker' });

  let dbConfig;
  let s3Config;
  try {
    dbConfig = loadDbConfig(process.env, logger);
    s3Config = loadS3Config(process.env, logger);
  } catch {
    process.exitCode = 1;
    return;
  }

  const database = createDatabase(dbConfig, logger);
  const composition = createObjectDeletionWorkerComposition(database.db, s3Config, { logger });

  const objectDeletionLoop = startWorkerLoop({
    processNext: (signal) => composition.objectDeletionProcessor.processNext(signal),
    onIdle: (processedCount) => {
      logger.info({ processedCount }, 'Object deletion jobs processed');
    },
    onError: (error) => {
      logger.error({ error }, 'Object deletion worker execution failed');
    },
  });

  registerGracefulShutdown({
    name: 'Object deletion worker',
    logger,
    onShutdown: () =>
      runShutdownSteps([() => objectDeletionLoop.stopAndDrain(), () => database.close()]),
  });

  logger.info('Object deletion worker started');
}

startObjectDeletionWorker();
