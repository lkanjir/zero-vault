import { createApp } from './app.js';
import { loadFileDecisionTable } from './authorization/cedar/cedar-file-table-policy.js';
import { createApiAuthorizationPolicy } from './composition-root.js';
import { loadApiConfig, loadDotenv } from './config.js';
import { createDatabase } from './db/db-client.js';
import { createRedisClient } from './redis/redis-client.js';
import { createLogger } from './shared/logging/logger.js';
import {
  closeHttpServer,
  registerGracefulShutdown,
  runShutdownSteps,
} from './shared/runtime/graceful-shutdown.js';

async function loadApiFileDecisionTable() {
  if (!process.argv.includes('--generate-file-decision-table')) return loadFileDecisionTable();

  const { CedarFilePolicy } = await import('./authorization/cedar/cedar-file-policy.js');
  const { generateFileDecisionTable } =
    await import('./authorization/cedar/generate-file-decision-table.js');
  return generateFileDecisionTable(new CedarFilePolicy());
}

async function startServer(): Promise<void> {
  loadDotenv();

  const logger = createLogger({ service: 'api' });

  let apiConfig;
  try {
    apiConfig = loadApiConfig(process.env, logger);
  } catch {
    process.exitCode = 1;
    return;
  }

  const database = createDatabase(apiConfig.db, logger);
  const redis = createRedisClient(apiConfig.redis, logger);

  let server: ReturnType<ReturnType<typeof createApp>['listen']>;

  try {
    await redis.connect();
    const authorizationPolicy = await createApiAuthorizationPolicy(
      await loadApiFileDecisionTable(),
      apiConfig.cedarShadowEnabled,
      logger,
    );
    const app = createApp({
      config: apiConfig,
      database,
      redis,
      logger,
      authorizationPolicy,
    });
    server = app.listen(apiConfig.http.port, () => {
      logger.info({ port: apiConfig.http.port }, 'Backend HTTP server listening');
    });
  } catch (error) {
    logger.fatal({ error }, 'Backend HTTP server failed to start');
    await redis.close().catch(() => undefined);
    await database.close().catch(() => undefined);
    process.exitCode = 1;
    return;
  }

  registerGracefulShutdown({
    name: 'HTTP server',
    logger,
    onShutdown: () =>
      runShutdownSteps([
        () => closeHttpServer(server),
        () => redis.close(),
        () => database.close(),
      ]),
  });
}

await startServer();
