import z from 'zod';
import type { CursorCodec } from '../shared/cursor/cursor-codec.js';

const AUDIT_EVENT_LIST_CURSOR_SCOPE = 'audit-event-list';

const auditEventListCursorSchema = z.object({
  v: z.literal(1),
  search: z.string().max(500).nullable(),
  occurredAt: z.iso.datetime(),
  auditEventId: z.number().int().positive(),
});

export type AuditEventListCursor = z.infer<typeof auditEventListCursorSchema>;

export function encodeAuditEventListCursor(
  cursor: AuditEventListCursor,
  codec: CursorCodec,
): string {
  return codec.encode(AUDIT_EVENT_LIST_CURSOR_SCOPE, cursor);
}

export function decodeAuditEventListCursor(
  value: string,
  codec: CursorCodec,
): AuditEventListCursor {
  return codec.decode(AUDIT_EVENT_LIST_CURSOR_SCOPE, value, auditEventListCursorSchema);
}
