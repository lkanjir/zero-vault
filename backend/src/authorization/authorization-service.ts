import { AppError } from '../shared/errors/api/app-error.js';
import type { AuthorizationDecisionPolicy } from './authorization-policy.js';
import type {
  AuthorizationAction,
  AccessLevel,
  EntryAuthorizationContext,
  DriveRootAuthorizationContext,
} from './authorization.js';

export type AuthorizationResult = {
  context: EntryAuthorizationContext;
  accessLevel: AccessLevel;
};

export class AuthorizationService {
  constructor(private readonly policy: AuthorizationDecisionPolicy) {}

  authorizeDriveRoot(input: {
    actorUserId: number;
    ownerId: number;
    action: AuthorizationAction;
  }): AccessLevel {
    const context: DriveRootAuthorizationContext = {
      scope: 'drive-root',
      actor: {
        userId: input.actorUserId,
      },
      resource: {
        ownerId: input.ownerId,
      },
      environment: {
        now: new Date(),
      },
    };

    const decision = this.policy.can(input.action, context);

    if (!decision.allowed) {
      throw new AppError(
        decision.disclosure === 'hidden' ? 'entry_not_found' : 'authorization_denied',
        {
          context: {
            action: input.action,
            reason: decision.reason,
            actorUserId: input.actorUserId,
            ownerId: input.ownerId,
          },
        },
      );
    }

    return decision.accessLevel;
  }

  authorizeEntryContext(input: {
    action: AuthorizationAction;
    entryPublicId: string;
    context: EntryAuthorizationContext;
  }): AuthorizationResult {
    const decision = this.policy.can(input.action, input.context);

    if (!decision.allowed) {
      throw new AppError(
        decision.disclosure === 'hidden' ? 'entry_not_found' : 'authorization_denied',
        {
          context: {
            action: input.action,
            reason: decision.reason,
            actorUserId: input.context.actor.userId,
            entryPublicId: input.entryPublicId,
          },
        },
      );
    }

    return {
      context: input.context,
      accessLevel: decision.accessLevel,
    };
  }
}
