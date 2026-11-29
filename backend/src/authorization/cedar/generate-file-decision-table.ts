import assert from 'node:assert/strict';
import type { CedarFileAuthorizationFacts, CedarFilePolicy } from './cedar-file-policy.js';
import {
  fileDecisionActions,
  fileDecisionGrantRoles,
  fileDecisionTableIndex,
  fileDecisionTableSize,
} from './file-decision-table-index.js';

const now = new Date(1000);
const expiryDates = [null, new Date(999), now, new Date(1001)];

function grantCases(actorId: number, targetFileId: number) {
  const grants: CedarFileAuthorizationFacts['grant'][] = [null];
  for (const permission of fileDecisionGrantRoles) {
    for (const expiresAt of expiryDates) {
      for (const recipientUserId of [actorId, 4]) {
        for (const fileId of [targetFileId, 5]) {
          grants.push({ permission, expiresAt, recipientUserId, fileId });
        }
      }
    }
  }
  return grants;
}

export function generateFileDecisionTable(evaluator: Pick<CedarFilePolicy, 'allows'>) {
  const rows = Array.from({ length: fileDecisionTableSize }, (): number | null => null);
  for (let state = 0; state < 16; state += 1) {
    const actor = { userId: 1, active: Boolean(state & 1) };
    const isOwner = Boolean(state & 8);
    const file = {
      id: 3,
      ownerId: isOwner ? actor.userId : 2,
      ownerActive: Boolean(state & 2),
      deleted: Boolean(state & 4),
    };
    if (isOwner && actor.active !== file.ownerActive) continue;

    for (const grant of grantCases(actor.userId, file.id)) {
      const facts = { actor, file, grant, now };
      const index = fileDecisionTableIndex(facts);
      assert.equal(rows[index], null, `Invalid or duplicate file decision table index ${index}`);
      rows[index] = fileDecisionActions.reduce(
        (mask, action, bit) => mask | (evaluator.allows(action, facts) ? 1 << bit : 0),
        0,
      );
    }
  }
  return { actions: fileDecisionActions, rows };
}
