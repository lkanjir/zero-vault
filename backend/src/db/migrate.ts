import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import { loadDbConfig, loadDotenv } from '../config.js';
import { createLogger } from '../shared/logging/logger.js';
import { createDatabase } from './db-client.js';

loadDotenv();

const logger = createLogger({ service: 'migrate' });
const migrationsFolder = fileURLToPath(new URL('../../drizzle/', import.meta.url));
const database = createDatabase(loadDbConfig());

try {
  logger.info('Applying database migrations');

  await migrate(database.db, { migrationsFolder });

  logger.info('Database migrations applied');
} catch (error) {
  logger.error({ error }, 'Database migration failed');
  process.exitCode = 1;
} finally {
  await database.close();
}
