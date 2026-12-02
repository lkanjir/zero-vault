import { Dialog } from '@angular/cdk/dialog';
import { TestBed } from '@angular/core/testing';
import {
  LucideClock,
  LucideDownload,
  LucideEye,
  LucideFileText,
  LucidePencil,
  LucideRefreshCw,
  LucideSquarePen,
  LucideUpload,
  LucideUsers,
  LucideX,
  provideLucideIcons,
} from '@lucide/angular';
import { of, Subject, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SharingApi } from '../../data-access/sharing/sharing-api';
import { SharedWithMeFile, SharedWithMeFileList } from '../../data-access/sharing/sharing-models';
import { EntryDownloadService } from '../drive/actions/download/entry-download-service';
import { RenameEntryDialog } from '../drive/rename-entry-dialog/rename-entry-dialog';
import { ReplaceContentDialog } from '../transfers/replace-content-dialog/replace-content-dialog';
import { TransferStore } from '../transfers/state/transfer-store';
import { SharedWithMeFiles } from './shared-with-me-files';

function createSharedFile(overrides: Partial<SharedWithMeFile> = {}): SharedWithMeFile {
  return {
    kind: 'file',
    id: 'file-1',
    name: 'Ugovor.pdf',
    contentType: 'application/pdf',
    sizeBytes: 2048,
    updatedAt: '2026-05-01T10:15:00.000Z',
    owner: {
      email: 'ana@example.com',
      firstName: 'Ana',
      lastName: 'Anić',
    },
    expiresAt: null,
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
    ...overrides,
  };
}

