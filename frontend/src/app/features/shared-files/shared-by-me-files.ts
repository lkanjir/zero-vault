import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, OnInit, signal } from '@angular/core';
import { Dialog } from '@angular/cdk/dialog';
import { form, FormField, FormRoot, validate } from '@angular/forms/signals';
import { Icon } from '../../shared/icon/icon';
import { FileSizePipe } from '../../shared/pipes/file-size-pipe';
import { SharedByMeStore } from './state/shared-by-me-store';
import { FileSharesStore } from './state/file-shares-store';
import { SharingActions } from './actions/sharing-actions';
import {
  FileShare,
  FileSharePermission,
  SharedByMeFile,
  UpdateFileShareRequest,
} from '../../data-access/sharing/sharing-models';
import { apiErrorMessage } from '../../shared/api-error';
import { ShareFileDialog } from './share-file-dialog/share-file-dialog';
import {
  formatRecipientCount,
  formatSharedFileCount,
  toLocalDateTimeInputValue,
} from './sharing-format';

const SCROLL_LOAD_MORE_THRESHOLD_PX = 240;

type EditInitialState = {
  permission: FileSharePermission;
  expiresAt: string;
};

@Component({
  selector: 'app-shared-by-me-files',
  imports: [DatePipe, Icon, FileSizePipe, FormField, FormRoot],
  providers: [SharedByMeStore, FileSharesStore],
  templateUrl: './shared-by-me-files.html',
  host: {
    class: 'block h-full min-h-0',
  },
})
export class SharedByMeFiles implements OnInit {
  private readonly dialog = inject(Dialog);
  private readonly sharingActions = inject(SharingActions);

  readonly store = inject(SharedByMeStore);
  readonly sharesStore = inject(FileSharesStore);

  readonly selectedFileId = signal<string | null>(null);
  readonly mobileDetailOpen = signal(false);

  readonly pendingShareId = signal<string | null>(null);
  readonly actionError = signal<string | null>(null);
  readonly editCandidate = signal<FileShare | null>(null);
  readonly revokeCandidate = signal<FileShare | null>(null);

  private readonly initialEditState = signal<EditInitialState | null>(null);

  readonly updateModel = signal({
    permission: 'viewer' as FileSharePermission,
    expiresAt: '',
  });

  readonly selectedFile = computed<SharedByMeFile | null>(() => {
    const id = this.selectedFileId();
    if (id === null) {
      return null;
    }

    return this.store.files().find((file) => file.id === id) ?? null;
  });

  readonly summaryCountLabel = computed(() => {
    const count = this.store.files().length;
    if (count === 0) {
      return null;
    }

    return formatSharedFileCount(count, this.store.hasMore());
  });

  readonly updateForm = form(
    this.updateModel,
    (schema) => {
      validate(schema.expiresAt, ({ value }) => {
        const expiresAt = value();
        const initialExpiresAt = this.initialEditState()?.expiresAt ?? '';

        if (expiresAt === '' || expiresAt === initialExpiresAt) {
          return undefined;
        }

        const timestamp = new Date(expiresAt).getTime();
        if (!Number.isFinite(timestamp) || timestamp <= Date.now()) {
          return {
            kind: 'invalid_grant_expiry',
            message: 'Vrijeme isteka mora biti u budućnosti',
          };
        }

        return undefined;
      });
    },
    {
      submission: {
        action: async () => {
          const share = this.editCandidate();
          const file = this.selectedFile();
          const initial = this.initialEditState();

          if (
            share === null ||
            file === null ||
            initial === null ||
            this.pendingShareId() !== null
          ) {
            return;
          }

          const model = this.updateModel();
          const permissionChanged = model.permission !== initial.permission;
          const expiresAtChanged = model.expiresAt !== initial.expiresAt;

          if (!permissionChanged && !expiresAtChanged) {
            this.editCandidate.set(null);
            this.initialEditState.set(null);
            this.actionError.set(null);
            return;
          }

          const request: UpdateFileShareRequest = {};
          if (permissionChanged) {
            request.permission = model.permission;
          }
          if (expiresAtChanged) {
            request.expiresAt =
              model.expiresAt === '' ? null : new Date(model.expiresAt).toISOString();
          }

          this.pendingShareId.set(share.shareId);
          this.actionError.set(null);

          const result = await this.sharingActions.updateFileShare(file.id, share.shareId, request);

          this.pendingShareId.set(null);

          if (result.ok) {
            this.sharesStore.updateShare(result.value);
            this.editCandidate.set(null);
            this.initialEditState.set(null);
            return;
          }

          this.actionError.set(apiErrorMessage(result.error, 'Ažuriranje nije uspjelo'));
        },
      },
    },
  );

  constructor() {
    effect(() => {
      const files = this.store.files();
      const loading = this.store.loading();
      const currentSelectedId = this.selectedFileId();

      if (loading) {
        return;
      }

      if (files.length === 0) {
        if (currentSelectedId !== null) {
          this.selectedFileId.set(null);
          this.mobileDetailOpen.set(false);
          this.resetRowActions();
        }
        if (this.sharesStore.fileId() !== null) {
          this.sharesStore.clear();
        }
        return;
      }

      const hasSelected =
        currentSelectedId !== null && files.some((file) => file.id === currentSelectedId);

      if (!hasSelected) {
        const firstFile = files[0];
        this.selectedFileId.set(firstFile.id);
        this.resetRowActions();
        this.sharesStore.load(firstFile.id);
      }
    });
  }

