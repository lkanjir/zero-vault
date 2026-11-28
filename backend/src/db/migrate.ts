import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import { loadDotenv, loadMigrationConfig } from '../config.js';
import { createLogger } from '../shared/logging/logger.js';
import { createDatabase } from './db-client.js';
import { ensureRuntimeRole } from './runtime-role.js';

async function runMigrations(): Promise<void> {
  loadDotenv();

  const logger = createLogger({ service: 'migrate' });
  const migrationsFolder = fileURLToPath(new URL('../../drizzle/', import.meta.url));

  let migrationConfig;
  try {
    migrationConfig = loadMigrationConfig(process.env, logger);
  } catch {
    process.exitCode = 1;
    return;
  }

  const database = createDatabase(migrationConfig.db, logger);

  try {
    logger.info('Applying database migrations');

    await migrate(database.db, { migrationsFolder });

    logger.info('Database migrations applied');

    if (migrationConfig.runtimeRole !== null) {
      const result = await ensureRuntimeRole(database.db, migrationConfig.runtimeRole);
      logger.info(
        { runtimeUser: result.username, created: result.created },
        'Least-privilege runtime database role synchronized',
      );
    }
  } catch (error) {
    logger.error({ error }, 'Database migration failed');
    process.exitCode = 1;
  } finally {
    await database.close();
  }
}

await runMigrations();
