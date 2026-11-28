import { sql } from 'drizzle-orm';
import { escapeIdentifier, escapeLiteral } from 'pg';
import type { Database } from './db-client.js';

export const DB_ROLE_NAME_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

const RESERVED_ROLE_NAMES = new Set(['public', 'postgres']);

export type RuntimeRoleConfig = {
  readonly username: string;
  readonly password?: string;
};

export function isValidRuntimeRoleName(username: string): boolean {
  return (
    DB_ROLE_NAME_PATTERN.test(username) &&
    !username.startsWith('pg_') &&
    !RESERVED_ROLE_NAMES.has(username)
  );
}

export async function ensureRuntimeRole(
  db: Database,
  config: RuntimeRoleConfig,
): Promise<{ readonly created: boolean; readonly username: string }> {
  if (!isValidRuntimeRoleName(config.username)) {
    throw new Error(
      'Invalid runtime database role name: must match ^[a-z_][a-z0-9_]{0,62}$ and must not be a reserved PostgreSQL role',
    );
  }

  if (config.password !== undefined) {
    if (config.password.length === 0 || config.password.includes('\0')) {
      throw new Error('Invalid runtime database password');
    }
  }

  return db.transaction(async (tx) => {
    const identityResult = await tx.execute<{
      currentUser: string;
      currentDatabase: string;
    }>(sql`
      SELECT current_user AS "currentUser", current_database() AS "currentDatabase"
    `);

    const identity = identityResult.rows[0];
    if (!identity) {
      throw new Error('Failed to determine current database user and database name');
    }

    if (identity.currentUser === config.username) {
      throw new Error('Runtime database user must differ from the migration database user');
    }

    const roleExistsResult = await tx.execute<{ exists: boolean }>(sql`
      SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname = ${config.username}) AS "exists"
    `);
    const roleExists = roleExistsResult.rows[0]?.exists === true;

    const roleIdent = escapeIdentifier(config.username);
    const dbIdent = escapeIdentifier(identity.currentDatabase);
    const currentUserIdent = escapeIdentifier(identity.currentUser);

    let created = false;

    if (config.password !== undefined) {
      const passwordLit = escapeLiteral(config.password);
      const roleStatement = roleExists
        ? `ALTER ROLE ${roleIdent} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD ${passwordLit}`
        : `CREATE ROLE ${roleIdent} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD ${passwordLit}`;

      try {
        await tx.execute(sql.raw(roleStatement));
      } catch (error) {
        const pgCode = extractPgCode(error);
        // eslint-disable-next-line preserve-caught-error -- avoid propagating DrizzleQueryError SQL containing the plaintext password literal
        throw new Error(
          pgCode
            ? `Failed to provision runtime database role "${config.username}" (PostgreSQL ${pgCode})`
            : `Failed to provision runtime database role "${config.username}"`,
        );
      }

      created = !roleExists;
    } else if (!roleExists) {
      throw new Error(
        `Runtime database role "${config.username}" does not exist; set DB_RUNTIME_PASSWORD to provision it`,
      );
    }

    await tx.execute(sql.raw(`REVOKE ALL ON DATABASE ${dbIdent} FROM PUBLIC`));
    await tx.execute(sql.raw(`REVOKE ALL ON DATABASE ${dbIdent} FROM ${roleIdent}`));
    await tx.execute(sql.raw(`GRANT CONNECT ON DATABASE ${dbIdent} TO ${roleIdent}`));

    await tx.execute(sql.raw(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`));
    await tx.execute(sql.raw(`REVOKE ALL ON SCHEMA public FROM ${roleIdent}`));
    await tx.execute(sql.raw(`GRANT USAGE ON SCHEMA public TO ${roleIdent}`));

    const drizzleSchemaResult = await tx.execute<{ exists: boolean }>(sql`
      SELECT EXISTS(
        SELECT 1 FROM information_schema.schemata WHERE schema_name = 'drizzle'
      ) AS "exists"
    `);
    if (drizzleSchemaResult.rows[0]?.exists === true) {
      await tx.execute(sql.raw(`REVOKE ALL ON SCHEMA drizzle FROM PUBLIC`));
      await tx.execute(sql.raw(`REVOKE ALL ON SCHEMA drizzle FROM ${roleIdent}`));
      await tx.execute(sql.raw(`REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM PUBLIC`));
      await tx.execute(sql.raw(`REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM ${roleIdent}`));
      await tx.execute(sql.raw(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA drizzle FROM PUBLIC`));
      await tx.execute(sql.raw(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA drizzle FROM ${roleIdent}`));
    }

    await tx.execute(sql.raw(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC`));
    await tx.execute(sql.raw(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${roleIdent}`));
    await tx.execute(
      sql.raw(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${roleIdent}`,
      ),
    );

    await tx.execute(sql.raw(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC`));
    await tx.execute(sql.raw(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${roleIdent}`));
    await tx.execute(sql.raw(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${roleIdent}`));

    await tx.execute(
      sql.raw(
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${currentUserIdent} IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC`,
      ),
    );
    await tx.execute(
      sql.raw(
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${currentUserIdent} IN SCHEMA public REVOKE ALL ON TABLES FROM ${roleIdent}`,
      ),
    );
    await tx.execute(
      sql.raw(
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${currentUserIdent} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${roleIdent}`,
      ),
    );
    await tx.execute(
      sql.raw(
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${currentUserIdent} IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC`,
      ),
    );
    await tx.execute(
      sql.raw(
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${currentUserIdent} IN SCHEMA public REVOKE ALL ON SEQUENCES FROM ${roleIdent}`,
      ),
    );
    await tx.execute(
      sql.raw(
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${currentUserIdent} IN SCHEMA public GRANT USAGE ON SEQUENCES TO ${roleIdent}`,
      ),
    );

    return { created, username: config.username };
  });
}

function extractPgCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && current !== undefined; depth += 1) {
    if (typeof current === 'object' && 'code' in current && typeof current.code === 'string') {
      return current.code;
    }

    current = current instanceof Error ? current.cause : null;
  }

  return undefined;
}
