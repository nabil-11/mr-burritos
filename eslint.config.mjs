import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Scène 3D et dessins du composeur : du code compact, vérifié par ses propres essais.
    "components/website/kitchen/station.js",
    "components/website/kitchen/foodArt.js",
  ]),
]);

export default eslintConfig;
