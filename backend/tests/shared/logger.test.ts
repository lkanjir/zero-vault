import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger, resolveLogLevel } from '../../src/shared/logging/logger.js';
import {
  REDACTED,
  redactSensitiveString,
  sanitizeLogValue,
} from '../../src/shared/logging/redact.js';

function createCapturingLogger(service?: string) {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk));
      callback();
    },
  });

  const logger = createLogger({
    ...(service !== undefined ? { service } : {}),
    level: 'debug',
    destination,
  });

  return {
    logger,
    getEntries: () =>
      lines
        .join('')
        .trim()
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

describe('structured logger and redaction', () => {
  it('emits structured JSON entries with service metadata, string level, and ISO timestamp', () => {
    const { logger, getEntries } = createCapturingLogger('api');

    logger.info({ port: 3000 }, 'Backend HTTP server listening');

    const entries = getEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: 'info',
      service: 'api',
      port: 3000,
      msg: 'Backend HTTP server listening',
    });
    expect(typeof entries[0]?.['time']).toBe('string');
  });

  it('redacts authorization, cookie, set-cookie, and credential fields at top and nested levels', () => {
    const { logger, getEntries } = createCapturingLogger('api');

    logger.error(
      {
        authorization: 'Bearer top-secret-jwt-token',
        cookie: 'session=top-secret-session',
        headers: {
          Authorization: 'Bearer nested-jwt-token',
          Cookie: 'kc_session=nested-cookie',
          'Set-Cookie': 'sid=abc; HttpOnly',
          'X-Request-ID': 'req-123',
        },
        db: {
          connectionString: 'postgresql://migrator:super-secret@app-db:5432/zerovault',
          password: 'raw-db-password',
        },
        redisUrl: 'redis://:super-redis-pass@redis:6379',
        secretAccessKey: 's3-secret-key',
      },
      'Sensitive context test',
    );

    const [entry] = getEntries();
    const raw = JSON.stringify(entry);

    expect(raw).not.toContain('top-secret-jwt-token');
    expect(raw).not.toContain('top-secret-session');
    expect(raw).not.toContain('nested-jwt-token');
    expect(raw).not.toContain('nested-cookie');
    expect(raw).not.toContain('sid=abc');
    expect(raw).not.toContain('super-secret');
    expect(raw).not.toContain('raw-db-password');
    expect(raw).not.toContain('super-redis-pass');
    expect(raw).not.toContain('s3-secret-key');

    expect(entry).toMatchObject({
      authorization: REDACTED,
      cookie: REDACTED,
      headers: {
        Authorization: REDACTED,
        Cookie: REDACTED,
        'Set-Cookie': REDACTED,
        'X-Request-ID': 'req-123',
      },
      db: {
        connectionString: REDACTED,
        password: REDACTED,
      },
      redisUrl: REDACTED,
      secretAccessKey: REDACTED,
    });
  });

  it('redacts presigned S3 URL query parameters in strings, URL objects, and error chains', () => {
    const { logger, getEntries } = createCapturingLogger('api');
    const presignedUrl =
      'https://storage.example.com/zero-vault/users/u1/objects/obj1?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAEXAMPLE%2F20261128&X-Amz-Date=20261128T120000Z&X-Amz-Expires=300&X-Amz-SignedHeaders=host&X-Amz-Signature=deadbeefcafebabe&X-Amz-Security-Token=secret-sts-token&response-content-disposition=attachment%3B%20filename%3D%22private-tax-return.pdf%22';

    const rootCause = new Error(`Upload failed for ${presignedUrl}`);
    const outerError = new Error('Storage upload failed', { cause: rootCause });

    logger.error(
      {
        downloadUrl: new URL(presignedUrl),
        error: outerError,
      },
      `Request failed against ${presignedUrl}`,
    );

    const [entry] = getEntries();
    const raw = JSON.stringify(entry);

    expect(raw).not.toContain('deadbeefcafebabe');
    expect(raw).not.toContain('AKIAEXAMPLE');
    expect(raw).not.toContain('secret-sts-token');
    expect(raw).not.toContain('private-tax-return.pdf');
    expect(entry?.['downloadUrl']).toBe(
      `https://storage.example.com/zero-vault/users/u1/objects/obj1?${REDACTED}`,
    );
    expect(entry?.['msg']).toBe(
      `Request failed against https://storage.example.com/zero-vault/users/u1/objects/obj1?${REDACTED}`,
    );
  });

  it('redacts PostgreSQL and Redis connection strings in messages, errors, and libpq strings', () => {
    const { logger, getEntries } = createCapturingLogger('migrate');

    const pgError = new Error(
      'connect ECONNREFUSED postgresql://migrator:my-db-pass@app-db:5432/zerovault?sslmode=require&password=extra-pass',
    );
    const redisError = new Error(
      'Auth failed on rediss://default:my-redis-pass@redis.internal:6380/0',
    );
    const libpqError = new Error("host=app-db user=api password='quoted secret' dbname=zerovault");

    logger.error({ pgError, redisError, libpqError }, 'Infrastructure failure');

    const [entry] = getEntries();
    const raw = JSON.stringify(entry);

    expect(raw).not.toContain('my-db-pass');
    expect(raw).not.toContain('extra-pass');
    expect(raw).not.toContain('my-redis-pass');
    expect(raw).not.toContain('quoted secret');
    expect(raw).not.toContain('migrator:');
    expect(raw).toContain(
      `postgresql://${REDACTED}@app-db:5432/zerovault?sslmode=require&password=${REDACTED}`,
    );
    expect(raw).toContain(`rediss://${REDACTED}@redis.internal:6380/0`);
    expect(raw).toContain(`password=${REDACTED}`);
  });

  it('redacts inline Authorization, Bearer, Basic, and Cookie strings and child logger bindings', () => {
    const { logger, getEntries } = createCapturingLogger('api');
    const child = logger.child({
      requestId: 'req-42',
      authorization: 'Bearer child-secret-token',
      cookie: 'session=child-secret-cookie',
    });

    child.warn(
      {
        detail:
          'Upstream returned Authorization: Bearer eyJhbGciOiJSUzI1NiJ9.payload.sig and Cookie: sid=xyz123',
      },
      'Rejected token Bearer eyJhbGciOiJSUzI1NiJ9.another.secret',
    );

    const [entry] = getEntries();
    const raw = JSON.stringify(entry);

    expect(raw).not.toContain('child-secret-token');
    expect(raw).not.toContain('child-secret-cookie');
    expect(raw).not.toContain('eyJhbGciOiJSUzI1NiJ9');
    expect(raw).not.toContain('sid=xyz123');
    expect(entry).toMatchObject({
      requestId: 'req-42',
      authorization: REDACTED,
      cookie: REDACTED,
    });
  });

  it('handles circular references, AggregateError, malformed credential URLs, and bigints safely', () => {
    const circular: Record<string, unknown> = { ok: true, size: 42n };
    circular['self'] = circular;

    const aggregate = new AggregateError(
      [new Error('Failed redis://:p@ss#word@redis:6379'), new Error('Second error')],
      'Multiple failures',
    );

    const sanitizedCircular = sanitizeLogValue(circular) as Record<string, unknown>;
    expect(sanitizedCircular['size']).toBe('42');
    expect(sanitizedCircular['self']).toBe('[Circular]');

    const sanitizedAggregate = JSON.stringify(sanitizeLogValue(aggregate));
    expect(sanitizedAggregate).not.toContain('p@ss#word');
    expect(sanitizedAggregate).toContain(REDACTED);

    expect(
      redactSensitiveString('https://api.example.com/items?page=2&token=secret-tok&sort=asc'),
    ).toBe(`https://api.example.com/items?page=2&token=${REDACTED}&sort=asc`);

    expect(
      redactSensitiveString("ALTER ROLE zero_vault_app WITH LOGIN PASSWORD 'my''secret'"),
    ).toBe(`ALTER ROLE zero_vault_app WITH LOGIN PASSWORD ${REDACTED}`);
  });

  it('resolves valid LOG_LEVEL values and falls back cleanly on unknown values', () => {
    expect(resolveLogLevel('debug')).toBe('debug');
    expect(resolveLogLevel('  WARN  ')).toBe('warn');
    expect(resolveLogLevel('silent')).toBe('silent');
    expect(resolveLogLevel(undefined)).toBe('info');
    expect(resolveLogLevel('verbose')).toBe('info');
  });
});
