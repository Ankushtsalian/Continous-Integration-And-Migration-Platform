import os, { tmpdir as tmpDir } from 'os';
import { tmpdir as temporary } from 'node:os';
import * as system from 'os';
const lazy = (await import('os')).tmpdir();

console.log(os.tmpdir(), tmpDir(), temporary(), system.tmpdir());
export { tmpDir as again } from 'os'; // manual
