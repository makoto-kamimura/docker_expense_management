import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';

// eslint-config-next 16 は flat config をそのまま出しているので、FlatCompat を使わずに読み込む
const eslintConfig = defineConfig([
  globalIgnores(['.next/**', 'node_modules/**', 'out/**', 'next-env.d.ts']),
  ...nextVitals,
  // eslint-config-next 16 で入った React Compiler 向けの規則。今のコードに当てはまる箇所があるので、
  // 書き直すまでは警告にとどめる（エラーにすると Next.js 16 への更新と画面の書き直しが 1 つの変更になるため）
  {
    rules: {
      'react-hooks/purity': 'warn',
    },
  },
]);

export default eslintConfig;
