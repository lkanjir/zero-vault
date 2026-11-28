import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type * as z from 'zod';
import { AppError } from '../errors/api/app-error.js';

const CURSOR_VERSION = 1;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const MIN_DECODED_BYTES = 1 + IV_BYTES + AUTH_TAG_BYTES + 1;
const MAX_CURSOR_LENGTH = 4_096;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const KEY_INFO = 'zero-vault:cursor:v1';

export type CursorCodec = {
  encode<T>(scope: string, payload: T): string;
  decode<T>(scope: string, value: string, schema: z.ZodType<T>): T;
};

export function createCursorCodec(secret: string): CursorCodec {
  const key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), KEY_INFO, 32));

  return {
    encode<T>(scope: string, payload: T): string {
      const iv = randomBytes(IV_BYTES);
      const aad = Buffer.from(`${KEY_INFO}:${scope}`, 'utf-8');
      const plaintext = Buffer.from(JSON.stringify(payload), 'utf-8');

      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(aad);

      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const authTag = cipher.getAuthTag();

      return Buffer.concat([Buffer.from([CURSOR_VERSION]), iv, authTag, ciphertext]).toString(
        'base64url',
      );
    },

    decode<T>(scope: string, value: string, schema: z.ZodType<T>): T {
      try {
        if (
          value.length === 0 ||
          value.length > MAX_CURSOR_LENGTH ||
          !BASE64URL_PATTERN.test(value)
        ) {
          throw new Error('Malformed cursor encoding');
        }

        const raw = Buffer.from(value, 'base64url');
        if (raw.length < MIN_DECODED_BYTES || raw[0] !== CURSOR_VERSION) {
          throw new Error('Unsupported cursor format');
        }

        const iv = raw.subarray(1, 1 + IV_BYTES);
        const authTag = raw.subarray(1 + IV_BYTES, 1 + IV_BYTES + AUTH_TAG_BYTES);
        const ciphertext = raw.subarray(1 + IV_BYTES + AUTH_TAG_BYTES);
        const aad = Buffer.from(`${KEY_INFO}:${scope}`, 'utf-8');

        const decipher = createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAAD(aad);
        decipher.setAuthTag(authTag);

        const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
          'utf-8',
        );
        const parsed: unknown = JSON.parse(plaintext);

        return schema.parse(parsed);
      } catch (error) {
        throw new AppError('invalid_cursor', {
          cause: error,
          context: {
            scope,
            cursorLength: value.length,
          },
        });
      }
    },
  };
}
