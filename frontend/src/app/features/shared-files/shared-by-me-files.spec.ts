import { Dialog } from '@angular/cdk/dialog';
import { TestBed } from '@angular/core/testing';
import {
  LucideArrowLeft,
  LucideChevronRight,
  LucideClock,
  LucideEye,
  LucideFileText,
  LucidePencil,
  LucideRefreshCw,
  LucideShare2,
  LucideTrash2,
  LucideUserPlus,
  provideLucideIcons,
} from '@lucide/angular';
import { of, Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SharingApi } from '../../data-access/sharing/sharing-api';
import {
  FileShare,
  FileShareList,
  SharedByMeFile,
  SharedByMeFileList,
} from '../../data-access/sharing/sharing-models';
import { ShareFileDialog } from './share-file-dialog/share-file-dialog';
import { SharedByMeFiles } from './shared-by-me-files';

function createSharedByMeFile(overrides: Partial<SharedByMeFile> = {}): SharedByMeFile {
  return {
    kind: 'file',
    id: 'file-1',
    name: 'Plan.pdf',
    contentType: 'application/pdf',
    sizeBytes: 1024,
    updatedAt: '2026-05-01T10:00:00.000Z',
    shareCount: 2,
    ...overrides,
  };
}

function createFileShare(overrides: Partial<FileShare> = {}): FileShare {
  return {
    shareId: 'share-1',
    recipientEmail: 'marko@example.com',
    permission: 'viewer',
    expiresAt: null,
    ...overrides,
  };
}

