import { and, eq, type SQL } from 'drizzle-orm';
import type { Transaction } from '../db/db-client.js';
import type { TransactionContext } from '../db/unit-of-work.js';
import { entries, fileGrants, users } from '../db/schema.js';
import type { Entry } from '../entry/entry.js';
import type { AuthorizationService } from './authorization-service.js';
import type { EntryAuthorizationContext } from './authorization.js';
import type {
  AuthorizeEntryByDbIdInput,
  AuthorizeEntryInput,
  AuthorizeParentForCreateInput,
  AuthorizedEntry,
  EntryAuthorizer,
  ReauthorizeParentForCreateInput,
} from './entry-authorizer.js';
import { AppError } from '../shared/errors/api/app-error.js';
import {
  resolveParentIdInTransaction,
  resolveParentPublicIdInTransaction,
} from '../entry/resolve-parent-id-in-transaction.js';

export class PostgresEntryAuthorizer implements EntryAuthorizer {
  constructor(private readonly authzService: AuthorizationService) {}

  authorizeForRead(input: AuthorizeEntryInput, tx: TransactionContext): Promise<AuthorizedEntry> {
    return this.authorizeLockedEntry(tx, eq(entries.publicId, input.entryPublicId), 'share', input);
  }

  authorizeForReadByDbId(
    input: AuthorizeEntryByDbIdInput,
    tx: TransactionContext,
  ): Promise<AuthorizedEntry> {
    return this.authorizeLockedEntry(tx, eq(entries.id, input.entryDbId), 'share', input);
  }

  authorizeForUpdate(input: AuthorizeEntryInput, tx: TransactionContext): Promise<AuthorizedEntry> {
    return this.authorizeLockedEntry(
      tx,
      eq(entries.publicId, input.entryPublicId),
      'update',
      input,
    );
  }

  authorizeForUpdateByDbId(
    input: AuthorizeEntryByDbIdInput,
    tx: TransactionContext,
  ): Promise<AuthorizedEntry> {
    return this.authorizeLockedEntry(tx, eq(entries.id, input.entryDbId), 'update', input);
  }

  async authorizeParentForCreate(
    input: AuthorizeParentForCreateInput,
    tx: TransactionContext,
  ): Promise<number | null> {
    if (input.parentPublicId === null) {
      this.authzService.authorizeDriveRoot({
        actorUserId: input.actorUserId,
        ownerId: input.ownerId,
        action: 'entry:create',
      });

      return null;
    }

    const parentId = await resolveParentIdInTransaction(tx, input.ownerId, input.parentPublicId);

    if (parentId === null) {
      throw new Error('Resolved parent folder is missing its database ID');
    }

    this.authzService.authorizeEntryContext({
      action: 'entry:create',
      entryPublicId: input.parentPublicId,
      context: {
        scope: 'entry',
        actor: {
          userId: input.actorUserId,
          active: true,
        },
        resource: {
          id: parentId,
          ownerId: input.ownerId,
          ownerActive: true,
          kind: 'folder',
          deletedAt: null,
        },
        relationship: {
          grant: null,
        },
        environment: {
          now: new Date(),
        },
      },
    });

    return parentId;
  }

  async reauthorizeParentForCreate(
    input: ReauthorizeParentForCreateInput,
    tx: TransactionContext,
  ): Promise<void> {
    if (input.parentId === null) {
      this.authzService.authorizeDriveRoot({
        actorUserId: input.actorUserId,
        ownerId: input.ownerId,
        action: 'entry:create',
      });

      return;
    }

    const parentPublicId = await resolveParentPublicIdInTransaction(
      tx,
      input.ownerId,
      input.parentId,
    );

    this.authzService.authorizeEntryContext({
      action: 'entry:create',
      entryPublicId: parentPublicId,
      context: {
        scope: 'entry',
        actor: {
          userId: input.actorUserId,
          active: true,
        },
        resource: {
          id: input.parentId,
          ownerId: input.ownerId,
          ownerActive: true,
          kind: 'folder',
          deletedAt: null,
        },
        relationship: {
          grant: null,
        },
        environment: {
          now: new Date(),
        },
      },
    });
  }

  private async authorizeLockedEntry(
    tx: Transaction,
    identifier: SQL,
    lock: 'share' | 'update',
    { actor, actions }: Pick<AuthorizeEntryInput, 'actor' | 'actions'>,
  ): Promise<AuthorizedEntry> {
    if (actions.length === 0) {
      throw new Error('Got empty actions array, expected at least one action');
    }

    const [resource] = await tx
      .select({ entry: entries, ownerDeletedAt: users.deletedAt })
      .from(entries)
      .innerJoin(users, eq(users.id, entries.ownerId))
      .where(identifier)
      .for(lock, { of: entries })
      .limit(1);

    if (!resource) {
      throw new AppError('entry_not_found');
    }

    const { entry, ownerDeletedAt } = resource;
    const ownerActive = ownerDeletedAt === null;
    const grant = ownerActive ? await this.findGrant(tx, entry, actor.id) : null;
    const now = new Date();
    const context: EntryAuthorizationContext = {
      scope: 'entry',
      actor: {
        userId: actor.id,
        active: actor.id === entry.ownerId ? ownerActive : actor.deletedAt === null,
      },
      resource: {
        id: entry.id,
        kind: entry.kind,
        ownerId: entry.ownerId,
        ownerActive,
        deletedAt: entry.deletedAt,
      },
      relationship: {
        grant,
      },
      environment: {
        now,
      },
    };

    for (const action of actions) {
      this.authzService.authorizeEntryContext({
        action,
        entryPublicId: entry.publicId,
        context,
      });
    }

    return {
      entry,
      context,
    };
  }

  private async findGrant(tx: Transaction, entry: Entry, actorUserId: number) {
    if (entry.kind !== 'file' || entry.ownerId === actorUserId) return null;

    const [grant] = await tx
      .select({
        fileId: fileGrants.fileId,
        recipientUserId: fileGrants.recipientUserId,
        permission: fileGrants.permission,
        expiresAt: fileGrants.expiresAt,
      })
      .from(fileGrants)
      .where(and(eq(fileGrants.fileId, entry.id), eq(fileGrants.recipientUserId, actorUserId)))
      .for('share')
      .limit(1);

    return grant ?? null;
  }
}
