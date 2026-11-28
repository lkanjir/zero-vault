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
  'awsaccesskeyid',
  'signature',
  'password',
  'passwd',
  'secret',
  'secretaccesskey',
  's3secretaccesskey',
  'sessiontoken',
  'clientsecret',
  'privatekey',
  'apikey',
  'xapikey',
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
  'jwt',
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
  'sessionToken',
  '*.sessionToken',
  'clientSecret',
  '*.clientSecret',
  'privateKey',
  '*.privateKey',
  'apiKey',
  '*.apiKey',
  '["x-api-key"]',
  '*.["x-api-key"]',
  '["x-amz-security-token"]',
  '*.["x-amz-security-token"]',
  '["x-amz-signature"]',
  '*.["x-amz-signature"]',
  '["x-amz-credential"]',
  '*.["x-amz-credential"]',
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
  'jwt',
  '*.jwt',
];

const URL_CANDIDATE_PATTERN = /[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>]+/gi;
const TRAILING_DELIMITER_PATTERN = /[.,;:)\]}]+$/;
const FALLBACK_URL_CREDENTIALS_PATTERN = /([a-z][a-z0-9+.-]*:\/\/)([^\s"'<>]*):([^\s"'<>]*)@/gi;
const FALLBACK_QUERY_SECRET_PATTERN =
  /((?:[?&]|&amp;|%3f|%26)(?:x-amz-[a-z0-9-]+|awsaccesskeyid|x-goog-signature|x-goog-credential|signature|password|passwd|pass|secret|token|access_token|refresh_token|id_token|sig|api_key|apikey|auth)(?:=|%3d))(?:(?!%26)[^&#\s"'`<>])*/gi;
const RELATIVE_PRESIGNED_QUERY_PATTERN =
  /(\?)([^#\s"'`<>]*(?:^|[?&]|&amp;)(?:x-amz-[a-z0-9-]+|awsaccesskeyid|x-goog-signature|x-goog-credential)=[^#\s"'`<>]*)/gi;
const JSON_SENSITIVE_FIELD_PATTERN =
  /("(?:(?:proxy-)?authorization|(?:set-)?cookie|x-amz-security-token|x-amz-signature|x-amz-credential|awsaccesskeyid|signature|x-api-key|api[_-]?key|password|passwd|secret|secret[_-]?access[_-]?key|session[_-]?token|client[_-]?secret|private[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|jwt|connection[_-]?string|database[_-]?url|migration[_-]?database[_-]?url|redis[_-]?url)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi;
const LIBPQ_PASSWORD_PATTERN =
  /(\b(?:password|passwd)\s*=\s*)(?:'(?:\\.|''|[^'\\])*'|"(?:\\.|[^"\\])*"|\S+)/gi;
const SQL_PASSWORD_LITERAL_PATTERN = /(\bpassword\s+)(?:E'(?:\\.|''|[^'\\])*'|'(?:''|[^'])*')/gi;
const AWS_SIGV4_HEADER_PATTERN =
  /(\b(?:proxy-)?authorization[ \t]*[:=][ \t]*)AWS4-HMAC-SHA256[ \t]+[^\r\n"']+/gi;
const AWS_SIGV4_STANDALONE_PATTERN =
  /(\bAWS4-HMAC-SHA256[ \t]+)(?:Credential|SignedHeaders|Signature)=[^\r\n"']+/gi;
const AUTH_HEADER_SCHEME_PATTERN =
  /(\b(?:proxy-)?authorization[ \t]*[:=][ \t]*)(?:bearer|basic)[ \t]+[^\s,;'"}\]]+/gi;
const AUTH_HEADER_VALUE_PATTERN =
  /(\b(?:proxy-)?authorization[ \t]*[:=][ \t]*)(?![ \t]*\[REDACTED\])[^\r\n]+/gi;
const BEARER_TOKEN_PATTERN = /(\bbearer[ \t]+)[A-Za-z0-9._~+/=-]{8,}/gi;
const BASIC_TOKEN_PATTERN = /(\bbasic[ \t]+)[A-Za-z0-9+/=]{8,}/gi;
const COOKIE_HEADER_PATTERN = /(\b(?:set-)?cookie[ \t]*[:=][ \t]*)[^\r\n]+/gi;

export function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[-_]/g, '');
  return SENSITIVE_KEY_NAMES.has(normalized);
}

function redactParamString(rawParams: string, prefix: '?' | '#'): string {
  const normalized = rawParams.replace(/&amp;/gi, '&');
  const params = new URLSearchParams(normalized);
  const paramNames = Array.from(params.keys()).map((key) => key.toLowerCase());

  if (paramNames.length === 0) {
    return `${prefix}${rawParams}`;
  }

  const isPresigned = paramNames.some(
    (key) => key.startsWith('x-amz-') || PRESIGNED_QUERY_PARAM_NAMES.has(key),
  );
  if (isPresigned) {
    return `${prefix}${REDACTED}`;
  }

  const hasSensitiveParam = paramNames.some((key) => SENSITIVE_QUERY_PARAM_NAMES.has(key));
  if (!hasSensitiveParam) {
    return `${prefix}${rawParams}`;
  }

  const pairs: string[] = [];
  for (const [key, value] of params.entries()) {
    const safeValue = SENSITIVE_QUERY_PARAM_NAMES.has(key.toLowerCase())
      ? REDACTED
      : encodeURIComponent(value);
    pairs.push(`${encodeURIComponent(key)}=${safeValue}`);
  }
  return `${prefix}${pairs.join('&')}`;
}

function stripConnectionStringUserInfo(candidate: string): {
  readonly strippedCandidate: string;
  readonly hadUserInfo: boolean;
} {
  const schemeSeparator = candidate.indexOf('://');
  if (schemeSeparator === -1) {
    return { strippedCandidate: candidate, hadUserInfo: false };
  }

  const protocol = candidate.slice(0, schemeSeparator + 1).toLowerCase();
  if (!CONNECTION_STRING_PROTOCOLS.has(protocol)) {
    return { strippedCandidate: candidate, hadUserInfo: false };
  }

  const afterScheme = candidate.slice(schemeSeparator + 3);
  const firstSlash = afterScheme.indexOf('/');
  const authorityChunk = firstSlash === -1 ? afterScheme : afterScheme.slice(0, firstSlash);
  const lastAt = authorityChunk.lastIndexOf('@');

  if (lastAt === -1) {
    return { strippedCandidate: candidate, hadUserInfo: false };
  }

  const hostAndRest = afterScheme.slice(lastAt + 1);
  return {
    strippedCandidate: `${candidate.slice(0, schemeSeparator + 3)}${hostAndRest}`,
    hadUserInfo: true,
  };
}

function redactUrlString(rawUrl: string): string {
  const trailingMatch = TRAILING_DELIMITER_PATTERN.exec(rawUrl);
  const trailing = trailingMatch ? trailingMatch[0] : '';
  const candidate = trailing ? rawUrl.slice(0, -trailing.length) : rawUrl;
  const { strippedCandidate, hadUserInfo } = stripConnectionStringUserInfo(candidate);

  try {
    const parsed = new URL(strippedCandidate);
    const hasCredentials = hadUserInfo || parsed.username !== '' || parsed.password !== '';
    const isConnectionString = CONNECTION_STRING_PROTOCOLS.has(parsed.protocol.toLowerCase());

    const search =
      parsed.search.length > 1 ? redactParamString(parsed.search.slice(1), '?') : parsed.search;
    const hash =
      parsed.hash.length > 1 && parsed.hash.includes('=')
        ? redactParamString(parsed.hash.slice(1), '#')
        : parsed.hash;

    if (
      !hasCredentials &&
      !isConnectionString &&
      search === parsed.search &&
      hash === parsed.hash
    ) {
      return rawUrl;
    }

    const authority = hasCredentials ? `${REDACTED}@${parsed.host}` : parsed.host;
    return `${parsed.protocol}//${authority}${parsed.pathname}${search}${hash}${trailing}`;
  } catch {
    const base = hadUserInfo
      ? strippedCandidate.replace(/^([a-z][a-z0-9+.-]*:\/\/)/i, `$1${REDACTED}@`)
      : candidate.replace(FALLBACK_URL_CREDENTIALS_PATTERN, `$1${REDACTED}@`);
    const fallback = base
      .replace(RELATIVE_PRESIGNED_QUERY_PATTERN, `$1${REDACTED}`)
      .replace(FALLBACK_QUERY_SECRET_PATTERN, `$1${REDACTED}`);
    return `${fallback}${trailing}`;
  }
}

export function redactSensitiveString(value: string): string {
  let sanitized = value.replace(URL_CANDIDATE_PATTERN, (match) => redactUrlString(match));
  sanitized = sanitized.replace(RELATIVE_PRESIGNED_QUERY_PATTERN, `$1${REDACTED}`);
  sanitized = sanitized.replace(FALLBACK_QUERY_SECRET_PATTERN, `$1${REDACTED}`);
  sanitized = sanitized.replace(JSON_SENSITIVE_FIELD_PATTERN, `$1${REDACTED}$3`);
  sanitized = sanitized.replace(LIBPQ_PASSWORD_PATTERN, `$1${REDACTED}`);
  sanitized = sanitized.replace(SQL_PASSWORD_LITERAL_PATTERN, `$1${REDACTED}`);
  sanitized = sanitized.replace(AWS_SIGV4_HEADER_PATTERN, `$1${REDACTED}`);
  sanitized = sanitized.replace(AWS_SIGV4_STANDALONE_PATTERN, `$1${REDACTED}`);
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

    if (value instanceof Headers) {
      const sanitized: Record<string, unknown> = {};
      value.forEach((headerValue, key) => {
        sanitized[key] = isSensitiveKey(key) ? REDACTED : redactSensitiveString(headerValue);
      });
      return sanitized;
    }

    if (value instanceof URLSearchParams) {
      const sanitized: Record<string, unknown> = {};
      for (const [key, paramValue] of value.entries()) {
        const lowerKey = key.toLowerCase();
        sanitized[key] =
          isSensitiveKey(key) ||
          lowerKey.startsWith('x-amz-') ||
          PRESIGNED_QUERY_PARAM_NAMES.has(lowerKey) ||
          SENSITIVE_QUERY_PARAM_NAMES.has(lowerKey)
            ? REDACTED
            : redactSensitiveString(paramValue);
      }
      return sanitized;
    }

    if (Array.isArray(value)) {
      return value.map((item) => sanitizeLogValue(item, seen, depth + 1));
    }

    const sanitized: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (isSensitiveKey(key)) {
        sanitized[key] = REDACTED;
        continue;
      }

      let entryValue: unknown;
      try {
        entryValue = (value as Record<string, unknown>)[key];
      } catch {
        sanitized[key] = '[Unreadable]';
        continue;
      }

      sanitized[key] = sanitizeLogValue(entryValue, seen, depth + 1);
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

  for (const key of Object.keys(error)) {
    if (key === 'name' || key === 'message' || key === 'stack' || key === 'cause') {
      continue;
    }

    if (isSensitiveKey(key)) {
      serialized[key] = REDACTED;
      continue;
    }

    let entryValue: unknown;
    try {
      entryValue = (error as unknown as Record<string, unknown>)[key];
    } catch {
      serialized[key] = '[Unreadable]';
      continue;
    }

    serialized[key] = sanitizeLogValue(entryValue, seen, depth + 1);
  }

  return serialized;
}
