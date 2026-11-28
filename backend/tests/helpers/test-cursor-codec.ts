import { createCursorCodec, type CursorCodec } from '../../src/shared/cursor/cursor-codec.js';

export const TEST_CURSOR_SECRET = 'test-cursor-secret-must-be-at-least-32-chars';

export function createTestCursorCodec(): CursorCodec {
  return createCursorCodec(TEST_CURSOR_SECRET);
}
