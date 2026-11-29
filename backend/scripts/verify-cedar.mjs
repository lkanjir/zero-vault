import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { fileDecisionGrantRoles } from '../dist/authorization/cedar/file-decision-table-index.js';
import { fileDecisionTablePath, renderFileDecisionRules } from './file-decision-table.mjs';

const cedar = process.env.CEDAR ?? 'cedar';
const cvc5 = process.env.CVC5 ?? 'cvc5';
const schema = fileURLToPath(
  new URL('../dist/authorization/cedar/policies/file.cedarschema', import.meta.url),
);
const policy = fileURLToPath(
  new URL('../dist/authorization/cedar/policies/file.cedar', import.meta.url),
);
const contract = fileURLToPath(
  new URL('../tests/authorization/cedar/file-contract.cedar', import.meta.url),
);
const sharedFileScope = readFileSync(
  new URL('../tests/authorization/cedar/shared-file-listing-scope.cedar', import.meta.url),
  'utf8',
);

const sharedFileActions = {
  viewer: new Set(['entry:read', 'file:download']),
  editor: new Set(['entry:read', 'file:download', 'entry:rename', 'file:replace']),
};

function runCedar(args, input) {
  return execFileSync(cedar, args, {
    encoding: 'utf8',
    input,
    timeout: 30_000,
    killSignal: 'SIGKILL',
  });
}

function requireProof(args, expected, description, input) {
  const output = runCedar(args, input).trim();
  // SymCC can exit successfully when it finds a counterexample.
  if (output !== expected) {
    throw new Error(`${description} was not verified.\n${output}`);
  }
}

function createSharedFileRoleScopes(directory) {
  return Object.entries(sharedFileActions).map(([role, allowed]) => {
    const path = join(directory, `${role}.cedar`);
    const limitToRole = `forbid(principal is User, action, resource is File)\nwhen {\n  if context has grant then context.grant.permission != ${JSON.stringify(role)} else true\n};\n`;
    writeFileSync(path, `${sharedFileScope}\n${limitToRole}`);
    runCedar(['validate', '--deny-warnings', '--schema', schema, '--policies', path]);
    return { role, allowed, path };
  });
}

function verifySharedFileGrouping(args, roleScopes, action) {
  for (const { role, allowed, path } of roleScopes) {
    if (action === 'entry:read') {
      const output = runCedar([...args, 'always-denies', '--policies', path]).trim();
      if (
        !output.startsWith('✗ Policy set always denies: DOES NOT HOLD\n  Counterexample found:\n')
      ) {
        throw new Error(`No eligible shared-file input found for ${role}.\n${output}`);
      }
    }

    const permitted = allowed.has(action);
    requireProof(
      [...args, permitted ? 'implies' : 'disjoint', '--policies1', path, '--policies2', policy],
      permitted
        ? '✓ Policy set 1 implies policy set 2: VERIFIED'
        : '✓ Policy sets are disjoint: VERIFIED',
      `shared file ${role} ${permitted ? 'allows' : 'denies'} ${action}`,
    );
  }
}

function createTableProof(directory) {
  const table = JSON.parse(readFileSync(fileDecisionTablePath, 'utf8'));
  const tableRules = join(directory, 'file-decision-table.cedar');
  writeFileSync(tableRules, renderFileDecisionRules(table));

  // Cedar models the grant role as String. At runtime it comes from a PostgreSQL enum.
  const scopedPolicy = join(directory, 'file-policy-with-known-grant-roles.cedar');
  const roles = fileDecisionGrantRoles.map((role) => JSON.stringify(role)).join(', ');
  writeFileSync(
    scopedPolicy,
    `${readFileSync(policy, 'utf8')}\nforbid(principal is User, action, resource is File)
when {
  if context has grant then ![${roles}].contains(context.grant.permission) else false
};\n`,
  );

  for (const path of [tableRules, scopedPolicy]) {
    runCedar(['validate', '--deny-warnings', '--schema', schema, '--policies', path]);
  }
  return {
    tableRules,
    scopedPolicy,
    remainingActions: new Set(table.actions.map((action) => `Action::${JSON.stringify(action)}`)),
  };
}

