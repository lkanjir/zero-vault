import type { FileGrantPermission } from '../../sharing/file-grant.js';
import type { AuthorizationAction } from '../authorization.js';
import type { CedarFileAuthorizationFacts, CedarFileEvaluator } from './cedar-file-policy.js';

export function groupSharedFilePageDecisions(evaluator: CedarFileEvaluator): CedarFileEvaluator {
  const decisions = {
    viewer: new Map<AuthorizationAction, boolean>(),
    editor: new Map<AuthorizationAction, boolean>(),
  };

  return {
    version: evaluator.version,
    allows(action, facts) {
      const permission = sharedFilePermission(facts);
      if (permission === null) {
        return evaluator.allows(action, facts);
      }

      const group = decisions[permission];
      const cached = group.get(action);
      if (cached !== undefined) {
        return cached;
      }

      const allowed = evaluator.allows(action, facts);
      group.set(action, allowed);
      return allowed;
    },
  };
}

function sharedFilePermission({
  actor,
  file,
  grant,
  now,
}: CedarFileAuthorizationFacts): FileGrantPermission | null {
  // CI proves equivalence within the scope in shared-file-listing-scope.cedar.
  if (
    grant === null ||
    (grant.permission !== 'viewer' && grant.permission !== 'editor') ||
    !actor.active ||
    !file.ownerActive ||
    file.deleted ||
    actor.userId === file.ownerId ||
    grant.recipientUserId !== actor.userId ||
    grant.fileId !== file.id
  ) {
    return null;
  }

  const timestamp = now.getTime();
  const expiresAt = grant.expiresAt?.getTime();
  if (
    !Number.isSafeInteger(actor.userId) ||
    !Number.isSafeInteger(file.ownerId) ||
    !Number.isSafeInteger(file.id) ||
    !Number.isSafeInteger(timestamp) ||
    (expiresAt !== undefined && (!Number.isSafeInteger(expiresAt) || expiresAt <= timestamp))
  ) {
    return null;
  }

  return grant.permission;
}
