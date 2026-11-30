import { readdirSync } from 'node:fs';
import { defineConfig, type Options } from 'tsup';

const definitions = Object.fromEntries(
  readdirSync('definitions')
    .filter((f) => f.endsWith('.ts'))
    .map((f) => [`definitions/${f.slice(0, -3)}`, `definitions/${f}`]),
);

const common: Options = {
  format: ['esm', 'cjs'],
  target: 'es2020',
  platform: 'neutral',
  dts: true,
  treeshake: true,
  tsconfig: 'tsconfig.build.json',
};

export default defineConfig([
  { ...common, entry: { index: 'src/index.ts' }, sourcemap: true },
  // The definitions are data: source maps would only double their size.
  { ...common, entry: definitions, sourcemap: false, external: ['@helias32/dbc-ts'] },
]);
