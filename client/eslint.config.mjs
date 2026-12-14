import parser from '@babel/eslint-parser';

export default [{
  files: ['src/**/*.{ts,tsx}'],
  languageOptions: {
    parser,
    parserOptions: {
      requireConfigFile: false,
      babelOptions: { parserOpts: { plugins: ['typescript', 'jsx'] } },
    },
  },
  rules: {
    'no-debugger': 'error',
    'no-dupe-else-if': 'error',
    'no-duplicate-case': 'error',
    'no-unreachable': 'error',
    'no-unsafe-finally': 'error',
    'no-unsafe-optional-chaining': 'error',
  },
}];
