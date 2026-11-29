import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type {
  AuthorizationDecisionPolicy,
  PolicyContext,
  PolicyDecision,
} from '../authorization-policy.js';
import type { AuthorizationAction, EntryAuthorizationContext } from '../authorization.js';
import { toCedarFileFacts } from './cedar-file-facts.js';
import {
  fileDecisionActions,
  fileDecisionTableIndex,
  fileDecisionTableSize,
} from './file-decision-table-index.js';

export type FileDecisionTable = {
  actions: readonly (typeof fileDecisionActions)[number][];
  rows: readonly (number | null)[];
};

const actionBits = new Map<AuthorizationAction, number>(
  fileDecisionActions.map((action, index) => [action, 1 << index]),
);
const readBit = 1 << fileDecisionActions.indexOf('entry:read');
const fileTableSchema = z.object({
  actions: z.array(z.enum(fileDecisionActions)).length(fileDecisionActions.length),
  rows: z
    .array(
      z
        .number()
        .int()
        .min(0)
        .max((1 << fileDecisionActions.length) - 1)
        .nullable(),
    )
    .length(fileDecisionTableSize),
});

export function loadFileDecisionTable(): FileDecisionTable {
  const json = readFileSync(new URL('./file-decision-table.json', import.meta.url), 'utf8');
  const table = fileTableSchema.parse(JSON.parse(json));
  if (!fileDecisionActions.every((action, index) => action === table.actions[index])) {
    throw new Error('Unexpected action order in the Cedar file decision table.');
  }
  return table;
}

export class CedarFileTablePolicy implements AuthorizationDecisionPolicy {
  constructor(
    private readonly table: FileDecisionTable,
    private readonly nonFilePolicy: AuthorizationDecisionPolicy,
  ) {}

  forSharedFilePage(): AuthorizationDecisionPolicy {
    return this;
  }

  allows(action: AuthorizationAction, context: EntryAuthorizationContext): boolean {
    if (context.resource.kind !== 'file') return this.nonFilePolicy.allows(action, context);
    const bit = actionBits.get(action);
    return bit !== undefined && (this.maskFor(context) & bit) !== 0;
  }

  can(action: AuthorizationAction, context: PolicyContext): PolicyDecision {
    if (context.scope !== 'entry' || context.resource.kind !== 'file') {
      return this.nonFilePolicy.can(action, context);
    }

    const mask = this.maskFor(context);
    const bit = actionBits.get(action);
    if (bit !== undefined && (mask & bit) !== 0) {
      const accessLevel =
        context.actor.userId === context.resource.ownerId
          ? 'owner'
          : context.relationship.grant?.permission;
      if (accessLevel === undefined) throw new Error('Allowed file decision has no access level.');
      return { allowed: true, accessLevel };
    }

    if ((mask & readBit) !== 0) {
      return {
        allowed: false,
        reason: bit === undefined ? 'action_not_applicable' : 'action_not_allowed',
        disclosure: 'visible',
      };
    }
    return { allowed: false, reason: 'no_active_permission', disclosure: 'hidden' };
  }

  private maskFor(context: EntryAuthorizationContext): number {
    const mask = this.table.rows[fileDecisionTableIndex(toCedarFileFacts(context))];
    if (mask == null) throw new Error('Missing Cedar file decision for the supplied facts.');
    return mask;
  }
}
