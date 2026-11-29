import { cp, writeFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { CedarFilePolicy } from '../dist/authorization/cedar/cedar-file-policy.js';
import { generateFileDecisionTable } from '../dist/authorization/cedar/generate-file-decision-table.js';

await cp(
  new URL('../src/authorization/cedar/policies/', import.meta.url),
  new URL('../dist/authorization/cedar/policies/', import.meta.url),
  { recursive: true },
);

const table = generateFileDecisionTable(new CedarFilePolicy());
await writeFile(
  new URL('../dist/authorization/cedar/file-decision-table.json', import.meta.url),
  JSON.stringify(table) + '\n',
);
