import { describe, expect, it, vi } from 'vitest';
import { AuthorizationService } from '../../src/authorization/authorization-service.js';
import type { EntryAuthorizationContext } from '../../src/authorization/authorization.js';
import { CedarFilePolicy } from '../../src/authorization/cedar/cedar-file-policy.js';
import { CedarShadowPolicy } from '../../src/authorization/cedar/cedar-shadow-policy.js';
import { EntryAccessMapper } from '../../src/authorization/entry-access-mapper.js';
import { createTestAuthorizationPolicy } from '../helpers/test-authorization-policy.js';

const VIEWER: EntryAuthorizationContext = {
  scope: 'entry',
  actor: { userId: 2, active: true },
  resource: { id: 3, kind: 'file', ownerId: 1, ownerActive: true, deletedAt: null },
  relationship: { grant: { fileId: 3, recipientUserId: 2, permission: 'viewer', expiresAt: null } },
  environment: { now: new Date('2026-11-29T12:00:00Z') },
};

describe('CedarShadowPolicy', () => {
  it('preserves a hidden table denial when shadow evaluation allows the action', () => {
    const warn = vi.fn();
    const cedar = {
      allows: vi.fn<CedarFilePolicy['allows']>().mockReturnValue(true),
      version: 'test-version',
    };
    const service = new AuthorizationService(
      new CedarShadowPolicy(createTestAuthorizationPolicy(), cedar, { warn }),
    );
    const context = { ...VIEWER, resource: { ...VIEWER.resource, ownerActive: false } };

    expect(() =>
      service.authorizeEntryContext({ action: 'file:download', entryPublicId: 'file', context }),
    ).toThrow(expect.objectContaining({ code: 'entry_not_found' }));
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      {
        action: 'file:download',
        policyVersion: 'test-version',
        event: 'cedar_shadow_mismatch',
        primaryDecision: 'hidden',
        cedarDecision: 'viewer',
      },
      'Cedar shadow decision differs from the primary decision',
    );
  });

  it('reports a visibility mismatch while preserving the table forbidden result', () => {
    const warn = vi.fn();
    const cedar = {
      allows: vi.fn<CedarFilePolicy['allows']>().mockReturnValue(false),
      version: 'test-version',
    };
    const service = new AuthorizationService(
      new CedarShadowPolicy(createTestAuthorizationPolicy(), cedar, { warn }),
    );

    expect(() =>
      service.authorizeEntryContext({
        action: 'entry:rename',
        entryPublicId: 'file',
        context: VIEWER,
      }),
    ).toThrow(expect.objectContaining({ code: 'authorization_denied' }));
    expect(cedar.allows.mock.calls.map(([action]) => action)).toStrictEqual([
      'entry:rename',
      'entry:read',
    ]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      {
        action: 'entry:rename',
        policyVersion: 'test-version',
        event: 'cedar_shadow_mismatch',
        primaryDecision: 'visible',
        cedarDecision: 'hidden',
      },
      'Cedar shadow decision differs from the primary decision',
    );
  });

  it('preserves file capabilities and logs only the changed Cedar capability', () => {
    const warn = vi.fn();
    const cedar = new CedarFilePolicy();
    const allows = cedar.allows.bind(cedar);
    const evaluate = vi
      .spyOn(cedar, 'allows')
      .mockImplementation((action, facts) => action === 'entry:rename' || allows(action, facts));
    const mapper = new EntryAccessMapper(
      new CedarShadowPolicy(createTestAuthorizationPolicy(), cedar, { warn }),
    );

    expect(mapper.map(VIEWER)).toStrictEqual({
      accessLevel: 'viewer',
      capabilities: {
        download: true,
        rename: false,
        replaceContent: false,
        move: false,
        delete: false,
        manageSharing: false,
      },
    });
    expect(evaluate.mock.calls.map(([action]) => action)).toStrictEqual([
      'entry:read',
      'file:download',
      'entry:rename',
      'file:replace',
      'entry:move',
      'entry:delete',
      'share:manage',
    ]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      {
        action: 'entry:rename',
        policyVersion: cedar.version,
        event: 'cedar_shadow_mismatch',
        primaryDecision: false,
        cedarDecision: true,
      },
      'Cedar shadow decision differs from the primary decision',
    );
  });

  it('preserves an allowed table decision and logs no raw facts or exception on a Cedar failure', () => {
    const warn = vi.fn();
    const cedar = {
      allows: vi.fn().mockImplementation(() => {
        throw new Error('internal Cedar details');
      }),
      version: 'test-version',
    };
    const policy = new CedarShadowPolicy(createTestAuthorizationPolicy(), cedar, { warn });

    expect(policy.can('file:download', VIEWER)).toStrictEqual({
      allowed: true,
      accessLevel: 'viewer',
    });
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      {
        action: 'file:download',
        policyVersion: 'test-version',
        event: 'cedar_shadow_evaluation_error',
      },
      'Cedar shadow evaluation failed',
    );
  });

  it('skips Cedar for folders, drive root and actions outside the file schema', () => {
    const warn = vi.fn();
    const cedar = { allows: vi.fn(), version: 'test-version' };
    const primary = createTestAuthorizationPolicy();
    const policy = new CedarShadowPolicy(primary, cedar, { warn });
    const folder = { ...VIEWER, resource: { ...VIEWER.resource, kind: 'folder' as const } };
    const drive = {
      scope: 'drive-root' as const,
      actor: { userId: 1 },
      resource: { ownerId: 1 },
      environment: VIEWER.environment,
    };

    expect(policy.can('folder:download', folder)).toStrictEqual(
      primary.can('folder:download', folder),
    );
    expect(policy.can('folder:download', VIEWER)).toStrictEqual(
      primary.can('folder:download', VIEWER),
    );
    expect(policy.can('entry:list', drive)).toStrictEqual(primary.can('entry:list', drive));
    expect(cedar.allows).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});
