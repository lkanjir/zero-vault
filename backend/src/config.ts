import { isIP } from 'node:net';
import dotenv from 'dotenv';
import * as z from 'zod';
import { isValidRuntimeRoleName, type RuntimeRoleConfig } from './db/runtime-role.js';
import { defaultLogger, type AppLogger } from './shared/logging/logger.js';

const requiredTrimmedString = z.string().trim().min(1);

const optionalTrimmedString = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  });

const dbEnvSchema = z.object({
  DATABASE_URL: z.url().trim(),
});

const migrationEnvSchema = z
  .object({
    MIGRATION_DATABASE_URL: optionalTrimmedString.pipe(z.url().optional()),
    DATABASE_URL: optionalTrimmedString.pipe(z.url().optional()),
    DB_RUNTIME_USER: optionalTrimmedString.refine(
      (value) => value === undefined || isValidRuntimeRoleName(value),
      {
        message:
          'DB_RUNTIME_USER must match ^[a-z_][a-z0-9_]{0,62}$ and must not be a reserved PostgreSQL role',
      },
    ),
    DB_RUNTIME_PASSWORD: optionalTrimmedString.refine(
      (value) => value === undefined || !value.includes('\0'),
      {
        message: 'DB_RUNTIME_PASSWORD must not contain NUL bytes',
      },
    ),
  })
  .superRefine((value, ctx) => {
    if (!value.MIGRATION_DATABASE_URL && !value.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['MIGRATION_DATABASE_URL'],
        message: 'Either MIGRATION_DATABASE_URL or DATABASE_URL is required',
      });
    }

    if (value.DB_RUNTIME_PASSWORD && !value.DB_RUNTIME_USER) {
      ctx.addIssue({
        code: 'custom',
        path: ['DB_RUNTIME_USER'],
        message: 'DB_RUNTIME_USER is required when DB_RUNTIME_PASSWORD is set',
      });
    }
  });

const cursorEnvSchema = z.object({
  CURSOR_SECRET: z.string().trim().min(32),
});

const cedarEnvSchema = z.object({
  CEDAR_SHADOW_ENABLED: z.stringbool().default(false),
});

const redisEnvSchema = z.object({
  REDIS_URL: z
    .url()
    .trim()
    .refine(
      (value) => {
        const protocol = new URL(value).protocol;
        return protocol === 'redis:' || protocol === 'rediss:';
      },
      { message: 'REDIS_URL must use the redis:// or rediss:// protocol' },
    ),
});

const s3EnvSchema = z.object({
  S3_ENDPOINT: z.url().trim(),
  S3_PUBLIC_ORIGIN: z
    .url()
    .trim()
    .transform((value) => new URL(value).origin),
  S3_REGION: requiredTrimmedString,
  S3_FORCE_PATH_STYLE: z.stringbool().default(false),
  S3_ACCESS_KEY_ID: requiredTrimmedString,
  S3_SECRET_ACCESS_KEY: requiredTrimmedString,
  S3_BUCKET: requiredTrimmedString,
});

const KEYCLOAK_ISSUER_PATH_REGEX = /^(.*)\/realms\/([^/]+)$/;

const oidcEnvSchema = z.object({
  OIDC_ISSUER: z
    .url()
    .transform((v) => v.replace(/\/+$/, ''))
    .refine((v) => KEYCLOAK_ISSUER_PATH_REGEX.test(new URL(v).pathname), {
      message: 'OIDC_ISSUER must end with /realms/<realm>',
    }),
  OIDC_AUDIENCE: requiredTrimmedString,
  OIDC_CLIENT_ID: requiredTrimmedString.default('zero-vault-web'),
});

const TRUST_PROXY_KEYWORDS = new Set(['loopback', 'linklocal', 'uniquelocal']);

