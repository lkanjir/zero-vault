import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { EntryAuthorizationContext } from '../src/authorization/authorization.js';
import { CedarFilePolicy } from '../src/authorization/cedar/cedar-file-policy.js';
import { generateFileDecisionTable } from '../src/authorization/cedar/generate-file-decision-table.js';
import type { CursorConfig, S3Config } from '../src/config.js';
import type { Database } from '../src/db/db-client.js';
import {
  createApiAuthorizationPolicy,
  createApiComposition,
  createFolderDownloadWorkerComposition,
  createMaintenanceWorkerComposition,
  createObjectDeletionWorkerComposition,
} from '../src/composition-root.js';
import type { AppLogger } from '../src/shared/logging/logger.js';
import { TEST_CURSOR_SECRET } from './helpers/test-cursor-codec.js';
import { createTestAuthorizationPolicy } from './helpers/test-authorization-policy.js';

const TEST_S3_CONFIG: S3Config = {
  endpoint: 'http://localhost:4566',
  publicOrigin: 'http://localhost:4566',
  region: 'eu-central-1',
  forcePathStyle: true,
  accessKeyId: 'test',
  secretAccessKey: 'test',
  bucket: 'test-bucket',
};
const TEST_CURSOR_CONFIG: CursorConfig = {
  secret: TEST_CURSOR_SECRET,
};

describe('entrypoint composition roots', () => {
  it('wires only API services for createApiComposition', () => {
    const db = mock<Database>();
    const composition = createApiComposition(db, TEST_S3_CONFIG, TEST_CURSOR_CONFIG, {
      authorizationPolicy: createTestAuthorizationPolicy(),
    });

    expect(Object.keys(composition).sort()).toStrictEqual([
      'auditService',
      'downloadService',
      'entryService',
      'folderDownloadService',
      'sharingService',
      'uploadService',
      'userService',
    ]);
  });

  it('enforces the generated file decisions without calling WASM when shadow is disabled', async () => {
    const logger = mock<AppLogger>();
    const table = generateFileDecisionTable(new CedarFilePolicy());
    const allows = vi.spyOn(CedarFilePolicy.prototype, 'allows');
    const policy = await createApiAuthorizationPolicy(table, false, logger);
    const context: EntryAuthorizationContext = {
      scope: 'entry',
      actor: { userId: 5, active: true },
      resource: { id: 6, ownerId: 7, ownerActive: true, kind: 'file', deletedAt: null },
      relationship: {
        grant: { recipientUserId: 5, fileId: 6, permission: 'viewer', expiresAt: null },
      },
      environment: { now: new Date() },
    };

    expect(policy.can('file:download', context)).toStrictEqual({
      allowed: true,
      accessLevel: 'viewer',
    });
    expect(policy.can('entry:rename', context)).toMatchObject({
      allowed: false,
      disclosure: 'visible',
    });
    expect(
      policy.can('file:download', { ...context, actor: { ...context.actor, active: false } }),
    ).toMatchObject({ allowed: false, disclosure: 'hidden' });
    expect(allows).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('wires maintenance worker without S3 configuration', () => {
    const db = mock<Database>();
    const composition = createMaintenanceWorkerComposition(db);

    expect(Object.keys(composition).sort()).toStrictEqual([
      'fileGrantMaintenanceService',
      'folderDownloadCleanupService',
      'uploadCleanupService',
    ]);
  });

  it('wires only folder download processor for folder-download-worker', () => {
    const db = mock<Database>();
    const composition = createFolderDownloadWorkerComposition(db, TEST_S3_CONFIG);

    expect(Object.keys(composition)).toStrictEqual(['folderDownloadProcessor']);
  });

  it('wires only object deletion processor for object-deletion-worker', () => {
    const db = mock<Database>();
    const composition = createObjectDeletionWorkerComposition(db, TEST_S3_CONFIG);

    expect(Object.keys(composition)).toStrictEqual(['objectDeletionProcessor']);
  });
});
