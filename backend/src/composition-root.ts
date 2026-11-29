import { FileDownloadService } from './files/file-download-service.js';
import { EntryService } from './entry/entry-service.js';
import { PostgresEntryRepository } from './entry/postgres-entry-repository.js';
import { PostgresFileRepository } from './files/postgres-file-repository.js';
import { S3ObjectStorage } from './storage/s3-object-storage.js';
import { PostgresIntentRepository } from './upload/postgres-intent-repository.js';
import { UploadService } from './upload/upload-service.js';
import { PostgresUserRepository } from './user/postgres-user-repository.js';
import { UserService } from './user/user-service.js';
import { UploadCleanupService } from './upload/upload-cleanup-service.js';
import { FolderDownloadService } from './folder/download/folder-download-service.js';
import { PostgresFolderDownloadRepository } from './folder/download/postgres-folder-download-repository.js';
import { StreamingFolderArchiver } from './folder/download/streaming-folder-archiver.js';
import { FolderDownloadProcessor } from './folder/download/folder-download-processor.js';
import { PostgresObjectDeletionRepository } from './object-deletion/postgres-object-deletion-repository.js';
import { ObjectDeletionProcessor } from './object-deletion/object-deletion-processor.js';
import { FolderDownloadCleanupService } from './folder/download/folder-download-cleanup-service.js';
import { NonFileAuthorizationPolicy } from './authorization/authorization-policy.js';
import type { AuthorizationDecisionPolicy } from './authorization/authorization-policy.js';
import { CedarFileTablePolicy } from './authorization/cedar/cedar-file-table-policy.js';
import type { FileDecisionTable } from './authorization/cedar/cedar-file-table-policy.js';
import { AuthorizationService } from './authorization/authorization-service.js';
import { EntryAccessMapper } from './authorization/entry-access-mapper.js';
import { PostgresEntryAuthorizer } from './authorization/postgres-entry-authorizer.js';
import { PostgresFileGrantRepository } from './sharing/postgres-file-grant-repository.js';
import { FileSharingService } from './sharing/file-sharing-service.js';
import { FileGrantMaintenanceService } from './sharing/file-grant-maintenance-service.js';
import { PostgresAuditRepository } from './audit/postgres-audit-repository.js';
import { AuditService } from './audit/audit-service.js';
import type {
  CursorConfig,
  FolderDownloadLimitsConfig,
  S3Config,
  UploadLimitsConfig,
} from './config.js';
import type { Database } from './db/db-client.js';
import { DrizzleUnitOfWork } from './db/unit-of-work.js';
import { createCursorCodec } from './shared/cursor/cursor-codec.js';
import type { AppLogger } from './shared/logging/logger.js';

export async function createApiAuthorizationPolicy(
  table: FileDecisionTable,
  cedarShadowEnabled: boolean,
  logger: AppLogger,
): Promise<AuthorizationDecisionPolicy> {
  const primary = new CedarFileTablePolicy(table, new NonFileAuthorizationPolicy());
  if (!cedarShadowEnabled) {
    return primary;
  }

  const { createCedarShadowPolicy } = await import('./authorization/cedar/cedar-shadow-policy.js');
  return createCedarShadowPolicy(primary, logger);
}

export function createApiComposition(
  db: Database,
  s3Config: S3Config,
  cursorConfig: CursorConfig,
  options: {
    readonly authorizationPolicy: AuthorizationDecisionPolicy;
    readonly uploadLimits?: UploadLimitsConfig;
    readonly folderDownloadLimits?: FolderDownloadLimitsConfig;
  },
) {
  const unitOfWork = new DrizzleUnitOfWork(db);
  const authorizationService = new AuthorizationService(options.authorizationPolicy);
  const authzMapper = new EntryAccessMapper(options.authorizationPolicy);
  const authorizer = new PostgresEntryAuthorizer(authorizationService);
  const storage = new S3ObjectStorage(s3Config);
  const cursorCodec = createCursorCodec(cursorConfig.secret);

  const auditRepository = new PostgresAuditRepository(db);
  const auditService = new AuditService(authorizationService, auditRepository, cursorCodec);

  const userRepository = new PostgresUserRepository(db);
  const userService = new UserService(userRepository);

  const intentRepository = new PostgresIntentRepository(db);
  const uploadService = new UploadService(
    unitOfWork,
    authorizer,
    storage,
    intentRepository,
    auditRepository,
    options.uploadLimits,
  );

  const fileRepository = new PostgresFileRepository(db);
  const downloadService = new FileDownloadService(
    unitOfWork,
    authorizer,
    fileRepository,
    auditRepository,
    storage,
  );

  const entryRepository = new PostgresEntryRepository(db);
  const entryService = new EntryService(
    unitOfWork,
    authorizer,
    entryRepository,
    auditRepository,
    authzMapper,
    cursorCodec,
  );

  const folderDownloadRepository = new PostgresFolderDownloadRepository(db);
  const folderDownloadService = new FolderDownloadService(
    unitOfWork,
    authorizer,
    folderDownloadRepository,
    auditRepository,
    storage,
    options.folderDownloadLimits,
  );

  const grantRepository = new PostgresFileGrantRepository(db);
  const sharingService = new FileSharingService(
    unitOfWork,
    authorizer,
    grantRepository,
    auditRepository,
    authzMapper,
    cursorCodec,
  );

  return {
    userService,
    uploadService,
    downloadService,
    entryService,
    folderDownloadService,
    sharingService,
    auditService,
  };
}

export function createFolderDownloadWorkerComposition(
  db: Database,
  s3Config: S3Config,
  options: {
    readonly folderDownloadLimits?: FolderDownloadLimitsConfig;
    readonly logger?: AppLogger;
  } = {},
) {
  const storage = new S3ObjectStorage(s3Config);
  const folderDownloadRepository = new PostgresFolderDownloadRepository(db);
  const folderArchiver = new StreamingFolderArchiver(storage);
  const folderDownloadProcessor = new FolderDownloadProcessor(
    folderDownloadRepository,
    folderArchiver,
    options.folderDownloadLimits,
    options.logger,
  );

  return {
    folderDownloadProcessor,
  };
}

export function createObjectDeletionWorkerComposition(
  db: Database,
  s3Config: S3Config,
  options: { readonly logger?: AppLogger } = {},
) {
  const storage = new S3ObjectStorage(s3Config);
  const objectDeletionRepository = new PostgresObjectDeletionRepository(db);
  const objectDeletionProcessor = new ObjectDeletionProcessor(
    objectDeletionRepository,
    storage,
    options.logger,
  );

  return {
    objectDeletionProcessor,
  };
}

export function createMaintenanceWorkerComposition(db: Database) {
  const intentRepository = new PostgresIntentRepository(db);
  const uploadCleanupService = new UploadCleanupService(intentRepository);

  const folderDownloadRepository = new PostgresFolderDownloadRepository(db);
  const folderDownloadCleanupService = new FolderDownloadCleanupService(folderDownloadRepository);

  const grantRepository = new PostgresFileGrantRepository(db);
  const fileGrantMaintenanceService = new FileGrantMaintenanceService(grantRepository);

  return {
    uploadCleanupService,
    folderDownloadCleanupService,
    fileGrantMaintenanceService,
  };
}
