import assert from 'node:assert/strict';
import { URL } from 'node:url';
import {
  fileDecisionActions,
  fileDecisionGrantRoles,
  fileDecisionTableIndex,
  fileDecisionTableSize,
} from '../dist/authorization/cedar/file-decision-table-index.js';

export const fileDecisionTablePath = new URL(
  '../dist/authorization/cedar/file-decision-table.json',
  import.meta.url,
);

const now = new Date(1000);
const expiryCases = [
  { expiresAt: null, condition: '!(context.grant has expiresAtMs)' },
  ...['<', '==', '>'].map((operator, index) => ({
    expiresAt: new Date(now.getTime() + index - 1),
    condition: `context.grant has expiresAtMs && context.grant.expiresAtMs ${operator} context.nowMs`,
  })),
];

function grantCases(actor, file) {
  const cases = [{ grant: null, condition: '!(context has grant)' }];
  for (const permission of fileDecisionGrantRoles) {
    for (const { expiresAt, condition: expiryCondition } of expiryCases) {
      for (const matches of [0, 1, 2, 3]) {
        const recipientMatches = Boolean(matches & 1);
        const fileMatches = Boolean(matches & 2);
        const grant = {
          permission,
          recipientUserId: recipientMatches ? actor.userId : 4,
          fileId: fileMatches ? file.id : 5,
          expiresAt,
        };
        const conditions = [
          `context.grant.permission == ${JSON.stringify(permission)}`,
          `(context.grant.recipient == principal) == ${recipientMatches}`,
          `(context.grant.file == resource) == ${fileMatches}`,
          expiryCondition,
        ];
        cases.push({
          grant,
          condition: `(if context has grant then ${conditions.join(' && ')} else false)`,
        });
      }
    }
  }
  return cases;
}

function fileDecisionCases() {
  const rows = Array.from({ length: fileDecisionTableSize }, () => null);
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

    for (const { grant, condition } of grantCases(actor, file)) {
      const facts = { actor, file, grant, now };
      const index = fileDecisionTableIndex(facts);
      assert.equal(rows[index], null, `Invalid or duplicate file decision table index ${index}`);
      rows[index] = {
        facts,
        conditions: [
          `principal.active == ${actor.active}`,
          `resource.owner.active == ${file.ownerActive}`,
          `resource.deleted == ${file.deleted}`,
          `(principal == resource.owner) == ${isOwner}`,
          condition,
        ],
      };
    }
  }
  return rows;
}

export function generateFileDecisionTable(evaluator) {
  return {
    actions: fileDecisionActions,
    rows: fileDecisionCases().map((row) => {
      if (row === null) return null;
      return fileDecisionActions.reduce(
        (mask, action, bit) => mask | (evaluator.allows(action, row.facts) ? 1 << bit : 0),
        0,
      );
    }),
  };
}

// Describe the decisions in the built JSON so SymCC can check them against the source policy.
export function renderFileDecisionRules(table) {
  assert.deepEqual(table.actions, fileDecisionActions, 'Invalid file decision table actions');
  assert.equal(table.rows.length, fileDecisionTableSize, 'Invalid file decision table size');

  const rules = [];
  for (const [index, row] of fileDecisionCases().entries()) {
    const mask = table.rows[index];
    if (row === null) {
      assert.equal(mask, null, `Unexpected decision for unreachable row ${index}`);
      continue;
    }
    assert.ok(
      Number.isSafeInteger(mask) && mask >= 0 && mask < 1 << fileDecisionActions.length,
      `Invalid file decision mask at row ${index}`,
    );
    if (mask === 0) continue;

    const actions = table.actions
      .filter((_action, bit) => (mask & (1 << bit)) !== 0)
      .map((action) => `Action::${JSON.stringify(action)}`);
    rules.push(
      `permit(principal is User, action in [${actions.join(', ')}], resource is File)\nwhen { ${row.conditions.join(' && ')} };`,
    );
  }
  return rules.join('\n\n') + '\n';
}
