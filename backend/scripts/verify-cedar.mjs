import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

const cedar = process.env.CEDAR ?? 'cedar';
const cvc5 = process.env.CVC5 ?? 'cvc5';
const schema = fileURLToPath(
  new URL('../src/authorization/cedar/policies/file.cedarschema', import.meta.url),
);
const policy = fileURLToPath(
  new URL('../src/authorization/cedar/policies/file.cedar', import.meta.url),
);
const contract = fileURLToPath(
  new URL('../tests/authorization/cedar/file-contract.cedar', import.meta.url),
);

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

let environments = 0;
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
        process.stdout.write(`Verified ${request}\n`);
        environments += 1;
      }
    }
  }
}

if (environments === 0) throw new Error('No Cedar request environments were verified.');
process.stdout.write(
  `Verified ${policies.length} policies against ${environments} request environments.\n`,
);
