import path from 'node:path';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type DatabaseHandle } from '../../../src/db/db-client.js';
import { ensureRuntimeRole } from '../../../src/db/runtime-role.js';
import { entries, users } from '../../../src/db/schema.js';
import { DrizzleUnitOfWork } from '../../../src/db/unit-of-work.js';
import { PostgresEntryRepository } from '../../../src/entry/postgres-entry-repository.js';
import { PostgresUserRepository } from '../../../src/user/postgres-user-repository.js';

const RUNTIME_USER = 'zero_vault_app';
const INITIAL_PASSWORD = "runtime-pass'with\\special$chars!1";
const ROTATED_PASSWORD = 'rotated-runtime-password-2';

function buildConnectionUri(
  container: StartedPostgreSqlContainer,
  username: string,
  password: string,
): string {
  const url = new URL(container.getConnectionUri());
  url.username = username;
  url.password = password;
  return url.toString();
}

function getPgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && current !== undefined; depth += 1) {
    if (typeof current === 'object' && 'code' in current && typeof current.code === 'string') {
      return current.code;
    }

    current = current instanceof Error ? current.cause : null;
  }

  return undefined;
}

describe('least-privilege runtime database role', () => {
  let container: StartedPostgreSqlContainer;
  let migrationDb: DatabaseHandle;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine')
      .withDatabase('zero_vault_test')
      .withUsername('migrator')
      .withPassword('migrator-secret')
      .start();

    migrationDb = createDatabase({ connectionString: container.getConnectionUri() });

    await migrate(migrationDb.db, {
      migrationsFolder: path.resolve(process.cwd(), 'drizzle'),
    });
  });

  afterAll(async () => {
    await migrationDb.close();
    await container.stop();
  });

  it('provisions a non-superuser DML-only runtime role, allows app operations, and blocks DDL and Drizzle metadata access', async () => {
    const provisionResult = await ensureRuntimeRole(migrationDb.db, {
      username: RUNTIME_USER,
      password: INITIAL_PASSWORD,
    });
    expect(provisionResult).toStrictEqual({ created: true, username: RUNTIME_USER });

    const roleRowResult = await migrationDb.db.execute<{
      rolsuper: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolinherit: boolean;
      rolcanlogin: boolean;
      rolreplication: boolean;
      rolbypassrls: boolean;
    }>(sql`
      SELECT rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolcanlogin, rolreplication, rolbypassrls
      FROM pg_roles
      WHERE rolname = ${RUNTIME_USER}
    `);

    expect(roleRowResult.rows[0]).toStrictEqual({
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolinherit: false,
      rolcanlogin: true,
      rolreplication: false,
      rolbypassrls: false,
    });

    const runtimeDb = createDatabase({
      connectionString: buildConnectionUri(container, RUNTIME_USER, INITIAL_PASSWORD),
    });

    try {
      await expect(runtimeDb.checkConnection()).resolves.toBeUndefined();

      // Verify full DML + sequence USAGE + pg_advisory_xact_lock + pg_trgm ILIKE search work under runtime role
      const userRepository = new PostgresUserRepository(runtimeDb.db);
      const entryRepository = new PostgresEntryRepository(runtimeDb.db);
      const unitOfWork = new DrizzleUnitOfWork(runtimeDb.db);

      const user = await userRepository.createFromPrincipal({
        issuer: 'https://issuer.example.test/realms/zero-vault',
        subject: 'least-priv-user',
        email: 'least-priv@example.com',
        firstName: 'Least',
        lastName: 'Privilege',
      });
      expect(user).not.toBeNull();

      const folder = await unitOfWork.run(async (tx) => {
        await entryRepository.lockOwnerFolderTree(user!.id, tx);
        return entryRepository.createFolder(
          {
            ownerId: user!.id,
            parentId: null,
            name: 'Quarterly Reports',
          },
          tx,
        );
      });
      expect(folder.name).toBe('Quarterly Reports');

      // Exercise pg_trgm GIN-indexed ILIKE query
      const searchResult = await entryRepository.getEntries({
        ownerId: user!.id,
        parentId: null,
        search: 'report',
        kind: null,
        sort: 'name-asc',
        cursor: null,
        limit: 10,
      });
      expect(searchResult.entries).toHaveLength(1);
      expect(searchResult.entries[0]?.entry.id).toBe(folder.publicId);

      // Exercise UPDATE and DELETE
      await runtimeDb.db
        .update(entries)
        .set({ name: 'Renamed Reports' })
        .where(sql`${entries.id} = ${folder.id}`);
      await runtimeDb.db.delete(entries).where(sql`${entries.id} = ${folder.id}`);
      await runtimeDb.db.delete(users).where(sql`${users.id} = ${user!.id}`);

      // Verify DDL, TRUNCATE, sequence tampering, TEMP tables, extensions, and Drizzle schema access are ALL denied (42501)
      const forbiddenStatements = [
        sql`CREATE TABLE public.rogue_table (id int)`,
        sql`CREATE TEMP TABLE rogue_temp (id int)`,
        sql`ALTER TABLE public.entries ADD COLUMN rogue text`,
        sql`DROP TABLE public.entries`,
        sql`TRUNCATE TABLE public.audit_events`,
        sql`CREATE INDEX rogue_idx ON public.entries (name)`,
        sql`CREATE EXTENSION IF NOT EXISTS pgcrypto`,
        sql`SELECT * FROM drizzle.__drizzle_migrations`,
        sql`SELECT setval('public.entries_id_seq', 99999)`,
      ];

      for (const statement of forbiddenStatements) {
        let caught: unknown;
        try {
          await runtimeDb.db.execute(statement);
        } catch (error) {
          caught = error;
        }

        expect(getPgErrorCode(caught)).toBe('42501');
      }
    } finally {
      await runtimeDb.close();
    }
  });

  it('is idempotent, rotates passwords, and revokes any previously escalated privileges', async () => {
    // Escalate privileges manually (both direct and via PUBLIC) to verify re-running ensureRuntimeRole strips them back
    await migrationDb.db.execute(sql.raw(`ALTER ROLE "${RUNTIME_USER}" WITH CREATEDB CREATEROLE`));
    await migrationDb.db.execute(
      sql.raw(`GRANT TRUNCATE ON TABLE public.entries TO "${RUNTIME_USER}"`),
    );
    await migrationDb.db.execute(sql.raw(`GRANT TRUNCATE ON TABLE public.entries TO PUBLIC`));
    await migrationDb.db.execute(
      sql.raw(`GRANT UPDATE ON SEQUENCE public.entries_id_seq TO PUBLIC`),
    );

    const secondResult = await ensureRuntimeRole(migrationDb.db, {
      username: RUNTIME_USER,
      password: ROTATED_PASSWORD,
    });
    expect(secondResult).toStrictEqual({ created: false, username: RUNTIME_USER });

    const roleRowResult = await migrationDb.db.execute<{
      rolcreatedb: boolean;
      rolcreaterole: boolean;
    }>(sql`
      SELECT rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = ${RUNTIME_USER}
    `);
    expect(roleRowResult.rows[0]).toStrictEqual({
      rolcreatedb: false,
      rolcreaterole: false,
    });

    // Old password must no longer work
    const oldPasswordDb = createDatabase({
      connectionString: buildConnectionUri(container, RUNTIME_USER, INITIAL_PASSWORD),
    });
    try {
      await expect(oldPasswordDb.checkConnection()).rejects.toThrow();
    } finally {
      await oldPasswordDb.close();
    }

    // New password must work and TRUNCATE must be revoked again
    const rotatedDb = createDatabase({
      connectionString: buildConnectionUri(container, RUNTIME_USER, ROTATED_PASSWORD),
    });
    try {
      await expect(rotatedDb.checkConnection()).resolves.toBeUndefined();

      let caught: unknown;
      try {
        await rotatedDb.db.execute(sql`TRUNCATE TABLE public.entries`);
      } catch (error) {
        caught = error;
      }
      expect(getPgErrorCode(caught)).toBe('42501');

      let seqCaught: unknown;
      try {
        await rotatedDb.db.execute(sql`SELECT setval('public.entries_id_seq', 88888)`);
      } catch (error) {
        seqCaught = error;
      }
      expect(getPgErrorCode(seqCaught)).toBe('42501');
    } finally {
      await rotatedDb.close();
    }

    // Passwordless grant-sync mode succeeds for an already-existing role
    const syncOnlyResult = await ensureRuntimeRole(migrationDb.db, {
      username: RUNTIME_USER,
    });
    expect(syncOnlyResult).toStrictEqual({ created: false, username: RUNTIME_USER });
  });

  it('supports passwordless grant synchronization under a non-superuser database owner', async () => {
    const nonSuperOwner = 'managed_migrator';
    const managedRuntime = 'managed_runtime_app';

    await migrationDb.db.execute(
      sql.raw(
        `CREATE ROLE "${nonSuperOwner}" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD 'owner-pass'`,
      ),
    );
    await migrationDb.db.execute(
      sql.raw(
        `CREATE ROLE "${managedRuntime}" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD 'runtime-pass'`,
      ),
    );
    await migrationDb.db.execute(sql.raw(`CREATE DATABASE managed_zv OWNER "${nonSuperOwner}"`));

    const ownerUrl = new URL(container.getConnectionUri());
    ownerUrl.pathname = '/managed_zv';
    ownerUrl.username = nonSuperOwner;
    ownerUrl.password = 'owner-pass';

    const ownerDb = createDatabase({ connectionString: ownerUrl.toString() });
    try {
      await ownerDb.db.execute(
        sql`CREATE TABLE public.sample_items (id serial primary key, label text not null)`,
      );
      await ownerDb.db.execute(sql`GRANT TRUNCATE ON TABLE public.sample_items TO PUBLIC`);

      const result = await ensureRuntimeRole(ownerDb.db, { username: managedRuntime });
      expect(result).toStrictEqual({ created: false, username: managedRuntime });

      const managedRuntimeUrl = new URL(ownerUrl.toString());
      managedRuntimeUrl.username = managedRuntime;
      managedRuntimeUrl.password = 'runtime-pass';

      const runtimeDb = createDatabase({ connectionString: managedRuntimeUrl.toString() });
      try {
        await runtimeDb.db.execute(sql`INSERT INTO public.sample_items (label) VALUES ('ok')`);
        const rows = await runtimeDb.db.execute<{ label: string }>(
          sql`SELECT label FROM public.sample_items`,
        );
        expect(rows.rows).toStrictEqual([{ label: 'ok' }]);

        let caught: unknown;
        try {
          await runtimeDb.db.execute(sql`TRUNCATE TABLE public.sample_items`);
        } catch (error) {
          caught = error;
        }
        expect(getPgErrorCode(caught)).toBe('42501');
      } finally {
        await runtimeDb.close();
      }
    } finally {
      await ownerDb.close();
    }
  });

  it('rejects configuring the migration user as the runtime user or syncing a missing role without password', async () => {
    await expect(
      ensureRuntimeRole(migrationDb.db, {
        username: 'migrator',
        password: 'some-password',
      }),
    ).rejects.toThrow('Runtime database user must differ from the migration database user');

    await expect(
      ensureRuntimeRole(migrationDb.db, {
        username: 'nonexistent_runtime_role',
      }),
    ).rejects.toThrow('does not exist');
  });
});