function verifyFileDecisionTable(args, proof, action) {
  if (!proof.remainingActions.delete(action)) {
    throw new Error(`Missing file decision table action: ${action}`);
  }
  requireProof(
    [...args, 'equivalent', '--policies1', proof.scopedPolicy, '--policies2', proof.tableRules],
    '✓ Policy sets are equivalent: VERIFIED',
    `${action}: built file decision table matches the policy`,
  );
  process.stdout.write(`Verified built file decision table for ${action}\n`);
}

runCedar(['validate', '--deny-warnings', '--schema', schema, '--policies', policy]);
runCedar(['validate', '--deny-warnings', '--schema', schema, '--policies', contract]);

const schemaJson = JSON.parse(
  runCedar(['translate-schema', '--direction', 'cedar-to-json', '--schema', schema]),
);
const policySet = JSON.parse(
  runCedar(['translate-policy', '--direction', 'cedar-to-json', '--policies', policy]),
);
const policies = Object.entries(policySet.staticPolicies).map(([id, rule]) => ({
  id,
  json: JSON.stringify({ ...policySet, staticPolicies: { [id]: rule } }),
}));

function verifyPolicies(roleScopes, tableProof) {
  let environments = 0;
  let sharedFileEnvironments = 0;
  for (const [namespace, { actions }] of Object.entries(schemaJson)) {
    const actionType = namespace === '' ? 'Action' : `${namespace}::Action`;
    for (const [name, { appliesTo }] of Object.entries(actions ?? {})) {
      if (!appliesTo) continue;
      const action = `${actionType}::${JSON.stringify(name)}`;
      for (const principal of appliesTo.principalTypes) {
        for (const resource of appliesTo.resourceTypes) {
          const args = [
            'symcc',
            '--schema',
            schema,
            '--cvc5-path',
            cvc5,
            '--counterexample',
            '--principal-type',
            principal,
            '--action',
            action,
            '--resource-type',
            resource,
          ];
          const request = `${principal} / ${action} / ${resource}`;
          for (const { id, json } of policies) {
            requireProof(
              [...args, 'never-errors', '--policy-format', 'json'],
              '✓ Policy never errors: VERIFIED',
              `${request}: ${id} never errors`,
              json,
            );
          }
          requireProof(
            [...args, 'equivalent', '--policies1', policy, '--policies2', contract],
            '✓ Policy sets are equivalent: VERIFIED',
            `${request}: policy matches the contract`,
          );
          if (principal === 'User' && resource === 'File') {
            verifyFileDecisionTable(args, tableProof, action);
            if (namespace === '') {
              verifySharedFileGrouping(args, roleScopes, name);
              sharedFileEnvironments += 1;
            }
          }
          process.stdout.write(`Verified ${request}\n`);
          environments += 1;
        }
      }
    }
  }

  if (tableProof.remainingActions.size !== 0) {
    throw new Error(
      `Unexpected file decision table actions: ${[...tableProof.remainingActions].join(', ')}`,
    );
  }
  if (environments === 0 || sharedFileEnvironments === 0) {
    throw new Error(
      'No Cedar request environments were verified for the file and listing policies.',
    );
  }
  process.stdout.write(
    `Verified ${policies.length} policies against ${environments} request environments and shared-file grouping across ${sharedFileEnvironments} actions.\n`,
  );
}

const proofDirectory = mkdtempSync(join(tmpdir(), 'zero-vault-cedar-proof-'));
try {
  verifyPolicies(createSharedFileRoleScopes(proofDirectory), createTableProof(proofDirectory));
} finally {
  rmSync(proofDirectory, { recursive: true, force: true });
}
