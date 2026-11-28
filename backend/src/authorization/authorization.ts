import type { EntryKind } from '../entry/entry.js';
import type { FileGrant, FileGrantPermission } from '../sharing/file-grant.js';

export const authorizationActions = [
  'entry:list',
  'entry:read',
  'entry:create',
  'entry:rename',
  'entry:move',
  'entry:delete',
  'file:download',
  'file:replace',
  'folder:download',
  'share:read',
  'share:manage',
  'audit:read',
] as const;

export type AuthorizationAction = (typeof authorizationActions)[number];

type AuthorizationContextBase = {
  environment: {
    now: Date;
  };
};

export type DriveRootAuthorizationContext = AuthorizationContextBase & {
  scope: 'drive-root';
  actor: {
    userId: number;
  };
  resource: {
    ownerId: number;
  };
};

export type EntryAuthorizationContext = AuthorizationContextBase & {
  scope: 'entry';
  actor: {
    userId: number;
    active: boolean;
  };
  resource: {
    id: number;
    ownerId: number;
    ownerActive: boolean;
    kind: EntryKind;
    deletedAt: Date | null;
  };
  relationship: {
    grant: Pick<FileGrant, 'fileId' | 'recipientUserId' | 'permission' | 'expiresAt'> | null;
  };
};

export type AccessLevel = FileGrantPermission | 'owner';
