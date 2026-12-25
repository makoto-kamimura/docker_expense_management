import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';

// eslint-config-next 16 は flat config をそのまま出しているので、FlatCompat を使わずに読み込む
const eslintConfig = defineConfig([
  globalIgnores(['.next/**', 'node_modules/**', 'out/**', 'next-env.d.ts']),
  ...nextVitals,
]);

export default eslintConfig;