describe('SharedByMeFiles', () => {
  let sharingApiMock: {
    getSharedByMeFiles: ReturnType<typeof vi.fn>;
    getFileShares: ReturnType<typeof vi.fn>;
    updateFileShare: ReturnType<typeof vi.fn>;
    revokeFileShare: ReturnType<typeof vi.fn>;
    shareFile: ReturnType<typeof vi.fn>;
  };
  let dialogMock: {
    open: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    sharingApiMock = {
      getSharedByMeFiles: vi.fn(),
      getFileShares: vi.fn(),
      updateFileShare: vi.fn(),
      revokeFileShare: vi.fn(),
      shareFile: vi.fn(),
    };
    dialogMock = {
      open: vi.fn(),
    };

    TestBed.configureTestingModule({
      imports: [SharedByMeFiles],
      providers: [
        provideLucideIcons(
          LucideArrowLeft,
          LucideChevronRight,
          LucideClock,
          LucideEye,
          LucideFileText,
          LucidePencil,
          LucideRefreshCw,
          LucideShare2,
          LucideTrash2,
          LucideUserPlus,
        ),
        { provide: SharingApi, useValue: sharingApiMock },
        { provide: Dialog, useValue: dialogMock },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('auto-selects the first file on load and switches recipients when another file is selected', () => {
    const file1 = createSharedByMeFile({ id: 'file-1', name: 'Prva.pdf', shareCount: 1 });
    const file2 = createSharedByMeFile({ id: 'file-2', name: 'Druga.pdf', shareCount: 2 });

    sharingApiMock.getSharedByMeFiles.mockReturnValue(
      of<SharedByMeFileList>({
        items: [file1, file2],
        page: { limit: 50, nextCursor: null, hasMore: false },
      }),
    );
    sharingApiMock.getFileShares.mockImplementation((fileId: string) => {
      if (fileId === 'file-1') {
        return of<FileShareList>({
          items: [createFileShare({ shareId: 's-1', recipientEmail: 'ana@example.com' })],
          page: { limit: 20, nextCursor: null, hasMore: false },
        });
      }
      return of<FileShareList>({
        items: [
          createFileShare({
            shareId: 's-2',
            recipientEmail: 'ivan@example.com',
            permission: 'editor',
          }),
        ],
        page: { limit: 20, nextCursor: null, hasMore: false },
      });
    });

    const fixture = TestBed.createComponent(SharedByMeFiles);
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(sharingApiMock.getFileShares).toHaveBeenCalledWith('file-1', {
      cursor: null,
      limit: 20,
    });
    expect(el.textContent).toContain('ana@example.com');
    expect(el.textContent).toContain('1 primatelj');
    expect(el.textContent).toContain('2 primatelja');

    const secondFileButton = Array.from(
      el.querySelectorAll<HTMLButtonElement>('aside button'),
    ).find((btn) => btn.textContent?.includes('Druga.pdf'));
    expect(secondFileButton).toBeTruthy();
    secondFileButton?.click();
    fixture.detectChanges();

    expect(sharingApiMock.getFileShares).toHaveBeenCalledWith('file-2', {
      cursor: null,
      limit: 20,
    });
    expect(el.textContent).toContain('ivan@example.com');
    expect(el.textContent).toContain('Uređivanje');
  });

  it('sends only permission in PATCH when editing permission without modifying expiresAt', async () => {
    const file = createSharedByMeFile({ id: 'file-1', shareCount: 1 });
    const existingExpiry = '2027-06-15T12:34:56.789Z';
    const share = createFileShare({
      shareId: 'share-1',
      recipientEmail: 'ana@example.com',
      permission: 'viewer',
      expiresAt: existingExpiry,
    });

    sharingApiMock.getSharedByMeFiles.mockReturnValue(
      of<SharedByMeFileList>({
        items: [file],
        page: { limit: 50, nextCursor: null, hasMore: false },
      }),
    );
    sharingApiMock.getFileShares.mockReturnValue(
      of<FileShareList>({
        items: [share],
        page: { limit: 20, nextCursor: null, hasMore: false },
      }),
    );
    sharingApiMock.updateFileShare.mockReturnValue(
      of<FileShare>({
        ...share,
        permission: 'editor',
      }),
    );

    const fixture = TestBed.createComponent(SharedByMeFiles);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;

    const editButton = el.querySelector<HTMLButtonElement>(
      'button[aria-label="Uredi pristup za ana@example.com"]',
    );
    editButton?.click();
    fixture.detectChanges();

    // Submitting with no changes closes inline form without calling API
    const formEl = el.querySelector<HTMLFormElement>('form');
    formEl?.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(sharingApiMock.updateFileShare).not.toHaveBeenCalled();
    expect(el.querySelector('form')).toBeNull();

    // Open edit again and change only permission
    editButton?.click();
    fixture.detectChanges();

    const select = el.querySelector<HTMLSelectElement>('select');
    expect(select).toBeTruthy();
    select!.value = 'editor';
    select!.dispatchEvent(new Event('input'));
    select!.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const activeForm = el.querySelector<HTMLFormElement>('form');
    activeForm?.dispatchEvent(new Event('submit'));
    await vi.waitFor(() => {
      expect(sharingApiMock.updateFileShare).toHaveBeenCalledTimes(1);
      expect(fixture.componentInstance.pendingShareId()).toBeNull();
    });

    expect(sharingApiMock.updateFileShare).toHaveBeenCalledWith('file-1', 'share-1', {
      permission: 'editor',
    });
    const sentPayload = sharingApiMock.updateFileShare.mock.calls[0][2];
    expect('expiresAt' in sentPayload).toBe(false);

    fixture.detectChanges();
    expect(el.textContent).toContain('Uređivanje');
    expect(el.querySelector('form')).toBeNull();
  });

  it('validates future expiry date and sends only expiresAt when changed or cleared', async () => {
    const file = createSharedByMeFile({ id: 'file-1', shareCount: 1 });
    const share = createFileShare({
      shareId: 'share-1',
      recipientEmail: 'petar@example.com',
      permission: 'viewer',
      expiresAt: null,
    });

    sharingApiMock.getSharedByMeFiles.mockReturnValue(
      of<SharedByMeFileList>({
        items: [file],
        page: { limit: 50, nextCursor: null, hasMore: false },
      }),
    );
    sharingApiMock.getFileShares.mockReturnValue(
      of<FileShareList>({
        items: [share],
        page: { limit: 20, nextCursor: null, hasMore: false },
      }),
    );

    const futureLocal = '2099-03-15T14:30';
    const expectedFutureIso = new Date(futureLocal).toISOString();

    sharingApiMock.updateFileShare
      .mockReturnValueOnce(
        of<FileShare>({
          ...share,
          expiresAt: expectedFutureIso,
        }),
      )
      .mockReturnValueOnce(
        of<FileShare>({
          ...share,
          expiresAt: null,
        }),
      );

    const fixture = TestBed.createComponent(SharedByMeFiles);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;

    const editButton = el.querySelector<HTMLButtonElement>(
      'button[aria-label="Uredi pristup za petar@example.com"]',
    );
    editButton?.click();
    fixture.detectChanges();

    // Past date should fail client-side validation and not call PATCH
    const input = el.querySelector<HTMLInputElement>('input[type="datetime-local"]');
    expect(input).toBeTruthy();
    input!.value = '2020-01-01T10:00';
    input!.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    el.querySelector<HTMLFormElement>('form')?.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(sharingApiMock.updateFileShare).not.toHaveBeenCalled();
    expect(el.textContent).toContain('Vrijeme isteka mora biti u budućnosti');

    // Valid future date sends only expiresAt
    input!.value = futureLocal;
    input!.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    el.querySelector<HTMLFormElement>('form')?.dispatchEvent(new Event('submit'));
    await vi.waitFor(() => {
      expect(sharingApiMock.updateFileShare).toHaveBeenCalledTimes(1);
      expect(fixture.componentInstance.pendingShareId()).toBeNull();
      expect(fixture.componentInstance.editCandidate()).toBeNull();
    });

    expect(sharingApiMock.updateFileShare).toHaveBeenLastCalledWith('file-1', 'share-1', {
      expiresAt: expectedFutureIso,
    });
    expect('permission' in sharingApiMock.updateFileShare.mock.calls[0][2]).toBe(false);

    fixture.detectChanges();

    // Re-open edit and clear expiry using "Bez isteka" button
    el.querySelector<HTMLButtonElement>(
      'button[aria-label="Uredi pristup za petar@example.com"]',
    )?.click();
    fixture.detectChanges();

    const clearButton = Array.from(el.querySelectorAll<HTMLButtonElement>('form button')).find(
      (btn) => btn.textContent?.trim() === 'Bez isteka',
    );
    expect(clearButton).toBeTruthy();
    clearButton?.click();
    fixture.detectChanges();

    el.querySelector<HTMLFormElement>('form')?.dispatchEvent(new Event('submit'));
    await vi.waitFor(() => {
      expect(sharingApiMock.updateFileShare).toHaveBeenCalledTimes(2);
      expect(fixture.componentInstance.pendingShareId()).toBeNull();
    });

    expect(sharingApiMock.updateFileShare).toHaveBeenLastCalledWith('file-1', 'share-1', {
      expiresAt: null,
    });
  });

  it('revokes a share, decrements shareCount, and removes file + selects next when last share is revoked', async () => {
    const file1 = createSharedByMeFile({ id: 'file-1', name: 'Prva.pdf', shareCount: 2 });
    const file2 = createSharedByMeFile({ id: 'file-2', name: 'Druga.pdf', shareCount: 1 });

    sharingApiMock.getSharedByMeFiles.mockReturnValue(
      of<SharedByMeFileList>({
        items: [file1, file2],
        page: { limit: 50, nextCursor: null, hasMore: false },
      }),
    );
    sharingApiMock.getFileShares.mockImplementation((fileId: string) => {
      if (fileId === 'file-1') {
        return of<FileShareList>({
          items: [
            createFileShare({ shareId: 's-1', recipientEmail: 'ana@example.com' }),
            createFileShare({ shareId: 's-2', recipientEmail: 'marko@example.com' }),
          ],
          page: { limit: 20, nextCursor: null, hasMore: false },
        });
      }
      return of<FileShareList>({
        items: [createFileShare({ shareId: 's-3', recipientEmail: 'ivan@example.com' })],
        page: { limit: 20, nextCursor: null, hasMore: false },
      });
    });
    sharingApiMock.revokeFileShare.mockReturnValue(of(undefined));

    const fixture = TestBed.createComponent(SharedByMeFiles);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;

    // Revoke first share of file-1 (shareCount: 2 -> 1)
    el.querySelector<HTMLButtonElement>(
      'button[aria-label="Ukloni pristup za ana@example.com"]',
    )?.click();
    fixture.detectChanges();

    expect(el.textContent).toContain('Ukloniti pristup korisniku');

    const confirmBtn1 = Array.from(
      el.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
    ).find((btn) => btn.textContent?.includes('Ukloni pristup'));
    confirmBtn1?.click();

    await vi.waitFor(() => {
      expect(sharingApiMock.revokeFileShare).toHaveBeenCalledWith('file-1', 's-1');
      expect(fixture.componentInstance.pendingShareId()).toBeNull();
      expect(fixture.componentInstance.revokeCandidate()).toBeNull();
    });
    fixture.detectChanges();

    expect(el.textContent).not.toContain('ana@example.com');
    expect(el.textContent).toContain('marko@example.com');
    expect(fixture.componentInstance.store.files()[0].shareCount).toBe(1);

    // Revoke remaining share of file-1 (shareCount: 1 -> removed, file-2 auto-selected)
    el.querySelector<HTMLButtonElement>(
      'button[aria-label="Ukloni pristup za marko@example.com"]',
    )?.click();
    fixture.detectChanges();

    const confirmBtn2 = Array.from(
      el.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
    ).find((btn) => btn.textContent?.includes('Ukloni pristup'));
    confirmBtn2?.click();

    await vi.waitFor(() => {
      expect(sharingApiMock.revokeFileShare).toHaveBeenCalledWith('file-1', 's-2');
      expect(fixture.componentInstance.pendingShareId()).toBeNull();
    });
    fixture.detectChanges();

    expect(fixture.componentInstance.store.files().map((f) => f.id)).toEqual(['file-2']);
    expect(fixture.componentInstance.selectedFileId()).toBe('file-2');
    expect(el.textContent).toContain('ivan@example.com');
  });

  it('opens ShareFileDialog when adding a recipient and refreshes both stores on success', () => {
    const file = createSharedByMeFile({ id: 'file-1', name: 'Prva.pdf', shareCount: 1 });
    const dialogClosed$ = new Subject<boolean>();

    sharingApiMock.getSharedByMeFiles.mockReturnValue(
      of<SharedByMeFileList>({
        items: [file],
        page: { limit: 50, nextCursor: null, hasMore: false },
      }),
    );
    sharingApiMock.getFileShares.mockReturnValue(
      of<FileShareList>({
        items: [createFileShare({ shareId: 's-1', recipientEmail: 'ana@example.com' })],
        page: { limit: 20, nextCursor: null, hasMore: false },
      }),
    );
    dialogMock.open.mockReturnValue({ closed: dialogClosed$.asObservable() });

    const fixture = TestBed.createComponent(SharedByMeFiles);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;

    expect(sharingApiMock.getSharedByMeFiles).toHaveBeenCalledTimes(1);
    expect(sharingApiMock.getFileShares).toHaveBeenCalledTimes(1);

    const addButton = Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find((btn) =>
      btn.textContent?.includes('Dodaj primatelja'),
    );
    expect(addButton).toBeTruthy();
    addButton?.click();

    expect(dialogMock.open).toHaveBeenCalledWith(
      ShareFileDialog,
      expect.objectContaining({ data: { file } }),
    );

    dialogClosed$.next(true);
    fixture.detectChanges();

    expect(sharingApiMock.getFileShares).toHaveBeenCalledTimes(2);
    expect(sharingApiMock.getSharedByMeFiles).toHaveBeenCalledTimes(2);
  });
});
