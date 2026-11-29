import { describe, expect, it } from 'vitest';
import { CedarFilePolicy } from '../../src/authorization/cedar/cedar-file-policy.js';
import type { CedarFileAuthorizationFacts } from '../../src/authorization/cedar/cedar-file-policy.js';
import {
  fileDecisionGrantRoles,
  fileDecisionTableIndex,
  fileDecisionTableSize,
} from '../../src/authorization/cedar/file-decision-table-index.js';
import { generateFileDecisionTable } from '../../src/authorization/cedar/generate-file-decision-table.js';
import { fileGrantPermission } from '../../src/db/schema.js';

const now = new Date('2026-11-28T12:00:00.000Z');
const grant = { recipientUserId: 107, fileId: 389, permission: 'viewer', expiresAt: null } as const;
const sharedFile = {
  actor: { userId: 107, active: true },
  file: { id: 389, ownerId: 251, ownerActive: true, deleted: false },
  grant,
  now,
} satisfies CedarFileAuthorizationFacts;

describe('file decision table index', () => {
  it('models all PostgreSQL file grant roles', () => {
    expect([...fileDecisionGrantRoles].sort()).toEqual([...fileGrantPermission.enumValues].sort());
  });

  it('assigns a distinct in-bounds row to every valid combination of facts', () => {
    const grants = [null, ...fileGrantCases()];
    const seen = new Set<number>();
    for (const actorActive of [false, true]) {
      for (const ownerActive of [false, true]) {
        for (const deleted of [false, true]) {
          const ownerIds =
            actorActive === ownerActive
              ? [sharedFile.file.ownerId, sharedFile.actor.userId]
              : [sharedFile.file.ownerId];
          for (const ownerId of ownerIds) {
            for (const grant of grants) {
              const index = fileDecisionTableIndex({
                actor: { ...sharedFile.actor, active: actorActive },
                file: { ...sharedFile.file, ownerId, ownerActive, deleted },
                grant,
                now,
              });
              expect(index).toBeGreaterThanOrEqual(0);
              expect(index).toBeLessThan(fileDecisionTableSize);
              expect(seen.has(index)).toBe(false);
              seen.add(index);
            }
          }
        }
      }
    }
    expect(seen.size).toBe(396);
  });

  it('uses the same row when IDs and timestamps change but their relationships stay the same', () => {
    const future = { ...sharedFile, grant: { ...grant, expiresAt: new Date(now.getTime() + 1) } };
    expect(
      fileDecisionTableIndex({
        actor: { userId: 601, active: true },
        file: { id: 607, ownerId: 613, ownerActive: true, deleted: false },
        grant: {
          recipientUserId: 601,
          fileId: 607,
          permission: 'viewer',
          expiresAt: new Date('2030-07-01T00:00:00.000Z'),
        },
        now: new Date('2030-06-01T00:00:00.000Z'),
      }),
    ).toBe(fileDecisionTableIndex(future));
  });

  it('stores Cedar decisions for shared files with different IDs and expiry times', () => {
    const cedar = new CedarFilePolicy();
    const { actions, rows } = generateFileDecisionTable(cedar);

    for (const grant of [null, ...fileGrantCases()]) {
      const facts = { ...sharedFile, grant };
      const mask = rows[fileDecisionTableIndex(facts)];
      expect(mask).toBeTypeOf('number');
      const allowed = actions.filter((_action, bit) => (Number(mask) & (1 << bit)) !== 0);
      expect(allowed).toEqual(actions.filter((action) => cedar.allows(action, facts)));
    }
  });

  it('rejects contradictory activity when the actor is also the owner', () => {
    expect(() =>
      fileDecisionTableIndex({
        ...sharedFile,
        file: { ...sharedFile.file, ownerId: sharedFile.actor.userId, ownerActive: false },
      }),
    ).toThrow('File decision facts disagree on user activity.');
  });

  it('rejects an invalid request time even when there is no grant', () => {
    expect(() =>
      fileDecisionTableIndex({ ...sharedFile, grant: null, now: new Date(NaN) }),
    ).toThrow('File decision facts require a valid timestamp.');
  });

  it('rejects an invalid grant expiry time', () => {
    expect(() =>
      fileDecisionTableIndex({ ...sharedFile, grant: { ...grant, expiresAt: new Date(NaN) } }),
    ).toThrow('File decision facts require a valid timestamp.');
  });

  it('rejects a grant bound to an invalid recipient ID', () => {
    expect(() =>
      fileDecisionTableIndex({ ...sharedFile, grant: { ...grant, recipientUserId: NaN } }),
    ).toThrow('File decision facts require an integer entity ID.');
  });
});

function fileGrantCases() {
  const expiryDates = [null, new Date(now.getTime() - 50), now, new Date(now.getTime() + 20)];
  return fileGrantPermission.enumValues.flatMap((permission) =>
    expiryDates.flatMap((expiresAt) =>
      [sharedFile.actor.userId, 409].flatMap((recipientUserId) =>
        [sharedFile.file.id, 419].map((fileId) => ({
          permission,
          expiresAt,
          recipientUserId,
          fileId,
        })),
      ),
    ),
  );
}
