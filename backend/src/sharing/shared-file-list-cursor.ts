import z from 'zod';
import type { CursorCodec } from '../shared/cursor/cursor-codec.js';

export type SharedFileListCursorScope = 'shared-with-me-list' | 'shared-by-me-list';

const sharedFileListCursorSchema = z.object({
  v: z.literal(1),
  sortName: z.string().min(1).max(500),
  entryId: z.number().int().positive(),
});

export type SharedFileListCursor = z.infer<typeof sharedFileListCursorSchema>;

export function encodeSharedFileListCursor(
  cursor: SharedFileListCursor,
  codec: CursorCodec,
  scope: SharedFileListCursorScope,
): string {
  return codec.encode(scope, cursor);
}

export function decodeSharedFileListCursor(
  value: string,
  codec: CursorCodec,
  scope: SharedFileListCursorScope,
): SharedFileListCursor {
  return codec.decode(scope, value, sharedFileListCursorSchema);
}
