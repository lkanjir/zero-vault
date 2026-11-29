import type { FileGrantPermission } from '../../sharing/file-grant.js';
import type { AuthorizationAction } from '../authorization.js';
import type { CedarFileAuthorizationFacts } from './cedar-file-policy.js';

export const fileDecisionActions = [
  'entry:read',
  'entry:rename',
  'entry:move',
  'entry:delete',
  'file:download',
  'file:replace',
  'share:read',
  'share:manage',
] as const satisfies readonly AuthorizationAction[];

export const fileDecisionGrantRoles = [
  'viewer',
  'editor',
] as const satisfies readonly FileGrantPermission[];

// Each role has four expiry states and four combinations of recipient/file matches.
const grantStates = 1 + fileDecisionGrantRoles.length * 4 * 4;
export const fileDecisionTableSize = 16 * grantStates;

export function fileDecisionTableIndex({ actor, file, grant, now }: CedarFileAuthorizationFacts) {
  const isOwner = entityId(actor.userId) === entityId(file.ownerId);
  const fileId = entityId(file.id);
  const nowMs = milliseconds(now);
  if (isOwner && actor.active !== file.ownerActive) {
    throw new Error('File decision facts disagree on user activity.');
  }

  const fileState =
    flag(actor.active) +
    (flag(file.ownerActive) << 1) +
    (flag(file.deleted) << 2) +
    (Number(isOwner) << 3);
  if (grant === null) {
    return fileState * grantStates;
  }

  const role = fileDecisionGrantRoles.indexOf(grant.permission);
  if (role === -1) {
    throw new Error('File decision facts contain an unknown grant role.');
  }
  const recipientMatches = entityId(grant.recipientUserId) === actor.userId;
  const fileMatches = entityId(grant.fileId) === fileId;
  const expiry = expiryState(grant.expiresAt, nowMs);
  const grantState =
    1 + role * 16 + expiry * 4 + Number(fileMatches) * 2 + Number(recipientMatches);
  return fileState * grantStates + grantState;
}

function expiryState(expiresAt: Date | null, nowMs: number) {
  if (expiresAt === null) return 0;
  const expiryMs = milliseconds(expiresAt);
  if (expiryMs < nowMs) return 1;
  if (expiryMs === nowMs) return 2;
  return 3;
}

function milliseconds(date: Date) {
  const value = date.getTime();
  if (!Number.isSafeInteger(value)) {
    throw new Error('File decision facts require a valid timestamp.');
  }
  return value;
}

function entityId(value: number) {
  if (!Number.isSafeInteger(value)) {
    throw new Error('File decision facts require an integer entity ID.');
  }
  return value;
}

function flag(value: boolean) {
  if (typeof value !== 'boolean') {
    throw new Error('File decision facts require a boolean state.');
  }
  return Number(value);
}
