import type {
  CreateFolderCommand,
  DeleteEntryCommand,
  EntriesQuery,
  EntryListing,
  EntryListRecord,
  EntryParentContext,
  EntryRepository,
  FindOrCreateFolderCommand,
  FindOrCreateFolderResult,
  ListedEntry,
  ResolvedFolderPath,
  UpdateEntryCommand,
  UpdatedEntryRecord,
} from './entry-repository.js';
import { eq, isNull, sql, and, or, gt, type SQL, ilike, asc, desc, lt, inArray } from 'drizzle-orm';
import { entries, files, uploadIntents } from '../db/schema.js';
import type { Database, Transaction } from '../db/db-client.js';
import type { TransactionContext } from '../db/unit-of-work.js';
import type { EntryListCursor } from './entry-list-cursor.js';
import type { Folder } from '../folder/folder.js';
import type { Entry, EntryListSort } from './entry.js';
import { mapEntryDatabaseError } from './map-entry-db-error.js';
import { AppError } from '../shared/errors/api/app-error.js';
import {
  enqueueObjectDeletionInTransaction,
  enqueueObjectDeletionsInTransaction,
} from '../object-deletion/object-deletion-helpers.js';
import { MAX_FOLDER_TREE_DEPTH } from '../folder/validation-schemas.js';
import { resolveParentContextInTransaction } from './resolve-parent-id-in-transaction.js';

type QueryDbRow = {
  entryId: number;
  id: string;
  kind: 'file' | 'folder';
  name: string;
  updatedAt: Date;
  sortName: string;
  contentType: string | null;
  sizeBytes: number | null;
};

const MAX_RECURSIVE_DELETE_ENTRIES = 10_000;

export class PostgresEntryRepository implements EntryRepository {
  constructor(private readonly db: Database) {}

  readonly kindRankExpression = sql<number>`case when ${entries.kind} = 'folder' then 0 else 1 end`;
  readonly sortNameExpression = sql<string>`lower(${entries.name})`;
  readonly sortUpdatedAtExpression = sql<Date>`date_trunc('milliseconds', ${entries.updatedAt}, 'UTC')`;

  async getEntries(query: EntriesQuery): Promise<EntryListing> {
    const resolvedFolder = await this.resolveFolderPath(query.ownerId, query.parentId);
    const cursorFilter = this.createCursorFilter(query.cursor);
    const ordering = this.createOrdering(query.sort);

    const condition: SQL[] = [
      eq(entries.ownerId, query.ownerId),
      resolvedFolder === null
        ? isNull(entries.parentId)
        : eq(entries.parentId, resolvedFolder.dbId),
      isNull(entries.deletedAt),
    ];

    if (query.search !== null) {
      const escapedSearch = query.search.replace(/[\\%_]/g, '\\$&');
      condition.push(ilike(entries.name, `%${escapedSearch}%`));
    }

    if (query.kind !== null) {
      condition.push(eq(entries.kind, query.kind));
    }

    if (cursorFilter) {
      condition.push(cursorFilter);
    }

    const rows = await this.db
      .select({
        entryId: entries.id,
        id: entries.publicId,
        kind: entries.kind,
        name: entries.name,
        updatedAt: entries.updatedAt,
        sortName: this.sortNameExpression,
        contentType: files.contentType,
        sizeBytes: files.sizeBytes,
      })
      .from(entries)
      .leftJoin(files, eq(files.entryId, entries.id))
      .where(and(...condition))
      .orderBy(...ordering)
      .limit(query.limit);

    return {
      entries: rows.map(toEntryListRecord),
      path: resolvedFolder?.path ?? [],
    };
  }

