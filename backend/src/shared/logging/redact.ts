export const REDACTED = '[REDACTED]';

const MAX_SANITIZE_DEPTH = 8;

const SENSITIVE_KEY_NAMES = new Set([
  'authorization',
  'proxyauthorization',
  'cookie',
  'setcookie',
  'xamzsecuritytoken',
  'xamzsignature',
  'xamzcredential',
  'password',
  'passwd',
  'secret',
  'secretaccesskey',
  's3secretaccesskey',
  'cursorsecret',
  'dbruntimepassword',
  'metadatadbpassword',
  'metadatadbmigrationpassword',
  'metadatadbruntimepassword',
  'redispassword',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'connectionstring',
  'databaseurl',
  'migrationdatabaseurl',
  'redisurl',
  'dburl',
]);

const CONNECTION_STRING_PROTOCOLS = new Set(['postgres:', 'postgresql:', 'redis:', 'rediss:']);

const PRESIGNED_QUERY_PARAM_NAMES = new Set([
  'awsaccesskeyid',
  'signature',
  'x-goog-signature',
  'x-goog-credential',
]);

const SENSITIVE_QUERY_PARAM_NAMES = new Set([
  'password',
  'passwd',
  'pass',
  'secret',
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'sig',
  'signature',
  'api_key',
  'apikey',
  'auth',
]);

export const PINO_REDACT_PATHS: readonly string[] = [
  'authorization',
  '*.authorization',
  '*.*.authorization',
  'cookie',
  '*.cookie',
  '*.*.cookie',
  '["set-cookie"]',
  '*.["set-cookie"]',
  '*.*.["set-cookie"]',
  '["proxy-authorization"]',
  '*.["proxy-authorization"]',
  'password',
  '*.password',
  '*.*.password',
  'connectionString',
  '*.connectionString',
  '*.*.connectionString',
  'databaseUrl',
  '*.databaseUrl',
  'migrationDatabaseUrl',
  '*.migrationDatabaseUrl',
  'redisUrl',
  '*.redisUrl',
  'secret',
  '*.secret',
  'secretAccessKey',
  '*.secretAccessKey',
  'cursorSecret',
  '*.cursorSecret',
  'token',
  '*.token',
  'accessToken',
  '*.accessToken',
  'refreshToken',
  '*.refreshToken',
  'idToken',
  '*.idToken',
];