describe('SharedWithMeFiles', () => {
  let sharingApiMock: {
    getSharedWithMeFiles: ReturnType<typeof vi.fn>;
  };
  let downloadServiceMock: {
    prepareDownload: ReturnType<typeof vi.fn>;
  };
  let transferStoreMock: {
    startReplacement: ReturnType<typeof vi.fn>;
  };
  let dialogMock: {
    open: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    sharingApiMock = {
      getSharedWithMeFiles: vi.fn(),
    };
    downloadServiceMock = {
      prepareDownload: vi.fn().mockResolvedValue({ ok: true, value: 'https://example.test/dl' }),
    };
    transferStoreMock = {
      startReplacement: vi.fn(),
    };
    dialogMock = {
      open: vi.fn(),
    };

    TestBed.configureTestingModule({
      imports: [SharedWithMeFiles],
      providers: [
        provideLucideIcons(
          LucideClock,
          LucideDownload,
          LucideEye,
          LucideFileText,
          LucidePencil,
          LucideRefreshCw,
          LucideSquarePen,
          LucideUpload,
          LucideUsers,
          LucideX,
        ),
        { provide: SharingApi, useValue: sharingApiMock },
        { provide: EntryDownloadService, useValue: downloadServiceMock },
        { provide: TransferStore, useValue: transferStoreMock },
        { provide: Dialog, useValue: dialogMock },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('renders owner, permission badges, expiry state, and capability-gated actions for viewer vs editor', () => {
    const viewerFile = createSharedFile({
      id: 'file-viewer',
      name: 'Izvjestaj.pdf',
      owner: { firstName: 'Ana', lastName: 'Anić', email: 'ana@example.com' },
      expiresAt: null,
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
    });
    const editorFile = createSharedFile({
      id: 'file-editor',
      name: 'Specifikacija.docx',
      owner: { firstName: 'Ivan', lastName: 'Ivić', email: 'ivan@example.com' },
      expiresAt: '2026-12-20T14:30:00.000Z',
      access: {
        accessLevel: 'editor',
        capabilities: {
          download: true,
          rename: true,
          replaceContent: true,
          move: false,
          delete: false,
          manageSharing: false,
        },
      },
    });

    sharingApiMock.getSharedWithMeFiles.mockReturnValue(
      of<SharedWithMeFileList>({
        items: [viewerFile, editorFile],
        page: { limit: 50, nextCursor: null, hasMore: false },
      }),
    );

    const fixture = TestBed.createComponent(SharedWithMeFiles);
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const rows = Array.from(el.querySelectorAll('article'));
    expect(rows).toHaveLength(2);

    const viewerRowText = rows[0].textContent ?? '';
    expect(viewerRowText).toContain('Izvjestaj.pdf');
    expect(viewerRowText).toContain('Ana Anić');
    expect(viewerRowText).toContain('ana@example.com');
    expect(viewerRowText).toContain('Pregled');
    expect(viewerRowText).toContain('Bez isteka');
    expect(rows[0].querySelector('button[aria-label="Preuzmi Izvjestaj.pdf"]')).toBeTruthy();
    expect(rows[0].querySelector('button[aria-label="Preimenuj Izvjestaj.pdf"]')).toBeNull();
    expect(
      rows[0].querySelector('button[aria-label="Zamijeni sadržaj datoteke Izvjestaj.pdf"]'),
    ).toBeNull();

    const editorRowText = rows[1].textContent ?? '';
    expect(editorRowText).toContain('Specifikacija.docx');
    expect(editorRowText).toContain('Ivan Ivić');
    expect(editorRowText).toContain('ivan@example.com');
    expect(editorRowText).toContain('Uređivanje');
    expect(editorRowText).toContain('Do ');
    expect(editorRowText).not.toContain('Bez isteka');
    expect(rows[1].querySelector('button[aria-label="Preuzmi Specifikacija.docx"]')).toBeTruthy();
    expect(rows[1].querySelector('button[aria-label="Preimenuj Specifikacija.docx"]')).toBeTruthy();
    expect(
      rows[1].querySelector('button[aria-label="Zamijeni sadržaj datoteke Specifikacija.docx"]'),
    ).toBeTruthy();
  });

  it('triggers download, rename, and replace content actions from visible row buttons', async () => {
    const editorFile = createSharedFile({
      id: 'file-editor',
      name: 'Nacrt.txt',
      access: {
        accessLevel: 'editor',
        capabilities: {
          download: true,
          rename: true,
          replaceContent: true,
          move: false,
          delete: false,
          manageSharing: false,
        },
      },
    });

    sharingApiMock.getSharedWithMeFiles.mockReturnValue(
      of<SharedWithMeFileList>({
        items: [editorFile],
        page: { limit: 50, nextCursor: null, hasMore: false },
      }),
    );

    const renameClosed$ = new Subject<unknown>();
    const replaceClosed$ = new Subject<File | undefined>();
    dialogMock.open.mockImplementation((component: unknown) => {
      if (component === RenameEntryDialog) {
        return { closed: renameClosed$.asObservable() };
      }
      if (component === ReplaceContentDialog) {
        return { closed: replaceClosed$.asObservable() };
      }
      return { closed: of(undefined) };
    });

    transferStoreMock.startReplacement.mockResolvedValue({
      ok: true,
      value: {
        ...editorFile,
        sizeBytes: 4096,
      },
    });

    const fixture = TestBed.createComponent(SharedWithMeFiles);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;

    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    const downloadButton = el.querySelector<HTMLButtonElement>(
      'button[aria-label="Preuzmi Nacrt.txt"]',
    );
    downloadButton?.click();
    await vi.waitFor(() => {
      expect(downloadServiceMock.prepareDownload).toHaveBeenCalledTimes(1);
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    });
    anchorClickSpy.mockRestore();
    expect(downloadServiceMock.prepareDownload.mock.calls[0][0]).toEqual(editorFile);

    const renameButton = el.querySelector<HTMLButtonElement>(
      'button[aria-label="Preimenuj Nacrt.txt"]',
    );
    renameButton?.click();
    expect(dialogMock.open).toHaveBeenCalledWith(
      RenameEntryDialog,
      expect.objectContaining({ data: { entry: editorFile } }),
    );
    renameClosed$.next({ ...editorFile, name: 'Finalni.txt' });
    fixture.detectChanges();
    expect(el.textContent).toContain('Finalni.txt');

    const replaceButton = el.querySelector<HTMLButtonElement>(
      'button[aria-label="Zamijeni sadržaj datoteke Finalni.txt"]',
    );
    replaceButton?.click();
    const replacementFile = new File(['updated'], 'Finalni.txt', { type: 'text/plain' });
    replaceClosed$.next(replacementFile);

    await vi.waitFor(() => {
      expect(transferStoreMock.startReplacement).toHaveBeenCalledTimes(1);
    });
    expect(transferStoreMock.startReplacement).toHaveBeenCalledWith(
      replacementFile,
      expect.objectContaining({ id: 'file-editor', name: 'Finalni.txt' }),
    );
  });

  it('cancels an in-flight loadMore request when refreshed and renders error/empty states cleanly', () => {
    const firstPage = createSharedFile({ id: 'file-1', name: 'Prva.pdf' });
    const loadMoreSubject = new Subject<SharedWithMeFileList>();

    sharingApiMock.getSharedWithMeFiles
      .mockReturnValueOnce(
        of<SharedWithMeFileList>({
          items: [firstPage],
          page: { limit: 50, nextCursor: 'cursor-2', hasMore: true },
        }),
      )
      .mockReturnValueOnce(loadMoreSubject.asObservable())
      .mockReturnValueOnce(throwError(() => new Error('network error')))
      .mockReturnValueOnce(
        of<SharedWithMeFileList>({
          items: [],
          page: { limit: 50, nextCursor: null, hasMore: false },
        }),
      );

    const fixture = TestBed.createComponent(SharedWithMeFiles);
    fixture.detectChanges();

    fixture.componentInstance.loadMore();
    expect(fixture.componentInstance.store.loadingMore()).toBe(true);

    // Refreshing while loadMore is in-flight should cancel loadMore so stale results are ignored.
    fixture.componentInstance.refresh();
    loadMoreSubject.next({
      items: [createSharedFile({ id: 'stale-file', name: 'Stara.pdf' })],
      page: { limit: 50, nextCursor: null, hasMore: false },
    });
    fixture.detectChanges();

    expect(fixture.componentInstance.store.files()).toEqual([]);
    expect(fixture.nativeElement.textContent).toContain('Pokušaj ponovno');

    fixture.componentInstance.retry();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Nema dijeljenih datoteka');
  });
});