  async lockOwnerFolderTree(ownerId: number, tx: TransactionContext): Promise<void> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`zero-vault:folder-tree:${ownerId}`}::text, 0::bigint))`,
    );
  }

  async createFolder(command: CreateFolderCommand, tx: TransactionContext): Promise<Folder> {
    try {
      const [folder] = await tx
        .insert(entries)
        .values({
          kind: 'folder',
          name: command.name,
          ownerId: command.ownerId,
          parentId: command.parentId,
        })
        .returning();

      if (!folder) {
        throw new Error('Failed to create folder');
      }

      return this.toFolder(folder);
    } catch (error) {
      throw mapEntryDatabaseError(error);
    }
  }

  async findOrCreateFolder(
    command: FindOrCreateFolderCommand,
    tx: TransactionContext,
  ): Promise<FindOrCreateFolderResult> {
    const existing = await this.findActiveSiblingForKeyShare(
      tx,
      command.ownerId,
      command.parentId,
      command.name,
    );

    if (existing) {
      if (existing.kind !== 'folder') {
        throw new AppError('folder_path_conflict', {
          context: { path: command.relativePath },
        });
      }

      return { folder: this.toFolder(existing), created: false };
    }

    try {
      const [created] = await tx
        .insert(entries)
        .values({
          kind: 'folder',
          name: command.name,
          ownerId: command.ownerId,
          parentId: command.parentId,
        })
        .onConflictDoNothing()
        .returning();

      if (created) {
        return { folder: this.toFolder(created), created: true };
      }
    } catch (error) {
      throw mapEntryDatabaseError(error);
    }

    const raced = await this.findActiveSiblingForKeyShare(
      tx,
      command.ownerId,
      command.parentId,
      command.name,
    );

    if (!raced) {
      throw new AppError('duplicate_entry_name', {
        context: { path: command.relativePath },
      });
    }

    if (raced.kind !== 'folder') {
      throw new AppError('folder_path_conflict', {
        context: { path: command.relativePath },
      });
    }

    return { folder: this.toFolder(raced), created: false };
  }

  async getFolderDepth(
    ownerId: number,
    folderId: number,
    maxDepth: number,
    tx: TransactionContext,
  ): Promise<number> {
    const result = await tx.execute<{ depth: number | null }>(sql`
      WITH RECURSIVE ancestors AS (
        SELECT id, parent_id, 1 AS depth, ARRAY[id] AS visited_ids
        FROM entries
        WHERE id = ${folderId}
          AND owner_id = ${ownerId}
          AND kind = 'folder'
          AND deleted_at IS NULL

        UNION ALL

        SELECT parent.id, parent.parent_id, ancestors.depth + 1, ancestors.visited_ids || parent.id
        FROM entries parent
        JOIN ancestors ON parent.id = ancestors.parent_id
        WHERE parent.owner_id = ${ownerId}
          AND parent.kind = 'folder'
          AND parent.deleted_at IS NULL
          AND NOT (parent.id = ANY(ancestors.visited_ids))
          AND ancestors.depth <= ${maxDepth}
      )
      SELECT max(depth)::integer AS depth
      FROM ancestors
    `);

    const depth = result.rows[0]?.depth ?? null;
    if (depth === null) {
      throw new AppError('folder_not_found');
    }

    return depth;
  }

  async getFolderSubtreeHeight(
    ownerId: number,
    folderId: number,
    maxDepth: number,
    tx: TransactionContext,
  ): Promise<number> {
    const result = await tx.execute<{ height: number | null }>(sql`
      WITH RECURSIVE subtree AS (
        SELECT id, 1 AS depth, ARRAY[id] AS visited_ids
        FROM entries
        WHERE id = ${folderId}
          AND owner_id = ${ownerId}
          AND kind = 'folder'
          AND deleted_at IS NULL

        UNION ALL

        SELECT child.id, subtree.depth + 1, subtree.visited_ids || child.id
        FROM entries child
        JOIN subtree ON child.parent_id = subtree.id
        WHERE child.owner_id = ${ownerId}
          AND child.kind = 'folder'
          AND child.deleted_at IS NULL
          AND NOT (child.id = ANY(subtree.visited_ids))
          AND subtree.depth <= ${maxDepth}
      )
      SELECT max(depth)::integer AS height
      FROM subtree
    `);

    const height = result.rows[0]?.height ?? null;
    if (height === null) {
      throw new AppError('folder_not_found');
    }

    return height;
  }

  private async findActiveSiblingForKeyShare(
    tx: Transaction,
    ownerId: number,
    parentId: number | null,
    name: string,
  ): Promise<typeof entries.$inferSelect | null> {
    const parentCondition =
      parentId === null ? isNull(entries.parentId) : eq(entries.parentId, parentId);

    const [row] = await tx
      .select()
      .from(entries)
      .where(
        and(
          eq(entries.ownerId, ownerId),
          parentCondition,
          isNull(entries.deletedAt),
          sql`lower(${entries.name}) = lower(${name})`,
        ),
      )
      .for('key share')
      .limit(1);

    return row ?? null;
  }

  async assertFolderCanMove(
    folderId: number,
    nextParentId: number | null,
    tx: TransactionContext,
  ): Promise<void> {
    if (nextParentId === null) return;
    if (folderId === nextParentId) {
      throw new AppError('move_would_create_cycle', {
        context: {
          folderId,
          nextParentId,
        },
      });
    }

    const result = await tx.execute<{ id: number }>(sql`
      with recursive descendants(id, depth, visited_ids) as (
        select id, 1, array[id]
        from entries
        where id = ${folderId}
          and kind = 'folder'
          and deleted_at is null

        union all

        select child.id, d.depth + 1, d.visited_ids || child.id
        from entries child
        join descendants d on child.parent_id = d.id
        where child.kind = 'folder'
          and child.deleted_at is null
          and not (child.id = any(d.visited_ids))
          and d.depth < ${MAX_FOLDER_TREE_DEPTH}
      )
      select id
      from descendants
      where id = ${nextParentId}
      limit 1`);

    if (result.rows.length > 0) {
      throw new AppError('move_would_create_cycle', {
        context: {
          folderId,
          nextParentId,
        },
      });
    }
  }

  async updateEntry(
    command: UpdateEntryCommand,
    tx: TransactionContext,
  ): Promise<UpdatedEntryRecord> {
    const updatedData: Partial<Entry> = {
      updatedAt: command.updatedAt,
    };

    if (command.name !== undefined) {
      updatedData.name = command.name;
    }

    if (command.parentId !== undefined) {
      updatedData.parentId = command.parentId;
    }

    try {
      const [updatedEntry] = await tx
        .update(entries)
        .set(updatedData)
        .where(
          and(
            eq(entries.id, command.entryId),
            eq(entries.ownerId, command.ownerId),
            isNull(entries.deletedAt),
          ),
        )
        .returning();

      if (!updatedEntry) {
        throw new Error('Failed to update entry');
      }

      return {
        entry: updatedEntry,
        listedEntry: await this.toListedEntryInTransaction(tx, updatedEntry),
      };
    } catch (error) {
      throw mapEntryDatabaseError(error);
    }
  }

  resolveParentContext(
    ownerId: number,
    parentId: number,
    tx: TransactionContext,
  ): Promise<EntryParentContext> {
    return resolveParentContextInTransaction(tx, ownerId, parentId);
  }

  async deleteEntry(
    { entry, deletedAt, recursive }: DeleteEntryCommand,
    tx: TransactionContext,
  ): Promise<void> {
    try {
      if (entry.kind === 'folder') {
        if (recursive) {
          await this.deleteFolderSubtree(tx, entry, deletedAt);
        } else {
          await this.assertFolderEmpty(tx, entry.ownerId, entry.id);
          await this.softDeleteEntries(tx, entry.ownerId, [entry.id], deletedAt);
        }
        return;
      }

      const objectKey = await this.requireFileObjectKey(tx, entry.id);
      await this.softDeleteEntries(tx, entry.ownerId, [entry.id], deletedAt);
      await enqueueObjectDeletionInTransaction(tx, { objectKey, reason: 'deleted_file' });
    } catch (error) {
      throw mapEntryDatabaseError(error);
    }
  }

  private async deleteFolderSubtree(tx: Transaction, root: Entry, deletedAt: Date): Promise<void> {
    const folderIds = await this.lockFolderSubtree(tx, root);
    // Upload finalization holds a parent key-share lock. Scan files after locking all parents
    // so this statement sees files published by transactions we waited for.
    const remaining = MAX_RECURSIVE_DELETE_ENTRIES - folderIds.length;
    const fileEntries = await tx
      .select({ id: entries.id })
      .from(entries)
      .where(
        and(
          eq(entries.ownerId, root.ownerId),
          inArray(entries.parentId, folderIds),
          eq(entries.kind, 'file'),
          isNull(entries.deletedAt),
        ),
      )
      .orderBy(asc(entries.id))
      .limit(remaining + 1)
      .for('update');
    if (fileEntries.length > remaining) {
      throw new AppError('folder_delete_too_many_entries');
    }

    const fileIds = fileEntries.map(({ id }) => id);
    await this.softDeleteEntries(tx, root.ownerId, [...folderIds, ...fileIds], deletedAt);
    if (fileIds.length === 0) return;

    // Read object keys in a fresh statement after acquiring the entry locks. A replacement
    // that held a lock first may have committed a different key while we waited.
    const objects = await tx
      .select({
        objectKey: files.objectKey,
        singlePartFinalizeDeadline: uploadIntents.finalizeDeadline,
      })
      .from(files)
      .leftJoin(
        uploadIntents,
        and(eq(uploadIntents.objectKey, files.objectKey), eq(uploadIntents.uploadMode, 'single')),
      )
      .where(inArray(files.entryId, fileIds));
    if (objects.length !== fileIds.length) {
      throw new Error('File entry is missing metadata');
    }

    await enqueueObjectDeletionsInTransaction(
      tx,
      objects.map(({ objectKey, singlePartFinalizeDeadline }) => ({
        objectKey,
        reason: 'deleted_file',
        // Keep cleanup pending through the single-part upload window and its finalization grace.
        ...(singlePartFinalizeDeadline && singlePartFinalizeDeadline > deletedAt
          ? { availableAt: singlePartFinalizeDeadline }
          : {}),
      })),
    );
  }

  private async lockFolderSubtree(tx: Transaction, root: Entry): Promise<number[]> {
    const folderIds = [root.id];
    let parents = [root.id];

    for (let depth = 1; parents.length > 0; depth += 1) {
      const remaining = MAX_RECURSIVE_DELETE_ENTRIES - folderIds.length;
      const children = await tx
        .select({ id: entries.id })
        .from(entries)
        .where(
          and(
            eq(entries.ownerId, root.ownerId),
            inArray(entries.parentId, parents),
            eq(entries.kind, 'folder'),
            isNull(entries.deletedAt),
          ),
        )
        .orderBy(asc(entries.id))
        .limit(remaining + 1)
        .for('update');
      if (children.length > remaining) {
        throw new AppError('folder_delete_too_many_entries');
      }
      if (depth >= MAX_FOLDER_TREE_DEPTH && children.length > 0) {
        throw new AppError('folder_depth_limit_exceeded');
      }
      parents = children.map(({ id }) => id);
      folderIds.push(...parents);
    }

    return folderIds;
  }

  private async assertFolderEmpty(
    tx: Transaction,
    ownerId: number,
    folderId: number,
  ): Promise<void> {
    const [activeChild] = await tx
      .select({ id: entries.id })
      .from(entries)
      .where(
        and(
          eq(entries.ownerId, ownerId),
          eq(entries.parentId, folderId),
          isNull(entries.deletedAt),
        ),
      )
      .limit(1);

    if (activeChild) {
      throw new AppError('folder_not_empty');
    }
  }

  private async requireFileObjectKey(tx: Transaction, entryId: number): Promise<string> {
    const [file] = await tx
      .select({ objectKey: files.objectKey })
      .from(files)
      .where(eq(files.entryId, entryId))
      .limit(1);

    if (!file) {
      throw new Error('File entry is missing metadata');
    }

    return file.objectKey;
  }

  private async softDeleteEntries(
    tx: Transaction,
    ownerId: number,
    entryIds: number[],
    deletedAt: Date,
  ): Promise<void> {
    const deletedEntries = await tx
      .update(entries)
      .set({
        deletedAt,
        updatedAt: deletedAt,
      })
      .where(
        and(inArray(entries.id, entryIds), eq(entries.ownerId, ownerId), isNull(entries.deletedAt)),
      )
      .returning({ id: entries.id });

    if (deletedEntries.length !== entryIds.length) {
      throw new Error('Failed to delete every locked entry');
    }
  }

  private async toListedEntryInTransaction(
    tx: Transaction,
    updatedEntry: Entry,
  ): Promise<ListedEntry> {
    if (updatedEntry.kind === 'folder') {
      return {
        kind: 'folder',
        id: updatedEntry.publicId,
        name: updatedEntry.name,
        updatedAt: updatedEntry.updatedAt,
      };
    }

    const [file] = await tx
      .select({
        contentType: files.contentType,
        sizeBytes: files.sizeBytes,
      })
      .from(files)
      .where(eq(files.entryId, updatedEntry.id))
      .limit(1);

    if (!file) {
      throw new Error('File entry is missing file metadata');
    }

    return {
      kind: 'file',
      id: updatedEntry.publicId,
      name: updatedEntry.name,
      contentType: file.contentType,
      sizeBytes: file.sizeBytes,
      updatedAt: updatedEntry.updatedAt,
    };
  }

  private async resolveFolderPath(
    ownerId: number,
    folderId: string | null,
  ): Promise<ResolvedFolderPath | null> {
    if (!folderId) {
      return null;
    }

    type FolderPathRow = {
      dbId: string;
      id: string;
      name: string;
      parentDbId: string | null;
      depth: number;
    };

    const result = await this.db.execute<FolderPathRow>(sql`
       WITH RECURSIVE folder_path AS (
        SELECT
          current_folder.id,
          current_folder.public_id,
          current_folder.name,
          current_folder.parent_id,
          1 AS depth,
          ARRAY[current_folder.id] AS visited_ids
        FROM entries current_folder
        WHERE current_folder.public_id = ${folderId}
          AND current_folder.owner_id = ${ownerId}
          AND current_folder.kind = 'folder'
          AND current_folder.deleted_at IS null

        UNION ALL

        SELECT
          parent_folder.id,
          parent_folder.public_id,
          parent_folder.name,
          parent_folder.parent_id,
          folder_path.depth + 1,
          folder_path.visited_ids || parent_folder.id
        FROM entries parent_folder
        JOIN folder_path
          ON parent_folder.id = folder_path.parent_id
        WHERE parent_folder.owner_id = ${ownerId}
          AND parent_folder.kind = 'folder'
          AND parent_folder.deleted_at IS null
          AND NOT (parent_folder.id = ANY(folder_path.visited_ids))
          AND folder_path.depth < ${MAX_FOLDER_TREE_DEPTH}
      )
      SELECT
        id::text AS "dbId",
        public_id AS "id",
        name,
        parent_id::text AS "parentDbId",
        depth
      FROM folder_path
      ORDER BY depth DESC
      `);

    if (result.rows.length === 0) {
      throw new AppError('folder_not_found');
    }

    const rootMostFolder = result.rows[0];
    const currentFolder = result.rows.at(-1);

    if (!rootMostFolder || !currentFolder) {
      throw new AppError('folder_not_found');
    }

    if (rootMostFolder.parentDbId !== null) {
      throw new AppError('folder_not_found');
    }

    const currentFolderDbId = Number(currentFolder.dbId);

    if (!Number.isSafeInteger(currentFolderDbId)) {
      throw new Error('Folder database ID is not a safe integer');
    }

    return {
      dbId: currentFolderDbId,
      path: result.rows.map((folder) => ({ id: folder.id, name: folder.name })),
    };
  }

  private createCursorFilter(cursor: EntryListCursor | null): SQL | undefined {
    if (cursor === null) {
      return undefined;
    }

    return or(
      gt(this.kindRankExpression, cursor.kindRank),
      and(eq(this.kindRankExpression, cursor.kindRank), this.createCursorPositionFilter(cursor)),
    );
  }

  private createCursorPositionFilter(cursor: EntryListCursor): SQL | undefined {
    switch (cursor.sort) {
      case 'name-asc':
        return or(
          gt(this.sortNameExpression, cursor.sortName),
          and(eq(this.sortNameExpression, cursor.sortName), gt(entries.id, cursor.entryId)),
        );

      case 'name-desc':
        return or(
          lt(this.sortNameExpression, cursor.sortName),
          and(eq(this.sortNameExpression, cursor.sortName), lt(entries.id, cursor.entryId)),
        );

      case 'updated-asc': {
        const updatedAt = new Date(cursor.updatedAt);
        return or(
          gt(this.sortUpdatedAtExpression, updatedAt),
          and(eq(this.sortUpdatedAtExpression, updatedAt), gt(entries.id, cursor.entryId)),
        );
      }

      case 'updated-desc': {
        const updatedAt = new Date(cursor.updatedAt);
        return or(
          lt(this.sortUpdatedAtExpression, updatedAt),
          and(eq(this.sortUpdatedAtExpression, updatedAt), lt(entries.id, cursor.entryId)),
        );
      }
    }
  }

  private createOrdering(sort: EntryListSort): SQL[] {
    switch (sort) {
      case 'name-asc':
        return [asc(this.kindRankExpression), asc(this.sortNameExpression), asc(entries.id)];
      case 'name-desc':
        return [asc(this.kindRankExpression), desc(this.sortNameExpression), desc(entries.id)];
      case 'updated-asc':
        return [asc(this.kindRankExpression), asc(this.sortUpdatedAtExpression), asc(entries.id)];
      case 'updated-desc':
        return [asc(this.kindRankExpression), desc(this.sortUpdatedAtExpression), desc(entries.id)];
    }
  }

  private toFolder(row: typeof entries.$inferSelect): Folder {
    if (row.kind !== 'folder') {
      throw new Error('Expected folder entry, got file');
    }

    return {
      createdAt: row.createdAt,
      deletedAt: row.deletedAt,
      id: row.id,
      kind: row.kind,
      name: row.name,
      ownerId: row.ownerId,
      parentId: row.parentId,
      publicId: row.publicId,
      updatedAt: row.updatedAt,
    };
  }
}

function toEntryListRecord(row: QueryDbRow): EntryListRecord {
  if (row.kind === 'folder') {
    return {
      cursor: {
        kindRank: 0,
        sortName: row.sortName,
        entryId: row.entryId,
        updatedAt: row.updatedAt.toISOString(),
      },
      entry: {
        kind: 'folder',
        id: row.id,
        name: row.name,
        updatedAt: row.updatedAt,
      },
    };
  }

  if (row.contentType === null || row.sizeBytes === null) {
    throw new Error('File entry is missing file metadata');
  }

  return {
    cursor: {
      kindRank: 1,
      sortName: row.sortName,
      entryId: row.entryId,
      updatedAt: row.updatedAt.toISOString(),
    },
    entry: {
      kind: 'file',
      id: row.id,
      name: row.name,
      contentType: row.contentType,
      sizeBytes: row.sizeBytes,
      updatedAt: row.updatedAt,
    },
  };
}
