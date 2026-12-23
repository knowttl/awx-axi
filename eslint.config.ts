import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // This helper is distributed byte-for-byte from its canonical source.
    files: ["src/response-diagnostics.ts"],
    rules: { "no-useless-escape": "off" },
  },
  {
    // Design §10.2: a domain module never imports another domain.
    files: ["src/domains/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{
          regex: "^\\.\\./(?!\\.\\./)|^\\.\\./\\.\\./domains/",
          message: "Domains never import another domain (design §10.2); move shared code into src/core/.",
        }],
      }],
    },
  },
  {
    rules: {
      // Compile-time type assertions are declared and never referenced.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { varsIgnorePattern: "^_" },
      ],
    },
  },
);
