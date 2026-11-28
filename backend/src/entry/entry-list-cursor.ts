import z from 'zod';
import type { CursorCodec } from '../shared/cursor/cursor-codec.js';
import { ENTRY_LIST_SORTS } from './entry.js';

const ENTRY_LIST_CURSOR_SCOPE = 'entry-list';

const entryListCursorSchema = z.object({
  v: z.literal(2),
  parentId: z.uuid().nullable(),
  search: z.string().max(500).nullable(),
  kind: z.enum(['file', 'folder']).nullable(),
  sort: z.enum(ENTRY_LIST_SORTS),
  updatedAt: z.iso.datetime(),
  kindRank: z.union([z.literal(0), z.literal(1)]), // 0 - folder, 1 - file
  sortName: z.string().min(1).max(500),
  entryId: z.number().int().positive(),
});

export type EntryListCursor = z.infer<typeof entryListCursorSchema>;

export function encodeCursor(cursor: EntryListCursor, codec: CursorCodec): string {
  return codec.encode(ENTRY_LIST_CURSOR_SCOPE, cursor);
}

export function decodeCursor(value: string, codec: CursorCodec): EntryListCursor {
  return codec.decode(ENTRY_LIST_CURSOR_SCOPE, value, entryListCursorSchema);
}