function isValidTrustProxyEntry(entry: string): boolean {
  if (entry.length === 0) {
    return false;
  }

  if (TRUST_PROXY_KEYWORDS.has(entry.toLowerCase())) {
    return true;
  }

  const slashIndex = entry.indexOf('/');
  if (slashIndex === -1) {
    return isIP(entry) !== 0;
  }

  if (entry.indexOf('/', slashIndex + 1) !== -1) {
    return false;
  }

  const address = entry.slice(0, slashIndex);
  const prefixText = entry.slice(slashIndex + 1);
  if (!/^\d+$/.test(prefixText)) {
    return false;
  }

  const ipVersion = isIP(address);
  if (ipVersion === 0) {
    return false;
  }

  const prefix = Number(prefixText);
  const maxPrefix = ipVersion === 4 ? 32 : 128;
  // Reject /0 CIDRs (e.g. 0.0.0.0/0 or ::/0) because they trust all addresses like `true`.
  return Number.isSafeInteger(prefix) && prefix >= 1 && prefix <= maxPrefix;
}

const trustProxyEnvSchema = z
  .string()
  .optional()
  .transform((value) => (value ?? '').trim())
  .superRefine((value, ctx) => {
    if (value === '' || value.toLowerCase() === 'false') {
      return;
    }

    if (value.toLowerCase() === 'true') {
      ctx.addIssue({
        code: 'custom',
        message:
          'TRUST_PROXY must not be "true"; specify a hop count (e.g. "1") or trusted proxy subnet/keyword (e.g. "loopback").',
      });
      return;
    }

    if (/^-\d+$/.test(value)) {
      ctx.addIssue({
        code: 'custom',
        message: 'TRUST_PROXY hop count must be a non-negative integer.',
      });
      return;
    }

    if (/^\d+$/.test(value)) {
      const hops = Number(value);
      if (!Number.isSafeInteger(hops) || hops > 64) {
        ctx.addIssue({
          code: 'custom',
          message: 'TRUST_PROXY hop count must be an integer between 0 and 64.',
        });
      }
      return;
    }

    const entries = value.split(',').map((entry) => entry.trim());
    if (entries.some((entry) => !isValidTrustProxyEntry(entry))) {
      ctx.addIssue({
        code: 'custom',
        message:
          'TRUST_PROXY must be "false", a hop count (0-64), or a comma-separated list of IP addresses, non-wildcard CIDRs, or keywords (loopback, linklocal, uniquelocal).',
      });
    }
  })
  .transform((value): TrustProxyConfig => {
    if (value === '' || value.toLowerCase() === 'false') {
      return false;
    }

    if (/^\d+$/.test(value)) {
      const hops = Number(value);
      return hops === 0 ? false : hops;
    }

    return value;
  });

export const DEFAULT_USER_STORAGE_QUOTA_BYTES = 10 * 1024 * 1024 * 1024; // 10 GiB
export const DEFAULT_MAX_PENDING_UPLOAD_INTENTS_PER_USER = 20;
export const DEFAULT_FOLDER_DOWNLOAD_MAX_FILES = 10_000;
export const DEFAULT_FOLDER_DOWNLOAD_MAX_TOTAL_BYTES = 5 * 1024 * 1024 * 1024; // 5 GiB

const uploadLimitsEnvSchema = z.object({
  USER_STORAGE_QUOTA_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .default(DEFAULT_USER_STORAGE_QUOTA_BYTES),
  MAX_PENDING_UPLOAD_INTENTS_PER_USER: z.coerce
    .number()
    .int()
    .positive()
    .max(10_000)
    .default(DEFAULT_MAX_PENDING_UPLOAD_INTENTS_PER_USER),
});

const folderDownloadLimitsEnvSchema = z.object({
  FOLDER_DOWNLOAD_MAX_FILES: z.coerce
    .number()
    .int()
    .positive()
    .max(1_000_000)
    .default(DEFAULT_FOLDER_DOWNLOAD_MAX_FILES),
  FOLDER_DOWNLOAD_MAX_TOTAL_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .default(DEFAULT_FOLDER_DOWNLOAD_MAX_TOTAL_BYTES),
});

