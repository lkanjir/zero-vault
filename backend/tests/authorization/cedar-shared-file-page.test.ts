import { describe, expect, it, vi } from 'vitest';
import { CedarFilePolicy } from '../../src/authorization/cedar/cedar-file-policy.js';
import type { CedarFileAuthorizationFacts } from '../../src/authorization/cedar/cedar-file-policy.js';
import { groupSharedFilePageDecisions } from '../../src/authorization/cedar/cedar-shared-file-page.js';

const NOW = new Date('2026-11-29T12:00:00Z');
const GRANT = { fileId: 3, recipientUserId: 1, permission: 'viewer', expiresAt: null } as const;
const VIEWER: CedarFileAuthorizationFacts = {
  actor: { userId: 1, active: true },
  file: { id: 3, ownerId: 2, ownerActive: true, deleted: false },
  grant: GRANT,
  now: NOW,
};

describe('groupSharedFilePageDecisions', () => {
  it('reuses both allow and deny by role and action only within one page', () => {
    const cedar = new CedarFilePolicy();
    const evaluate = vi.spyOn(cedar, 'allows');
    const page = groupSharedFilePageDecisions(cedar);
    const other = {
      ...VIEWER,
      file: { ...VIEWER.file, id: 4, ownerId: 5 },
      grant: { ...GRANT, fileId: 4, expiresAt: new Date(NOW.getTime() + 1) },
    };
    const editor = { ...other, grant: { ...other.grant, permission: 'editor' as const } };

    expect(page.allows('entry:rename', VIEWER)).toBe(false);
    expect(page.allows('entry:rename', other)).toBe(false);
    expect(page.allows('entry:rename', editor)).toBe(true);
    expect(page.allows('file:download', VIEWER)).toBe(true);
    expect(page.allows('file:download', other)).toBe(true);
    expect(evaluate).toHaveBeenCalledTimes(3);

    expect(groupSharedFilePageDecisions(cedar).allows('entry:rename', other)).toBe(false);
    expect(evaluate).toHaveBeenCalledTimes(4);
  });

  it.each([
    { reason: 'inactive actor', facts: { ...VIEWER, actor: { ...VIEWER.actor, active: false } } },
    {
      reason: 'inactive owner',
      facts: { ...VIEWER, file: { ...VIEWER.file, ownerActive: false } },
    },
    { reason: 'deleted file', facts: { ...VIEWER, file: { ...VIEWER.file, deleted: true } } },
    { reason: 'missing grant', facts: { ...VIEWER, grant: null } },
    { reason: 'wrong recipient', facts: { ...VIEWER, grant: { ...GRANT, recipientUserId: 9 } } },
    { reason: 'wrong file', facts: { ...VIEWER, grant: { ...GRANT, fileId: 9 } } },
    {
      reason: 'grant expiring at the evaluation time',
      facts: { ...VIEWER, grant: { ...GRANT, expiresAt: NOW } },
    },
  ])('evaluates an ineligible row individually for $reason', ({ facts }) => {
    const cedar = new CedarFilePolicy();
    const evaluate = vi.spyOn(cedar, 'allows');
    const page = groupSharedFilePageDecisions(cedar);

    expect(page.allows('file:download', VIEWER)).toBe(true);
    expect(page.allows('file:download', facts)).toBe(false);
    expect(evaluate).toHaveBeenLastCalledWith('file:download', facts);
    expect(evaluate).toHaveBeenCalledTimes(2);
  });

  it('uses the actual owner decision for an owner row', () => {
    const page = groupSharedFilePageDecisions(new CedarFilePolicy());
    const owner = { ...VIEWER, file: { ...VIEWER.file, ownerId: VIEWER.actor.userId } };

    expect(page.allows('entry:rename', VIEWER)).toBe(false);
    expect(page.allows('entry:rename', owner)).toBe(true);
  });

  it('propagates invalid timestamps instead of reusing a valid row decision', () => {
    const page = groupSharedFilePageDecisions(new CedarFilePolicy());
    const invalid = new Date(NaN);

    expect(page.allows('file:download', VIEWER)).toBe(true);
    expect(() => page.allows('file:download', { ...VIEWER, now: invalid })).toThrow(
      'valid timestamp',
    );
    expect(() =>
      page.allows('file:download', { ...VIEWER, grant: { ...GRANT, expiresAt: invalid } }),
    ).toThrow('valid timestamp');
  });
});
