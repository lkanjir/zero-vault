import type {
  AuthorizationAction,
  DriveRootAuthorizationContext,
  AccessLevel,
  EntryAuthorizationContext,
} from './authorization.js';

export type PolicyContext = DriveRootAuthorizationContext | EntryAuthorizationContext;

type DenialReason =
  | 'resource_deleted'
  | 'owner_inactive'
  | 'no_active_permission'
  | 'action_not_allowed'
  | 'action_not_applicable';

export type PolicyDecision =
  | {
      allowed: true;
      accessLevel: AccessLevel;
    }
  | {
      allowed: false;
      reason: DenialReason;
      disclosure: 'hidden' | 'visible';
    };

export interface AuthorizationDecisionPolicy {
  forSharedFilePage(): AuthorizationDecisionPolicy;
  allows(action: AuthorizationAction, context: EntryAuthorizationContext): boolean;
  can(action: AuthorizationAction, context: PolicyContext): PolicyDecision;
}

const driveRootActions = new Set<AuthorizationAction>(['entry:list', 'entry:create', 'audit:read']);
const folderActions = new Set<AuthorizationAction>([
  'entry:list',
  'entry:read',
  'entry:create',
  'entry:rename',
  'entry:move',
  'entry:delete',
  'folder:download',
]);

export class NonFileAuthorizationPolicy implements AuthorizationDecisionPolicy {
  forSharedFilePage(): AuthorizationDecisionPolicy {
    return this;
  }

  allows(action: AuthorizationAction, context: EntryAuthorizationContext): boolean {
    return this.can(action, context).allowed;
  }

  can(action: AuthorizationAction, context: PolicyContext): PolicyDecision {
    if (context.scope === 'entry') {
      if (context.resource.kind !== 'folder') {
        throw new Error('File authorization requires the Cedar file policy.');
      }
      if (context.resource.deletedAt !== null) {
        return { allowed: false, reason: 'resource_deleted', disclosure: 'hidden' };
      }
      if (!context.resource.ownerActive) {
        return { allowed: false, reason: 'owner_inactive', disclosure: 'hidden' };
      }
    }

    if (context.actor.userId !== context.resource.ownerId) {
      return { allowed: false, reason: 'no_active_permission', disclosure: 'hidden' };
    }

    const actions = context.scope === 'entry' ? folderActions : driveRootActions;
    if (!actions.has(action)) {
      return { allowed: false, reason: 'action_not_applicable', disclosure: 'visible' };
    }

    return { allowed: true, accessLevel: 'owner' };
  }
}