const httpEnvSchema = z.object({
  PORT: z.coerce.number().int().positive().max(65_535).default(3000),
  HSTS_ENABLED: z.stringbool().default(false),
  TRUST_PROXY: trustProxyEnvSchema,
});

export type DbConfig = {
  readonly connectionString: string;
};

export type MigrationConfig = {
  readonly db: DbConfig;
  readonly runtimeRole: RuntimeRoleConfig | null;
};

export type CursorConfig = {
  readonly secret: string;
};

export type RedisConfig = {
  readonly url: string;
};

export type S3Config = {
  readonly endpoint: string;
  readonly publicOrigin: string;
  readonly region: string;
  readonly forcePathStyle: boolean;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly bucket: string;
};

export type OidcConfig = {
  readonly issuer: string;
  readonly audience: string;
  readonly clientId: string;
  readonly url: string;
  readonly realm: string;
};

export type TrustProxyConfig = false | number | string;

export type HttpConfig = {
  readonly port: number;
  readonly hstsEnabled: boolean;
  readonly trustProxy: TrustProxyConfig;
};

export type UploadLimitsConfig = {
  readonly userStorageQuotaBytes: number;
  readonly maxPendingUploadIntentsPerUser: number;
};

export type FolderDownloadLimitsConfig = {
  readonly maxFiles: number;
  readonly maxTotalBytes: number;
};

export type ApiConfig = {
  readonly cedarShadowEnabled: boolean;
  readonly db: DbConfig;
  readonly redis: RedisConfig;
  readonly cursor: CursorConfig;
  readonly s3: S3Config;
  readonly oidc: OidcConfig;
  readonly http: HttpConfig;
  readonly uploadLimits: UploadLimitsConfig;
  readonly folderDownloadLimits: FolderDownloadLimitsConfig;
};

export function loadDotenv(): void {
  dotenv.config({ quiet: true });
}

function parseEnv<Schema extends z.ZodType>(
  schema: Schema,
  env: NodeJS.ProcessEnv,
  scope: string,
  logger: AppLogger = defaultLogger,
): z.output<Schema> {
  const result = schema.safeParse(env);

  if (!result.success) {
    logger.error(
      {
        scope,
        validationError: z.prettifyError(result.error),
      },
      'Invalid environment configuration',
    );
    throw new Error(`Invalid ${scope} environment configuration`);
  }

  return result.data;
}

export function loadDbConfig(
  env: NodeJS.ProcessEnv = process.env,
  logger: AppLogger = defaultLogger,
): DbConfig {
  const parsed = parseEnv(dbEnvSchema, env, 'database', logger);
  return {
    connectionString: parsed.DATABASE_URL,
  };
}

export function loadMigrationConfig(
  env: NodeJS.ProcessEnv = process.env,
  logger: AppLogger = defaultLogger,
): MigrationConfig {
  const parsed = parseEnv(migrationEnvSchema, env, 'migration', logger);
  const connectionString = parsed.MIGRATION_DATABASE_URL ?? parsed.DATABASE_URL;
  if (!connectionString) {
    throw new Error('Invalid migration environment configuration');
  }

  return {
    db: { connectionString },
    runtimeRole: parsed.DB_RUNTIME_USER
      ? {
          username: parsed.DB_RUNTIME_USER,
          ...(parsed.DB_RUNTIME_PASSWORD !== undefined
            ? { password: parsed.DB_RUNTIME_PASSWORD }
            : {}),
        }
      : null,
  };
}

export function loadRedisConfig(
  env: NodeJS.ProcessEnv = process.env,
  logger: AppLogger = defaultLogger,
): RedisConfig {
  const parsed = parseEnv(redisEnvSchema, env, 'Redis', logger);
  return {
    url: parsed.REDIS_URL,
  };
}

