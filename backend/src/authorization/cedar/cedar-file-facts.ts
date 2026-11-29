import type { EntryAuthorizationContext } from '../authorization.js';
import type { CedarFileAuthorizationFacts } from './cedar-file-policy.js';

export function toCedarFileFacts({
  actor,
  resource,
  relationship: { grant },
  environment,
}: EntryAuthorizationContext): CedarFileAuthorizationFacts {
  return {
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
}
