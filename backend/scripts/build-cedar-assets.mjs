import { cp, writeFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { CedarFilePolicy } from '../dist/authorization/cedar/cedar-file-policy.js';
import { fileDecisionTablePath, generateFileDecisionTable } from './file-decision-table.mjs';

await cp(
  new URL('../src/authorization/cedar/policies/', import.meta.url),
  new URL('../dist/authorization/cedar/policies/', import.meta.url),
  { recursive: true },
);

const table = generateFileDecisionTable(new CedarFilePolicy());
await writeFile(fileDecisionTablePath, JSON.stringify(table) + '\n');
