import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

/**
 * ESLint flat config.
 *
 * eslint-config-next 15 does not expose the extensionless subpath imports that
 * version 16 does, so this uses FlatCompat to load the legacy shareable
 * configs. create-next-app scaffolds the version-16 form; this file is the
 * version-15 equivalent.
 *
 * If Next is upgraded to 16, this can be replaced with the direct
 * `import nextVitals from "eslint-config-next/core-web-vitals"` form. Upgrade
 * both repos together — LeadPilot carries the identical note.
 */
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({ baseDirectory: __dirname });

const eslintConfig = [
  {
    ignores: [
      ".next/**",
      "out/**",
      "build/**",
      "node_modules/**",
      "next-env.d.ts",
    ],
  },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
];

export default eslintConfig;
