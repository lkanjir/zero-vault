import type { TransactionContext } from '../../db/unit-of-work.js';
import type { FolderArchiveEntry, FolderDownload } from './folder-download.js';

export type CreateFolderDownloadCommand = {
  downloadId: string;
  ownerId: number;
  folderId: number;
  folderName: string;
  archiveObjectKey: string;
  createdAt: Date;
};

export type ClaimNextFolderDownloadCommand = {
  claimedAt: Date;
  leaseExpiresAt: Date;
  maxAttempts: number;
};

export type RenewFolderDownloadLeaseCommand = {
  id: number;
  attemptCount: number;
  leaseExpiresAt: Date;
};

export type CompleteFolderDownloadAttemptCommand = {
  id: number;
  attemptCount: number;
  archiveObjectKey: string;
  archiveSizeBytes: number;
  finishedAt: Date;
  expiresAt: Date;
};

export type MarkFolderDownloadFailedCommand = {
  id: number;
  attemptCount: number;
  failureCode: string;
  finishedAt: Date;
};

export type GetFolderArchiveManifestCommand = {
  ownerId: number;
  rootFolderId: number;
  rootFolderName: string;
};

export type GetFolderArchiveSummaryCommand = {
  ownerId: number;
  rootFolderId: number;
};

export type FolderArchiveSummary = {
  fileCount: number;
  totalSizeBytes: number;
};

export type ExpireReadyFolderDownloadsCommand = {
  expiredAt: Date;
  limit: number;
};

export type FolderDownloadLookup = FolderDownload & {
  folderDeletedAt: Date | null;
};

export interface FolderDownloadRepository {
  create(command: CreateFolderDownloadCommand, tx: TransactionContext): Promise<FolderDownload>;
  findByOwnerAndDownloadId(
    ownerId: number,
    downloadId: string,
  ): Promise<FolderDownloadLookup | null>;
  claimNext(command: ClaimNextFolderDownloadCommand): Promise<FolderDownload | null>;
  renewLease(command: RenewFolderDownloadLeaseCommand): Promise<boolean>;
  completeArchiveAttempt(command: CompleteFolderDownloadAttemptCommand): Promise<'ready' | 'stale'>;
  markFailed(command: MarkFolderDownloadFailedCommand): Promise<boolean>;
  getArchiveSummary(
    command: GetFolderArchiveSummaryCommand,
    tx: TransactionContext,
  ): Promise<FolderArchiveSummary>;
  getArchiveManifest(command: GetFolderArchiveManifestCommand): Promise<FolderArchiveEntry[]>;
  expireReadyFolderDownloads(command: ExpireReadyFolderDownloadsCommand): Promise<number>;
}
