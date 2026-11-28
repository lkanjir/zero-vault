import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { AppError } from '../../src/shared/errors/api/app-error.js';
import { createCursorCodec } from '../../src/shared/cursor/cursor-codec.js';

const SECRET_A = 'cursor-secret-alpha-must-be-at-least-32-bytes';
const SECRET_B = 'cursor-secret-bravo-must-be-at-least-32-bytes';

const payloadSchema = z.object({
  v: z.literal(1),
  sortName: z.string(),
  entryId: z.number().int().positive(),
});

describe('createCursorCodec', () => {
  const codec = createCursorCodec(SECRET_A);

  it('encrypts and decrypts payloads as opaque randomized base64url tokens', () => {
    const payload = { v: 1 as const, sortName: 'secret-plan.pdf', entryId: 987654 };
    const first = codec.encode('entry-list', payload);
    const second = codec.encode('entry-list', payload);

    expect(first).not.toBe(second);
    expect(first).toMatch(/^[A-Za-z0-9_-]+$/);

    const decodedRaw = Buffer.from(first, 'base64url').toString('utf-8');
    expect(decodedRaw).not.toContain('secret-plan.pdf');
    expect(decodedRaw).not.toContain('987654');

    expect(codec.decode('entry-list', first, payloadSchema)).toStrictEqual(payload);
    expect(codec.decode('entry-list', second, payloadSchema)).toStrictEqual(payload);
  });

  it('rejects tampered ciphertexts, IVs, auth tags, and version bytes', () => {
    const token = codec.encode('entry-list', { v: 1 as const, sortName: 'alpha', entryId: 12 });
    const bytes = Buffer.from(token, 'base64url');

    for (const index of [0, 1, 13, bytes.length - 1]) {
      const tampered = Buffer.from(bytes);
      tampered[index] = (tampered[index] ?? 0) ^ 0xff;
      const tamperedToken = tampered.toString('base64url');

      expect(() => codec.decode('entry-list', tamperedToken, payloadSchema)).toThrow(AppError);
      try {
        codec.decode('entry-list', tamperedToken, payloadSchema);
      } catch (error) {
        expect(error).toMatchObject({ code: 'invalid_cursor' });
      }
    }
  });

  it('rejects cursors encrypted with a different secret or for a different scope', () => {
    const otherCodec = createCursorCodec(SECRET_B);
    const token = codec.encode('entry-list', { v: 1 as const, sortName: 'alpha', entryId: 12 });

    expect(() => otherCodec.decode('entry-list', token, payloadSchema)).toThrow(
      expect.objectContaining({ code: 'invalid_cursor' }),
    );
    expect(() => codec.decode('audit-event-list', token, payloadSchema)).toThrow(
      expect.objectContaining({ code: 'invalid_cursor' }),
    );
  });

  it('rejects legacy plaintext base64url JSON, empty, non-base64url, and oversized cursors', () => {
    const legacyPlaintext = Buffer.from(
      JSON.stringify({ v: 1, sortName: 'alpha', entryId: 12 }),
      'utf-8',
    ).toString('base64url');

    for (const invalid of ['', 'not+valid/base64=', 'a'.repeat(4_097), legacyPlaintext]) {
      expect(() => codec.decode('entry-list', invalid, payloadSchema)).toThrow(
        expect.objectContaining({ code: 'invalid_cursor' }),
      );
    }
  });
});
