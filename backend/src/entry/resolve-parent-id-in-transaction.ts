import { and, eq, isNull, type SQL } from 'drizzle-orm';
import { entries, users } from '../db/schema.js';
import { AppError } from '../shared/errors/api/app-error.js';
import type { Transaction } from '../db/db-client.js';

export async function resolveParentIdInTransaction(
  tx: Transaction,
  ownerId: number,
  parentId: string | null,
): Promise<number | null> {
  if (parentId === null) {
    return null;
  }

  const parent = await lockActiveParentInTransaction(tx, ownerId, eq(entries.publicId, parentId));
  return parent.id;
}

export async function resolveParentPublicIdInTransaction(
  tx: Transaction,
  ownerId: number,
  parentId: number,
): Promise<string> {
  const parent = await lockActiveParentInTransaction(tx, ownerId, eq(entries.id, parentId));
  return parent.publicId;
}

async function lockActiveParentInTransaction(
  tx: Transaction,
  ownerId: number,
  identifierCondition: SQL,
): Promise<{ id: number; publicId: string; name: string }> {
  const [parent] = await tx
    .select({ id: entries.id, publicId: entries.publicId, name: entries.name })
    .from(entries)
    .innerJoin(users, eq(users.id, entries.ownerId))
    .where(
      and(
        identifierCondition,
        eq(entries.ownerId, ownerId),
        eq(entries.kind, 'folder'),
        isNull(entries.deletedAt),
        isNull(users.deletedAt),
      ),
    )
    .for('key share', { of: entries })
    .limit(1);

  if (!parent) {
    throw new AppError('folder_not_found');
  }

  return parent;
}

export async function resolveParentContextInTransaction(
  tx: Transaction,
  ownerId: number,
  parentId: number,
): Promise<{ publicId: string; name: string }> {
  const parent = await lockActiveParentInTransaction(tx, ownerId, eq(entries.id, parentId));

  return {
    publicId: parent.publicId,
    name: parent.name,
  };
}