const URL_CANDIDATE_PATTERN = /[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>)}\]]+/gi;
const TRAILING_PUNCTUATION_PATTERN = /[.,;:]+$/;
const FALLBACK_URL_CREDENTIALS_PATTERN = /([a-z][a-z0-9+.-]*:\/\/)([^\s/@"'<>]*):([^\s"'<>]*)@/gi;
const FALLBACK_QUERY_SECRET_PATTERN =
  /([?&](?:x-amz-[a-z0-9-]+|awsaccesskeyid|signature|password|passwd|pass|secret|token|access_token|refresh_token|id_token|sig|api_key|apikey|auth)=)[^&\s"'<>]*/gi;
const LIBPQ_PASSWORD_PATTERN = /(\b(?:password|passwd)\s*=\s*)(?:'(?:\\'|[^'])*'|"[^"]*"|\S+)/gi;
const SQL_PASSWORD_LITERAL_PATTERN = /(\bpassword\s+)(?:E)?'(?:''|\\'|[^'])*'/gi;
const AUTH_HEADER_SCHEME_PATTERN =
  /(\b(?:proxy-)?authorization\s*[:=]\s*)(?:bearer|basic)\s+[^\s,;'"}\]]+/gi;
const AUTH_HEADER_VALUE_PATTERN = /(\b(?:proxy-)?authorization\s*[:=]\s*)[^\r\n,;]+/gi;
const BEARER_TOKEN_PATTERN = /(\bbearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const BASIC_TOKEN_PATTERN = /(\bbasic\s+)[A-Za-z0-9+/=]{8,}/gi;
const COOKIE_HEADER_PATTERN = /(\b(?:set-)?cookie\s*[:=]\s*)[^\r\n]+/gi;

export function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[-_]/g, '');
  return SENSITIVE_KEY_NAMES.has(normalized);
}

function redactUrlString(rawUrl: string): string {
  const trailingMatch = TRAILING_PUNCTUATION_PATTERN.exec(rawUrl);
  const trailing = trailingMatch ? trailingMatch[0] : '';
  const candidate = trailing ? rawUrl.slice(0, -trailing.length) : rawUrl;

  try {
    const parsed = new URL(candidate);
    const hasCredentials = parsed.username !== '' || parsed.password !== '';
    const isConnectionString = CONNECTION_STRING_PROTOCOLS.has(parsed.protocol.toLowerCase());

    let search = parsed.search;
    if (search.length > 1) {
      const paramNames = Array.from(parsed.searchParams.keys()).map((key) => key.toLowerCase());
      const isPresigned = paramNames.some(
        (key) => key.startsWith('x-amz-') || PRESIGNED_QUERY_PARAM_NAMES.has(key),
      );

      if (isPresigned) {
        search = `?${REDACTED}`;
      } else {
        const hasSensitiveParam = paramNames.some((key) => SENSITIVE_QUERY_PARAM_NAMES.has(key));
        if (hasSensitiveParam) {
          const pairs: string[] = [];
          for (const [key, value] of parsed.searchParams.entries()) {
            const safeValue = SENSITIVE_QUERY_PARAM_NAMES.has(key.toLowerCase())
              ? REDACTED
              : encodeURIComponent(value);
            pairs.push(`${encodeURIComponent(key)}=${safeValue}`);
          }
          search = `?${pairs.join('&')}`;
        }
      }
    }

    if (!hasCredentials && !isConnectionString && search === parsed.search) {
      return rawUrl;
    }

    const authority = hasCredentials ? `${REDACTED}@${parsed.host}` : parsed.host;
    return `${parsed.protocol}//${authority}${parsed.pathname}${search}${parsed.hash}${trailing}`;
  } catch {
    const fallback = candidate
      .replace(FALLBACK_URL_CREDENTIALS_PATTERN, `$1${REDACTED}@`)
      .replace(FALLBACK_QUERY_SECRET_PATTERN, `$1${REDACTED}`);
    return `${fallback}${trailing}`;
  }
}

export function redactSensitiveString(value: string): string {
  let sanitized = value.replace(URL_CANDIDATE_PATTERN, (match) => redactUrlString(match));
  sanitized = sanitized.replace(LIBPQ_PASSWORD_PATTERN, `$1${REDACTED}`);
  sanitized = sanitized.replace(SQL_PASSWORD_LITERAL_PATTERN, `$1${REDACTED}`);
  sanitized = sanitized.replace(AUTH_HEADER_SCHEME_PATTERN, `$1${REDACTED}`);
  sanitized = sanitized.replace(AUTH_HEADER_VALUE_PATTERN, `$1${REDACTED}`);
  sanitized = sanitized.replace(BEARER_TOKEN_PATTERN, `$1${REDACTED}`);
  sanitized = sanitized.replace(BASIC_TOKEN_PATTERN, `$1${REDACTED}`);
  sanitized = sanitized.replace(COOKIE_HEADER_PATTERN, `$1${REDACTED}`);
  return sanitized;
}

export function sanitizeLogValue(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
  depth = 0,
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return redactSensitiveString(value);
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (typeof value === 'symbol') {
    return String(value);
  }

  if (typeof value === 'function') {
    return '[Function]';
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }

  if (value instanceof URL) {
    return redactSensitiveString(value.toString());
  }

  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return '[BinaryData]';
  }

  if (depth >= MAX_SANITIZE_DEPTH) {
    return '[Truncated]';
  }

  if (seen.has(value)) {
    return '[Circular]';
  }

  seen.add(value);
  try {
    if (value instanceof Error) {
      return sanitizeError(value, seen, depth);
    }

    if (Array.isArray(value)) {
      return value.map((item) => sanitizeLogValue(item, seen, depth + 1));
    }

    const sanitized: Record<string, unknown> = {};
    for (const [key, entryValue] of Object.entries(value)) {
      sanitized[key] = isSensitiveKey(key)
        ? REDACTED
        : sanitizeLogValue(entryValue, seen, depth + 1);
    }

    return sanitized;
  } finally {
    seen.delete(value);
  }
}

function sanitizeError(
  error: Error,
  seen: WeakSet<object>,
  depth: number,
): Record<string, unknown> {
  const serialized: Record<string, unknown> = {
    type: error.name,
    message: redactSensitiveString(error.message),
  };

  if (error.stack !== undefined) {
    serialized['stack'] = redactSensitiveString(error.stack);
  }

  if (error.cause !== undefined) {
    serialized['cause'] = sanitizeLogValue(error.cause, seen, depth + 1);
  }

  if (error instanceof AggregateError) {
    serialized['errors'] = error.errors.map((entry) => sanitizeLogValue(entry, seen, depth + 1));
  }

  for (const [key, entryValue] of Object.entries(error)) {
    if (key === 'name' || key === 'message' || key === 'stack' || key === 'cause') {
      continue;
    }

    serialized[key] = isSensitiveKey(key)
      ? REDACTED
      : sanitizeLogValue(entryValue, seen, depth + 1);
  }

  return serialized;
}
