import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const COMPOSE_DEPLOY_PATH = path.resolve(process.cwd(), '..', 'compose.deploy.yaml');
const KEYCLOAK_COMPOSE_DEPLOY_PATH = path.resolve(
  process.cwd(),
  '..',
  'keycloak',
  'compose.deploy.yaml',
);

function getBlock(yaml: string, header: string): string {
  const lines = yaml.split(/\r?\n/);
  const startIndex = lines.findIndex((line) => line === header);
  if (startIndex === -1) {
    throw new Error(`Missing block "${header}" in compose.deploy.yaml`);
  }

  const headerIndent = header.length - header.trimStart().length;
  const collected: string[] = [lines[startIndex]!];

  for (let i = startIndex + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line.trim().length === 0) {
      collected.push(line);
      continue;
    }

    const indent = line.length - line.trimStart().length;
    if (indent <= headerIndent) {
      break;
    }

    collected.push(line);
  }

  return collected.join('\n');
}

describe('staging database storage', () => {
  it.each([
    { service: 'app-db', composePath: COMPOSE_DEPLOY_PATH, volume: 'app_db_data' },
    {
      service: 'keycloak-db',
      composePath: KEYCLOAK_COMPOSE_DEPLOY_PATH,
      volume: 'keycloak_db_data',
    },
  ])('lets Compose provision the named volume for $service', ({ service, composePath, volume }) => {
    const composeContent = readFileSync(composePath, 'utf8');
    const database = getBlock(composeContent, `  ${service}:`);
    const volumeDefinition = getBlock(getBlock(composeContent, 'volumes:'), `  ${volume}:`);

    expect(getBlock(database, '    volumes:')).toContain(`- ${volume}:/var/lib/postgresql`);
    expect(volumeDefinition).not.toMatch(/^\s+external:/m);
  });
});

describe('Keycloak deployment', () => {
  it('starts without importing or configuring the development realm', () => {
    const composeContent = readFileSync(KEYCLOAK_COMPOSE_DEPLOY_PATH, 'utf8');
    const keycloak = getBlock(composeContent, '  keycloak:');

    expect(getBlock(keycloak, '    command:')).not.toContain('--import-realm');
    expect(getBlock(keycloak, '    environment:')).not.toMatch(/^\s+ZERO_VAULT_/m);
  });
});

describe('compose.deploy.yaml security hardening', () => {
  const composeContent = readFileSync(COMPOSE_DEPLOY_PATH, 'utf8');

  it('isolates app-db, redis, migrate, and maintenance-worker to zero-vault-internal without default network', () => {
    for (const service of ['app-db', 'redis', 'migrate', 'maintenance-worker']) {
      const serviceBlock = getBlock(composeContent, `  ${service}:`);
      const networksBlock = getBlock(serviceBlock, '    networks:');

      expect(networksBlock).toContain('- zero-vault-internal');
      expect(networksBlock).not.toContain('- default');
    }

    const internalNetworkBlock = getBlock(composeContent, '  zero-vault-internal:');
    expect(internalNetworkBlock).toContain('internal: true');
  });

  it('hardens runtime containers and redis with read_only, cap_drop ALL, no-new-privileges, tmpfs, and resource limits', () => {
    const runtimeAnchor = getBlock(composeContent, 'x-zero-vault-runtime: &zero-vault-runtime');
    expect(runtimeAnchor).toContain('read_only: true');
    expect(runtimeAnchor).toContain('- ALL');
    expect(runtimeAnchor).toContain('- no-new-privileges:true');
    expect(runtimeAnchor).toMatch(/tmpfs:\n\s+- \/tmp:/);
    expect(runtimeAnchor).not.toContain('- default');

    for (const service of [
      'migrate',
      'app',
      'maintenance-worker',
      'folder-download-worker',
      'object-deletion-worker',
    ]) {
      const serviceBlock = getBlock(composeContent, `  ${service}:`);
      expect(serviceBlock).toContain('<<: *zero-vault-runtime');
      expect(serviceBlock).toMatch(/^\s+mem_limit:\s+\S+/m);
      expect(serviceBlock).toMatch(/^\s+cpus:\s+\S+/m);
      expect(serviceBlock).toMatch(/^\s+pids_limit:\s+\d+/m);
    }

    const redisBlock = getBlock(composeContent, '  redis:');
    expect(redisBlock).toContain('user: redis');
    expect(redisBlock).toContain('read_only: true');
    expect(redisBlock).toContain('- ALL');
    expect(redisBlock).toContain('- no-new-privileges:true');
    expect(redisBlock).toMatch(/tmpfs:\n\s+- \/tmp:/);
    expect(redisBlock).toMatch(/^\s+mem_limit:\s+\S+/m);
    expect(redisBlock).toMatch(/^\s+cpus:\s+\S+/m);

    const dbBlock = getBlock(composeContent, '  app-db:');
    expect(dbBlock).toContain('- no-new-privileges:true');
  });

  it('separates migration DB credentials from least-privilege runtime DB credentials', () => {
    const migrateBlock = getBlock(composeContent, '  migrate:');
    expect(migrateBlock).toContain('MIGRATION_DATABASE_URL:');
    expect(migrateBlock).toContain('DB_RUNTIME_USER:');
    expect(migrateBlock).toContain('DB_RUNTIME_PASSWORD:');
    expect(migrateBlock).not.toContain('zero-vault-db-env');

    for (const service of [
      'app',
      'maintenance-worker',
      'folder-download-worker',
      'object-deletion-worker',
    ]) {
      const serviceBlock = getBlock(composeContent, `  ${service}:`);
      expect(serviceBlock).toContain('*zero-vault-db-env');
      expect(serviceBlock).not.toContain('MIGRATION_DATABASE_URL');
      expect(serviceBlock).not.toContain('METADATA_DB_MIGRATION_USER');
      expect(serviceBlock).not.toContain('METADATA_DB_MIGRATION_PASSWORD');
      expect(serviceBlock).not.toContain('DB_RUNTIME_PASSWORD');
    }
  });
});
