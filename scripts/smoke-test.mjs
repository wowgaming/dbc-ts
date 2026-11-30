// Packs the library, installs the tarball in a temporary project and loads it through both
// the ESM and CJS entry points, the way a consumer would.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (args, cwd) =>
  execFileSync(npm, args, {
    cwd,
    stdio: ['ignore', 'pipe', 'inherit'],
    shell: process.platform === 'win32',
  }).toString();

const dir = mkdtempSync(join(tmpdir(), 'dbc-ts-smoke-'));
try {
  const tarball = process.argv[2]
    ? resolve(process.argv[2])
    : join(dir, JSON.parse(run(['pack', '--json', '--pack-destination', dir], root))[0].filename);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'smoke', private: true }));
  run(['install', '--no-audit', '--no-fund', tarball], dir);

  // A one-row Map.dbc built by hand: ID, Directory, then 64 zero fields (3.3.5 has 66).
  const check = `
    const schema = defs.definitions.Map;
    const fields = 66;
    const bytes = new Uint8Array(20 + fields * 4 + 7);
    const dv = new DataView(bytes.buffer);
    bytes.set([0x57, 0x44, 0x42, 0x43]);
    dv.setUint32(4, 1, true); dv.setUint32(8, fields, true);
    dv.setUint32(12, fields * 4, true); dv.setUint32(16, 7, true);
    dv.setUint32(20, 571, true); dv.setUint32(24, 1, true);
    bytes.set([0x4e, 0x6f, 0x72, 0x74, 0x68, 0], 20 + fields * 4 + 1);
    const table = lib.openDbc(bytes, { schema });
    if (table.getValue(0, 'Directory') !== 'North') throw new Error('bad read');
    const out = table.toBytes();
    if (out.length !== bytes.length || out.some((v, i) => v !== bytes[i])) throw new Error('round trip');
    table.setValue(0, 'Directory', 'Northrend');
    if (lib.openDbc(table.toBytes(), { schema }).getValue(0, 'Directory') !== 'Northrend') throw new Error('edit');
    if (!modern.definitions.SpellName.layoutHashes.length) throw new Error('modern definitions');
    console.log(FORMAT + ' ok', Object.keys(lib).length, 'exports,', Object.keys(defs.definitions).length, 'tables,', Object.keys(modern.definitions).length, 'in 11.2.7');
  `;
  writeFileSync(
    join(dir, 'esm.mjs'),
    `import * as lib from '@helias32/dbc-ts';\nimport * as defs from '@helias32/dbc-ts/definitions/3.3.5.12340';\nimport * as modern from '@helias32/dbc-ts/definitions/11.2.7.65299';\nconst FORMAT = 'esm';\n${check}`,
  );
  writeFileSync(
    join(dir, 'cjs.cjs'),
    `const lib = require('@helias32/dbc-ts');\nconst defs = require('@helias32/dbc-ts/definitions/3.3.5.12340');\nconst modern = require('@helias32/dbc-ts/definitions/11.2.7.65299');\nconst FORMAT = 'cjs';\n${check}`,
  );
  for (const file of ['esm.mjs', 'cjs.cjs']) {
    process.stdout.write(execFileSync(process.execPath, [file], { cwd: dir }).toString());
  }
  console.log(
    'packed files:',
    readdirSync(join(dir, 'node_modules', '@helias32', 'dbc-ts', 'dist')).join(', '),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
