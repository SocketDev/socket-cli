'use strict'

const path = require('node:path')

const {
  convertIgnorePatternToMinimatch,
  includeIgnoreFile,
} = require('@eslint/compat')
const js = require('@eslint/js')
const tsParser = require('@typescript-eslint/parser')
const {
  createTypeScriptImportResolver,
} = require('eslint-import-resolver-typescript')
const importXPlugin = require('eslint-plugin-import-x')
const nodePlugin = require('eslint-plugin-n')
const sortDestructureKeysPlugin = require('eslint-plugin-sort-destructure-keys')
const unicornPlugin = require('eslint-plugin-unicorn')
const globals = require('globals')
const tsEslint = require('typescript-eslint')

const BIOME_JSON = 'biome.json'
const GITIGNORE = '.gitignore'
const LATEST = 'latest'
const TSCONFIG_JSON = 'tsconfig.json'

const { flatConfigs: origImportXFlatConfigs } = importXPlugin

const rootPath = __dirname
const rootTsConfigPath = path.join(rootPath, TSCONFIG_JSON)

const nodeGlobalsConfig = Object.fromEntries(
  Object.entries(globals.node).map(([k]) => [k, 'readonly']),
)

const biomeConfigPath = path.join(rootPath, BIOME_JSON)
const biomeConfig = require(biomeConfigPath)
const biomeIgnores = {
  name: 'Imported biome.json ignore patterns',
  ignores: biomeConfig.files.includes
    .filter(p => p.startsWith('!'))
    .map(p => convertIgnorePatternToMinimatch(p.slice(1))),
}

const gitignorePath = path.join(rootPath, GITIGNORE)
const gitIgnores = includeIgnoreFile(gitignorePath)

if (process.env.LINT_DIST) {
  const isNotDistGlobPattern = p => !/(?:^|[\\/])dist/.test(p)
  biomeIgnores.ignores = biomeIgnores.ignores?.filter(isNotDistGlobPattern)
  gitIgnores.ignores = gitIgnores.ignores?.filter(isNotDistGlobPattern)
}

if (process.env.LINT_EXTERNAL) {
  const isNotExternalGlobPattern = p => !/(?:^|[\\/])external/.test(p)
  biomeIgnores.ignores = biomeIgnores.ignores?.filter(isNotExternalGlobPattern)
  gitIgnores.ignores = gitIgnores.ignores?.filter(isNotExternalGlobPattern)
}

const sharedPlugins = {
  'sort-destructure-keys': sortDestructureKeysPlugin,
  unicorn: unicornPlugin,
}

const sharedRules = {
  'unicorn/consistent-function-scoping': 'error',
  curly: 'error',
  'no-await-in-loop': 'error',
  'no-control-regex': 'error',
  'no-empty': ['error', { allowEmptyCatch: true }],
  'no-new': 'error',
  'no-proto': 'error',
  'no-undef': 'error',
  'no-unused-vars': [
    'error',
    {
      argsIgnorePattern: '^_|^this$',
      ignoreRestSiblings: true,
      varsIgnorePattern: '^_',
    },
  ],
  'no-var': 'error',
  'no-warning-comments': ['warn', { terms: ['fixme'] }],
  'prefer-const': 'error',
  'sort-destructure-keys/sort-destructure-keys': 'error',
  'sort-imports': ['error', { ignoreDeclarationSort: true }],
}

const sharedRulesForImportX = {
  ...origImportXFlatConfigs.recommended.rules,
  'import-x/extensions': [
    'error',
    'never',
    {
      cjs: 'ignorePackages',
      js: 'ignorePackages',
      json: 'always',
      mjs: 'ignorePackages',
      mts: 'ignorePackages',
      ts: 'ignorePackages',
    },
  ],
  'import-x/order': [
    'warn',
    {
      groups: [
        'builtin',
        'external',
        'internal',
        ['parent', 'sibling', 'index'],
        'type',
      ],
      pathGroups: [
        {
          pattern: '@socket{registry,security}/**',
          group: 'internal',
        },
      ],
      pathGroupsExcludedImportTypes: ['type'],
      'newlines-between': 'always',
      alphabetize: {
        order: 'asc',
      },
    },
  ],
}

