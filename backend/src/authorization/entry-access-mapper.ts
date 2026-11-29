import type { AuthorizationDecisionPolicy } from './authorization-policy.js';
import type { AuthorizationAction, EntryAuthorizationContext } from './authorization.js';
import type { EntryAccessResponse } from './dto.js';

export class EntryAccessMapper {
  constructor(private readonly policy: AuthorizationDecisionPolicy) {}

  forSharedFilePage(): EntryAccessMapper {
    const policy = this.policy.forSharedFilePage();
    return policy === this.policy ? this : new EntryAccessMapper(policy);
  }

  map(context: EntryAuthorizationContext): EntryAccessResponse {
    const readDecision = this.policy.can('entry:read', context);
    if (!readDecision.allowed) {
      throw new Error('Cannot map access for an unauthorized entry.');
    }

    const allows = (action: AuthorizationAction): boolean => this.policy.allows(action, context);

    const downloadAction: AuthorizationAction =
      context.resource.kind === 'file' ? 'file:download' : 'folder:download';

    return {
      accessLevel: readDecision.accessLevel,
      capabilities: {
        download: allows(downloadAction),
        rename: allows('entry:rename'),
        replaceContent: allows('file:replace'),
        move: allows('entry:move'),
        delete: allows('entry:delete'),
        manageSharing: allows('share:manage'),
      },
    };
  }
}