export function loadCursorConfig(
  env: NodeJS.ProcessEnv = process.env,
  logger: AppLogger = defaultLogger,
): CursorConfig {
  const parsed = parseEnv(cursorEnvSchema, env, 'cursor', logger);
  return {
    secret: parsed.CURSOR_SECRET,
  };
}

export function loadS3Config(
  env: NodeJS.ProcessEnv = process.env,
  logger: AppLogger = defaultLogger,
): S3Config {
  const parsed = parseEnv(s3EnvSchema, env, 'S3', logger);
  return {
    endpoint: parsed.S3_ENDPOINT,
    publicOrigin: parsed.S3_PUBLIC_ORIGIN,
    region: parsed.S3_REGION,
    forcePathStyle: parsed.S3_FORCE_PATH_STYLE,
    accessKeyId: parsed.S3_ACCESS_KEY_ID,
    secretAccessKey: parsed.S3_SECRET_ACCESS_KEY,
    bucket: parsed.S3_BUCKET,
  };
}

export function loadOidcConfig(
  env: NodeJS.ProcessEnv = process.env,
  logger: AppLogger = defaultLogger,
): OidcConfig {
  const parsed = parseEnv(oidcEnvSchema, env, 'OIDC', logger);
  const issuerUrl = new URL(parsed.OIDC_ISSUER);
  const match = KEYCLOAK_ISSUER_PATH_REGEX.exec(issuerUrl.pathname);

  if (!match || !match[2]) {
    throw new Error('Invalid OIDC environment configuration');
  }

  return {
    issuer: parsed.OIDC_ISSUER,
    audience: parsed.OIDC_AUDIENCE,
    clientId: parsed.OIDC_CLIENT_ID,
    url: `${issuerUrl.origin}${match[1] ?? ''}`,
    realm: match[2],
  };
}

export function loadHttpConfig(
  env: NodeJS.ProcessEnv = process.env,
  logger: AppLogger = defaultLogger,
): HttpConfig {
  const parsed = parseEnv(httpEnvSchema, env, 'HTTP', logger);
  return {
    port: parsed.PORT,
    hstsEnabled: parsed.HSTS_ENABLED,
    trustProxy: parsed.TRUST_PROXY,
  };
}

export function loadUploadLimitsConfig(
  env: NodeJS.ProcessEnv = process.env,
  logger: AppLogger = defaultLogger,
): UploadLimitsConfig {
  const parsed = parseEnv(uploadLimitsEnvSchema, env, 'upload limits', logger);
  return {
    userStorageQuotaBytes: parsed.USER_STORAGE_QUOTA_BYTES,
    maxPendingUploadIntentsPerUser: parsed.MAX_PENDING_UPLOAD_INTENTS_PER_USER,
  };
}

export function loadFolderDownloadLimitsConfig(
  env: NodeJS.ProcessEnv = process.env,
  logger: AppLogger = defaultLogger,
): FolderDownloadLimitsConfig {
  const parsed = parseEnv(folderDownloadLimitsEnvSchema, env, 'folder download limits', logger);
  return {
    maxFiles: parsed.FOLDER_DOWNLOAD_MAX_FILES,
    maxTotalBytes: parsed.FOLDER_DOWNLOAD_MAX_TOTAL_BYTES,
  };
}

export function loadApiConfig(
  env: NodeJS.ProcessEnv = process.env,
  logger: AppLogger = defaultLogger,
): ApiConfig {
  return {
    cedarShadowEnabled: parseEnv(cedarEnvSchema, env, 'Cedar', logger).CEDAR_SHADOW_ENABLED,
    db: loadDbConfig(env, logger),
    redis: loadRedisConfig(env, logger),
    cursor: loadCursorConfig(env, logger),
    s3: loadS3Config(env, logger),
    oidc: loadOidcConfig(env, logger),
    http: loadHttpConfig(env, logger),
    uploadLimits: loadUploadLimitsConfig(env, logger),
    folderDownloadLimits: loadFolderDownloadLimitsConfig(env, logger),
  };
}
