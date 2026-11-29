import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { beforeAll, beforeEach, afterAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { AuditRepository } from '../../../src/audit/audit-repository.js';
import { PostgresAuditRepository } from '../../../src/audit/postgres-audit-repository.js';
import {
  auditEvents,
  entries,
  fileGrants,
  files,
  objectDeletionJobs,
  uploadIntents,
  users,
} from '../../../src/db/schema.js';
import { AuthorizationService } from '../../../src/authorization/authorization-service.js';
import { PostgresEntryAuthorizer } from '../../../src/authorization/postgres-entry-authorizer.js';
import { createDatabase, type Database } from '../../../src/db/db-client.js';
import { DrizzleUnitOfWork } from '../../../src/db/unit-of-work.js';
import { computeCompositeSha256 } from '../../../src/shared/utils/sha256-convert.js';
import type { ObjectMetadata, ObjectStorage } from '../../../src/storage/object-storage.js';
import { PostgresIntentRepository } from '../../../src/upload/postgres-intent-repository.js';
import type {
  SaveReplacementUploadIntentCommand,
  SaveUploadIntentCommand,
} from '../../../src/upload/upload-intent-repository.js';
import type { UploadIntentInput } from '../../../src/upload/upload-intent.js';
import { UploadService } from '../../../src/upload/upload-service.js';
import { SINGLE_PART_MAX_BYTES } from '../../../src/upload/upload-sizing.js';
import type { User } from '../../../src/user/user.js';
import { createTestAuthorizationPolicy } from '../../helpers/test-authorization-policy.js';

const OWNER_ISSUER = 'https://issuer.example.test/realms/zero-vault';
const EXPECTED_SHA256 = 'a'.repeat(64);

describe('PostgresIntentRepository and UploadService transactions', () => {
  let container: StartedPostgreSqlContainer;
  let database: Database;
  let closeDatabase: () => Promise<void>;
  let unitOfWork: DrizzleUnitOfWork;
  let entryAuthorizer: PostgresEntryAuthorizer;
  let auditRepository: PostgresAuditRepository;
  let repository: PostgresIntentRepository;
  let uploadService: UploadService;
  const uploadedObjects = new Map<string, ObjectMetadata>();

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine')
      .withDatabase('zero_vault_test')
      .withUsername('test')
      .withPassword('test')
      .start();

    const dbHandle = createDatabase({ connectionString: container.getConnectionUri() });
    database = dbHandle.db;
    closeDatabase = dbHandle.close;
    const authorizationService = new AuthorizationService(createTestAuthorizationPolicy());
    unitOfWork = new DrizzleUnitOfWork(database);
    entryAuthorizer = new PostgresEntryAuthorizer(authorizationService);
    auditRepository = new PostgresAuditRepository(database);
    repository = new PostgresIntentRepository(database);
    uploadService = new UploadService(
      unitOfWork,
      entryAuthorizer,
      createInMemoryStorage(uploadedObjects),
      repository,
      auditRepository,
    );

    await migrate(database, {
      migrationsFolder: path.resolve(process.cwd(), 'drizzle'),
    });
  });

  beforeEach(async () => {
    uploadedObjects.clear();
    await database.delete(auditEvents);
    await database.delete(objectDeletionJobs);
    await database.delete(uploadIntents);
    await database.delete(fileGrants);
    await database.delete(files);
    await database.delete(entries);
    await database.delete(users);
  });

  afterAll(async () => {
    await closeDatabase();
    await container.stop();
  });

  it('precheck rejects an active case-insensitive sibling name in root', async () => {
    const user = await createUser();

    await database.insert(entries).values({
      ownerId: user.id,
      parentId: null,
      kind: 'folder',
      name: 'Report.PDF',
    });

    await expect(
      uploadService.createUpload(user, {
        parentFolderId: null,
        fileName: 'report.pdf',
        contentType: 'application/pdf',
        size: 12,
        sha256: EXPECTED_SHA256,
      }),
    ).rejects.toMatchObject({ code: 'duplicate_entry_name' });
  });

  it('precheck ignores a soft-deleted sibling', async () => {
    const user = await createUser();

    await database.insert(entries).values({
      ownerId: user.id,
      parentId: null,
      kind: 'file',
      name: 'report.pdf',
      deletedAt: new Date(),
    });

    await expect(
      uploadService.createUpload(user, {
        parentFolderId: null,
        fileName: 'REPORT.PDF',
        contentType: 'application/pdf',
        size: 12,
        sha256: EXPECTED_SHA256,
      }),
    ).resolves.toMatchObject({
      uploadUrl: 'https://storage.example.test/upload',
    });
  });

  it('supersedes a duplicate create completion, queues object deletion, and leaves no partial file', async () => {
    const user = await createUser();

    await database.insert(entries).values({
      ownerId: user.id,
      parentId: null,
      kind: 'folder',
      name: 'Report.PDF',
    });

    const intent = makeIntent(user.id, 'report.pdf');
    await saveCreateIntent(intent);

    await expect(uploadService.completeUpload(user, intent.upload.uploadId)).rejects.toMatchObject({
      code: 'duplicate_entry_name',
    });
    await expect(uploadService.completeUpload(user, intent.upload.uploadId)).rejects.toMatchObject({
      code: 'duplicate_entry_name',
    });

    const [storedIntent] = await database
      .select()
      .from(uploadIntents)
      .where(eq(uploadIntents.uploadId, intent.upload.uploadId));
    const deletionJobs = await database.select().from(objectDeletionJobs);

    expect(storedIntent).toMatchObject({
      status: 'superseded',
      fileId: null,
      completedAt: null,
    });
    expect(deletionJobs).toHaveLength(1);
    expect(deletionJobs[0]).toMatchObject({
      objectKey: intent.upload.objectKey,
      reason: 'superseded_upload',
    });

    const storedEntries = await database.select().from(entries).where(eq(entries.ownerId, user.id));
    const storedFiles = await database.select().from(files);

    expect(storedEntries).toHaveLength(1);
    expect(storedFiles).toHaveLength(0);
    expect(await database.select().from(auditEvents)).toHaveLength(0);
  });

  it('rolls back file creation and intent completion when audit recording fails', async () => {
    const user = await createUser();
    const intent = makeIntent(user.id, 'report.pdf');
    await saveCreateIntent(intent);

    const failingAuditRepo: AuditRepository = {
      record: () => Promise.reject(new Error('audit write failed')),
      listEvents: () => Promise.resolve([]),
      getStatistics: () =>
        Promise.resolve({ total: 0, entryChanges: 0, downloadRequests: 0, sharingChanges: 0 }),
    };
    const serviceWithFailingAudit = new UploadService(
      unitOfWork,
      entryAuthorizer,
      createInMemoryStorage(uploadedObjects),
      repository,
      failingAuditRepo,
    );

    await expect(
      serviceWithFailingAudit.completeUpload(user, intent.upload.uploadId),
    ).rejects.toThrow('audit write failed');

    const [storedIntent] = await database
      .select()
      .from(uploadIntents)
      .where(eq(uploadIntents.uploadId, intent.upload.uploadId));
    expect(storedIntent).toMatchObject({
      status: 'pending',
      fileId: null,
      completedAt: null,
    });
    expect(await database.select().from(entries)).toHaveLength(0);
    expect(await database.select().from(files)).toHaveLength(0);
  });

  it('allows only one of two concurrent completions with the same target name', async () => {
    const user = await createUser();
    const firstIntent = makeIntent(user.id, 'report.pdf');
    const secondIntent = makeIntent(user.id, 'REPORT.PDF');

    await saveCreateIntent(firstIntent);
    await saveCreateIntent(secondIntent);

    const results = await Promise.allSettled([
      uploadService.completeUpload(user, firstIntent.upload.uploadId),
      uploadService.completeUpload(user, secondIntent.upload.uploadId),
    ]);

    expect(results.map((result) => result.status).sort()).toStrictEqual(['fulfilled', 'rejected']);

    const successfulResult = results.find((result) => result.status === 'fulfilled');
    const failedResult = results.find((result) => result.status === 'rejected');

    expect(successfulResult).toMatchObject({
      value: { kind: 'file' },
    });
    expect(failedResult).toMatchObject({
      reason: {
        code: 'duplicate_entry_name',
      },
    });

    const storedEntries = await database.select().from(entries).where(eq(entries.ownerId, user.id));
    const storedFiles = await database.select().from(files);
    const storedIntents = await database
      .select({ status: uploadIntents.status, objectKey: uploadIntents.objectKey })
      .from(uploadIntents);
    const deletionJobs = await database.select().from(objectDeletionJobs);
    const supersededIntent = storedIntents.find((intent) => intent.status === 'superseded');

    expect(storedEntries).toHaveLength(1);
    expect(storedFiles).toHaveLength(1);
    expect(storedIntents.map((intent) => intent.status).sort()).toStrictEqual([
      'completed',
      'superseded',
    ]);
    expect(deletionJobs).toHaveLength(1);
    expect(deletionJobs[0]).toMatchObject({
      objectKey: supersededIntent?.objectKey,
      reason: 'superseded_upload',
    });
    expect(await database.select().from(auditEvents)).toHaveLength(1);
  });

  it('returns the same file when an upload is completed more than once without duplicating audit', async () => {
    const user = await createUser();
    const intent = makeIntent(user.id, 'report.pdf');
    await saveCreateIntent(intent);

    const firstResult = await uploadService.completeUpload(user, intent.upload.uploadId);
    const secondResult = await uploadService.completeUpload(user, intent.upload.uploadId);

    expect(secondResult).toStrictEqual(firstResult);

    const storedEntries = await database.select().from(entries).where(eq(entries.ownerId, user.id));
    const storedFiles = await database.select().from(files);
    const [storedIntent] = await database
      .select()
      .from(uploadIntents)
      .where(eq(uploadIntents.uploadId, intent.upload.uploadId));

    expect(storedEntries).toHaveLength(1);
    expect(storedFiles).toHaveLength(1);
    expect(storedIntent).toMatchObject({
      status: 'completed',
      fileId: storedEntries[0]?.id,
    });
    expect(await database.select().from(auditEvents)).toHaveLength(1);
  });

  it('does not complete an upload after its target folder is deleted', async () => {
    const user = await createUser();
    const [folder] = await database
      .insert(entries)
      .values({
        ownerId: user.id,
        parentId: null,
        kind: 'folder',
        name: 'Target folder',
      })
      .returning();

    if (!folder) {
      throw new Error('Failed to create target folder');
    }

    const intent = makeIntent(user.id, 'report.pdf', folder.id);
    await saveCreateIntent(intent);
    await database.update(entries).set({ deletedAt: new Date() }).where(eq(entries.id, folder.id));

    await expect(uploadService.completeUpload(user, intent.upload.uploadId)).rejects.toMatchObject({
      code: 'folder_not_found',
    });

    const [storedIntent] = await database
      .select()
      .from(uploadIntents)
      .where(eq(uploadIntents.uploadId, intent.upload.uploadId));
    const storedFiles = await database.select().from(files);
    const storedFileEntries = await database.select().from(entries).where(eq(entries.kind, 'file'));

    expect(storedIntent).toMatchObject({
      status: 'pending',
      fileId: null,
      targetParentId: folder.id,
      completedAt: null,
    });
    expect(storedFileEntries).toHaveLength(0);
    expect(storedFiles).toHaveLength(0);
    expect(await database.select().from(auditEvents)).toHaveLength(0);
  });

  it('replaces file content without changing the entry identity and queues the old object', async () => {
    const user = await createUser();
    const target = await createFile(user.id, {
      name: 'report.pdf',
      objectKey: 'objects/original',
      contentType: 'application/pdf',
      sizeBytes: 12,
      sha256: EXPECTED_SHA256,
    });
    const replacement = makeReplacementIntent(user.id, target.entry.id, {
      objectKey: 'objects/replacement',
      contentType: 'text/plain',
      expectedSizeBytes: 24,
      expectedSha256: 'b'.repeat(64),
    });

    await saveReplaceIntent(replacement);
    const firstResult = await uploadService.completeUpload(user, replacement.upload.uploadId);
    const secondResult = await uploadService.completeUpload(user, replacement.upload.uploadId);

    expect(firstResult).toMatchObject({
      kind: 'file',
      id: target.entry.publicId,
      name: 'report.pdf',
      contentType: 'text/plain',
      sizeBytes: 24,
    });
    expect(secondResult).toStrictEqual(firstResult);

    const [storedEntry] = await database
      .select()
      .from(entries)
      .where(eq(entries.id, target.entry.id));
    const [storedFile] = await database
      .select()
      .from(files)
      .where(eq(files.entryId, target.entry.id));
    const [storedIntent] = await database
      .select()
      .from(uploadIntents)
      .where(eq(uploadIntents.uploadId, replacement.upload.uploadId));
    const deletionJobs = await database.select().from(objectDeletionJobs);
    const events = await database.select().from(auditEvents);

    expect(storedEntry).toMatchObject({
      id: target.entry.id,
      publicId: target.entry.publicId,
      name: 'report.pdf',
    });
    expect(storedFile).toMatchObject({
      entryId: target.entry.id,
      objectKey: 'objects/replacement',
      contentType: 'text/plain',
      sizeBytes: 24,
      sha256: 'b'.repeat(64),
      contentVersion: 2,
    });
    expect(storedIntent).toMatchObject({
      status: 'completed',
      operation: 'replace',
      fileId: target.entry.id,
      targetFileId: target.entry.id,
      expectedContentVersion: 1,
    });
    expect(deletionJobs).toHaveLength(1);
    expect(deletionJobs[0]).toMatchObject({
      objectKey: 'objects/original',
      reason: 'replaced_file',
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      ownerId: user.id,
      actorUserId: user.id,
      entryId: target.entry.id,
      action: 'file.content_replaced',
    });
  });

  it('rolls back file replacement, intent completion, and object deletion enqueue when audit recording fails', async () => {
    const user = await createUser();
    const target = await createFile(user.id, {
      name: 'report.pdf',
      objectKey: 'objects/original',
      contentType: 'application/pdf',
      sizeBytes: 12,
      sha256: EXPECTED_SHA256,
    });
    const originalUpdatedAt = target.entry.updatedAt;
    const replacement = makeReplacementIntent(user.id, target.entry.id, {
      objectKey: 'objects/replacement',
      contentType: 'text/plain',
      expectedSizeBytes: 24,
      expectedSha256: 'b'.repeat(64),
    });

    await saveReplaceIntent(replacement);

    const failingAuditRepo: AuditRepository = {
      record: () => Promise.reject(new Error('audit write failed')),
      listEvents: () => Promise.resolve([]),
      getStatistics: () =>
        Promise.resolve({ total: 0, entryChanges: 0, downloadRequests: 0, sharingChanges: 0 }),
    };
    const serviceWithFailingAudit = new UploadService(
      unitOfWork,
      entryAuthorizer,
      createInMemoryStorage(uploadedObjects),
      repository,
      failingAuditRepo,
    );

    await expect(
      serviceWithFailingAudit.completeUpload(user, replacement.upload.uploadId),
    ).rejects.toThrow('audit write failed');

    const [storedEntry] = await database
      .select()
      .from(entries)
      .where(eq(entries.id, target.entry.id));
    const [storedFile] = await database
      .select()
      .from(files)
      .where(eq(files.entryId, target.entry.id));
    const [storedIntent] = await database
      .select()
      .from(uploadIntents)
      .where(eq(uploadIntents.uploadId, replacement.upload.uploadId));

    expect(storedEntry?.updatedAt).toEqual(originalUpdatedAt);
    expect(storedFile).toMatchObject({
      objectKey: 'objects/original',
      contentType: 'application/pdf',
      sizeBytes: 12,
      sha256: EXPECTED_SHA256,
      contentVersion: 1,
    });
    expect(storedIntent).toMatchObject({
      status: 'pending',
      fileId: null,
      completedAt: null,
    });
    expect(await database.select().from(objectDeletionJobs)).toHaveLength(0);
    expect(await database.select().from(auditEvents)).toHaveLength(0);
  });

  it('supersedes a stale replacement and queues only its unused uploaded object', async () => {
    const user = await createUser();
    const target = await createFile(user.id, {
      name: 'report.pdf',
      objectKey: 'objects/original',
    });
    const first = makeReplacementIntent(user.id, target.entry.id, {
      objectKey: 'objects/first-replacement',
    });
    const stale = makeReplacementIntent(user.id, target.entry.id, {
      objectKey: 'objects/stale-replacement',
    });

    await saveReplaceIntent(first);
    await saveReplaceIntent(stale);
    await expect(uploadService.completeUpload(user, first.upload.uploadId)).resolves.toMatchObject({
      kind: 'file',
    });
    await expect(uploadService.completeUpload(user, stale.upload.uploadId)).rejects.toMatchObject({
      code: 'replacement_conflict',
    });
    await expect(uploadService.completeUpload(user, stale.upload.uploadId)).rejects.toMatchObject({
      code: 'replacement_conflict',
    });

    const [storedFile] = await database
      .select()
      .from(files)
      .where(eq(files.entryId, target.entry.id));
    const [staleIntent] = await database
      .select()
      .from(uploadIntents)
      .where(eq(uploadIntents.uploadId, stale.upload.uploadId));
    const deletionJobs = await database.select().from(objectDeletionJobs);

    expect(storedFile).toMatchObject({
      objectKey: 'objects/first-replacement',
      contentVersion: 2,
    });
    expect(staleIntent).toMatchObject({
      status: 'superseded',
      fileId: null,
      completedAt: null,
    });
    expect(deletionJobs).toHaveLength(2);
    expect(deletionJobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          objectKey: 'objects/original',
          reason: 'replaced_file',
        }),
        expect.objectContaining({
          objectKey: 'objects/stale-replacement',
          reason: 'superseded_upload',
        }),
      ]),
    );
  });

  it('does not complete an editor replacement after its grant is revoked', async () => {
    const owner = await createUser();
    const editor = await createUser();
    const target = await createFile(owner.id, {
      name: 'shared.pdf',
      objectKey: 'objects/shared-original',
    });

    await database.insert(fileGrants).values({
      fileId: target.entry.id,
      recipientUserId: editor.id,
      recipientEmail: editor.email,
      createdByUserId: owner.id,
      permission: 'editor',
    });

    const replacement = makeReplacementIntent(editor.id, target.entry.id, {
      objectKey: 'objects/editor-replacement',
    });
    await saveReplaceIntent(replacement);
    await database.delete(fileGrants).where(eq(fileGrants.fileId, target.entry.id));

    await expect(
      uploadService.completeUpload(editor, replacement.upload.uploadId),
    ).rejects.toMatchObject({ code: 'entry_not_found' });

    const [storedFile] = await database
      .select()
      .from(files)
      .where(eq(files.entryId, target.entry.id));
    const [storedIntent] = await database
      .select()
      .from(uploadIntents)
      .where(eq(uploadIntents.uploadId, replacement.upload.uploadId));

    expect(storedFile).toMatchObject({
      objectKey: 'objects/shared-original',
      contentVersion: 1,
    });
    expect(storedIntent).toMatchObject({ status: 'pending' });
    expect(await database.select().from(objectDeletionJobs)).toHaveLength(0);
    expect(await database.select().from(auditEvents)).toHaveLength(0);
  });

  it('returns a completed replacement only while the creator can still read the file', async () => {
    const owner = await createUser();
    const editor = await createUser();
    const target = await createFile(owner.id, {
      name: 'shared.pdf',
      objectKey: 'objects/shared-original',
    });
    const grantCreatedAt = new Date(Date.now() - 60_000);
    await database.insert(fileGrants).values({
      fileId: target.entry.id,
      recipientUserId: editor.id,
      recipientEmail: editor.email,
      createdByUserId: owner.id,
      permission: 'editor',
      createdAt: grantCreatedAt,
    });

    const replacement = makeReplacementIntent(editor.id, target.entry.id);
    await saveReplaceIntent(replacement);
    const uploadId = replacement.upload.uploadId;
    const completed = await uploadService.completeUpload(editor, uploadId);

    const matchesGrant = eq(fileGrants.fileId, target.entry.id);
    const matchesEntry = eq(entries.id, target.entry.id);
    await database.update(fileGrants).set({ permission: 'viewer' }).where(matchesGrant);
    await database.update(entries).set({ name: 'current.pdf' }).where(matchesEntry);
    await expect(uploadService.completeUpload(editor, uploadId)).resolves.toStrictEqual({
      ...completed,
      name: 'current.pdf',
    });

    const expiresAt = new Date(grantCreatedAt.getTime() + 30_000);
    await database.update(fileGrants).set({ expiresAt }).where(matchesGrant);
    await expect(uploadService.completeUpload(editor, uploadId)).rejects.toMatchObject({
      code: 'entry_not_found',
    });
    await database.update(fileGrants).set({ expiresAt: null }).where(matchesGrant);

    await database.update(entries).set({ deletedAt: new Date() }).where(matchesEntry);
    await expect(uploadService.completeUpload(editor, uploadId)).rejects.toMatchObject({
      code: 'entry_not_found',
    });
    await database.update(entries).set({ deletedAt: null }).where(matchesEntry);

    await database.delete(fileGrants).where(matchesGrant);
    await expect(uploadService.completeUpload(editor, uploadId)).rejects.toMatchObject({
      code: 'entry_not_found',
    });

    const [storedFile] = await database
      .select()
      .from(files)
      .where(eq(files.entryId, target.entry.id));
    expect(storedFile).toMatchObject({
      contentVersion: 2,
      objectKey: replacement.upload.objectKey,
    });
    expect(await database.select().from(auditEvents)).toMatchObject([
      { action: 'file.content_replaced', actorUserId: editor.id, entryId: target.entry.id },
    ]);
    expect(await database.select().from(objectDeletionJobs)).toMatchObject([
      { objectKey: target.file.objectKey, reason: 'replaced_file' },
    ]);
  });

  it('requires current write access for replacement part URLs and leaves abort available', async () => {
    const owner = await createUser();
    const editor = await createUser();
    const target = await createFile(owner.id, {
      name: 'shared.pdf',
      objectKey: 'objects/shared-original',
    });
    await database.insert(fileGrants).values({
      fileId: target.entry.id,
      recipientUserId: editor.id,
      recipientEmail: editor.email,
      createdByUserId: owner.id,
      permission: 'editor',
    });
    const { uploadId } = await uploadService.createReplacementUpload(
      editor,
      target.entry.publicId,
      {
        contentType: 'application/pdf',
        size: SINGLE_PART_MAX_BYTES + 42,
      },
    );
    const request = { parts: [{ partNumber: 1, sha256: EXPECTED_SHA256 }] };

    await expect(uploadService.presignParts(editor, uploadId, request)).resolves.toMatchObject({
      uploadId,
      parts: [{ partNumber: 1, uploadUrl: 'https://storage.example.test/part' }],
    });

    const matchesGrant = eq(fileGrants.fileId, target.entry.id);
    await database.update(fileGrants).set({ permission: 'viewer' }).where(matchesGrant);
    await expect(uploadService.presignParts(editor, uploadId, request)).rejects.toMatchObject({
      code: 'authorization_denied',
    });

    await database.delete(fileGrants).where(matchesGrant);
    await expect(uploadService.presignParts(editor, uploadId, request)).rejects.toMatchObject({
      code: 'entry_not_found',
    });
    await uploadService.abortUpload(editor, uploadId);

    const [intent] = await database
      .select()
      .from(uploadIntents)
      .where(eq(uploadIntents.uploadId, uploadId));
    expect(intent).toMatchObject({ status: 'aborted' });
    expect(await database.select().from(objectDeletionJobs)).toMatchObject([
      { objectKey: intent?.objectKey, reason: 'aborted_upload' },
    ]);
    expect(await database.select().from(auditEvents)).toHaveLength(0);
  });

  it('completes a multipart create upload storing composite_sha256 and a multipart replace upload', async () => {
    const user = await createUser();
    const part1Sha = 'a'.repeat(64);
    const part2Sha = 'b'.repeat(64);
    const composite = computeCompositeSha256([part1Sha, part2Sha]);
    const totalSize = SINGLE_PART_MAX_BYTES + 42;

    const created = await uploadService.createUpload(user, {
      parentFolderId: null,
      fileName: 'big.bin',
      contentType: 'application/octet-stream',
      size: totalSize,
    });
    expect(created.uploadMode).toBe('multipart');

    const [storedCreateIntent] = await database
      .select()
      .from(uploadIntents)
      .where(eq(uploadIntents.uploadId, created.uploadId));
    expect(storedCreateIntent).toMatchObject({
      uploadMode: 'multipart',
      checksumType: 'composite_sha256',
      expectedSha256: null,
      partCount: 2,
      s3UploadId: 'test-s3-upload-id',
    });

    uploadedObjects.set(storedCreateIntent!.objectKey, {
      objectKey: storedCreateIntent!.objectKey,
      sizeBytes: totalSize,
      contentType: 'application/octet-stream',
      checksum: { type: 'composite_sha256', value: composite },
    });

    const completedCreate = await uploadService.completeUpload(user, created.uploadId, {
      parts: [
        { partNumber: 1, etag: '"e1"', sha256: part1Sha },
        { partNumber: 2, etag: '"e2"', sha256: part2Sha },
      ],
    });
    expect(completedCreate.sizeBytes).toBe(totalSize);

    const [storedFile] = await database.select().from(files);
    expect(storedFile).toMatchObject({
      sizeBytes: totalSize,
      sha256: composite,
      checksumType: 'composite_sha256',
      contentVersion: 1,
    });

    // Replace with a 0-byte empty file (transitions from composite_sha256 back to full_sha256)
    const emptySha = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    const replaced = await uploadService.createReplacementUpload(user, completedCreate.id, {
      contentType: 'text/plain',
      size: 0,
      sha256: emptySha,
    });
    expect(replaced.uploadMode).toBe('single');

    const [storedReplaceIntent] = await database
      .select()
      .from(uploadIntents)
      .where(eq(uploadIntents.uploadId, replaced.uploadId));
    uploadedObjects.set(storedReplaceIntent!.objectKey, {
      objectKey: storedReplaceIntent!.objectKey,
      sizeBytes: 0,
      contentType: 'text/plain',
      checksum: { type: 'full_sha256', value: emptySha },
    });

    const completedReplace = await uploadService.completeUpload(user, replaced.uploadId);
    expect(completedReplace).toMatchObject({
      id: completedCreate.id,
      sizeBytes: 0,
      contentType: 'text/plain',
    });

    const [updatedFile] = await database.select().from(files);
    expect(updatedFile).toMatchObject({
      sizeBytes: 0,
      sha256: emptySha,
      checksumType: 'full_sha256',
      contentVersion: 2,
    });
  });

  it('aborts a pending multipart upload and enqueues an aborted_upload deletion job with s3UploadId', async () => {
    const user = await createUser();
    const created = await uploadService.createUpload(user, {
      parentFolderId: null,
      fileName: 'aborted.bin',
      contentType: 'application/octet-stream',
      size: SINGLE_PART_MAX_BYTES + 10,
    });

    await uploadService.abortUpload(user, created.uploadId);
    // Repeated abort is idempotent
    await expect(uploadService.abortUpload(user, created.uploadId)).resolves.toBeUndefined();

    const [storedIntent] = await database
      .select()
      .from(uploadIntents)
      .where(eq(uploadIntents.uploadId, created.uploadId));
    const [job] = await database.select().from(objectDeletionJobs);

    expect(storedIntent?.status).toBe('aborted');
    expect(job).toMatchObject({
      objectKey: storedIntent?.objectKey,
      s3UploadId: 'test-s3-upload-id',
      reason: 'aborted_upload',
    });

    await expect(uploadService.completeUpload(user, created.uploadId)).rejects.toMatchObject({
      code: 'upload_aborted',
    });
  });

  it('propagates s3UploadId when expiring pending multipart upload intents', async () => {
    const user = await createUser();
    const createdAt = new Date('2026-07-28T08:00:00.000Z');
    const objectKey = `integration-tests/${randomUUID()}`;
    await unitOfWork.run((tx) =>
      repository.save(
        {
          targetParentId: null,
          fileName: 'expired-multipart.bin',
          upload: {
            uploadId: randomUUID(),
            createdByUserId: user.id,
            objectKey,
            contentType: 'application/octet-stream',
            expectedSizeBytes: SINGLE_PART_MAX_BYTES + 10,
            expectedSha256: null,
            uploadMode: 'multipart',
            s3UploadId: 's3-expired-upload-1',
            partSizeBytes: SINGLE_PART_MAX_BYTES,
            partCount: 2,
            checksumType: 'composite_sha256',
            createdAt,
            uploadUrlExpiresAt: null,
            finalizeDeadline: new Date(createdAt.getTime() + 60_000),
          },
        },
        tx,
      ),
    );

    await expect(
      repository.expirePendingIntents({
        expiredAt: new Date(createdAt.getTime() + 120_000),
        limit: 100,
      }),
    ).resolves.toBe(1);

    const [job] = await database
      .select()
      .from(objectDeletionJobs)
      .where(eq(objectDeletionJobs.objectKey, objectKey));
    expect(job).toMatchObject({
      objectKey,
      s3UploadId: 's3-expired-upload-1',
      reason: 'expired_upload',
    });
  });

  it('auto-renames conflicting file uploads with and without extensions, including concurrent completions without double-renaming', async () => {
    const user = await createUser();
    await createFile(user.id, {
      name: 'Report.PDF',
      objectKey: `integration-tests/${randomUUID()}`,
    });
    await createFile(user.id, {
      name: 'README',
      objectKey: `integration-tests/${randomUUID()}`,
    });
    await database.insert(entries).values({
      ownerId: user.id,
      parentId: null,
      kind: 'folder',
      name: '.gitignore',
    });

    // Two concurrent presigns and completions for report.pdf must produce (1) and (2), never (1) (1)
    const [firstReport, secondReport, readmeUpload, dotfileUpload] = await Promise.all([
      uploadService.createUpload(user, {
        parentFolderId: null,
        fileName: 'report.pdf',
        contentType: 'application/pdf',
        size: 12,
        sha256: EXPECTED_SHA256,
        conflictStrategy: 'rename',
      }),
      uploadService.createUpload(user, {
        parentFolderId: null,
        fileName: 'report.pdf',
        contentType: 'application/pdf',
        size: 12,
        sha256: EXPECTED_SHA256,
        conflictStrategy: 'rename',
      }),
      uploadService.createUpload(user, {
        parentFolderId: null,
        fileName: 'README',
        contentType: 'text/plain',
        size: 12,
        sha256: EXPECTED_SHA256,
        conflictStrategy: 'rename',
      }),
      uploadService.createUpload(user, {
        parentFolderId: null,
        fileName: '.gitignore',
        contentType: 'text/plain',
        size: 12,
        sha256: EXPECTED_SHA256,
        conflictStrategy: 'rename',
      }),
    ]);

    for (const uploadId of [
      firstReport.uploadId,
      secondReport.uploadId,
      readmeUpload.uploadId,
      dotfileUpload.uploadId,
    ]) {
      const intent = await repository.findByUserAndUploadId(user.id, uploadId);
      uploadedObjects.set(intent!.objectKey, {
        objectKey: intent!.objectKey,
        sizeBytes: intent!.expectedSizeBytes,
        contentType: intent!.contentType,
        checksum: { type: 'full_sha256', value: EXPECTED_SHA256 },
      });
    }

    const [completedFirst, completedSecond, completedReadme, completedDotfile] = await Promise.all([
      uploadService.completeUpload(user, firstReport.uploadId),
      uploadService.completeUpload(user, secondReport.uploadId),
      uploadService.completeUpload(user, readmeUpload.uploadId),
      uploadService.completeUpload(user, dotfileUpload.uploadId),
    ]);

    expect([completedFirst.name, completedSecond.name].sort()).toStrictEqual([
      'report (1).pdf',
      'report (2).pdf',
    ]);
    expect(completedReadme.name).toBe('README (1)');
    expect(completedDotfile.name).toBe('.gitignore (1)');
  });

  it('does not let an abandoned pending rename intent reserve the original file name or create numbering gaps', async () => {
    const user = await createUser();

    // Abandoned pending upload that is never completed or aborted
    await uploadService.createUpload(user, {
      parentFolderId: null,
      fileName: 'notes.txt',
      contentType: 'text/plain',
      size: 12,
      sha256: EXPECTED_SHA256,
      conflictStrategy: 'rename',
    });

    const activeUpload = await uploadService.createUpload(user, {
      parentFolderId: null,
      fileName: 'notes.txt',
      contentType: 'text/plain',
      size: 12,
      sha256: EXPECTED_SHA256,
      conflictStrategy: 'rename',
    });

    const intent = await repository.findByUserAndUploadId(user.id, activeUpload.uploadId);
    uploadedObjects.set(intent!.objectKey, {
      objectKey: intent!.objectKey,
      sizeBytes: 12,
      contentType: 'text/plain',
      checksum: { type: 'full_sha256', value: EXPECTED_SHA256 },
    });

    const completed = await uploadService.completeUpload(user, activeUpload.uploadId);
    expect(completed.name).toBe('notes.txt');
  });

  it('auto-renames during completeUpload without double-suffixing when conflicts arrive before completion, including long extensions', async () => {
    const user = await createUser();
    const longExt = `.${'b'.repeat(490)}`;
    const longFileName = `a${longExt}`;

    await createFile(user.id, {
      name: longFileName,
      objectKey: `integration-tests/${randomUUID()}`,
    });

    const upload = await uploadService.createUpload(user, {
      parentFolderId: null,
      fileName: 'photo.jpg',
      contentType: 'image/jpeg',
      size: 12,
      sha256: EXPECTED_SHA256,
      conflictStrategy: 'rename',
    });
    const longExtUpload = await uploadService.createUpload(user, {
      parentFolderId: null,
      fileName: longFileName,
      contentType: 'application/octet-stream',
      size: 12,
      sha256: EXPECTED_SHA256,
      conflictStrategy: 'rename',
    });

    for (const uploadId of [upload.uploadId, longExtUpload.uploadId]) {
      const intent = await repository.findByUserAndUploadId(user.id, uploadId);
      expect(intent?.conflictStrategy).toBe('rename');
      uploadedObjects.set(intent!.objectKey, {
        objectKey: intent!.objectKey,
        sizeBytes: 12,
        contentType: intent!.contentType,
        checksum: { type: 'full_sha256', value: EXPECTED_SHA256 },
      });
    }

    // Simulate another request claiming 'photo.jpg', 'photo (1).jpg', and 'a (1).bbb...' before complete
    await createFile(user.id, {
      name: 'photo.jpg',
      objectKey: `integration-tests/${randomUUID()}`,
    });
    await createFile(user.id, {
      name: 'PHOTO (1).JPG',
      objectKey: `integration-tests/${randomUUID()}`,
    });
    await createFile(user.id, {
      name: `a (1)${longExt}`,
      objectKey: `integration-tests/${randomUUID()}`,
    });

    const completed = await uploadService.completeUpload(user, upload.uploadId);
    expect(completed.name).toBe('photo (2).jpg');

    const completedLongExt = await uploadService.completeUpload(user, longExtUpload.uploadId);
    expect(completedLongExt.name).toBe(`a (2)${longExt}`);

    const updatedIntent = await repository.findByUserAndUploadId(user.id, upload.uploadId);
    expect(updatedIntent?.status).toBe('completed');
    expect(updatedIntent?.fileName).toBe('photo (2).jpg');

    const auditRows = await database
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.ownerId, user.id));
    expect(auditRows.map((row) => row.entryNameSnapshot).sort()).toStrictEqual(
      [`a (2)${longExt}`, 'photo (2).jpg'].sort(),
    );
  });

  it('enforces storage quota across active files, active pending uploads, and replacement deltas while ignoring soft-deleted and expired items', async () => {
    const owner = await createUser();
    const editor = await createUser();
    const boundedUploadService = new UploadService(
      unitOfWork,
      entryAuthorizer,
      createInMemoryStorage(uploadedObjects),
      repository,
      auditRepository,
      {
        userStorageQuotaBytes: 100,
        maxPendingUploadIntentsPerUser: 20,
      },
    );

    // 40-byte active file
    const { entry: activeFile } = await createFile(owner.id, {
      name: 'active.bin',
      objectKey: `integration-tests/${randomUUID()}`,
      sizeBytes: 40,
    });

    // 500-byte soft-deleted file (must NOT count against quota)
    const { entry: deletedFile } = await createFile(owner.id, {
      name: 'deleted.bin',
      objectKey: `integration-tests/${randomUUID()}`,
      sizeBytes: 500,
    });
    await database
      .update(entries)
      .set({ deletedAt: new Date() })
      .where(eq(entries.id, deletedFile.id));

    // 500-byte expired-but-unswept pending intent (must NOT count against quota or pending limit)
    const pastCreated = new Date(Date.now() - 120_000);
    await database.insert(uploadIntents).values({
      uploadId: randomUUID(),
      createdByUserId: owner.id,
      fileName: 'expired-unswept.bin',
      objectKey: `integration-tests/${randomUUID()}`,
      contentType: 'application/octet-stream',
      expectedSizeBytes: 500,
      expectedSha256: EXPECTED_SHA256,
      status: 'pending',
      createdAt: pastCreated,
      uploadUrlExpiresAt: new Date(pastCreated.getTime() + 10_000),
      finalizeDeadline: new Date(pastCreated.getTime() + 60_000),
      operation: 'create',
    });

    // 30-byte active pending create intent -> reserved = 40 + 30 = 70 / 100
    await boundedUploadService.createUpload(owner, {
      parentFolderId: null,
      fileName: 'pending-1.bin',
      contentType: 'application/octet-stream',
      size: 30,
      sha256: EXPECTED_SHA256,
    });

    // 31-byte create intent would exceed 70 + 31 = 101 > 100
    await expect(
      boundedUploadService.createUpload(owner, {
        parentFolderId: null,
        fileName: 'too-big.bin',
        contentType: 'application/octet-stream',
        size: 31,
        sha256: EXPECTED_SHA256,
      }),
    ).rejects.toMatchObject({ code: 'storage_quota_exceeded' });

    // Grant editor access to owner's 40-byte file
    await database.insert(fileGrants).values({
      fileId: activeFile.id,
      recipientUserId: editor.id,
      recipientEmail: editor.email,
      createdByUserId: owner.id,
      permission: 'editor',
    });

    // Editor replaces 40-byte file with 60-byte file -> delta +20 -> reserved = 70 + 20 = 90 / 100 (allowed)
    await boundedUploadService.createReplacementUpload(editor, activeFile.publicId, {
      contentType: 'application/octet-stream',
      size: 60,
      sha256: EXPECTED_SHA256,
    });

    // Owner tries to upload 11 bytes -> reserved 90 + 11 = 101 > 100 (rejected because editor's replacement delta reserved 20 bytes)
    await expect(
      boundedUploadService.createUpload(owner, {
        parentFolderId: null,
        fileName: 'over-after-replace-delta.bin',
        contentType: 'application/octet-stream',
        size: 11,
        sha256: EXPECTED_SHA256,
      }),
    ).rejects.toMatchObject({ code: 'storage_quota_exceeded' });

    // Replacing 40-byte file with 35-byte file (delta 0) succeeds even with only 10 bytes left
    await expect(
      boundedUploadService.createReplacementUpload(owner, activeFile.publicId, {
        contentType: 'application/octet-stream',
        size: 35,
        sha256: EXPECTED_SHA256,
      }),
    ).resolves.toMatchObject({ uploadMode: 'single' });
  });

  it('serializes concurrent createUpload requests so storage quota and pending intent limits cannot be bypassed by races', async () => {
    const quotaUser = await createUser();
    const quotaService = new UploadService(
      unitOfWork,
      entryAuthorizer,
      createInMemoryStorage(uploadedObjects),
      repository,
      auditRepository,
      {
        userStorageQuotaBytes: 100,
        maxPendingUploadIntentsPerUser: 20,
      },
    );

    const quotaOutcomes = await Promise.allSettled([
      quotaService.createUpload(quotaUser, {
        parentFolderId: null,
        fileName: 'race-1.bin',
        contentType: 'application/octet-stream',
        size: 60,
        sha256: EXPECTED_SHA256,
      }),
      quotaService.createUpload(quotaUser, {
        parentFolderId: null,
        fileName: 'race-2.bin',
        contentType: 'application/octet-stream',
        size: 60,
        sha256: EXPECTED_SHA256,
      }),
      quotaService.createUpload(quotaUser, {
        parentFolderId: null,
        fileName: 'race-3.bin',
        contentType: 'application/octet-stream',
        size: 60,
        sha256: EXPECTED_SHA256,
      }),
    ]);

    const quotaFulfilled = quotaOutcomes.filter((outcome) => outcome.status === 'fulfilled');
    const quotaRejected = quotaOutcomes.filter(
      (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
    );
    expect(quotaFulfilled).toHaveLength(1);
    expect(quotaRejected).toHaveLength(2);
    for (const rejected of quotaRejected) {
      expect(rejected.reason).toMatchObject({ code: 'storage_quota_exceeded' });
    }

    const pendingUser = await createUser();
    const pendingLimitService = new UploadService(
      unitOfWork,
      entryAuthorizer,
      createInMemoryStorage(uploadedObjects),
      repository,
      auditRepository,
      {
        userStorageQuotaBytes: 10_000,
        maxPendingUploadIntentsPerUser: 3,
      },
    );

    const pendingOutcomes = await Promise.allSettled(
      Array.from({ length: 6 }, (_, index) =>
        pendingLimitService.createUpload(pendingUser, {
          parentFolderId: null,
          fileName: `pending-${index}.bin`,
          contentType: 'application/octet-stream',
          size: 10,
          sha256: EXPECTED_SHA256,
        }),
      ),
    );

    const pendingFulfilled = pendingOutcomes.filter((outcome) => outcome.status === 'fulfilled');
    const pendingRejected = pendingOutcomes.filter(
      (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
    );
    expect(pendingFulfilled).toHaveLength(3);
    expect(pendingRejected).toHaveLength(3);
    for (const rejected of pendingRejected) {
      expect(rejected.reason).toMatchObject({ code: 'upload_pending_limit_exceeded' });
    }
  });

  async function saveCreateIntent(command: SaveUploadIntentCommand): Promise<void> {
    uploadedObjects.set(command.upload.objectKey, {
      objectKey: command.upload.objectKey,
      sizeBytes: command.upload.expectedSizeBytes,
      contentType: command.upload.contentType,
      checksum: command.upload.expectedSha256
        ? { type: 'full_sha256', value: command.upload.expectedSha256 }
        : null,
    });
    await unitOfWork.run((tx) => repository.save(command, tx));
  }

  async function saveReplaceIntent(command: SaveReplacementUploadIntentCommand): Promise<void> {
    uploadedObjects.set(command.upload.objectKey, {
      objectKey: command.upload.objectKey,
      sizeBytes: command.upload.expectedSizeBytes,
      contentType: command.upload.contentType,
      checksum: command.upload.expectedSha256
        ? { type: 'full_sha256', value: command.upload.expectedSha256 }
        : null,
    });
    await unitOfWork.run((tx) => repository.saveReplacement(command, tx));
  }

  async function createUser(): Promise<User> {
    const [user] = await database
      .insert(users)
      .values({
        issuer: OWNER_ISSUER,
        subject: randomUUID(),
        email: `${randomUUID()}@example.com`,
        firstName: 'Test',
        lastName: 'User',
      })
      .returning();

    if (!user) {
      throw new Error('Failed to create integration test user');
    }

    return user;
  }

  async function createFile(
    ownerId: number,
    options: {
      name: string;
      objectKey: string;
      contentType?: string;
      sizeBytes?: number;
      sha256?: string;
    },
  ) {
    const [entry] = await database
      .insert(entries)
      .values({
        ownerId,
        parentId: null,
        kind: 'file',
        name: options.name,
      })
      .returning();

    if (!entry) {
      throw new Error('Failed to create integration test file entry');
    }

    const [file] = await database
      .insert(files)
      .values({
        entryId: entry.id,
        objectKey: options.objectKey,
        contentType: options.contentType ?? 'application/pdf',
        sizeBytes: options.sizeBytes ?? 12,
        sha256: options.sha256 ?? EXPECTED_SHA256,
      })
      .returning();

    if (!file) {
      throw new Error('Failed to create integration test file metadata');
    }

    return { entry, file };
  }
});

