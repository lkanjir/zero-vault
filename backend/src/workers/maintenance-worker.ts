import { createMaintenanceWorkerComposition } from '../composition-root.js';
import { loadDbConfig, loadDotenv } from '../config.js';
import { createDatabase } from '../db/db-client.js';
import { createLogger } from '../shared/logging/logger.js';
import {
  registerGracefulShutdown,
  runShutdownSteps,
  scheduleManagedCronTask,
} from '../shared/runtime/graceful-shutdown.js';

const BATCH_SIZE = 100;

function startMaintenanceWorker(): void {
  loadDotenv();

  const logger = createLogger({ service: 'maintenance-worker' });

  let dbConfig;
  try {
    dbConfig = loadDbConfig(process.env, logger);
  } catch {
    process.exitCode = 1;
    return;
  }

  const database = createDatabase(dbConfig, logger);
  const composition = createMaintenanceWorkerComposition(database.db);

  const uploadCleanupTask = scheduleManagedCronTask({
    expression: '0 * * * * *',
    run: async () => {
      const expiredUploadCount =
        await composition.uploadCleanupService.cleanExpiredUploads(BATCH_SIZE);

      if (expiredUploadCount > 0) {
        logger.info({ expiredUploadCount }, 'Expired uploads queued for deletion');
      }
    },
    onError: (error) => {
      logger.error({ error }, 'Upload cleanup failed');
    },
  });

  const folderDownloadCleanupTask = scheduleManagedCronTask({
    expression: '0 * * * * *',
    run: async () => {
      const expiredArchiveCount =
        await composition.folderDownloadCleanupService.cleanExpiredDownloads(BATCH_SIZE);

      if (expiredArchiveCount > 0) {
        logger.info({ expiredArchiveCount }, 'Expired folder archives queued for deletion');
      }
    },
    onError: (error) => {
      logger.error({ error }, 'Folder download cleanup failed');
    },
  });

  const fileGrantMaintenanceTask = scheduleManagedCronTask({
    expression: '0 * * * * *',
    run: async () => {
      const { activatedCount, deletedCount } =
        await composition.fileGrantMaintenanceService.maintainPendingGrants(BATCH_SIZE);

      if (activatedCount > 0 || deletedCount > 0) {
        logger.info({ activatedCount, deletedCount }, 'Pending file grants maintained');
      }
    },
    onError: (error) => {
      logger.error({ error }, 'File grant maintenance failed');
    },
  });

  registerGracefulShutdown({
    name: 'Maintenance worker',
    logger,
    onShutdown: () =>
      runShutdownSteps([
        async () => {
          await Promise.all([
            uploadCleanupTask.stopAndDrain(),
            folderDownloadCleanupTask.stopAndDrain(),
            fileGrantMaintenanceTask.stopAndDrain(),
          ]);
        },
        () => database.close(),
      ]),
  });

  logger.info('Maintenance worker started');
}

startMaintenanceWorker();
