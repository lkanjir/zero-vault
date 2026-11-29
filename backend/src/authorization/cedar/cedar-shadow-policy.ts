import type { AppLogger } from '../../shared/logging/logger.js';
import type { AuthorizationAction, EntryAuthorizationContext } from '../authorization.js';
import { isFileAuthorizationAction } from '../authorization-policy.js';
import type {
  AuthorizationDecisionPolicy,
  PolicyContext,
  PolicyDecision,
} from '../authorization-policy.js';
import { CedarFilePolicy } from './cedar-file-policy.js';
import type { CedarFileAuthorizationFacts } from './cedar-file-policy.js';

export class CedarShadowPolicy implements AuthorizationDecisionPolicy {
  constructor(
    private readonly primary: AuthorizationDecisionPolicy,
    private readonly cedar: Pick<CedarFilePolicy, 'allows' | 'version'>,
    private readonly logger: Pick<AppLogger, 'warn'>,
  ) {}

  can(action: AuthorizationAction, context: PolicyContext): PolicyDecision {
    const decision = this.primary.can(action, context);
    if (
      context.scope === 'entry' &&
      context.resource.kind === 'file' &&
      isFileAuthorizationAction(action)
    ) {
      this.compare(action, context, decision);
    }
    return decision;
  }

  private compare(
    action: AuthorizationAction,
    context: EntryAuthorizationContext,
    decision: PolicyDecision,
  ): void {
    const { actor, resource, relationship, environment } = context;
    const { grant } = relationship;
    const facts: CedarFileAuthorizationFacts = {
      actor,
      file: {
        id: resource.id,
        ownerId: resource.ownerId,
        ownerActive: resource.ownerActive,
        deleted: resource.deletedAt !== null,
      },
      grant:
        grant && grant.recipientUserId !== null
          ? { ...grant, recipientUserId: grant.recipientUserId }
          : null,
      now: environment.now,
    };
    const bindings = { action, policyVersion: this.cedar.version };
    let cedarDecision;
    try {
      if (this.cedar.allows(action, facts)) {
        cedarDecision =
          actor.userId === resource.ownerId
            ? 'owner'
            : (facts.grant?.permission ?? 'unexpected_allow');
      } else {
        const visible = action !== 'entry:read' && this.cedar.allows('entry:read', facts);
        cedarDecision = visible ? 'visible' : 'hidden';
      }
    } catch {
      this.logger.warn(
        { ...bindings, event: 'cedar_shadow_evaluation_error' },
        'Cedar shadow evaluation failed',
      );
      return;
    }

    const typeScriptDecision = decision.allowed ? decision.accessLevel : decision.disclosure;
    if (cedarDecision !== typeScriptDecision) {
      this.logger.warn(
        { ...bindings, event: 'cedar_shadow_mismatch', typeScriptDecision, cedarDecision },
        'Cedar shadow decision differs from TypeScript',
      );
    }
  }
}

export function createCedarShadowPolicy(
  primary: AuthorizationDecisionPolicy,
  logger: AppLogger,
): CedarShadowPolicy {
  const cedar = new CedarFilePolicy();
  logger.info(
    { event: 'cedar_shadow_enabled', policyVersion: cedar.version },
    'Cedar shadow evaluation enabled',
  );
  return new CedarShadowPolicy(primary, cedar, logger);
}
