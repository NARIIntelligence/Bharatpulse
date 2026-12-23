import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'functions/**/*', 'node_modules/**/*', '.vault/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
