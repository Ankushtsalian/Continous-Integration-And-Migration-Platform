import os, { tmpDir } from 'os';
import { tmpDir as temporary } from 'node:os';
import * as system from 'os';
const lazy = (await import('os')).tmpDir();

console.log(os.tmpDir(), tmpDir(), temporary(), system.tmpDir());
export { tmpDir as again } from 'os'; // manual