  ngOnInit(): void {
    this.store.load();
  }

  formatRecipients(count: number): string {
    return formatRecipientCount(count);
  }

  refresh(): void {
    if (this.store.files().length === 0) {
      this.store.load();
    } else {
      this.store.refresh();
    }

    if (this.selectedFileId() !== null) {
      this.resetRowActions();
      this.sharesStore.reload();
    }
  }

  retry(): void {
    this.store.retry();
  }

  loadMoreFiles(): void {
    this.store.loadMore();
  }

  retryLoadMoreFiles(): void {
    this.store.retryLoadMore();
  }

  onFilesListScroll(event: Event): void {
    const container = event.target as HTMLElement | null;
    if (!container) {
      return;
    }

    const remaining = container.scrollHeight - container.scrollTop - container.clientHeight;
    if (remaining <= SCROLL_LOAD_MORE_THRESHOLD_PX) {
      this.store.loadMore();
    }
  }

  selectFile(file: SharedByMeFile): void {
    if (this.pendingShareId() !== null) {
      return;
    }

    this.mobileDetailOpen.set(true);

    if (this.selectedFileId() === file.id) {
      return;
    }

    this.selectedFileId.set(file.id);
    this.resetRowActions();
    this.sharesStore.load(file.id);
  }

  closeMobileDetail(): void {
    this.mobileDetailOpen.set(false);
  }

  retryShares(): void {
    this.sharesStore.retry();
  }

  loadMoreShares(): void {
    this.sharesStore.loadMore();
  }

  retryLoadMoreShares(): void {
    this.sharesStore.retryLoadMore();
  }

  openAddRecipientDialog(): void {
    const file = this.selectedFile();
    if (file === null || this.pendingShareId() !== null) {
      return;
    }

    const dialogRef = this.dialog.open<boolean>(ShareFileDialog, {
      data: { file },
      width: 'calc(100vw - 2rem)',
      maxWidth: '28rem',
      autoFocus: 'first-tabbable',
      restoreFocus: true,
    });

    dialogRef.closed.subscribe((shared) => {
      if (shared) {
        this.sharesStore.reload();
        this.store.refresh();
      }
    });
  }

  requestEdit(share: FileShare): void {
    if (this.pendingShareId() !== null) {
      return;
    }

    if (this.editCandidate()?.shareId === share.shareId) {
      this.cancelEdit();
      return;
    }

    const initialExpiresAt = toLocalDateTimeInputValue(share.expiresAt);
    this.revokeCandidate.set(null);
    this.actionError.set(null);
    this.initialEditState.set({
      permission: share.permission,
      expiresAt: initialExpiresAt,
    });
    this.updateForm().reset({
      permission: share.permission,
      expiresAt: initialExpiresAt,
    });
    this.editCandidate.set(share);
  }

  clearEditExpiry(): void {
    if (this.pendingShareId() !== null) {
      return;
    }

    this.updateModel.update((current) => ({
      ...current,
      expiresAt: '',
    }));
  }

  cancelEdit(): void {
    if (this.pendingShareId() !== null) {
      return;
    }

    this.editCandidate.set(null);
    this.initialEditState.set(null);
    this.actionError.set(null);
  }

  requestRevoke(share: FileShare): void {
    if (this.pendingShareId() !== null) {
      return;
    }

    if (this.revokeCandidate()?.shareId === share.shareId) {
      this.cancelRevoke();
      return;
    }

    this.editCandidate.set(null);
    this.initialEditState.set(null);
    this.actionError.set(null);
    this.revokeCandidate.set(share);
  }

  cancelRevoke(): void {
    if (this.pendingShareId() !== null) {
      return;
    }

    this.revokeCandidate.set(null);
    this.actionError.set(null);
  }

  async confirmRevoke(): Promise<void> {
    const share = this.revokeCandidate();
    const file = this.selectedFile();

    if (share === null || file === null || this.pendingShareId() !== null) {
      return;
    }

    const currentIndex = this.store.files().findIndex((item) => item.id === file.id);

    this.pendingShareId.set(share.shareId);
    this.actionError.set(null);

    const result = await this.sharingActions.revokeFileShare(file.id, share.shareId);
    this.pendingShareId.set(null);

    if (result.ok) {
      this.sharesStore.removeShare(share.shareId);
      this.revokeCandidate.set(null);
      this.store.shareRevoked(file.id);

      const remainingFiles = this.store.files();
      const stillPresent = remainingFiles.some((item) => item.id === file.id);

      if (!stillPresent) {
        if (remainingFiles.length === 0) {
          this.selectedFileId.set(null);
          this.mobileDetailOpen.set(false);
          this.sharesStore.clear();
        } else {
          const nextIndex =
            currentIndex === -1 ? 0 : Math.min(currentIndex, remainingFiles.length - 1);
          const nextFile = remainingFiles[nextIndex];
          this.selectedFileId.set(nextFile.id);
          this.resetRowActions();
          this.sharesStore.load(nextFile.id);
        }
      }
      return;
    }

    this.actionError.set(apiErrorMessage(result.error, 'Greška prilikom uklanjanja dijeljenja'));
  }

  private resetRowActions(): void {
    this.editCandidate.set(null);
    this.initialEditState.set(null);
    this.revokeCandidate.set(null);
    this.actionError.set(null);
  }
}
