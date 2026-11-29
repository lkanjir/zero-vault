import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock, type MockProxy } from 'vitest-mock-extended';
import type { AuthorizationDecisionPolicy } from '../../src/authorization/authorization-policy.js';
import { AuthorizationService } from '../../src/authorization/authorization-service.js';
import type { EntryAuthorizationContext } from '../../src/authorization/authorization.js';

const NOW = new Date('2026-07-30T12:00:00Z');
const ACTOR_USER_ID = 2;
const ENTRY_PUBLIC_ID = '20000000-0000-4000-8000-000000000001';

describe('AuthorizationService', () => {
  let policy: MockProxy<AuthorizationDecisionPolicy>;
  let service: AuthorizationService;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    policy = mock<AuthorizationDecisionPolicy>();
    service = new AuthorizationService(policy);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the trusted context and access level when access is allowed', () => {
    const context = makeContext();
    policy.can.mockReturnValue({
      allowed: true,
      accessLevel: 'editor',
    });

    expect(
      service.authorizeEntryContext({
        action: 'entry:rename',
        entryPublicId: ENTRY_PUBLIC_ID,
        context,
      }),
    ).toStrictEqual({
      context,
      accessLevel: 'editor',
    });
    expect(policy.can).toHaveBeenCalledExactlyOnceWith('entry:rename', context);
  });

  it('authorizes an action against the owner drive root', () => {
    policy.can.mockReturnValue({
      allowed: true,
      accessLevel: 'owner',
    });

    expect(
      service.authorizeDriveRoot({
        actorUserId: ACTOR_USER_ID,
        ownerId: ACTOR_USER_ID,
        action: 'entry:create',
      }),
    ).toBe('owner');
    expect(policy.can).toHaveBeenCalledExactlyOnceWith('entry:create', {
      scope: 'drive-root',
      actor: { userId: ACTOR_USER_ID },
      resource: { ownerId: ACTOR_USER_ID },
      environment: { now: NOW },
    });
  });

  it('maps a hidden drive root denial to entry_not_found', () => {
    policy.can.mockReturnValue({
      allowed: false,
      reason: 'no_active_permission',
      disclosure: 'hidden',
    });

    expect(() =>
      service.authorizeDriveRoot({
        actorUserId: ACTOR_USER_ID,
        ownerId: 1,
        action: 'entry:create',
      }),
    ).toThrow(expect.objectContaining({ code: 'entry_not_found' }));
  });

  it('maps a hidden policy denial to entry_not_found', () => {
    const context = makeContext();
    policy.can.mockReturnValue({
      allowed: false,
      reason: 'no_active_permission',
      disclosure: 'hidden',
    });

    expect(() =>
      service.authorizeEntryContext({
        context,
        entryPublicId: ENTRY_PUBLIC_ID,
        action: 'file:download',
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'entry_not_found',
        options: {
          context: {
            action: 'file:download',
            reason: 'no_active_permission',
            actorUserId: ACTOR_USER_ID,
            entryPublicId: ENTRY_PUBLIC_ID,
          },
        },
      }),
    );
  });

  it('maps a visible policy denial to authorization_denied', () => {
    const context = makeContext();
    policy.can.mockReturnValue({
      allowed: false,
      reason: 'action_not_allowed',
      disclosure: 'visible',
    });

    expect(() =>
      service.authorizeEntryContext({
        context,
        entryPublicId: ENTRY_PUBLIC_ID,
        action: 'entry:rename',
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'authorization_denied',
        options: {
          context: {
            action: 'entry:rename',
            reason: 'action_not_allowed',
            actorUserId: ACTOR_USER_ID,
            entryPublicId: ENTRY_PUBLIC_ID,
          },
        },
      }),
    );
  });
});

function makeContext(): EntryAuthorizationContext {
  return {
    scope: 'entry',
    actor: {
      userId: ACTOR_USER_ID,
      active: true,
    },
    resource: {
      id: 10,
      ownerId: 1,
      ownerActive: true,
      kind: 'file',
      deletedAt: null,
    },
    relationship: {
      grant: {
        fileId: 10,
        recipientUserId: ACTOR_USER_ID,
        permission: 'viewer',
        expiresAt: null,
      },
    },
    environment: {
      now: NOW,
    },
  };
}
