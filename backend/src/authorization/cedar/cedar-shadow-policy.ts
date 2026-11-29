import type { AppLogger } from '../../shared/logging/logger.js';
import type {
  AccessLevel,
  AuthorizationAction,
  EntryAuthorizationContext,
} from '../authorization.js';
import type {
  AuthorizationDecisionPolicy,
  PolicyContext,
  PolicyDecision,
} from '../authorization-policy.js';
import { toCedarFileFacts } from './cedar-file-facts.js';
import { CedarFilePolicy } from './cedar-file-policy.js';
import type { CedarFileAuthorizationFacts, CedarFileEvaluator } from './cedar-file-policy.js';
import { groupSharedFilePageDecisions } from './cedar-shared-file-page.js';
import { fileDecisionActions } from './file-decision-table-index.js';

type ShadowDecision = AccessLevel | 'hidden' | 'visible' | 'unexpected_allow' | boolean;

export class CedarShadowPolicy implements AuthorizationDecisionPolicy {
  constructor(
    private readonly primary: AuthorizationDecisionPolicy,
    private readonly cedar: CedarFileEvaluator,
    private readonly logger: Pick<AppLogger, 'warn'>,
  ) {}

  forSharedFilePage(): AuthorizationDecisionPolicy {
    return new CedarShadowPolicy(
      this.primary.forSharedFilePage(),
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
    primaryDecision: ShadowDecision,
    evaluate: (facts: CedarFileAuthorizationFacts) => ShadowDecision,
  ): void {
    if (
      context.scope !== 'entry' ||
      context.resource.kind !== 'file' ||
      !fileDecisionActions.some((fileAction) => fileAction === action)
    ) {
      return;
    }

    const bindings = { action, policyVersion: this.cedar.version };
    let cedarDecision: ShadowDecision;
    try {
      cedarDecision = evaluate(toCedarFileFacts(context));
    } catch {
      this.logger.warn(
        { ...bindings, event: 'cedar_shadow_evaluation_error' },
        'Cedar shadow evaluation failed',
      );
      return;
    }

    if (cedarDecision !== primaryDecision) {
      this.logger.warn(
        { ...bindings, event: 'cedar_shadow_mismatch', primaryDecision, cedarDecision },
        'Cedar shadow decision differs from the primary decision',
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
