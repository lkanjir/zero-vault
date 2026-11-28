import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock, type MockProxy } from 'vitest-mock-extended';
import type { AuditRepository } from '../../src/audit/audit-repository.js';
import { EntryAccessMapper } from '../../src/authorization/entry-access-mapper.js';
import { AuthorizationPolicy } from '../../src/authorization/authorization-policy.js';
import type { AuthorizationService } from '../../src/authorization/authorization-service.js';
import type { AuthorizedEntry, EntryAuthorizer } from '../../src/authorization/entry-authorizer.js';
import type { TransactionContext, UnitOfWork } from '../../src/db/unit-of-work.js';
import { AppError } from '../../src/shared/errors/api/app-error.js';
import type {
  FileGrantRepository,
  SharedFileRecord,
} from '../../src/sharing/file-grant-repository.js';
import {
  decodeFileGrantListCursor,
  encodeFileGrantListCursor,
} from '../../src/sharing/file-grant-list-cursor.js';
import type { FileGrant } from '../../src/sharing/file-grant.js';
import { FileSharingService } from '../../src/sharing/file-sharing-service.js';
import {
  decodeSharedFileListCursor,
  encodeSharedFileListCursor,
} from '../../src/sharing/shared-file-list-cursor.js';
import type { User } from '../../src/user/user.js';
import { createFakeUnitOfWork } from '../helpers/fake-unit-of-work.js';
import { createTestCursorCodec } from '../helpers/test-cursor-codec.js';

const CURSOR_CODEC = createTestCursorCodec();

const NOW = new Date('2026-08-01T10:00:00.000Z');
const FILE_ID = '20000000-0000-4000-8000-000000000001';
const OTHER_FILE_ID = '20000000-0000-4000-8000-000000000002';
const FILE_DB_ID = 42;
const USER: User = {
  id: 1,
  publicId: '10000000-0000-4000-8000-000000000001',
  issuer: process.env['OIDC_ISSUER']!,
  subject: 'owner-subject',
  email: 'owner@example.com',
  firstName: 'Test',
  lastName: 'Owner',
  createdAt: NOW,
  updatedAt: NOW,
  deletedAt: null,
};

