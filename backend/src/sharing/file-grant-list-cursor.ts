import z from 'zod';
import type { CursorCodec } from '../shared/cursor/cursor-codec.js';
import { normalizedEmailSchema } from '../shared/validation/normalized-email-schema.js';

const FILE_GRANT_LIST_CURSOR_SCOPE = 'file-grant-list';

const fileGrantListCursorSchema = z.object({
  v: z.literal(1),
  filePublicId: z.uuid(),
  recipientEmail: normalizedEmailSchema,
  grantDbId: z.number().int().positive(),
});

export type FileGrantListCursor = z.infer<typeof fileGrantListCursorSchema>;

export function encodeFileGrantListCursor(cursor: FileGrantListCursor, codec: CursorCodec): string {
  return codec.encode(FILE_GRANT_LIST_CURSOR_SCOPE, cursor);
}

export function decodeFileGrantListCursor(value: string, codec: CursorCodec): FileGrantListCursor {
  return codec.decode(FILE_GRANT_LIST_CURSOR_SCOPE, value, fileGrantListCursorSchema);
}
