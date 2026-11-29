import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  preparsePolicySet,
  preparseSchema,
  statefulIsAuthorized,
  validate,
} from '@cedar-policy/cedar-wasm/nodejs';
import type { Context, Entities, TypeAndId } from '@cedar-policy/cedar-wasm/nodejs';
import type { FileGrantPermission } from '../../sharing/file-grant.js';
import type { AuthorizationAction } from '../authorization.js';

export type CedarFileAuthorizationFacts = {
  actor: { userId: number; active: boolean };
  file: { id: number; ownerId: number; ownerActive: boolean; deleted: boolean };
  grant: {
    recipientUserId: number;
    fileId: number;
    permission: FileGrantPermission;
    expiresAt: Date | null;
  } | null;
  now: Date;
};

export type CedarFileEvaluator = Pick<CedarFilePolicy, 'allows' | 'version'>;

const SCHEMA_NAME = 'zero-vault-file-schema';
const POLICY_SET_ID = 'zero-vault-file-policies';

export class CedarFilePolicy {
  readonly version: string;

  constructor() {
    const schema = readFileSync(new URL('./policies/file.cedarschema', import.meta.url), 'utf8');
    const policies = {
      staticPolicies: readFileSync(new URL('./policies/file.cedar', import.meta.url), 'utf8'),
    };
    const result = validate({ schema, policies });
    if (result.type !== 'success' || result.validationErrors.length > 0) {
      throw new Error('Cedar file policy failed schema validation.');
    }
    if (
      preparseSchema(SCHEMA_NAME, schema).type !== 'success' ||
      preparsePolicySet(POLICY_SET_ID, policies).type !== 'success'
    ) {
      throw new Error('Cedar file policy could not be loaded.');
    }
    this.version = createHash('sha256')
      .update(schema)
      .update('\0')
      .update(policies.staticPolicies)
      .digest('hex');
  }

  allows(action: AuthorizationAction, { actor, file, grant, now }: CedarFileAuthorizationFacts) {
    const principal = entityUid('User', actor.userId);
    const owner = entityUid('User', file.ownerId);
    const resource = entityUid('File', file.id);
    if (actor.userId === file.ownerId && actor.active !== file.ownerActive) {
      throw new Error('Cedar file authorization facts disagree on user activity.');
    }

    const entities: Entities = [
      { uid: principal, attrs: { active: actor.active }, parents: [] },
      { uid: resource, attrs: { owner: { __entity: owner }, deleted: file.deleted }, parents: [] },
    ];
    if (actor.userId !== file.ownerId) {
      entities.push({ uid: owner, attrs: { active: file.ownerActive }, parents: [] });
    }

    const context: Context = { nowMs: epochMilliseconds(now) };
    if (grant !== null) {
      context['grant'] = {
        recipient: { __entity: entityUid('User', grant.recipientUserId) },
        file: { __entity: entityUid('File', grant.fileId) },
        permission: grant.permission,
        ...(grant.expiresAt === null ? {} : { expiresAtMs: epochMilliseconds(grant.expiresAt) }),
      };
    }

    const result = statefulIsAuthorized({
      principal,
      action: { type: 'Action', id: action },
      resource,
      context,
      entities,
      validateRequest: true,
      preparsedSchemaName: SCHEMA_NAME,
      preparsedPolicySetId: POLICY_SET_ID,
    });
    if (result.type !== 'success' || result.response.diagnostics.errors.length > 0) {
      throw new Error('Cedar could not evaluate the file authorization request.');
    }

    return result.response.decision === 'allow';
  }
}

function entityUid(type: 'User' | 'File', id: number): TypeAndId {
  if (!Number.isSafeInteger(id)) {
    throw new Error('Cedar file authorization requires an integer entity ID.');
  }
  return { type, id: String(id) };
}

function epochMilliseconds(date: Date): number {
  const value = date.getTime();
  if (!Number.isSafeInteger(value)) {
    throw new Error('Cedar file authorization requires a valid timestamp.');
  }
  return value;
}