describe('FileSharingService', () => {
  let tx: TransactionContext;
  let unitOfWork: UnitOfWork;
  let runSpy: ReturnType<typeof createFakeUnitOfWork>['runSpy'];
  let authorizationService: MockProxy<AuthorizationService>;
  let entryAuthorizer: MockProxy<EntryAuthorizer>;
  let repository: MockProxy<FileGrantRepository>;
  let auditRepository: MockProxy<AuditRepository>;
  let service: FileSharingService;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    ({ tx, unitOfWork, runSpy } = createFakeUnitOfWork());
    authorizationService = mock<AuthorizationService>();
    entryAuthorizer = mock<EntryAuthorizer>();
    repository = mock<FileGrantRepository>();
    auditRepository = mock<AuditRepository>();
    service = new FileSharingService(
      unitOfWork,
      authorizationService,
      entryAuthorizer,
      repository,
      auditRepository,
      new EntryAccessMapper(new AuthorizationPolicy()),
      CURSOR_CODEC,
    );

    authorizationService.authorizeEntryByPublicId.mockResolvedValue({
      accessLevel: 'owner',
      context: {
        scope: 'entry',
        actor: { userId: USER.id },
        resource: {
          id: FILE_DB_ID,
          ownerId: USER.id,
          kind: 'file',
          deletedAt: null,
        },
        relationship: { grant: null },
        environment: { now: NOW },
      },
    });
    entryAuthorizer.authorizeForUpdate.mockResolvedValue(makeAuthorizedFile());
    repository.save.mockResolvedValue(
      makeGrant({
        id: 10,
        publicId: '30000000-0000-4000-8000-000000000001',
        recipientEmail: 'recipient@example.com',
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('authorizes once in transaction, saves grant with 48-hour activation window, and records audit', async () => {
    await service.shareFile(USER, FILE_ID, {
      recipientEmail: 'recipient@example.com',
      permission: 'viewer',
      expiresAt: null,
    });

    expect(runSpy).toHaveBeenCalledOnce();
    expect(authorizationService.authorizeEntryByPublicId).not.toHaveBeenCalled();
    expect(entryAuthorizer.authorizeForUpdate).toHaveBeenCalledExactlyOnceWith(
      {
        actorUserId: USER.id,
        entryPublicId: FILE_ID,
        actions: ['share:manage'],
      },
      tx,
    );
    expect(repository.save).toHaveBeenCalledExactlyOnceWith(
      {
        fileId: FILE_DB_ID,
        createdByUserId: USER.id,
        recipientEmail: 'recipient@example.com',
        permission: 'viewer',
        expiresAt: null,
        submittedAt: NOW,
        pendingActivationDeadline: new Date(NOW.getTime() + 48 * 60 * 60 * 1000),
      },
      tx,
    );
    expect(auditRepository.record).toHaveBeenCalledExactlyOnceWith(
      {
        ownerId: USER.id,
        actorUserId: USER.id,
        entryId: FILE_DB_ID,
        entryNameSnapshot: 'document.txt',
        action: 'file.share_submitted',
        details: {
          shareId: '30000000-0000-4000-8000-000000000001',
          recipientEmail: 'recipient@example.com',
          permission: 'viewer',
          expiresAt: null,
        },
        occurredAt: NOW,
      },
      tx,
    );
  });

  it('uses an earlier access expiry as the pending activation deadline', async () => {
    const expiresAt = new Date(NOW.getTime() + 2 * 60 * 60 * 1000);
    repository.save.mockResolvedValue(
      makeGrant({
        id: 10,
        publicId: '30000000-0000-4000-8000-000000000001',
        recipientEmail: 'recipient@example.com',
        permission: 'editor',
        expiresAt,
      }),
    );

    await service.shareFile(USER, FILE_ID, {
      recipientEmail: 'recipient@example.com',
      permission: 'editor',
      expiresAt,
    });

    expect(repository.save).toHaveBeenCalledExactlyOnceWith(
      {
        fileId: FILE_DB_ID,
        createdByUserId: USER.id,
        recipientEmail: 'recipient@example.com',
        permission: 'editor',
        expiresAt,
        submittedAt: NOW,
        pendingActivationDeadline: expiresAt,
      },
      tx,
    );
  });

  it.each([
    ['equal to the current time', NOW],
    ['before the current time', new Date(NOW.getTime() - 1)],
  ])('authorizes first and rejects an expiry %s', async (_case, expiresAt) => {
    await expect(
      service.shareFile(USER, FILE_ID, {
        recipientEmail: 'recipient@example.com',
        permission: 'viewer',
        expiresAt,
      }),
    ).rejects.toMatchObject({
      code: 'invalid_grant_expiry',
    });

    expect(entryAuthorizer.authorizeForUpdate).toHaveBeenCalledExactlyOnceWith(
      {
        actorUserId: USER.id,
        entryPublicId: FILE_ID,
        actions: ['share:manage'],
      },
      tx,
    );
    expect(repository.save).not.toHaveBeenCalled();
    expect(auditRepository.record).not.toHaveBeenCalled();
  });

  it('denies shareFile with authorization error even when expiresAt is in the past', async () => {
    const error = new AppError('entry_not_found');
    entryAuthorizer.authorizeForUpdate.mockRejectedValue(error);

    await expect(
      service.shareFile(USER, FILE_ID, {
        recipientEmail: 'recipient@example.com',
        permission: 'viewer',
        expiresAt: new Date(NOW.getTime() - 1),
      }),
    ).rejects.toBe(error);

    expect(repository.save).not.toHaveBeenCalled();
    expect(auditRepository.record).not.toHaveBeenCalled();
  });

  it('authorizes and rejects a self-share with cannot_share_with_self', async () => {
    await expect(
      service.shareFile(USER, FILE_ID, {
        recipientEmail: USER.email,
        permission: 'editor',
        expiresAt: null,
      }),
    ).rejects.toMatchObject({
      code: 'cannot_share_with_self',
    });

    expect(entryAuthorizer.authorizeForUpdate).toHaveBeenCalledExactlyOnceWith(
      {
        actorUserId: USER.id,
        entryPublicId: FILE_ID,
        actions: ['share:manage'],
      },
      tx,
    );
    expect(repository.save).not.toHaveBeenCalled();
    expect(auditRepository.record).not.toHaveBeenCalled();
  });

  it('does not persist or audit when authorization is denied', async () => {
    const error = new AppError('entry_not_found');
    entryAuthorizer.authorizeForUpdate.mockRejectedValue(error);

    await expect(
      service.shareFile(USER, FILE_ID, {
        recipientEmail: 'recipient@example.com',
        permission: 'viewer',
        expiresAt: null,
      }),
    ).rejects.toBe(error);
    expect(repository.save).not.toHaveBeenCalled();
    expect(auditRepository.record).not.toHaveBeenCalled();
  });

  it('propagates a repository failure without recording audit', async () => {
    const error = new Error('repository failed');
    repository.save.mockRejectedValue(error);

    await expect(
      service.shareFile(USER, FILE_ID, {
        recipientEmail: 'recipient@example.com',
        permission: 'viewer',
        expiresAt: null,
      }),
    ).rejects.toBe(error);
    expect(auditRepository.record).not.toHaveBeenCalled();
  });

  it('authorizes and maps one page of file shares', async () => {
    const expiresAt = new Date('2026-08-10T10:00:00.000Z');
    repository.listByFileId.mockResolvedValue([
      makeGrant({
        id: 10,
        publicId: '30000000-0000-4000-8000-000000000001',
        recipientEmail: 'recipient@example.com',
        permission: 'editor',
        expiresAt,
      }),
    ]);

    const result = await service.listFileShares(USER, FILE_ID, {
      cursor: null,
      limit: 50,
    });

    expect(authorizationService.authorizeEntryByPublicId).toHaveBeenCalledExactlyOnceWith({
      actorUserId: USER.id,
      entryPublicId: FILE_ID,
      action: 'share:read',
    });
    expect(repository.listByFileId).toHaveBeenCalledExactlyOnceWith({
      fileId: FILE_DB_ID,
      cursor: null,
      limit: 51,
    });
    expect(result).toStrictEqual({
      items: [
        {
          shareId: '30000000-0000-4000-8000-000000000001',
          recipientEmail: 'recipient@example.com',
          permission: 'editor',
          expiresAt: '2026-08-10T10:00:00.000Z',
        },
      ],
      page: {
        limit: 50,
        hasMore: false,
        nextCursor: null,
      },
    });
  });

  it('overfetches and creates a resource-bound cursor for the next page', async () => {
    const requestCursor = encodeFileGrantListCursor(
      {
        v: 1,
        filePublicId: FILE_ID,
        recipientEmail: 'before@example.com',
        grantDbId: 5,
      },
      CURSOR_CODEC,
    );
    repository.listByFileId.mockResolvedValue([
      makeGrant({
        id: 10,
        publicId: '30000000-0000-4000-8000-000000000001',
        recipientEmail: 'first@example.com',
      }),
      makeGrant({
        id: 11,
        publicId: '30000000-0000-4000-8000-000000000002',
        recipientEmail: 'second@example.com',
      }),
    ]);

    const result = await service.listFileShares(USER, FILE_ID, {
      cursor: requestCursor,
      limit: 1,
    });

    expect(repository.listByFileId).toHaveBeenCalledExactlyOnceWith({
      fileId: FILE_DB_ID,
      cursor: {
        recipientEmail: 'before@example.com',
        grantDbId: 5,
      },
      limit: 2,
    });
    expect(result.items.map((share) => share.recipientEmail)).toEqual(['first@example.com']);
    expect(result.page.hasMore).toBe(true);
    expect(result.page.nextCursor).not.toBeNull();
    expect(decodeFileGrantListCursor(result.page.nextCursor!, CURSOR_CODEC)).toStrictEqual({
      v: 1,
      filePublicId: FILE_ID,
      recipientEmail: 'first@example.com',
      grantDbId: 10,
    });
  });

  it('rejects a cursor issued for another file before authorization', async () => {
    const cursor = encodeFileGrantListCursor(
      {
        v: 1,
        filePublicId: OTHER_FILE_ID,
        recipientEmail: 'recipient@example.com',
        grantDbId: 10,
      },
      CURSOR_CODEC,
    );

    await expect(
      service.listFileShares(USER, FILE_ID, {
        cursor,
        limit: 50,
      }),
    ).rejects.toMatchObject({
      code: 'invalid_cursor',
    });

    expect(authorizationService.authorizeEntryByPublicId).not.toHaveBeenCalled();
    expect(repository.listByFileId).not.toHaveBeenCalled();
  });

  it('does not list grants when share visibility authorization is denied', async () => {
    const error = new AppError('entry_not_found');
    authorizationService.authorizeEntryByPublicId.mockRejectedValue(error);

    await expect(
      service.listFileShares(USER, FILE_ID, {
        cursor: null,
        limit: 50,
      }),
    ).rejects.toBe(error);

    expect(repository.listByFileId).not.toHaveBeenCalled();
  });

  it('authorizes, revokes a share, and records audit inside one transaction', async () => {
    const shareId = '30000000-0000-4000-8000-000000000001';
    repository.revoke.mockResolvedValue(
      makeGrant({
        id: 10,
        publicId: shareId,
        recipientEmail: 'recipient@example.com',
        permission: 'editor',
      }),
    );

    await service.revokeFileShare(USER, FILE_ID, shareId);

    expect(runSpy).toHaveBeenCalledOnce();
    expect(entryAuthorizer.authorizeForUpdate).toHaveBeenCalledExactlyOnceWith(
      {
        actorUserId: USER.id,
        entryPublicId: FILE_ID,
        actions: ['share:manage'],
      },
      tx,
    );
    expect(repository.revoke).toHaveBeenCalledExactlyOnceWith(
      {
        fileId: FILE_DB_ID,
        grantPublicId: shareId,
      },
      tx,
    );
    expect(auditRepository.record).toHaveBeenCalledExactlyOnceWith(
      {
        ownerId: USER.id,
        actorUserId: USER.id,
        entryId: FILE_DB_ID,
        entryNameSnapshot: 'document.txt',
        action: 'file.share_revoked',
        details: {
          shareId,
          recipientEmail: 'recipient@example.com',
          permission: 'editor',
          expiresAt: null,
        },
        occurredAt: NOW,
      },
      tx,
    );
  });

  it('skips audit recording when revoking an already missing share', async () => {
    const shareId = '30000000-0000-4000-8000-000000000001';
    repository.revoke.mockResolvedValue(null);

    await service.revokeFileShare(USER, FILE_ID, shareId);

    expect(auditRepository.record).not.toHaveBeenCalled();
  });

  it('updates a permission while preserving an omitted expiry and records audit', async () => {
    const shareId = '30000000-0000-4000-8000-000000000001';
    const expiresAt = new Date('2026-08-10T10:00:00.000Z');
    const previous = makeGrant({
      id: 10,
      publicId: shareId,
      recipientEmail: 'recipient@example.com',
      permission: 'viewer',
      expiresAt,
    });
    const updated = {
      ...previous,
      permission: 'editor' as const,
    };
    repository.update.mockResolvedValue({ previous, updated });

    const result = await service.updateFileShare(USER, FILE_ID, shareId, {
      permission: 'editor',
    });

    expect(entryAuthorizer.authorizeForUpdate).toHaveBeenCalledExactlyOnceWith(
      {
        actorUserId: USER.id,
        entryPublicId: FILE_ID,
        actions: ['share:manage'],
      },
      tx,
    );
    expect(repository.update).toHaveBeenCalledExactlyOnceWith(
      {
        fileId: FILE_DB_ID,
        grantPublicId: shareId,
        permission: 'editor',
        expiresAt: undefined,
        updatedAt: NOW,
      },
      tx,
    );
    expect(auditRepository.record).toHaveBeenCalledExactlyOnceWith(
      {
        ownerId: USER.id,
        actorUserId: USER.id,
        entryId: FILE_DB_ID,
        entryNameSnapshot: 'document.txt',
        action: 'file.share_updated',
        details: {
          shareId,
          recipientEmail: 'recipient@example.com',
          previousPermission: 'viewer',
          newPermission: 'editor',
          previousExpiresAt: expiresAt.toISOString(),
          newExpiresAt: expiresAt.toISOString(),
        },
        occurredAt: NOW,
      },
      tx,
    );
    expect(result).toStrictEqual({
      shareId,
      recipientEmail: 'recipient@example.com',
      permission: 'editor',
      expiresAt: expiresAt.toISOString(),
    });
  });

  it('skips audit recording when updating a share changes neither permission nor expiry', async () => {
    const shareId = '30000000-0000-4000-8000-000000000001';
    const grant = makeGrant({
      id: 10,
      publicId: shareId,
      recipientEmail: 'recipient@example.com',
      permission: 'viewer',
      expiresAt: null,
    });
    repository.update.mockResolvedValue({ previous: grant, updated: grant });

    await service.updateFileShare(USER, FILE_ID, shareId, {
      permission: 'viewer',
    });

    expect(auditRepository.record).not.toHaveBeenCalled();
  });

  it('forwards a null expiry to clear it', async () => {
    const shareId = '30000000-0000-4000-8000-000000000001';
    const previous = makeGrant({
      id: 10,
      publicId: shareId,
      recipientEmail: 'recipient@example.com',
      expiresAt: new Date('2026-08-10T10:00:00.000Z'),
    });
    const updated = { ...previous, expiresAt: null };
    repository.update.mockResolvedValue({ previous, updated });

    const result = await service.updateFileShare(USER, FILE_ID, shareId, {
      expiresAt: null,
    });

    expect(repository.update).toHaveBeenCalledExactlyOnceWith(
      {
        fileId: FILE_DB_ID,
        grantPublicId: shareId,
        permission: undefined,
        expiresAt: null,
        updatedAt: NOW,
      },
      tx,
    );
    expect(result.expiresAt).toBeNull();
    expect(auditRepository.record).toHaveBeenCalledOnce();
  });

  it.each([
    ['equal to the current time', NOW],
    ['before the current time', new Date(NOW.getTime() - 1)],
  ])(
    'authorizes first and rejects an updated expiry %s before calling the repository',
    async (_case, expiresAt) => {
      await expect(
        service.updateFileShare(USER, FILE_ID, '30000000-0000-4000-8000-000000000001', {
          expiresAt,
        }),
      ).rejects.toMatchObject({
        code: 'invalid_grant_expiry',
      });

      expect(entryAuthorizer.authorizeForUpdate).toHaveBeenCalledExactlyOnceWith(
        {
          actorUserId: USER.id,
          entryPublicId: FILE_ID,
          actions: ['share:manage'],
        },
        tx,
      );
      expect(repository.update).not.toHaveBeenCalled();
    },
  );

  it('denies updateFileShare with authorization error even when expiresAt is in the past', async () => {
    const error = new AppError('entry_not_found');
    entryAuthorizer.authorizeForUpdate.mockRejectedValue(error);

    await expect(
      service.updateFileShare(USER, FILE_ID, '30000000-0000-4000-8000-000000000001', {
        expiresAt: new Date(NOW.getTime() - 1),
      }),
    ).rejects.toBe(error);

    expect(repository.update).not.toHaveBeenCalled();
  });

  it('reports a missing file share returned by the repository', async () => {
    repository.update.mockResolvedValue(null);

    await expect(
      service.updateFileShare(USER, FILE_ID, '30000000-0000-4000-8000-000000000001', {
        permission: 'editor',
      }),
    ).rejects.toMatchObject({
      code: 'file_share_not_found',
    });
    expect(auditRepository.record).not.toHaveBeenCalled();
  });

  it('maps an active shared file and its viewer capabilities', async () => {
    const expiresAt = new Date('2026-08-10T10:00:00.000Z');
    repository.listSharedFiles.mockResolvedValue([
      makeSharedFileRecord({
        grant: {
          permission: 'viewer',
          expiresAt,
        },
      }),
    ]);

    const result = await service.listSharedFiles(USER, {
      cursor: null,
      limit: 50,
    });

    expect(repository.listSharedFiles).toHaveBeenCalledExactlyOnceWith({
      recipientUserId: USER.id,
      listedAt: NOW,
      cursor: null,
      limit: 51,
    });
    expect(result).toStrictEqual({
      items: [
        {
          kind: 'file',
          id: FILE_ID,
          name: 'Shared file.txt',
          contentType: 'text/plain',
          sizeBytes: 512,
          updatedAt: '2026-07-31T12:00:00.000Z',
          owner: {
            email: 'other-owner@example.com',
            firstName: 'Other',
            lastName: 'Owner',
          },
          expiresAt: expiresAt.toISOString(),
          access: {
            accessLevel: 'viewer',
            capabilities: {
              download: true,
              rename: false,
              replaceContent: false,
              move: false,
              delete: false,
              manageSharing: false,
            },
          },
        },
      ],
      page: {
        limit: 50,
        hasMore: false,
        nextCursor: null,
      },
    });
  });

  it('overfetches shared files and encodes the last returned record in the next cursor', async () => {
    const requestCursor = encodeSharedFileListCursor(
      {
        v: 1,
        sortName: 'before.txt',
        entryId: 40,
      },
      CURSOR_CODEC,
      'shared-with-me-list',
    );
    repository.listSharedFiles.mockResolvedValue([
      makeSharedFileRecord({
        grant: {
          permission: 'editor',
          expiresAt: null,
        },
        cursor: {
          sortName: 'shared file.txt',
          entryId: 42,
        },
      }),
      makeSharedFileRecord({
        file: {
          id: OTHER_FILE_ID,
          name: 'Second file.txt',
          contentType: 'text/plain',
          sizeBytes: 128,
          updatedAt: NOW,
        },
        cursor: {
          sortName: 'second file.txt',
          entryId: 43,
        },
      }),
    ]);

    const result = await service.listSharedFiles(USER, {
      cursor: requestCursor,
      limit: 1,
    });

    expect(repository.listSharedFiles).toHaveBeenCalledExactlyOnceWith({
      recipientUserId: USER.id,
      listedAt: NOW,
      cursor: {
        v: 1,
        sortName: 'before.txt',
        entryId: 40,
      },
      limit: 2,
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.access).toStrictEqual({
      accessLevel: 'editor',
      capabilities: {
        download: true,
        rename: true,
        replaceContent: true,
        move: false,
        delete: false,
        manageSharing: false,
      },
    });
    expect(result.page.hasMore).toBe(true);
    expect(result.page.nextCursor).not.toBeNull();
    expect(
      decodeSharedFileListCursor(result.page.nextCursor!, CURSOR_CODEC, 'shared-with-me-list'),
    ).toStrictEqual({
      v: 1,
      sortName: 'shared file.txt',
      entryId: 42,
    });

    // Reject replaying a shared-with-me cursor against shared-by-me
    await expect(
      service.listSharedByMeFiles(USER, {
        cursor: result.page.nextCursor!,
        limit: 1,
      }),
    ).rejects.toMatchObject({ code: 'invalid_cursor' });
  });

  it('rejects an invalid shared-file cursor before querying the repository', async () => {
    await expect(
      service.listSharedFiles(USER, {
        cursor: 'not-a-valid-cursor',
        limit: 50,
      }),
    ).rejects.toMatchObject({
      code: 'invalid_cursor',
    });

    expect(repository.listSharedFiles).not.toHaveBeenCalled();
  });
});

function makeAuthorizedFile(): AuthorizedEntry {
  return {
    entry: {
      id: FILE_DB_ID,
      publicId: FILE_ID,
      ownerId: USER.id,
      parentId: null,
      kind: 'file',
      name: 'document.txt',
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
    },
    context: {
      scope: 'entry',
      actor: { userId: USER.id },
      resource: {
        id: FILE_DB_ID,
        ownerId: USER.id,
        kind: 'file',
        deletedAt: null,
      },
      relationship: { grant: null },
      environment: { now: NOW },
    },
  };
}

function makeGrant(
  overrides: Pick<FileGrant, 'id' | 'publicId' | 'recipientEmail'> & Partial<FileGrant>,
): FileGrant {
  const { id, publicId, recipientEmail, ...optionalOverrides } = overrides;

  return {
    id,
    publicId,
    fileId: FILE_DB_ID,
    recipientUserId: null,
    recipientEmail,
    createdByUserId: USER.id,
    permission: 'viewer',
    expiresAt: null,
    activationDeadline: new Date('2026-08-03T10:00:00.000Z'),
    createdAt: NOW,
    updatedAt: NOW,
    ...optionalOverrides,
  };
}

function makeSharedFileRecord(overrides: Partial<SharedFileRecord> = {}): SharedFileRecord {
  return {
    file: {
      id: FILE_ID,
      name: 'Shared file.txt',
      contentType: 'text/plain',
      sizeBytes: 512,
      updatedAt: new Date('2026-07-31T12:00:00.000Z'),
    },
    owner: {
      id: 2,
      email: 'other-owner@example.com',
      firstName: 'Other',
      lastName: 'Owner',
    },
    grant: {
      permission: 'viewer',
      expiresAt: null,
    },
    cursor: {
      sortName: 'shared file.txt',
      entryId: FILE_DB_ID,
    },
    ...overrides,
  };
}
