import { Component, computed, DestroyRef, DOCUMENT, inject, OnInit, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { Dialog } from '@angular/cdk/dialog';
import { CdkContextMenuTrigger, CdkMenu, CdkMenuItem, CdkTargetMenuAim } from '@angular/cdk/menu';
import { SharedWithMeStore } from './state/shared-with-me-store';
import { SharedWithMeFile } from '../../data-access/sharing/sharing-models';
import { Icon } from '../../shared/icon/icon';
import { FileSizePipe } from '../../shared/pipes/file-size-pipe';
import { EntryDownloadService } from '../drive/actions/download/entry-download-service';
import { apiErrorMessage } from '../../shared/api-error';
import { RenameEntryDialog } from '../drive/rename-entry-dialog/rename-entry-dialog';
import { EntryListItem } from '../../data-access/entries/entry-models';
import { TransferStore } from '../transfers/state/transfer-store';
import { ReplaceContentDialog } from '../transfers/replace-content-dialog/replace-content-dialog';
import { formatSharedFileCount } from './sharing-format';

const SCROLL_LOAD_MORE_THRESHOLD_PX = 240;

@Component({
  selector: 'app-shared-with-me-files',
  imports: [
    DatePipe,
    Icon,
    FileSizePipe,
    CdkContextMenuTrigger,
    CdkMenu,
    CdkMenuItem,
    CdkTargetMenuAim,
  ],
  providers: [SharedWithMeStore],
  templateUrl: './shared-with-me-files.html',
  host: {
    class: 'block h-full min-h-0',
  },
})
export class SharedWithMeFiles implements OnInit {
  readonly store = inject(SharedWithMeStore);
  readonly transferStore = inject(TransferStore);
  readonly destroyRef = inject(DestroyRef);
  readonly document = inject(DOCUMENT);
  readonly entryDownloadService = inject(EntryDownloadService);
  readonly dialog = inject(Dialog);

  private readonly downloadAbortController = new AbortController();
  private readonly _downloadFileIds = signal<ReadonlySet<string>>(new Set());
  private readonly _downloadError = signal<string | null>(null);

  readonly downloadFileIds = this._downloadFileIds.asReadonly();
  readonly downloadError = this._downloadError.asReadonly();
  readonly contextMenuFile = signal<SharedWithMeFile | null>(null);

  readonly summaryCountLabel = computed(() => {
    const count = this.store.files().length;
    if (count === 0) {
      return null;
    }

    return formatSharedFileCount(count, this.store.hasMore());
  });

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.downloadAbortController.abort();
    });
  }

  ngOnInit(): void {
    this.store.load();
  }

  refresh(): void {
    this.store.load();
  }

  retry(): void {
    this.store.retry();
  }

  loadMore(): void {
    this.store.loadMore();
  }

  retryLoadMore(): void {
    this.store.retryLoadMore();
  }

  onListScroll(event: Event): void {
    const container = event.target as HTMLElement | null;
    if (!container) {
      return;
    }

    const remaining = container.scrollHeight - container.scrollTop - container.clientHeight;
    if (remaining <= SCROLL_LOAD_MORE_THRESHOLD_PX) {
      this.store.loadMore();
    }
  }

  dismissDownloadError(): void {
    this._downloadError.set(null);
  }

  async download(file: SharedWithMeFile): Promise<void> {
    if (this.isDownloading(file.id)) {
      return;
    }

    this._downloadError.set(null);
    this._downloadFileIds.update((current) => {
      const next = new Set(current);
      next.add(file.id);
      return next;
    });

    try {
      const result = await this.entryDownloadService.prepareDownload(file, {
        signal: this.downloadAbortController.signal,
      });
      if (!result.ok) {
        if (result.error.code === 'download_cancelled') {
          return;
        }

        this._downloadError.set(apiErrorMessage(result.error, 'Preuzimanje nije uspjelo.'));
        return;
      }

      const link = this.document.createElement('a');
      link.href = result.value;
      link.style.display = 'none';

      this.document.body.append(link);
      link.click();
      link.remove();
    } catch {
      this._downloadError.set('Preuzimanje nije uspjelo.');
    } finally {
      this._downloadFileIds.update((current) => {
        const next = new Set(current);
        next.delete(file.id);
        return next;
      });
    }
  }

  isDownloading(fileId: string): boolean {
    return this._downloadFileIds().has(fileId);
  }

  rename(file: SharedWithMeFile): void {
    const dialogRef = this.dialog.open<EntryListItem>(RenameEntryDialog, {
      data: { entry: file },
      width: 'calc(100vw - 2rem)',
      maxWidth: '28rem',
      autoFocus: 'first-tabbable',
      restoreFocus: true,
    });

    dialogRef.closed.subscribe((updatedEntry) => {
      if (updatedEntry?.kind === 'file') {
        this.store.fileUpdated(updatedEntry);
      }
    });
  }

  replaceContent(targetFile: SharedWithMeFile): void {
    const dialogRef = this.dialog.open<File>(ReplaceContentDialog, {
      data: { targetFile },
      width: 'calc(100vw - 2rem)',
      maxWidth: '28rem',
      autoFocus: 'first-tabbable',
      restoreFocus: true,
    });

    dialogRef.closed.subscribe((replacementFile) => {
      if (replacementFile !== undefined) {
        void this.startReplacement(replacementFile, targetFile);
      }
    });
  }

  private async startReplacement(
    replacementFile: File,
    targetFile: SharedWithMeFile,
  ): Promise<void> {
    const result = await this.transferStore.startReplacement(replacementFile, targetFile);

    if (result.ok) {
      this.store.fileUpdated(result.value);
    }
  }
}