const sharedRulesForNode = {
  'n/exports-style': ['error', 'module.exports'],
  'n/no-missing-require': ['off'],
  // The n/no-unpublished-bin rule does does not support non-trivial glob
  // patterns used in package.json "files" fields. In those cases we simplify
  // the glob patterns used.
  'n/no-unpublished-bin': 'error',
  'n/no-unsupported-features/es-builtins': 'error',
  'n/no-unsupported-features/es-syntax': 'error',
  'n/no-unsupported-features/node-builtins': [
    'error',
    {
      ignores: [
        'fetch',
        'fs.promises.cp',
        'module.enableCompileCache',
        'readline/promises',
        'test',
        'test.describe',
      ],
      version: '22.19.0',
    },
  ],
  'n/prefer-node-protocol': 'error',
}

function getImportXFlatConfigs(isEsm) {
  return {
    recommended: {
      ...origImportXFlatConfigs.recommended,
      languageOptions: {
        ...origImportXFlatConfigs.recommended.languageOptions,
        ecmaVersion: LATEST,
        sourceType: isEsm ? 'module' : 'script',
      },
      rules: {
        ...sharedRulesForImportX,
        'import-x/no-named-as-default-member': 'off',
      },
    },
    typescript: {
      ...origImportXFlatConfigs.typescript,
      plugins: origImportXFlatConfigs.recommended.plugins,
      settings: {
        ...origImportXFlatConfigs.typescript.settings,
        'import-x/resolver-next': [
          createTypeScriptImportResolver({
            project: rootTsConfigPath,
          }),
        ],
      },
      rules: {
        ...sharedRulesForImportX,
        // TypeScript compilation already ensures that named imports exist in
        // the referenced module.
        'import-x/named': 'off',
        'import-x/no-named-as-default-member': 'off',
        'import-x/no-unresolved': 'off',
      },
    },
  }
}

const importFlatConfigsForScript = getImportXFlatConfigs(false)
const importFlatConfigsForModule = getImportXFlatConfigs(true)

