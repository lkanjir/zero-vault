import type { AppLogger } from '../../shared/logging/logger.js';
import type {
  AccessLevel,
  AuthorizationAction,
  EntryAuthorizationContext,
} from '../authorization.js';
import { isFileAuthorizationAction } from '../authorization-policy.js';
import type {
  AuthorizationDecisionPolicy,
  PolicyContext,
  PolicyDecision,
} from '../authorization-policy.js';
import { CedarFilePolicy } from './cedar-file-policy.js';
import type { CedarFileAuthorizationFacts, CedarFileEvaluator } from './cedar-file-policy.js';
import { groupSharedFilePageDecisions } from './cedar-shared-file-page.js';

type ShadowDecision = AccessLevel | 'hidden' | 'visible' | 'unexpected_allow' | boolean;

export class CedarShadowPolicy implements AuthorizationDecisionPolicy {
  constructor(
    private readonly primary: AuthorizationDecisionPolicy,
    private readonly cedar: CedarFileEvaluator,
    private readonly logger: Pick<AppLogger, 'warn'>,
  ) {}

  forSharedFilePage(): AuthorizationDecisionPolicy {
    return new CedarShadowPolicy(
      this.primary,
      groupSharedFilePageDecisions(this.cedar),
      this.logger,
    );
  }

  can(action: AuthorizationAction, context: PolicyContext): PolicyDecision {
    const decision = this.primary.can(action, context);
    this.compare(
      action,
      context,
      decision.allowed ? decision.accessLevel : decision.disclosure,
      (facts) => {
        if (this.cedar.allows(action, facts)) {
          return facts.actor.userId === facts.file.ownerId
            ? 'owner'
            : (facts.grant?.permission ?? 'unexpected_allow');
        }
        const visible = action !== 'entry:read' && this.cedar.allows('entry:read', facts);
        return visible ? 'visible' : 'hidden';
      },
    );
    return decision;
  }

  allows(action: AuthorizationAction, context: EntryAuthorizationContext): boolean {
    const allowed = this.primary.allows(action, context);
    this.compare(action, context, allowed, (facts) => this.cedar.allows(action, facts));
    return allowed;
  }

  private compare(
    action: AuthorizationAction,
    context: PolicyContext,
    typeScriptDecision: ShadowDecision,
    evaluate: (facts: CedarFileAuthorizationFacts) => ShadowDecision,
  ): void {
    if (
      context.scope !== 'entry' ||
      context.resource.kind !== 'file' ||
      !isFileAuthorizationAction(action)
    ) {
      return;
    }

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
    let cedarDecision: ShadowDecision;
    try {
      cedarDecision = evaluate(facts);
    } catch {
      this.logger.warn(
        { ...bindings, event: 'cedar_shadow_evaluation_error' },
        'Cedar shadow evaluation failed',
      );
      return;
    }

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