function createInMemoryStorage(objects: Map<string, ObjectMetadata>): ObjectStorage {
  return {
    createPresignedUploadUrl: () => Promise.resolve('https://storage.example.test/upload'),
    createMultipartUpload: () => Promise.resolve('test-s3-upload-id'),
    createPresignedUploadPartUrl: () => Promise.resolve('https://storage.example.test/part'),
    completeMultipartUpload: () => Promise.resolve({ compositeChecksum: null }),
    abortMultipartUpload: () => Promise.resolve(),
    createPresignedDownloadUrl: () => Promise.resolve('https://storage.example.test/download'),
    headObject: (objectKey) => {
      const metadata = objects.get(objectKey);
      if (!metadata) {
        return Promise.reject(new Error(`Missing test object ${objectKey}`));
      }
      return Promise.resolve(metadata);
    },
    deleteObject: () => Promise.resolve(),
    getObjectStream: () => Promise.reject(new Error('not implemented')),
    uploadObjectStream: () => Promise.resolve(),
  };
}

function makeIntent(
  userId: number,
  fileName: string,
  targetParentId: number | null = null,
): SaveUploadIntentCommand {
  const createdAt = new Date();
  const upload: UploadIntentInput = {
    uploadId: randomUUID(),
    createdByUserId: userId,
    objectKey: `integration-tests/${randomUUID()}`,
    contentType: 'application/pdf',
    expectedSizeBytes: 12,
    expectedSha256: EXPECTED_SHA256,
    uploadMode: 'single',
    s3UploadId: null,
    partSizeBytes: null,
    partCount: null,
    checksumType: 'full_sha256',
    createdAt,
    uploadUrlExpiresAt: new Date(createdAt.getTime() + 60_000),
    finalizeDeadline: new Date(createdAt.getTime() + 600_000),
  };

  return {
    upload,
    targetParentId,
    fileName,
  };
}

function makeReplacementIntent(
  userId: number,
  targetFileId: number,
  overrides: Partial<UploadIntentInput> = {},
): SaveReplacementUploadIntentCommand {
  const createdAt = new Date();

  return {
    targetFileId,
    upload: {
      uploadId: randomUUID(),
      createdByUserId: userId,
      objectKey: `integration-tests/${randomUUID()}`,
      contentType: 'application/pdf',
      expectedSizeBytes: 12,
      expectedSha256: EXPECTED_SHA256,
      uploadMode: 'single',
      s3UploadId: null,
      partSizeBytes: null,
      partCount: null,
      checksumType: 'full_sha256',
      createdAt,
      uploadUrlExpiresAt: new Date(createdAt.getTime() + 60_000),
      finalizeDeadline: new Date(createdAt.getTime() + 600_000),
      ...overrides,
    },
  };
}