module.exports = [
  gitIgnores,
  biomeIgnores,
  // Package compatibility tests run under the same Oxlint rules as their sources.
  {
    ignores: [
      'src/commands/optimize/packages/npm/**',
      'test/unit/src/commands/optimize/packages/npm/**',
    ],
  },
  {
    files: ['**/*.{cts,mts,ts}'],
    ...js.configs.recommended,
    ...importFlatConfigsForModule.typescript,
    languageOptions: {
      ...js.configs.recommended.languageOptions,
      ...importFlatConfigsForModule.typescript.languageOptions,
      globals: {
        ...js.configs.recommended.languageOptions?.globals,
        ...importFlatConfigsForModule.typescript.languageOptions?.globals,
        ...nodeGlobalsConfig,
        BufferConstructor: 'readonly',
        BufferEncoding: 'readonly',
        NodeJS: 'readonly',
      },
      parser: tsParser,
      parserOptions: {
        ...js.configs.recommended.languageOptions?.parserOptions,
        ...importFlatConfigsForModule.typescript.languageOptions?.parserOptions,
        projectService: {
          ...importFlatConfigsForModule.typescript.languageOptions
            ?.parserOptions?.projectService,
          allowDefaultProject: [
            // Allow configs.
            '*.config.mts',
            '.config/*.config.mts',
            '.config/snapshot-path.mts',
            '.github/actions/cache-downloads/*.mts',
            // Allow paths like src/utils/*.test.mts.
            'src/*/*.test.mts',
            // Allow paths like src/commands/optimize/*.test.mts.
            'src/*/*/*.test.mts',
            // Allow paths like src/commands/manifest/bazel/*.test.mts.
            'src/*/*/*/*.test.mts',
            // Allow scenario tests mirrored across test/unit, test/e2e, and
            // test/integration, including deeper source and script paths.
            'test/*/*.test.mts',
            'test/*/*/*.test.mts',
            'test/*/*/*/*.test.mts',
            'test/*/*/*/*/*.test.mts',
            'test/*/*/*/*/*/*.test.mts',
            'test/*/*/*/*/*/*/*.test.mts',
            'test/*/*/*/*/*/*/*/*.test.mts',
            'test/patches/*.test.mts',
            'test/unit/*.test.mts',
            'test/*.mts',
            'test/src/utils/*.test.mts',
            'test/src/commands/logout/*.test.mts',
            'test/e2e/*.test.mts',
            'test/termless/utils/*.test.mts',
            'test/unit/utils/*.test.mts',
            'test/unit/github/actions/cache-downloads/*.test.mts',
            'test/lib/native/*.mts',
            'test/lib/terminal/*.mts',
            'test/lib/termless/*.mts',
            'test/unit/lib/*.test.mts',
            'test/unit/lib/native/*.test.mts',
            'test/unit/lib/terminal/*.test.mts',
            'test/unit/lib/termless/*.test.mts',
            'test/unit/sea/*.test.mts',
            'test/unit/sea/build/*.test.mts',
            'test/native/commands/*.native.test.mts',
            'test/unit/scripts/assets/*.test.mts',
            'test/unit/scripts/ci/*.test.mts',
            'test/unit/scripts/test/*.test.mts',
            'test/unit/scripts/refresh/*.test.mts',
            'test/unit/scripts/refresh/*/*.test.mts',
            'test/unit/scripts/*.test.mts',
            // Allow loose one-off scripts.
            'scripts/*.mts',
            'scripts/assets/*.mts',
            'scripts/test/*.mts',
            'scripts/test/*/*.mts',
            'scripts/refresh/*.mts',
            'scripts/refresh/header/*.mts',
            'test/utils/*.mts',
          ],
          defaultProject: 'tsconfig.json',
          tsconfigRootDir: rootPath,
          // Need this to glob the test files in /src. Otherwise it won't work.
          maximumDefaultProjectFileMatchCount_THIS_WILL_SLOW_DOWN_LINTING: 1_000_000,
        },
      },
    },
    linterOptions: {
      ...js.configs.recommended.linterOptions,
      ...importFlatConfigsForModule.typescript.linterOptions,
      reportUnusedDisableDirectives: 'off',
    },
    plugins: {
      ...js.configs.recommended.plugins,
      ...importFlatConfigsForModule.typescript.plugins,
      ...nodePlugin.configs['flat/recommended-module'].plugins,
      ...sharedPlugins,
      '@typescript-eslint': tsEslint.plugin,
    },
    rules: {
      ...js.configs.recommended.rules,
      ...importFlatConfigsForModule.typescript.rules,
      ...nodePlugin.configs['flat/recommended-module'].rules,
      ...sharedRulesForNode,
      ...sharedRules,
      '@typescript-eslint/array-type': ['error', { default: 'array-simple' }],
      '@typescript-eslint/consistent-type-assertions': [
        'error',
        { assertionStyle: 'as' },
      ],
      '@typescript-eslint/no-misused-new': 'error',
      '@typescript-eslint/no-this-alias': [
        'error',
        { allowDestructuring: true },
      ],
      // Returning unawaited promises in a try/catch/finally is dangerous
      // (the `catch` won't catch if the promise is rejected, and the `finally`
      // won't wait for the promise to resolve). Returning unawaited promises
      // elsewhere is probably fine, but this lint rule doesn't have a way
      // to only apply to try/catch/finally (the 'in-try-catch' option *enforces*
      // not awaiting promises *outside* of try/catch/finally, which is not what
      // we want), and it's nice to await before returning anyways, since you get
      // a slightly more comprehensive stack trace upon promise rejection.
      '@typescript-eslint/return-await': ['error', 'always'],
      // Disable the following rules because they don't play well with TypeScript.
      'n/hashbang': 'off',
      'n/no-extraneous-import': 'off',
      'n/no-missing-import': 'off',
      'no-redeclare': 'off',
      'no-unused-vars': 'off',
    },
  },
  {
    files: ['**/*.{cjs,js}'],
    ...js.configs.recommended,
    ...importFlatConfigsForScript.recommended,
    ...nodePlugin.configs['flat/recommended-script'],
    languageOptions: {
      ...js.configs.recommended.languageOptions,
      ...importFlatConfigsForModule.recommended.languageOptions,
      ...nodePlugin.configs['flat/recommended-script'].languageOptions,
      globals: {
        ...js.configs.recommended.languageOptions?.globals,
        ...importFlatConfigsForModule.recommended.languageOptions?.globals,
        ...nodePlugin.configs['flat/recommended-script'].languageOptions
          ?.globals,
        ...nodeGlobalsConfig,
      },
    },
    plugins: {
      ...js.configs.recommended.plugins,
      ...importFlatConfigsForScript.recommended.plugins,
      ...nodePlugin.configs['flat/recommended-script'].plugins,
      ...sharedPlugins,
    },
    rules: {
      ...js.configs.recommended.rules,
      ...importFlatConfigsForScript.recommended.rules,
      ...nodePlugin.configs['flat/recommended-script'].rules,
      ...sharedRulesForNode,
      ...sharedRules,
    },
  },
  {
    files: ['**/*.mjs'],
    ...js.configs.recommended,
    ...importFlatConfigsForModule.recommended,
    ...nodePlugin.configs['flat/recommended-module'],
    languageOptions: {
      ...js.configs.recommended.languageOptions,
      ...importFlatConfigsForModule.recommended.languageOptions,
      ...nodePlugin.configs['flat/recommended-module'].languageOptions,
      globals: {
        ...js.configs.recommended.languageOptions?.globals,
        ...importFlatConfigsForModule.recommended.languageOptions?.globals,
        ...nodePlugin.configs['flat/recommended-module'].languageOptions
          ?.globals,
        ...nodeGlobalsConfig,
      },
    },
    plugins: {
      ...js.configs.recommended.plugins,
      ...importFlatConfigsForModule.recommended.plugins,
      ...nodePlugin.configs['flat/recommended-module'].plugins,
      ...sharedPlugins,
    },
    rules: {
      ...js.configs.recommended.rules,
      ...importFlatConfigsForModule.recommended.rules,
      ...nodePlugin.configs['flat/recommended-module'].rules,
      ...sharedRulesForNode,
      ...sharedRules,
    },
  },
  {
    name: 'Command failure status',
    files: ['src/commands/**/*.mts'],
    plugins: {
      socket: {
        rules: {
          'command-failure': require('./.config/eslint-plugin/command-failure.cjs'),
        },
      },
    },
    rules: { 'socket/command-failure': 'error' },
  },
  {
    name: 'Portable path containment',
    files: ['src/**/*.mts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'CallExpression[callee.property.name="startsWith"] > :matches(BinaryExpression[operator="+"][left.value=".."][right.property.name="sep"], TemplateLiteral[quasis.0.value.cooked=".."][expressions.0.property.name="sep"])',
          message:
            'Use isPathOutsideBase() to check both Windows path separators.',
        },
      ],
    },
  },
  {
    name: 'Type-only Vitest config imports',
    files: ['.config/vitest*.config.mts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'vitest/config',
              allowTypeImports: true,
              message:
                'Export a plain config object with satisfies UserConfig.',
            },
          ],
        },
      ],
    },
  },
  {
    name: 'Indexed loops in snapshot scripts',
    files: ['scripts/refresh/snapshots/**/*.mts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ForOfStatement[await=false]',
          message: 'Use an indexed for loop for arrays in snapshot scripts.',
        },
      ],
    },
  },
]
