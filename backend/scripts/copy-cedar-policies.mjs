import { cp } from 'node:fs/promises';
import { URL } from 'node:url';

await cp(
  new URL('../src/authorization/cedar/policies/', import.meta.url),
  new URL('../dist/authorization/cedar/policies/', import.meta.url),
  { recursive: true },
);
