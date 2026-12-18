// @ts-check
'use strict';

const eslint        = require('@eslint/js');
const { defineConfig } = require('eslint/config');
const tseslint      = require('typescript-eslint');
const pluginPrettier = require('eslint-plugin-prettier');
const pluginImport  = require('eslint-plugin-import');

module.exports = defineConfig({
    ignores: ['dist/**', 'node_modules/**', 'packages/**/dist/**', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'],
  }, {
    files: ['**/*.ts'],
    extends: [eslint.configs.recommended, tseslint.configs.recommended, tseslint.configs.stylistic],
    plugins: { prettier: pluginPrettier, import: pluginImport },
    languageOptions: {
      parserOptions: {
        // projectService resolves each file's tsconfig lazily (faster than the
        // eager `project` list, and the typescript-eslint v8 recommended mode).
        projectService: true,
        tsconfigRootDir: __dirname
      }
    },
    settings: {
      'import/resolver': {
        typescript: {
          project: ['./tsconfig.json'],
          tsconfigRootDir: __dirname,
          alwaysTryTypes: true,
          noWarnOnMultipleProjects: true,
        }
      },
      'import/extensions': ['.ts'],
      'import/parsers': { '@typescript-eslint/parser': ['.ts']},
    },
    rules: {
      '@typescript-eslint/no-empty-function': ['error', { allow: ['arrowFunctions']}],
      // Baseline is 0 in src and tests; sanctioned R4 aliases carry a local disable.
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],
      '@typescript-eslint/no-deprecated': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/consistent-type-definitions': ['error', 'type'],
      '@typescript-eslint/no-unused-private-class-members': 'error',
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^(err|_)',
        ignoreRestSiblings: true,
        args: 'after-used',
      }],
      // Ratchet: capped at today's worst function (ad-dom renderCompanion, 55) so nothing
      // grows past it. Lower the cap as the ads rendering/parsing hotspots are split.
      complexity: ['error', 55],
      'no-console': 'warn',
      'no-empty': 'off',
      // No depth limit: a long cycle is still a cycle. `pnpm run lint:cycles` adds
      // the runtime-vs-type-only split and the package-graph checks.
      'import/no-cycle': ['error', { maxDepth: Infinity }],
      'import/no-extraneous-dependencies': ['error', { devDependencies: false, peerDependencies: true }],
  },
});
