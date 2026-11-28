import { createObjectDeletionWorkerComposition } from '../composition-root.js';
import { loadDbConfig, loadDotenv, loadS3Config } from '../config.js';
import { createDatabase } from '../db/db-client.js';
import { createLogger } from '../shared/logging/logger.js';
import { registerGracefulShutdown, runShutdownSteps } from '../shared/runtime/graceful-shutdown.js';
import { startWorkerLoop } from '../shared/runtime/worker-loop.js';

loadDotenv();

const logger = createLogger({ service: 'object-deletion-worker' });
const database = createDatabase(loadDbConfig());
const composition = createObjectDeletionWorkerComposition(database.db, loadS3Config(), { logger });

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
