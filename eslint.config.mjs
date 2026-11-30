import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist', 'coverage', 'node_modules', 'test/fixtures/local'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly' } },
  },
  {
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['node:*'], message: 'The library must stay free of Node built-ins.' },
            {
              group: ['fs', 'path', 'os', 'buffer', 'crypto', 'stream', 'zlib', 'util'],
              message: 'The library must stay free of Node built-ins.',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'Buffer', message: 'Use Uint8Array.' },
        { name: 'process', message: 'The library must not depend on Node globals.' },
        { name: 'document', message: 'The library must not depend on the DOM.' },
        { name: 'window', message: 'The library must not depend on the DOM.' },
      ],
    },
  },
);
