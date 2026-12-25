import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Web の自動テスト。画面の動きは jsdom と Testing Library、計算や表示の部品はそのまま確かめる（API は使わない）
export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    env: { TZ: "Asia/Tokyo" },
  },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
});
