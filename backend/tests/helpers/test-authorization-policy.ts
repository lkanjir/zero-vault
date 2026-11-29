import { NonFileAuthorizationPolicy } from '../../src/authorization/authorization-policy.js';
import { CedarFilePolicy } from '../../src/authorization/cedar/cedar-file-policy.js';
import { CedarFileTablePolicy } from '../../src/authorization/cedar/cedar-file-table-policy.js';
import type { FileDecisionTable } from '../../src/authorization/cedar/cedar-file-table-policy.js';
import { generateFileDecisionTable } from '../../src/authorization/cedar/generate-file-decision-table.js';

let table: FileDecisionTable | undefined;

export function createTestAuthorizationPolicy(): CedarFileTablePolicy {
  table ??= generateFileDecisionTable(new CedarFilePolicy());
  return new CedarFileTablePolicy(table, new NonFileAuthorizationPolicy());
}
