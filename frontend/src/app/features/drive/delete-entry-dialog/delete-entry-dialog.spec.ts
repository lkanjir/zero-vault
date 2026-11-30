import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntryResponse } from '../../../data-access/entries/entry-models';
import { DriveStore } from '../state/drive-store';
import { DeleteEntryDialog } from './delete-entry-dialog';

const folder: EntryResponse = {
  id: 'folder-id',
  kind: 'folder',
  name: 'Izvještaji',
  updatedAt: '2026-11-30T12:00:00Z',
};
const file: EntryResponse = {
  id: 'file-id',
  kind: 'file',
  name: 'izvjestaj.txt',
  updatedAt: folder.updatedAt,
  contentType: 'text/plain',
  sizeBytes: 120,
};

describe('DeleteEntryDialog', () => {
  afterEach(() => {
    TestBed.inject(HttpTestingController).verify();
    TestBed.resetTestingModule();
  });

  function open(entry: EntryResponse) {
    const close = vi.fn();
    const removeIfCurrent = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: DIALOG_DATA, useValue: { entry } },
        { provide: DialogRef, useValue: { close } },
        { provide: DriveStore, useValue: { parentId: () => 'parent', removeIfCurrent } },
      ],
    });
    const fixture = TestBed.createComponent(DeleteEntryDialog);
    fixture.detectChanges();
    return { fixture, close, removeIfCurrent };
  }

  it('warns about the whole directory and sends recursive deletion only on confirmation', async () => {
    const { fixture, close, removeIfCurrent } = open(folder);
    const view = fixture.nativeElement as HTMLElement;
    expect(view.textContent).toContain('Izbrisat će se sve datoteke i poddirektoriji');
    expect(view.textContent).toContain('Obriši direktorij i sadržaj');
    const http = TestBed.inject(HttpTestingController);
    http.expectNone(() => true);

    const confirmation = fixture.componentInstance.confirmDelete();
    const request = http.expectOne('/api/entries/folder-id?recursive=true');
    expect(request.request.method).toBe('DELETE');
    request.flush(null, { status: 204, statusText: 'No Content' });
    await confirmation;

    expect(removeIfCurrent).toHaveBeenCalledExactlyOnceWith('parent', folder.id);
    expect(close).toHaveBeenCalledOnce();
  });

  it('keeps the original single-file delete request', async () => {
    const { fixture } = open(file);
    const view = fixture.nativeElement as HTMLElement;
    expect(view.textContent).toContain('Obriši datoteku');
    expect(view.textContent).not.toContain('poddirektoriji');

    const confirmation = fixture.componentInstance.confirmDelete();
    const request = TestBed.inject(HttpTestingController).expectOne('/api/entries/file-id');
    expect(request.request.method).toBe('DELETE');
    request.flush(null, { status: 204, statusText: 'No Content' });
    await confirmation;
  });
});
