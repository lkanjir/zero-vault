import { Writable } from 'node:stream';
import { escapeLiteral } from 'pg';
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

  it('redacts AWS SigV4 headers, JSON-serialized headers, special-char DB URLs, relative/encoded presigned URLs, OAuth fragments, and escaped SQL passwords', () => {
    const sigV4 =
      'Authorization: AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20261128/eu-central-1/s3/aws4_request, SignedHeaders=host;x-amz-date, Signature=fe5f80f77d5fa3beca038a248ff027d0445342fe2855ddc963176630326f1024';
    const redactedSigV4 = redactSensitiveString(sigV4);
    expect(redactedSigV4).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(redactedSigV4).not.toContain(
      'fe5f80f77d5fa3beca038a248ff027d0445342fe2855ddc963176630326f1024',
    );
    expect(redactedSigV4).toBe(`Authorization: ${REDACTED}`);

    const jsonHeaders = JSON.stringify({
      authorization: 'AWS4-HMAC-SHA256 Credential=AKIA123456, Signature=deadbeef1234',
      Authorization: 'Bearer abc',
      cookie: 'session=mysecretcookie123',
      'set-cookie': 'kc_session=verysecretvalue; HttpOnly; Secure',
      requestId: 'req-keep',
    });
    const redactedJson = redactSensitiveString(jsonHeaders);
    expect(redactedJson).not.toContain('AKIA123456');
    expect(redactedJson).not.toContain('deadbeef1234');
    expect(redactedJson).not.toContain('Bearer abc');
    expect(redactedJson).not.toContain('mysecretcookie123');
    expect(redactedJson).not.toContain('verysecretvalue');
    expect(redactedJson).toContain('"requestId":"req-keep"');

    for (const leakyUrl of [
      'connect failed postgresql://migrator:1234#mysecret@app-db:5432/zerovault',
      'connect failed postgresql://migrator:9999?mysecret@app-db:5432/zerovault',
      'connect failed postgresql://migrator:pass)word@app-db:5432/zerovault',
      'connect failed (postgresql://migrator:mysecret@app-db:5432/zerovault)',
    ]) {
      const redactedUrl = redactSensitiveString(leakyUrl);
      expect(redactedUrl).not.toContain('mysecret');
      expect(redactedUrl).not.toContain('pass)word');
      expect(redactedUrl).toContain(`postgresql://${REDACTED}@app-db:5432/zerovault`);
    }

    const relativePresigned = redactSensitiveString(
      'GET /zero-vault/users/u1/obj1?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIASECRET%2F2026&X-Amz-Signature=deadbeefcafebabe',
    );
    expect(relativePresigned).not.toContain('AKIASECRET');
    expect(relativePresigned).not.toContain('deadbeefcafebabe');
    expect(relativePresigned).toBe(`GET /zero-vault/users/u1/obj1?${REDACTED}`);

    const htmlEntityPresigned = redactSensitiveString(
      'https://s3.example.com/k?foo=1&amp;X-Amz-Signature=deadbeef123456',
    );
    expect(htmlEntityPresigned).not.toContain('deadbeef123456');

    const percentEncodedPresigned = redactSensitiveString(
      'https%3A%2F%2Fs3.example.com%2Fk%3FX-Amz-Signature%3Ddeadbeef123456%26X-Amz-Credential%3DAKIA789',
    );
    expect(percentEncodedPresigned).not.toContain('deadbeef123456');
    expect(percentEncodedPresigned).not.toContain('AKIA789');

    const oauthFragment = redactSensitiveString(
      'Redirected to https://app.example.com/callback#access_token=eyJhbGciOiJSUzI1NiJ9.secret.sig&id_token=idsecret123&state=ok',
    );
    expect(oauthFragment).not.toContain('eyJhbGciOiJSUzI1NiJ9');
    expect(oauthFragment).not.toContain('idsecret123');
    expect(oauthFragment).toContain('state=ok');

    const sqlEscapedBackslashQuote = redactSensitiveString(
      `ALTER ROLE zero_vault_app WITH LOGIN PASSWORD ${escapeLiteral("foo\\'barsecret")}`,
    );
    expect(sqlEscapedBackslashQuote).not.toContain('barsecret');
    expect(sqlEscapedBackslashQuote).not.toContain('foo');

    const sqlTrailingBackslash = redactSensitiveString(
      `ALTER ROLE zero_vault_app WITH LOGIN PASSWORD ${escapeLiteral('topsecret\\')}`,
    );
    expect(sqlTrailingBackslash).not.toContain('topsecret');
  });

  it('sanitizes Headers, URLSearchParams, AWS SDK credential keys, and throwing getters without crashing', () => {
    const objectWithThrowingGetter: Record<string, unknown> = {
      safe: 'visible',
      headers: new Headers({
        authorization: 'Bearer header-secret',
        'x-request-id': 'req-1',
      }),
      query: new URLSearchParams({
        'X-Amz-Signature': 'sig-secret',
        page: '2',
      }),
      credentials: {
        accessKeyId: 'AKIAKEY',
        secretAccessKey: 'aws-secret-key',
        sessionToken: 'aws-session-token-secret',
      },
      Signature: 'aws-v2-sig-secret',
      AWSAccessKeyId: 'AKIAV2SECRET',
      apiKey: 'my-api-key-secret',
      clientSecret: 'my-oidc-client-secret',
      privateKey: '-----BEGIN PRIVATE KEY-----secret',
    };
    Object.defineProperty(objectWithThrowingGetter, 'boom', {
      enumerable: true,
      get() {
        throw new Error('getter exploded');
      },
    });

    const sanitized = sanitizeLogValue(objectWithThrowingGetter) as Record<string, unknown>;
    const raw = JSON.stringify(sanitized);

    for (const secret of [
      'header-secret',
      'sig-secret',
      'aws-secret-key',
      'aws-session-token-secret',
      'aws-v2-sig-secret',
      'AKIAV2SECRET',
      'my-api-key-secret',
      'my-oidc-client-secret',
      'BEGIN PRIVATE KEY',
    ]) {
      expect(raw).not.toContain(secret);
    }

    expect(sanitized).toMatchObject({
      safe: 'visible',
      boom: '[Unreadable]',
      headers: {
        authorization: REDACTED,
        'x-request-id': 'req-1',
      },
      query: {
        'X-Amz-Signature': REDACTED,
        page: '2',
      },
      credentials: {
        secretAccessKey: REDACTED,
        sessionToken: REDACTED,
      },
      Signature: REDACTED,
      AWSAccessKeyId: REDACTED,
      apiKey: REDACTED,
      clientSecret: REDACTED,
      privateKey: REDACTED,
    });
  });

  it('resolves valid LOG_LEVEL values and falls back cleanly on unknown values', () => {
    expect(resolveLogLevel('debug')).toBe('debug');
    expect(resolveLogLevel('  WARN  ')).toBe('warn');
    expect(resolveLogLevel('silent')).toBe('silent');
    expect(resolveLogLevel(undefined)).toBe('info');
    expect(resolveLogLevel('verbose')).toBe('info');
  });
});
