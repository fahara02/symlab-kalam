/**
 * Lint for people: these rules are about how easily a newcomer can read the code,
 * not about style trivia (Prettier handles layout).
 *
 *   Small pieces         a function fits on one screen; a file reads in one sitting
 *   Flat logic           little nesting, few branches, no nested ternaries
 *   Clear names          no one-letter names; types PascalCase, values camelCase
 *   Honest interfaces    exported functions say what they return and are documented
 *   No escape hatches    no `any`, no non-null assertions without a reason
 */
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import jsdoc from "eslint-plugin-jsdoc";

const readability = {
  "max-lines-per-function": ["error", { max: 40, skipBlankLines: true, skipComments: true }],
  "max-lines": ["error", { max: 450, skipBlankLines: true, skipComments: true }],
  complexity: ["error", 8],
  "max-depth": ["error", 3],
  "max-params": ["error", 4],
  "max-nested-callbacks": ["error", 3],
  "no-nested-ternary": "error",
  "no-else-return": ["error", { allowElseIf: false }],
  "no-lonely-if": "error",
  eqeqeq: "error",
  "no-duplicate-imports": "error",
  "prefer-const": "error",
  "no-param-reassign": ["error", { props: false }],
  "id-length": ["error", { min: 2, exceptions: ["a", "b", "x", "y", "_"], properties: "never" }],
  curly: ["error", "multi-line"],
};

const typescript = {
  "@typescript-eslint/no-explicit-any": "error",
  "@typescript-eslint/no-non-null-assertion": "error",
  "@typescript-eslint/explicit-module-boundary-types": "error",
  "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
  "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
  "@typescript-eslint/naming-convention": [
    "error",
    { selector: "typeLike", format: ["PascalCase"] },
    { selector: "variable", format: ["camelCase", "UPPER_CASE", "PascalCase"] },
    { selector: "function", format: ["camelCase"] },
  ],
};

const documentation = {
  "jsdoc/require-jsdoc": [
    "error",
    {
      publicOnly: true,
      require: { FunctionDeclaration: true, ClassDeclaration: true },
      contexts: ["TSInterfaceDeclaration", "TSTypeAliasDeclaration"],
      checkConstructors: false,
      enableFixer: false,
    },
  ],
  "jsdoc/no-multi-asterisks": "error",
};

/**
 * Layers, lowest first. A file may import only from files earlier in this list,
 * never from itself, a peer at the same level, or a file above it.
 */
const LAYERS = [
  ["errors"],
  ["contracts"],
  ["scheduler", "snapshot"],
  ["validation", "store"],
  ["kalam"],
  ["react"],
  ["index"],
];

function layer(file) {
  const level = LAYERS.findIndex((group) => group.includes(file));
  const above = LAYERS.slice(level + 1).flat();
  const patterns = above.map((name) => ({
    group: [`**/${name}.js`],
    message: `src/${file}.ts may not import ${name}.ts: imports go downwards only (README, "Architecture").`,
  }));
  return {
    files: [`src/${file}.ts`],
    rules: { "no-restricted-imports": ["error", { patterns }] },
  };
}

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "dist/**",
      "output/**",
      "harness/**",
      "assets/**",
      "benchmarks/**",
      "example/lab/**",
      "test/**/*.mjs",
      "tools/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.ts"],
    plugins: { jsdoc },
    languageOptions: { parserOptions: { projectService: false } },
    rules: { ...readability, ...typescript, ...documentation },
  },
  ...LAYERS.flat().map(layer),
  {
    files: ["test/**/*.ts"],
    rules: {
      "max-lines-per-function": "off",
      "max-lines": "off",
      "jsdoc/require-jsdoc": "off",
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/explicit-module-boundary-types": "off",
    },
  },
);
