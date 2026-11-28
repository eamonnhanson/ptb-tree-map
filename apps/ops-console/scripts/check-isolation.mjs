// Mandatory ops-only release guard, independent of repository-wide unit tests.
import {fileURLToPath} from 'node:url';
import {inspectIsolation,outsideOps} from './isolation.mjs';
const result=inspectIsolation(fileURLToPath(new URL('../../../',import.meta.url)));
if(result.branchFiles===null)throw Error('Full Git history is required for the ops-only release check.');
const violations=[...new Set(outsideOps([...result.workingFiles,...result.branchFiles]))];
if(violations.length)throw Error('Ops-only release includes files outside apps/ops-console: '+violations.join(', '));
console.log('Ops-only branch and working-tree isolation passed.');
