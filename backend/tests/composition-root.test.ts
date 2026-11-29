import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { AuthorizationPolicy } from '../src/authorization/authorization-policy.js';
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
      authorizationPolicy: new AuthorizationPolicy(),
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

  it('selects the TypeScript policy when Cedar shadow is disabled', async () => {
    const logger = mock<AppLogger>();
    const policy = await createApiAuthorizationPolicy(false, logger);

    expect(policy).toBeInstanceOf(AuthorizationPolicy);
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
