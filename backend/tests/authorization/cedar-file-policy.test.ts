import { describe, expect, it } from 'vitest';
import type { AuthorizationAction } from '../../src/authorization/authorization.js';
import { CedarFilePolicy } from '../../src/authorization/cedar/cedar-file-policy.js';
import type { CedarFileAuthorizationFacts } from '../../src/authorization/cedar/cedar-file-policy.js';

const FILE_ACTIONS: readonly AuthorizationAction[] = [
  'entry:read',
  'entry:rename',
  'entry:move',
  'entry:delete',
  'file:download',
  'file:replace',
  'share:read',
  'share:manage',
];

const NOW = new Date('2026-11-28T12:00:00.000Z');
const OWNER = { userId: 1, active: true };
const RECIPIENT = { userId: 2, active: true };
const FILE = { id: 3, ownerId: OWNER.userId, ownerActive: true, deleted: false };
const VIEWER_GRANT = {
  fileId: FILE.id,
  recipientUserId: RECIPIENT.userId,
  permission: 'viewer',
  expiresAt: null,
} as const;
const EDITOR_GRANT = { ...VIEWER_GRANT, permission: 'editor' } as const;

const SHARED_FILE: CedarFileAuthorizationFacts = {
  actor: RECIPIENT,
  file: FILE,
  grant: VIEWER_GRANT,
  now: NOW,
};

const VIEWER_ACTIONS = ['entry:read', 'file:download'];
const EDITOR_ACTIONS = ['entry:read', 'entry:rename', 'file:download', 'file:replace'];

describe('CedarFilePolicy', () => {
  const cedar = new CedarFilePolicy();

  it.each([
    {
      scenario: 'an active owner',
      facts: { ...SHARED_FILE, actor: OWNER, grant: null },
      allowedActions: FILE_ACTIONS,
    },
    {
      scenario: 'an inactive owner acting on their own file',
      facts: {
        ...SHARED_FILE,
        actor: { ...OWNER, active: false },
        file: { ...FILE, ownerActive: false },
        grant: null,
      },
      allowedActions: [],
    },
    {
      scenario: 'an active owner acting on their own deleted file',
      facts: { ...SHARED_FILE, actor: OWNER, file: { ...FILE, deleted: true }, grant: null },
      allowedActions: [],
    },
    { scenario: 'a viewer', facts: SHARED_FILE, allowedActions: VIEWER_ACTIONS },
    {
      scenario: 'an editor',
      facts: { ...SHARED_FILE, grant: EDITOR_GRANT },
      allowedActions: EDITOR_ACTIONS,
    },
    { scenario: 'a missing grant', facts: { ...SHARED_FILE, grant: null }, allowedActions: [] },
    {
      scenario: 'a grant expiring one millisecond before the request',
      facts: { ...SHARED_FILE, grant: { ...VIEWER_GRANT, expiresAt: new Date(NOW.getTime() - 1) } },
      allowedActions: [],
    },
    {
      scenario: 'a grant expiring exactly at the request time',
      facts: { ...SHARED_FILE, grant: { ...VIEWER_GRANT, expiresAt: NOW } },
      allowedActions: [],
    },
    {
      scenario: 'a grant expiring one millisecond after the request',
      facts: { ...SHARED_FILE, grant: { ...VIEWER_GRANT, expiresAt: new Date(NOW.getTime() + 1) } },
      allowedActions: VIEWER_ACTIONS,
    },
    {
      scenario: 'a deleted file',
      facts: { ...SHARED_FILE, file: { ...FILE, deleted: true }, grant: EDITOR_GRANT },
      allowedActions: [],
    },
    {
      scenario: 'an inactive owner with an active viewer grant',
      facts: { ...SHARED_FILE, file: { ...FILE, ownerActive: false } },
      allowedActions: [],
    },
    {
      scenario: 'an inactive owner with an active editor grant',
      facts: { ...SHARED_FILE, file: { ...FILE, ownerActive: false }, grant: EDITOR_GRANT },
      allowedActions: [],
    },
  ])('allows exactly the expected file actions with $scenario', ({ facts, allowedActions }) => {
    expect(FILE_ACTIONS.filter((action) => cedar.allows(action, facts))).toStrictEqual(
      allowedActions,
    );
  });

  it('denies every file action for an inactive actor', () => {
    const facts = { ...SHARED_FILE, actor: { ...RECIPIENT, active: false }, grant: EDITOR_GRANT };

    for (const action of FILE_ACTIONS) {
      expect(cedar.allows(action, facts), action).toBe(false);
    }
  });

  it.each([
    { mismatch: 'another recipient', grant: { ...EDITOR_GRANT, recipientUserId: 5 } },
    { mismatch: 'another file', grant: { ...EDITOR_GRANT, fileId: 4 } },
  ])('denies every file action with a grant for $mismatch', ({ grant }) => {
    for (const action of FILE_ACTIONS) {
      expect(cedar.allows(action, { ...SHARED_FILE, grant }), action).toBe(false);
    }
  });

  it('rejects a folder action in a file authorization request', () => {
    expect(() => cedar.allows('folder:download', SHARED_FILE)).toThrow(
      'Cedar could not evaluate the file authorization request.',
    );
  });

  it('rejects a request with an invalid evaluation time', () => {
    expect(() => cedar.allows('entry:read', { ...SHARED_FILE, now: new Date(NaN) })).toThrow(
      'Cedar file authorization requires a valid timestamp.',
    );
  });

  it('rejects conflicting activity facts for the same user', () => {
    const facts = { ...SHARED_FILE, actor: { ...OWNER, active: false }, grant: null };

    expect(() => cedar.allows('entry:read', facts)).toThrow(
      'Cedar file authorization facts disagree on user activity.',
    );
  });
});
