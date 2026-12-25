import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default defineConfig(
  {
    ignores: [
      "**/node_modules/",
      "**/dist/",
      "**/coverage/",
      "**/generated/",
      "apps/api/templates/", // users' code, with its own dependencies
    ],
  },
  js.configs.recommended,
  { files: ["k6/**/*.js"], languageOptions: { globals: { __ENV: "readonly" } } },
  { files: [".pnpmfile.cjs"], languageOptions: { sourceType: "commonjs" } },
  {
    files: ["**/*.ts", "**/*.tsx"],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    // The Kubernetes client declares its data as classes, but takes and returns plain objects.
    files: ["apps/runner/src/providers/k8s.ts", "apps/runner/test/{k8s*,manifests.test}.ts"],
    rules: {
      "@typescript-eslint/no-unsafe-class-instance-assignment": "off",
      "@typescript-eslint/no-misused-spread": "off",
    },
  },
  {
    files: ["apps/web/src/**/*.{ts,tsx}"],
    extends: [reactHooks.configs.flat["recommended-latest"]],
    rules: {
      // Progress comes from event streams, and server state from TanStack Query.
      "no-restricted-globals": ["error",
        { name: "setTimeout", message: "Do not poll. Use an event stream or TanStack Query." },
        { name: "setInterval", message: "Do not poll. Use an event stream or TanStack Query." },
        { name: "EventSource", message: "It cannot send the access token. Use api.stream()." },
        { name: "localStorage", message: "Tokens stay in memory. Nothing else is stored either." },
        { name: "sessionStorage", message: "Tokens stay in memory. Nothing else is stored either." },
      ],
      "no-restricted-properties": ["error",
        ...["window", "globalThis"].flatMap((object) =>
          ["setTimeout", "setInterval", "EventSource", "localStorage", "sessionStorage"].map(
            (property) => ({ object, property }),
          ),
        ),
      ],
    },
  },
);
