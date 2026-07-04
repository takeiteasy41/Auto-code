import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createWorkspaceRepositoryContext } from "./workspaceRepositoryContext.js";
import { isPathWithinRepositoryProjectRoot } from "./repositoryProjectModel.js";
import type {
  RepositoryProjectModel,
  RepositorySymbolGraph,
  RepositorySymbolReferences,
} from "./repositoryContextTypes.js";
import type {
  RepositoryProjectFamily,
  RepositorySymbolKind,
  RepositorySymbolReferenceUsageKind,
} from "./types.js";

type OwnerRootSmokeCase = {
  id: string;
  family: RepositoryProjectFamily;
  symbolName: string;
  usageKind: RepositorySymbolReferenceUsageKind;
  referencePath: string;
  expectedRoot: string;
  expectedTotalReferenceCount?: number;
  expectedGraphEdgeCount?: number;
  scopeToPrimaryRoot?: boolean;
  files: Record<string, string>;
};

const SMOKE_ROOT = ".auto-code/.tmp-p3-h2-owner-root-smoke";

// Keep this harness limited to fixtures that already produce stable,
// repeatable owner-root alignment across repo_projects/references/graph.
const OWNER_ROOT_SMOKE_CASES: readonly OwnerRootSmokeCase[] = Object.freeze([
  {
    id: "js-ts-import-root-ambiguity",
    family: "js-ts",
    symbolName: "buildBudget",
    usageKind: "import",
    referencePath: "a/src/app/use.ts",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/lib/budget.ts":
        "export function buildBudget(): number {\n  return 1;\n}\n",
      "a/src/app/use.ts":
        'import { buildBudget } from "../lib/budget";\n\nexport const value = buildBudget();\n',
      "b/src/lib/budget.ts":
        "export function buildBudget(): number {\n  return 99;\n}\n",
      "b/src/app/other.ts": "export const other = 99;\n",
    }),
  },
  {
    id: "js-ts-call-root-ambiguity",
    family: "js-ts",
    symbolName: "buildBudget",
    usageKind: "call",
    referencePath: "a/src/app/use.ts",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/lib/budget.ts":
        "export function buildBudget(): number {\n  return 1;\n}\n",
      "a/src/app/use.ts":
        'import { buildBudget } from "../lib/budget";\n\nexport const value = buildBudget();\n',
      "b/src/lib/budget.ts":
        "export function buildBudget(): number {\n  return 99;\n}\n",
      "b/src/app/other.ts":
        'import { buildBudget } from "../lib/budget";\n\nexport const other = buildBudget;\n',
    }),
  },
  {
    id: "js-ts-read-root-ambiguity",
    family: "js-ts",
    symbolName: "buildBudget",
    usageKind: "read",
    referencePath: "a/src/app/use.ts",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/lib/budget.ts":
        "export function buildBudget(): number {\n  return 1;\n}\n",
      "a/src/app/use.ts":
        'import { buildBudget } from "../lib/budget";\n\nexport const value = buildBudget;\n',
      "b/src/lib/budget.ts":
        "export function buildBudget(): number {\n  return 99;\n}\n",
      "b/src/app/other.ts":
        'import { buildBudget } from "../lib/budget";\n\nexport const other = buildBudget();\n',
    }),
  },
  {
    id: "js-ts-type-root-ambiguity",
    family: "js-ts",
    symbolName: "BudgetConfig",
    usageKind: "type",
    referencePath: "a/src/app/use.ts",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/lib/types.ts": [
        "export interface BudgetConfig {",
        "  limit: number;",
        "}",
        "",
      ].join("\n"),
      "a/src/app/use.ts": [
        'import type { BudgetConfig } from "../lib/types";',
        "",
        "export const current: BudgetConfig = { limit: 1 };",
        "",
      ].join("\n"),
      "b/src/lib/types.ts": [
        "export interface BudgetConfig {",
        "  limit: number;",
        "  extra?: string;",
        "}",
        "",
      ].join("\n"),
      "b/src/app/other.ts": "export const other = 1;\n",
    }),
  },
  {
    id: "js-ts-jsx-root-ambiguity",
    family: "js-ts",
    symbolName: "BudgetBadge",
    usageKind: "jsx",
    referencePath: "a/src/app/use.tsx",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/lib/widgets.tsx": [
        "export function BudgetBadge(props: { limit: number }): any {",
        "  return props.limit;",
        "}",
        "",
      ].join("\n"),
      "a/src/app/use.tsx": [
        'import { BudgetBadge } from "../lib/widgets";',
        "",
        "export const view = <BudgetBadge limit={1} />;",
        "",
      ].join("\n"),
      "b/src/lib/widgets.tsx": [
        "export function BudgetBadge(props: { limit: number }): any {",
        "  return props.limit + 100;",
        "}",
        "",
      ].join("\n"),
      "b/src/app/other.ts": "export const other = 1;\n",
    }),
  },
  {
    id: "js-ts-write-root-ambiguity",
    family: "js-ts",
    symbolName: "budgetLimit",
    usageKind: "write",
    referencePath: "a/src/lib/budget.ts",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/lib/budget.ts": [
        "export let budgetLimit = 1;",
        "",
        "budgetLimit += 1;",
        "export const value = budgetLimit;",
        "",
      ].join("\n"),
      "a/src/app/use.ts":
        'import { value } from "../lib/budget";\n\nexport const current = value;\n',
      "b/src/lib/budget.ts": [
        "export let budgetLimit = 99;",
        "",
        "export const other = budgetLimit;",
        "",
      ].join("\n"),
      "b/src/app/other.ts": [
        'import { other } from "../lib/budget";',
        "",
        "export const mirrored = other;",
        "",
      ].join("\n"),
    }),
  },
  {
    id: "js-ts-reexport-call-root-ambiguity",
    family: "js-ts",
    symbolName: "buildBudget",
    usageKind: "call",
    referencePath: "a/src/app/use.ts",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/lib/budget.ts":
        "export function buildBudget(): number {\n  return 1;\n}\n",
      "a/src/lib/public.ts":
        'export { buildBudget } from "./budget";\n',
      "a/src/app/use.ts":
        'import { buildBudget } from "../lib/public";\n\nexport const value = buildBudget();\n',
      "b/src/lib/budget.ts":
        "export function buildBudget(): number {\n  return 99;\n}\n",
      "b/src/lib/public.ts":
        'export { buildBudget } from "./budget";\n',
    }),
  },
  {
    id: "js-ts-namespace-reexport-call-root-ambiguity",
    family: "js-ts",
    symbolName: "buildBudget",
    usageKind: "call",
    referencePath: "a/src/app/use.ts",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/lib/budget.ts":
        "export function buildBudget(): number {\n  return 1;\n}\n",
      "a/src/lib/api.ts":
        'export * as budgetApi from "./budget";\n',
      "a/src/app/use.ts":
        'import { budgetApi } from "../lib/api";\n\nexport const value = budgetApi.buildBudget();\n',
      "b/src/lib/budget.ts":
        "export function buildBudget(): number {\n  return 99;\n}\n",
      "b/src/lib/api.ts":
        'export * as budgetApi from "./budget";\n',
    }),
  },
  {
    id: "js-ts-default-reexport-new-root-ambiguity",
    family: "js-ts",
    symbolName: "BudgetRunner",
    usageKind: "new",
    referencePath: "a/src/app/use.ts",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/lib/budget.ts": [
        "export default class BudgetRunner {",
        "  run(): number {",
        "    return 1;",
        "  }",
        "}",
        "",
      ].join("\n"),
      "a/src/lib/public.ts":
        'export { default as BudgetRunner } from "./budget";\n',
      "a/src/app/use.ts": [
        'import { BudgetRunner } from "../lib/public";',
        "",
        "export const value = new BudgetRunner().run();",
        "",
      ].join("\n"),
      "b/src/lib/budget.ts": [
        "export default class BudgetRunner {",
        "  run(): number {",
        "    return 99;",
        "  }",
        "}",
        "",
      ].join("\n"),
      "b/src/lib/public.ts":
        'export { default as BudgetRunner } from "./budget";\n',
    }),
  },
  {
    id: "js-ts-default-original-export-root-ambiguity",
    family: "js-ts",
    symbolName: "default",
    usageKind: "export",
    referencePath: "a/src/lib/public.ts",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/lib/defaultBudget.ts": [
        "export default class BudgetRunner {",
        "  run(): number {",
        "    return 1;",
        "  }",
        "}",
        "",
      ].join("\n"),
      "a/src/lib/public.ts":
        'export { default as BudgetRunner } from "./defaultBudget";\n',
      "b/src/lib/defaultBudget.ts": [
        "export default class BudgetRunner {",
        "  run(): number {",
        "    return 99;",
        "  }",
        "}",
        "",
      ].join("\n"),
      "b/src/app/other.ts": [
        'import BudgetRunner from "../lib/defaultBudget";',
        "",
        "export const other = new BudgetRunner().run();",
        "",
      ].join("\n"),
    }),
  },
  {
    id: "js-ts-default-original-import-root-ambiguity",
    family: "js-ts",
    symbolName: "default",
    usageKind: "import",
    referencePath: "a/src/app/use.ts",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/lib/defaultBudget.ts": [
        "export default class BudgetRunner {",
        "  run(): number {",
        "    return 1;",
        "  }",
        "}",
        "",
      ].join("\n"),
      "a/src/app/use.ts": [
        'import BudgetRunner from "../lib/defaultBudget";',
        "",
        "export const value = new BudgetRunner().run();",
        "",
      ].join("\n"),
      "b/src/lib/defaultBudget.ts": [
        "export default class BudgetRunner {",
        "  run(): number {",
        "    return 99;",
        "  }",
        "}",
        "",
      ].join("\n"),
      "b/src/app/other.ts": "export const other = 1;\n",
    }),
  },
  {
    id: "js-ts-reexport-export-root-ambiguity",
    family: "js-ts",
    symbolName: "buildBudget",
    usageKind: "export",
    referencePath: "a/src/lib/public.ts",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/lib/budget.ts":
        "export function buildBudget(): number {\n  return 1;\n}\n",
      "a/src/lib/public.ts":
        'export { buildBudget } from "./budget";\n',
      "b/src/lib/budget.ts":
        "export function buildBudget(): number {\n  return 99;\n}\n",
      "b/src/app/other.ts":
        'import { buildBudget } from "../lib/budget";\n\nexport const other = buildBudget();\n',
    }),
  },
  {
    id: "python-package-read-root-ambiguity",
    family: "python",
    symbolName: "normalize",
    usageKind: "read",
    referencePath: "app/use.py",
    expectedRoot: ".",
    files: createSmokeFiles({
      "pkg/__init__.py": "from .config import load as normalize\n",
      "pkg/config.py": "def load():\n    return 1\n",
      "app/use.py": "import pkg as api\n\nvalue = api.normalize\n",
      "other/pkg/__init__.py": "from .config import load as normalize\n",
      "other/pkg/config.py": "def load():\n    return 99\n",
    }),
  },
  {
    id: "python-package-import-root-ambiguity",
    family: "python",
    symbolName: "normalize",
    usageKind: "import",
    referencePath: "app/use.py",
    expectedRoot: ".",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "pkg/__init__.py": "from .config import load as normalize\n",
      "pkg/config.py": "def load():\n    return 1\n",
      "app/use.py": "import pkg as api\n\nvalue = api.normalize()\n",
      "other/pkg/__init__.py": "from .config import load as normalize\n",
      "other/pkg/config.py": "def load():\n    return 99\n",
    }),
  },
  {
    id: "python-package-call-root-ambiguity",
    family: "python",
    symbolName: "normalize",
    usageKind: "call",
    referencePath: "app/use.py",
    expectedRoot: ".",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "pkg/__init__.py": "from .config import load as normalize\n",
      "pkg/config.py": "def load():\n    return 1\n",
      "app/use.py": "import pkg as api\n\nvalue = api.normalize()\n",
      "other/pkg/__init__.py": "from .config import load as normalize\n",
      "other/pkg/config.py": "def load():\n    return 99\n",
    }),
  },
  {
    id: "python-package-variable-import-root-ambiguity",
    family: "python",
    symbolName: "current_limit",
    usageKind: "import",
    referencePath: "app/use.py",
    expectedRoot: ".",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "pkg/__init__.py": "from .config import value as current_limit\n",
      "pkg/config.py": "value = 1\n",
      "app/use.py": "import pkg as api\n\ncurrent = api.current_limit\n",
      "other/pkg/__init__.py": "from .config import value as current_limit\n",
      "other/pkg/config.py": "value = 99\n",
    }),
  },
  {
    id: "python-package-variable-read-root-ambiguity",
    family: "python",
    symbolName: "current_limit",
    usageKind: "read",
    referencePath: "app/use.py",
    expectedRoot: ".",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "pkg/__init__.py": "from .config import value as current_limit\n",
      "pkg/config.py": "value = 1\n",
      "app/use.py": "import pkg as api\n\ncurrent = api.current_limit\n",
      "other/pkg/__init__.py": "from .config import value as current_limit\n",
      "other/pkg/config.py": "value = 99\n",
    }),
  },
  {
    id: "python-package-variable-write-root-ambiguity",
    family: "python",
    symbolName: "current_limit",
    usageKind: "write",
    referencePath: "app/use.py",
    expectedRoot: ".",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "pkg/__init__.py": "from .config import value as current_limit\n",
      "pkg/config.py": "value = 1\n",
      "app/use.py": "import pkg as api\n\napi.current_limit = 2\n",
      "other/pkg/__init__.py": "from .config import value as current_limit\n",
      "other/pkg/config.py": "value = 99\n",
    }),
  },
  {
    id: "python-read-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "read",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/config.py": "def load():\n    return 1\n",
      "a/src/app/use.py": "import pkg.config as cfg\n\nvalue = cfg.load\n",
      "b/src/pkg/config.py": "def load():\n    return 99\n",
    }),
  },
  {
    id: "python-imported-read-root-ambiguity",
    family: "python",
    symbolName: "value",
    usageKind: "read",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/config.py": "value = 1\n",
      "a/src/app/use.py": "from pkg.config import value\n\ndef run():\n    return value\n",
      "b/src/pkg/config.py": "value = 99\n",
    }),
  },
  {
    id: "python-imported-variable-import-root-ambiguity",
    family: "python",
    symbolName: "value",
    usageKind: "import",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/pkg/config.py": "value = 1\n",
      "a/src/app/use.py": "from pkg.config import value\n\ncurrent = 1\n",
      "b/src/pkg/config.py": "value = 99\n",
    }),
  },
  {
    id: "python-imported-call-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "call",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/config.py": "def load():\n    return 1\n",
      "a/src/app/use.py": "from pkg.config import load\n\nvalue = load()\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/config.py": "def load():\n    return 99\n",
    }),
  },
  {
    id: "python-imported-function-read-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "read",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/config.py": "def load():\n    return 1\n",
      "a/src/app/use.py": "from pkg.config import load\n\ncurrent = load\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/config.py": "def load():\n    return 99\n",
    }),
  },
  {
    id: "python-imported-write-root-ambiguity",
    family: "python",
    symbolName: "value",
    usageKind: "write",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/config.py": "value = 1\n",
      "a/src/app/use.py":
        "from pkg.config import value\n\ndef update():\n    value = 2\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/config.py": "value = 99\n",
    }),
  },
  {
    id: "python-module-alias-call-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "call",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/config.py": "def load():\n    return 1\n",
      "a/src/app/use.py":
        "from pkg import config as cfg\n\nvalue = cfg.load()\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/config.py": "def load():\n    return 99\n",
    }),
  },
  {
    id: "python-module-alias-import-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "import",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/config.py": "def load():\n    return 1\n",
      "a/src/app/use.py":
        "from pkg import config as cfg\n\nvalue = cfg.load()\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/config.py": "def load():\n    return 99\n",
    }),
  },
  {
    id: "python-module-alias-read-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "read",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/config.py": "def load():\n    return 1\n",
      "a/src/app/use.py":
        "from pkg import config as cfg\n\ncurrent = cfg.load\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/config.py": "def load():\n    return 99\n",
    }),
  },
  {
    id: "python-module-alias-write-root-ambiguity",
    family: "python",
    symbolName: "value",
    usageKind: "write",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/config.py": "value = 1\n",
      "a/src/app/use.py":
        "from pkg import config as cfg\n\ndef update():\n    cfg.value = 2\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/config.py": "value = 99\n",
    }),
  },
  {
    id: "python-module-alias-variable-import-root-ambiguity",
    family: "python",
    symbolName: "value",
    usageKind: "import",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/config.py": "value = 1\n",
      "a/src/app/use.py":
        "from pkg import config as cfg\n\ncurrent = cfg.value\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/config.py": "value = 99\n",
    }),
  },
  {
    id: "python-module-alias-variable-read-root-ambiguity",
    family: "python",
    symbolName: "value",
    usageKind: "read",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/config.py": "value = 1\n",
      "a/src/app/use.py":
        "from pkg import config as cfg\n\ncurrent = cfg.value\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/config.py": "value = 99\n",
    }),
  },
  {
    id: "python-qualified-write-root-ambiguity",
    family: "python",
    symbolName: "value",
    usageKind: "write",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/config.py": "value = 1\n",
      "a/src/app/use.py":
        "import pkg.config as cfg\n\ndef update():\n    cfg.value = 2\n",
      "b/src/pkg/config.py": "value = 99\n",
    }),
  },
  {
    id: "python-import-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "import",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/config.py": "def load():\n    return 1\n",
      "a/src/app/use.py": "from pkg.config import load\n\nload()\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/config.py": "def load():\n    return 99\n",
      "b/src/app/use.py": "def run():\n    return load()\n",
    }),
  },
  {
    id: "python-namespace-import-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "import",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/config.py": "def load():\n    return 1\n",
      "a/src/app/use.py": "import pkg.config as cfg\n\nvalue = cfg.load()\n",
      "b/src/pkg/config.py": "def load():\n    return 99\n",
    }),
  },
  {
    id: "python-namespace-call-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "call",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/config.py": "def load():\n    return 1\n",
      "a/src/app/use.py": "import pkg.config as cfg\n\nvalue = cfg.load()\n",
      "b/src/pkg/config.py": "def load():\n    return 99\n",
    }),
  },
  {
    id: "python-namespace-read-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "read",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/config.py": "def load():\n    return 1\n",
      "a/src/app/use.py": "import pkg.config as cfg\n\ncurrent = cfg.load\n",
      "b/src/pkg/config.py": "def load():\n    return 99\n",
    }),
  },
  {
    id: "python-qualified-variable-import-root-ambiguity",
    family: "python",
    symbolName: "value",
    usageKind: "import",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/pkg/config.py": "value = 1\n",
      "a/src/app/use.py": "import pkg.config as cfg\n\ncurrent = cfg.value\n",
      "b/src/pkg/config.py": "value = 99\n",
    }),
  },
  {
    id: "python-qualified-variable-read-root-ambiguity",
    family: "python",
    symbolName: "value",
    usageKind: "read",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/pkg/config.py": "value = 1\n",
      "a/src/app/use.py": "import pkg.config as cfg\n\ncurrent = cfg.value\n",
      "b/src/pkg/config.py": "value = 99\n",
    }),
  },
  {
    id: "python-wildcard-import-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "import",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/config.py": 'def load():\n    return 1\n__all__ = ["load"]\n',
      "a/src/app/use.py": "from pkg.config import *\n\nload()\n",
      "b/src/pkg/config.py": 'def load():\n    return 99\n__all__ = ["load"]\n',
    }),
  },
  {
    id: "python-wildcard-call-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "call",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/config.py": 'def load():\n    return 1\n__all__ = ["load"]\n',
      "a/src/app/use.py": "from pkg.config import *\n\nload()\n",
      "b/src/pkg/config.py": 'def load():\n    return 99\n__all__ = ["load"]\n',
    }),
  },
  {
    id: "python-wildcard-function-read-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "read",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/pkg/config.py": 'def load():\n    return 1\n__all__ = ["load"]\n',
      "a/src/app/use.py": "from pkg.config import *\n\ncurrent = load\n",
      "b/src/pkg/config.py": 'def load():\n    return 99\n__all__ = ["load"]\n',
    }),
  },
  {
    id: "python-wildcard-variable-import-root-ambiguity",
    family: "python",
    symbolName: "value",
    usageKind: "import",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/pkg/config.py": 'value = 1\n__all__ = ["value"]\n',
      "a/src/app/use.py": "from pkg.config import *\n\ncurrent = value\n",
      "b/src/pkg/config.py": 'value = 99\n__all__ = ["value"]\n',
    }),
  },
  {
    id: "python-wildcard-read-root-ambiguity",
    family: "python",
    symbolName: "value",
    usageKind: "read",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/config.py": 'value = 1\n__all__ = ["value"]\n',
      "a/src/app/use.py": "from pkg.config import *\n\ncurrent = value\n",
      "b/src/pkg/config.py": 'value = 99\n__all__ = ["value"]\n',
    }),
  },
  {
    id: "python-wildcard-variable-write-root-ambiguity",
    family: "python",
    symbolName: "value",
    usageKind: "write",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/pkg/config.py": 'value = 1\n__all__ = ["value"]\n',
      "a/src/app/use.py": "from pkg.config import *\n\ndef update():\n    value = 2\n",
      "b/src/pkg/config.py": 'value = 99\n__all__ = ["value"]\n',
    }),
  },
  {
    id: "python-wildcard-reexport-import-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "import",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 3,
    expectedGraphEdgeCount: 2,
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/shared.py": "def load():\n    return 1\n",
      "a/src/pkg/http.py": "def load():\n    return 10\n",
      "a/src/pkg/bridge.py":
        "from pkg.shared import load as shared_load\nfrom pkg.http import load as http_load\n",
      "a/src/app/use.py": "from pkg.bridge import *\n\nshared_load()\nhttp_load()\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/shared.py": "def load():\n    return 99\n",
      "b/src/pkg/http.py": "def load():\n    return 109\n",
    }),
  },
  {
    id: "python-wildcard-reexport-call-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "call",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 2,
    expectedGraphEdgeCount: 2,
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/shared.py": "def load():\n    return 1\n",
      "a/src/pkg/http.py": "def load():\n    return 10\n",
      "a/src/pkg/bridge.py":
        "from pkg.shared import load as shared_load\nfrom pkg.http import load as http_load\n",
      "a/src/app/use.py": "from pkg.bridge import *\n\nshared_load()\nhttp_load()\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/shared.py": "def load():\n    return 99\n",
      "b/src/pkg/http.py": "def load():\n    return 109\n",
    }),
  },
  {
    id: "python-wildcard-reexport-function-read-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "read",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 2,
    expectedGraphEdgeCount: 2,
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/shared.py": "def load():\n    return 1\n",
      "a/src/pkg/http.py": "def load():\n    return 10\n",
      "a/src/pkg/bridge.py":
        "from pkg.shared import load as shared_load\nfrom pkg.http import load as http_load\n",
      "a/src/app/use.py":
        "from pkg.bridge import *\n\nshared_ref = shared_load\nhttp_ref = http_load\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/shared.py": "def load():\n    return 99\n",
      "b/src/pkg/http.py": "def load():\n    return 109\n",
    }),
  },
  {
    id: "python-wildcard-reexport-variable-import-root-ambiguity",
    family: "python",
    symbolName: "value",
    usageKind: "import",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 3,
    expectedGraphEdgeCount: 2,
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/shared.py": "value = 1\n",
      "a/src/pkg/http.py": "value = 10\n",
      "a/src/pkg/bridge.py":
        "from pkg.shared import value as shared_value\nfrom pkg.http import value as http_value\n",
      "a/src/app/use.py":
        "from pkg.bridge import *\n\ncurrent = shared_value + http_value\nshared_value = 2\nhttp_value = 3\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/shared.py": "value = 99\n",
      "b/src/pkg/http.py": "value = 109\n",
    }),
  },
  {
    id: "python-wildcard-reexport-variable-read-root-ambiguity",
    family: "python",
    symbolName: "value",
    usageKind: "read",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 2,
    expectedGraphEdgeCount: 2,
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/shared.py": "value = 1\n",
      "a/src/pkg/http.py": "value = 10\n",
      "a/src/pkg/bridge.py":
        "from pkg.shared import value as shared_value\nfrom pkg.http import value as http_value\n",
      "a/src/app/use.py":
        "from pkg.bridge import *\n\ncurrent = shared_value + http_value\nshared_value = 2\nhttp_value = 3\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/shared.py": "value = 99\n",
      "b/src/pkg/http.py": "value = 109\n",
    }),
  },
  {
    id: "python-wildcard-reexport-variable-write-root-ambiguity",
    family: "python",
    symbolName: "value",
    usageKind: "write",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 2,
    expectedGraphEdgeCount: 2,
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/shared.py": "value = 1\n",
      "a/src/pkg/http.py": "value = 10\n",
      "a/src/pkg/bridge.py":
        "from pkg.shared import value as shared_value\nfrom pkg.http import value as http_value\n",
      "a/src/app/use.py":
        "from pkg.bridge import *\n\ncurrent = shared_value + http_value\nshared_value = 2\nhttp_value = 3\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/shared.py": "value = 99\n",
      "b/src/pkg/http.py": "value = 109\n",
    }),
  },
  {
    id: "python-root-ambiguity",
    family: "python",
    symbolName: "load",
    usageKind: "call",
    referencePath: "a/src/app/use.py",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/pkg/__init__.py": "",
      "a/src/pkg/config.py": "def load():\n    return 1\n",
      "a/src/shared/__init__.py": "",
      "a/src/shared/util.py": "def render():\n    return 2\n",
      "a/src/app/use.py":
        "from pkg.config import load\nfrom shared.util import render\n\nload()\nrender()\n",
      "b/src/pkg/__init__.py": "",
      "b/src/pkg/config.py": "def load():\n    return 99\n",
    }),
  },
  {
    id: "python-editable-src-import-root-ambiguity",
    family: "python",
    symbolName: "Money",
    usageKind: "import",
    referencePath: "services/api/src/acme_api/handlers/orders.py",
    expectedRoot: "services/api",
    files: createSmokeFiles({
      "services/api/pyproject.toml":
        '[project]\nname = "acme-api"\nversion = "0.1.0"\n\n[tool.setuptools.packages.find]\nwhere = ["src"]\n',
      "services/api/src/acme_api/__init__.py": "",
      "services/api/src/acme_api/handlers/__init__.py": "",
      "services/api/src/acme_api/handlers/orders.py":
        "from acme_api.models.order import Order\nfrom acme_common.money import Money\n\ndef load_order():\n    return Order(Money())\n",
      "services/api/src/acme_api/models/__init__.py": "",
      "services/api/src/acme_api/models/order.py":
        "class Order:\n    def __init__(self, money):\n        self.money = money\n",
      "services/api/src/acme_common/__init__.py": "",
      "services/api/src/acme_common/money.py": "class Money:\n    pass\n",
      "services/api/acme_common/__init__.py": "",
      "services/api/acme_common/money.py": "class Money:\n    pass\n",
    }),
  },
  {
    id: "python-editable-src-call-root-ambiguity",
    family: "python",
    symbolName: "Money",
    usageKind: "call",
    referencePath: "services/api/src/acme_api/handlers/orders.py",
    expectedRoot: "services/api",
    files: createSmokeFiles({
      "services/api/pyproject.toml":
        '[project]\nname = "acme-api"\nversion = "0.1.0"\n\n[tool.setuptools.packages.find]\nwhere = ["src"]\n',
      "services/api/src/acme_api/__init__.py": "",
      "services/api/src/acme_api/handlers/__init__.py": "",
      "services/api/src/acme_api/handlers/orders.py":
        "from acme_api.models.order import Order\nfrom acme_common.money import Money\n\ndef load_order():\n    return Order(Money())\n",
      "services/api/src/acme_api/models/__init__.py": "",
      "services/api/src/acme_api/models/order.py":
        "class Order:\n    def __init__(self, money):\n        self.money = money\n",
      "services/api/src/acme_common/__init__.py": "",
      "services/api/src/acme_common/money.py": "class Money:\n    pass\n",
      "services/api/acme_common/__init__.py": "",
      "services/api/acme_common/money.py": "class Money:\n    pass\n",
    }),
  },
  {
    id: "go-import-root-ambiguity",
    family: "go",
    symbolName: "Load",
    usageKind: "import",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
      "a/src/app/runner.go":
        'package app\n\nimport cfg "config"\n\nfunc Run() int {\n\treturn cfg.Load()\n}\n',
      "b/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
      "b/src/app/runner.go":
        "package app\n\nfunc Run() int {\n\treturn Load()\n}\n",
    }),
  },
  {
    id: "go-call-root-ambiguity",
    family: "go",
    symbolName: "Load",
    usageKind: "call",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
      "a/src/app/runner.go":
        'package app\n\nimport cfg "config"\n\nfunc Run() int {\n\treturn cfg.Load()\n}\n',
      "b/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
      "b/src/app/runner.go":
        "package app\n\nfunc Run() int {\n\treturn Load()\n}\n",
    }),
  },
  {
    id: "go-module-path-import-root-ambiguity",
    family: "go",
    symbolName: "Load",
    usageKind: "import",
    referencePath: "services/go-api/cmd/server/main.go",
    expectedRoot: "services/go-api",
    files: createSmokeFiles({
      "services/go-api/internal/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
      "services/go-api/pkg/render/render.go":
        "package render\n\nfunc Render() int {\n\treturn 2\n}\n",
      "services/go-api/cmd/server/main.go":
        'package main\n\nimport (\n\t"example.com/acme/go-api/internal/config"\n\t"example.com/acme/go-api/pkg/render"\n)\n\nfunc main() {\n\t_ = config.Load() + render.Render()\n}\n',
      "internal/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
      "pkg/render/render.go":
        "package render\n\nfunc Render() int {\n\treturn 88\n}\n",
    }),
  },
  {
    id: "go-module-path-call-root-ambiguity",
    family: "go",
    symbolName: "Load",
    usageKind: "call",
    referencePath: "services/go-api/cmd/server/main.go",
    expectedRoot: "services/go-api",
    files: createSmokeFiles({
      "services/go-api/internal/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
      "services/go-api/pkg/render/render.go":
        "package render\n\nfunc Render() int {\n\treturn 2\n}\n",
      "services/go-api/cmd/server/main.go":
        'package main\n\nimport (\n\t"example.com/acme/go-api/internal/config"\n\t"example.com/acme/go-api/pkg/render"\n)\n\nfunc main() {\n\t_ = config.Load() + render.Render()\n}\n',
      "internal/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
      "pkg/render/render.go":
        "package render\n\nfunc Render() int {\n\treturn 88\n}\n",
    }),
  },
  {
    id: "go-dot-import-root-ambiguity",
    family: "go",
    symbolName: "Load",
    usageKind: "import",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
      "a/src/app/runner.go":
        'package app\n\nimport . "config"\n\nfunc Run() int {\n\treturn Load()\n}\n',
      "b/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
    }),
  },
  {
    id: "go-blank-import-root-ambiguity",
    family: "go",
    symbolName: "Load",
    usageKind: "import",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
      "a/src/app/runner.go":
        'package app\n\nimport _ "config"\n\nfunc Run() int {\n\treturn 1\n}\n',
      "b/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
    }),
  },
  {
    id: "go-dot-call-root-ambiguity",
    family: "go",
    symbolName: "Load",
    usageKind: "call",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
      "a/src/app/runner.go":
        'package app\n\nimport . "config"\n\nfunc Run() int {\n\treturn Load()\n}\n',
      "b/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
    }),
  },
  {
    id: "go-dot-read-root-ambiguity",
    family: "go",
    symbolName: "Load",
    usageKind: "read",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
      "a/src/app/runner.go":
        'package app\n\nimport . "config"\n\nvar exported = Load\n',
      "b/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
    }),
  },
  {
    id: "go-dot-variable-import-root-ambiguity",
    family: "go",
    symbolName: "Limit",
    usageKind: "import",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/config/limit.go":
        "package config\n\nvar Limit = 1\n",
      "a/src/app/runner.go":
        'package app\n\nimport . "config"\n\nvar current = Limit\n',
      "b/src/config/limit.go":
        "package config\n\nvar Limit = 99\n",
    }),
  },
  {
    id: "go-dot-variable-read-root-ambiguity",
    family: "go",
    symbolName: "Limit",
    usageKind: "read",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/config/limit.go":
        "package config\n\nvar Limit = 1\n",
      "a/src/app/runner.go":
        'package app\n\nimport . "config"\n\nvar current = Limit\n',
      "b/src/config/limit.go":
        "package config\n\nvar Limit = 99\n",
    }),
  },
  {
    id: "go-dot-write-root-ambiguity",
    family: "go",
    symbolName: "Limit",
    usageKind: "write",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/config/limit.go":
        "package config\n\nvar Limit = 1\n",
      "a/src/app/runner.go":
        'package app\n\nimport . "config"\n\nfunc Set() {\n\tLimit = 2\n}\n',
      "b/src/config/limit.go":
        "package config\n\nvar Limit = 99\n",
    }),
  },
  {
    id: "go-read-root-ambiguity",
    family: "go",
    symbolName: "Load",
    usageKind: "read",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
      "a/src/app/runner.go":
        'package app\n\nimport cfg "config"\n\nvar current = cfg.Load\n',
      "b/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
    }),
  },
  {
    id: "go-qualified-variable-import-root-ambiguity",
    family: "go",
    symbolName: "Limit",
    usageKind: "import",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/config/limit.go":
        "package config\n\nvar Limit = 1\n",
      "a/src/app/runner.go":
        'package app\n\nimport cfg "config"\n\nfunc Get() int {\n\treturn cfg.Limit\n}\n',
      "b/src/config/limit.go":
        "package config\n\nvar Limit = 99\n",
    }),
  },
  {
    id: "go-qualified-variable-read-root-ambiguity",
    family: "go",
    symbolName: "Limit",
    usageKind: "read",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/config/limit.go":
        "package config\n\nvar Limit = 1\n",
      "a/src/app/runner.go":
        'package app\n\nimport cfg "config"\n\nfunc Get() int {\n\treturn cfg.Limit\n}\n',
      "b/src/config/limit.go":
        "package config\n\nvar Limit = 99\n",
    }),
  },
  {
    id: "go-qualified-write-root-ambiguity",
    family: "go",
    symbolName: "Limit",
    usageKind: "write",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/config/limit.go":
        "package config\n\nvar Limit = 1\n",
      "a/src/app/runner.go":
        'package app\n\nimport cfg "config"\n\nfunc Set() {\n\tcfg.Limit = 2\n}\n',
      "b/src/config/limit.go":
        "package config\n\nvar Limit = 99\n",
    }),
  },
  {
    id: "go-root-ambiguity",
    family: "go",
    symbolName: "Load",
    usageKind: "call",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
      "a/src/shared/util/render.go":
        "package util\n\nfunc Render() int {\n\treturn 2\n}\n",
      "a/src/app/runner.go":
        'package app\n\nimport (\n\tcfg "config"\n\t"shared/util"\n)\n\nfunc Run() int {\n\treturn cfg.Load() + util.Render()\n}\n',
      "b/src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
    }),
  },
  {
    id: "go-same-package-call-root-ambiguity",
    family: "go",
    symbolName: "load",
    usageKind: "call",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/app/helper.go":
        "package app\n\nfunc load() int {\n\treturn 1\n}\n",
      "a/src/app/runner.go":
        "package app\n\nfunc run() int {\n\treturn load()\n}\n",
      "b/src/app/helper.go":
        "package app\n\nfunc load() int {\n\treturn 99\n}\n",
    }),
  },
  {
    id: "go-same-package-read-root-ambiguity",
    family: "go",
    symbolName: "load",
    usageKind: "read",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    files: createSmokeFiles({
      "a/src/app/helper.go":
        "package app\n\nfunc load() int {\n\treturn 1\n}\n",
      "a/src/app/runner.go":
        "package app\n\nvar current = load\n",
      "b/src/app/helper.go":
        "package app\n\nfunc load() int {\n\treturn 99\n}\n",
    }),
  },
  {
    id: "go-same-package-write-root-ambiguity",
    family: "go",
    symbolName: "limit",
    usageKind: "write",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    scopeToPrimaryRoot: true,
    files: createSmokeFiles({
      "a/src/app/state.go": "package app\n\nvar limit = 1\n",
      "a/src/app/runner.go":
        "package app\n\nfunc set() {\n\tlimit = 2\n}\n",
      "b/src/app/state.go": "package app\n\nvar limit = 99\n",
      "b/src/app/runner.go":
        "package app\n\nfunc set() {\n\tlimit = 100\n}\n",
    }),
  },
  {
    id: "go-same-package-variable-read-root-ambiguity",
    family: "go",
    symbolName: "limit",
    usageKind: "read",
    referencePath: "a/src/app/runner.go",
    expectedRoot: "a/src",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    scopeToPrimaryRoot: true,
    files: createSmokeFiles({
      "a/src/app/state.go": "package app\n\nvar limit = 1\n",
      "a/src/app/runner.go": "package app\n\nvar current = limit\n",
      "b/src/app/state.go": "package app\n\nvar limit = 99\n",
      "b/src/app/runner.go": "package app\n\nvar current = limit\n",
    }),
  },
  {
    id: "java-import-root-ambiguity",
    family: "java",
    symbolName: "BudgetService",
    usageKind: "import",
    referencePath: "src/com/example/app/Main.java",
    expectedRoot: "src/com/example",
    files: createSmokeFiles({
      "src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {}\n",
      "src/com/demo/api/BudgetService.java":
        "package com.demo.api;\n\npublic class BudgetService {}\n",
      "src/com/example/app/Main.java":
        "package com.example.app;\n\nimport com.example.api.BudgetService;\n\npublic class Main {\n  private final BudgetService service = new BudgetService();\n}\n",
    }),
  },
  {
    id: "java-maven-multi-module-import-root-ambiguity",
    family: "java",
    symbolName: "Money",
    usageKind: "import",
    referencePath:
      "services/billing/src/main/java/com/acme/billing/BillingService.java",
    expectedRoot: "services/billing",
    files: createSmokeFiles({
      "pom.xml":
        "<project><modelVersion>4.0.0</modelVersion><groupId>com.acme</groupId><artifactId>acme-parent</artifactId><version>0.1.0</version><packaging>pom</packaging><modules><module>services/billing</module><module>libs/shared</module></modules></project>\n",
      "services/billing/pom.xml":
        "<project><modelVersion>4.0.0</modelVersion><parent><groupId>com.acme</groupId><artifactId>acme-parent</artifactId><version>0.1.0</version></parent><artifactId>billing</artifactId></project>\n",
      "services/billing/src/main/java/com/acme/shared/Money.java":
        "package com.acme.shared;\n\npublic class Money {}\n",
      "services/billing/src/main/java/com/acme/billing/BillingService.java":
        "package com.acme.billing;\n\nimport com.acme.shared.Money;\n\npublic class BillingService {\n  private final Money money = new Money();\n}\n",
      "libs/shared/pom.xml":
        "<project><modelVersion>4.0.0</modelVersion><parent><groupId>com.acme</groupId><artifactId>acme-parent</artifactId><version>0.1.0</version></parent><artifactId>shared</artifactId></project>\n",
      "libs/shared/src/main/java/com/acme/shared/Money.java":
        "package com.acme.shared;\n\npublic class Money {}\n",
    }),
  },
  {
    id: "java-maven-multi-module-new-root-ambiguity",
    family: "java",
    symbolName: "Money",
    usageKind: "new",
    referencePath:
      "services/billing/src/main/java/com/acme/billing/BillingService.java",
    expectedRoot: "services/billing",
    files: createSmokeFiles({
      "pom.xml":
        "<project><modelVersion>4.0.0</modelVersion><groupId>com.acme</groupId><artifactId>acme-parent</artifactId><version>0.1.0</version><packaging>pom</packaging><modules><module>services/billing</module><module>libs/shared</module></modules></project>\n",
      "services/billing/pom.xml":
        "<project><modelVersion>4.0.0</modelVersion><parent><groupId>com.acme</groupId><artifactId>acme-parent</artifactId><version>0.1.0</version></parent><artifactId>billing</artifactId></project>\n",
      "services/billing/src/main/java/com/acme/shared/Money.java":
        "package com.acme.shared;\n\npublic class Money {}\n",
      "services/billing/src/main/java/com/acme/billing/BillingService.java":
        "package com.acme.billing;\n\nimport com.acme.shared.Money;\n\npublic class BillingService {\n  private final Money money = new Money();\n}\n",
      "libs/shared/pom.xml":
        "<project><modelVersion>4.0.0</modelVersion><parent><groupId>com.acme</groupId><artifactId>acme-parent</artifactId><version>0.1.0</version></parent><artifactId>shared</artifactId></project>\n",
      "libs/shared/src/main/java/com/acme/shared/Money.java":
        "package com.acme.shared;\n\npublic class Money {}\n",
    }),
  },
  {
    id: "java-wildcard-import-root-ambiguity",
    family: "java",
    symbolName: "BudgetService",
    usageKind: "import",
    referencePath: "src/com/example/app/Main.java",
    expectedRoot: "src/com/example",
    files: createSmokeFiles({
      "src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {}\n",
      "other/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {}\n",
      "src/com/example/app/Main.java":
        "package com.example.app;\n\nimport com.example.api.*;\n\npublic class Main {\n  private final BudgetService service = new BudgetService();\n}\n",
    }),
  },
  {
    id: "java-wildcard-new-root-ambiguity",
    family: "java",
    symbolName: "BudgetService",
    usageKind: "new",
    referencePath: "src/com/example/app/Main.java",
    expectedRoot: "src/com/example",
    files: createSmokeFiles({
      "src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {}\n",
      "other/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {}\n",
      "src/com/example/app/Main.java":
        "package com.example.app;\n\nimport com.example.api.*;\n\npublic class Main {\n  private final BudgetService service = new BudgetService();\n}\n",
    }),
  },
  {
    id: "java-extends-root-ambiguity",
    family: "java",
    symbolName: "Base",
    usageKind: "extends",
    referencePath: "src/com/example/app/Demo.java",
    expectedRoot: "src/com/example",
    files: createSmokeFiles({
      "src/com/example/api/Base.java":
        "package com.example.api;\n\npublic class Base {}\n",
      "other/com/example/api/Base.java":
        "package com.example.api;\n\npublic class Base {}\n",
      "src/com/example/app/Demo.java":
        "package com.example.app;\n\nimport com.example.api.Base;\n\npublic class Demo extends Base {}\n",
    }),
  },
  {
    id: "java-wildcard-extends-root-ambiguity",
    family: "java",
    symbolName: "Base",
    usageKind: "extends",
    referencePath: "src/com/example/app/Demo.java",
    expectedRoot: "src/com/example",
    files: createSmokeFiles({
      "src/com/example/api/Base.java":
        "package com.example.api;\n\npublic class Base {}\n",
      "other/com/example/api/Base.java":
        "package com.example.api;\n\npublic class Base {}\n",
      "src/com/example/app/Demo.java":
        "package com.example.app;\n\nimport com.example.api.*;\n\npublic class Demo extends Base {}\n",
    }),
  },
  {
    id: "java-fully-qualified-extends-root-ambiguity",
    family: "java",
    symbolName: "Base",
    usageKind: "extends",
    referencePath: "a/src/com/example/app/Demo.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Base.java":
        "package com.example.api;\n\npublic class Base {}\n",
      "a/src/com/example/app/Demo.java":
        "package com.example.app;\n\npublic class Demo extends com.example.api.Base {}\n",
      "b/src/com/example/api/Base.java":
        "package com.example.api;\n\npublic class Base {}\n",
    }),
  },
  {
    id: "java-same-package-extends-root-ambiguity",
    family: "java",
    symbolName: "Base",
    usageKind: "extends",
    referencePath: "a/src/com/example/shared/Derived.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/shared/Base.java":
        "package com.example.shared;\n\npublic class Base {}\n",
      "a/src/com/example/shared/Derived.java":
        "package com.example.shared;\n\npublic class Derived extends Base {}\n",
      "a/src/com/example/http/Main.java":
        "package com.example.http;\n\nimport com.example.shared.Derived;\n\npublic class Main {\n  public Derived create() {\n    return new Derived();\n  }\n}\n",
      "b/src/com/example/shared/Base.java":
        "package com.example.shared;\n\npublic class Base {}\n",
    }),
  },
  {
    id: "java-wildcard-implements-root-ambiguity",
    family: "java",
    symbolName: "Contract",
    usageKind: "implements",
    referencePath: "a/src/com/example/app/Demo.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Contract.java":
        "package com.example.api;\n\npublic interface Contract {}\n",
      "a/src/com/example/app/Demo.java":
        "package com.example.app;\n\nimport com.example.api.*;\n\npublic class Demo implements Contract {}\n",
      "b/src/com/example/api/Contract.java":
        "package com.example.api;\n\npublic interface Contract {}\n",
    }),
  },
  {
    id: "java-fully-qualified-implements-root-ambiguity",
    family: "java",
    symbolName: "Contract",
    usageKind: "implements",
    referencePath: "a/src/com/example/app/Demo.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Contract.java":
        "package com.example.api;\n\npublic interface Contract {}\n",
      "a/src/com/example/app/Demo.java":
        "package com.example.app;\n\npublic class Demo implements com.example.api.Contract {}\n",
      "b/src/com/example/api/Contract.java":
        "package com.example.api;\n\npublic interface Contract {}\n",
    }),
  },
  {
    id: "java-wildcard-read-root-ambiguity",
    family: "java",
    symbolName: "BudgetService",
    usageKind: "read",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport com.example.api.*;\n\npublic class Main {\n  private final BudgetService service;\n\n  public Main(BudgetService service) {\n    this.service = service;\n  }\n}\n",
      "b/src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {}\n",
    }),
  },
  {
    id: "java-imported-read-root-ambiguity",
    family: "java",
    symbolName: "BudgetService",
    usageKind: "read",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport com.example.api.BudgetService;\n\npublic class Main {\n  private final BudgetService service;\n\n  public Main(BudgetService service) {\n    this.service = service;\n  }\n}\n",
      "b/src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {}\n",
    }),
  },
  {
    id: "java-fully-qualified-read-root-ambiguity",
    family: "java",
    symbolName: "BudgetService",
    usageKind: "read",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\npublic class Main {\n  private final com.example.api.BudgetService service;\n\n  public Main(com.example.api.BudgetService service) {\n    this.service = service;\n  }\n}\n",
      "b/src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {}\n",
    }),
  },
  {
    id: "java-same-package-read-root-ambiguity",
    family: "java",
    symbolName: "Formatter",
    usageKind: "read",
    referencePath: "a/src/com/example/shared/ReportUtil.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/shared/Formatter.java":
        "package com.example.shared;\n\npublic final class Formatter {\n  public int format(int value) {\n    return value;\n  }\n}\n",
      "a/src/com/example/shared/ReportUtil.java":
        "package com.example.shared;\n\npublic final class ReportUtil {\n  private final Formatter formatter;\n\n  public ReportUtil(Formatter formatter) {\n    this.formatter = formatter;\n  }\n}\n",
      "a/src/com/example/http/Main.java":
        "package com.example.http;\n\nimport com.example.shared.ReportUtil;\n\npublic class Main {\n  public ReportUtil create(ReportUtil util) {\n    return util;\n  }\n}\n",
      "b/src/com/example/shared/Formatter.java":
        "package com.example.shared;\n\npublic final class Formatter {\n  public int format(int value) {\n    return value + 100;\n  }\n}\n",
    }),
  },
  {
    id: "java-same-package-implements-root-ambiguity",
    family: "java",
    symbolName: "Contract",
    usageKind: "implements",
    referencePath: "a/src/com/example/shared/Demo.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/shared/Contract.java":
        "package com.example.shared;\n\npublic interface Contract {}\n",
      "a/src/com/example/shared/Demo.java":
        "package com.example.shared;\n\npublic class Demo implements Contract {}\n",
      "a/src/com/example/http/Main.java":
        "package com.example.http;\n\nimport com.example.shared.Demo;\n\npublic class Main {\n  public Demo create() {\n    return new Demo();\n  }\n}\n",
      "b/src/com/example/shared/Contract.java":
        "package com.example.shared;\n\npublic interface Contract {}\n",
    }),
  },
  {
    id: "java-same-package-multiline-secondary-implements-root-ambiguity",
    family: "java",
    symbolName: "Contract",
    usageKind: "implements",
    referencePath: "a/src/com/example/shared/Demo.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/shared/Primary.java":
        "package com.example.shared;\n\npublic interface Primary {}\n",
      "a/src/com/example/shared/Contract.java":
        "package com.example.shared;\n\npublic interface Contract {}\n",
      "a/src/com/example/shared/Demo.java":
        "package com.example.shared;\n\npublic class Demo\n    implements Primary, Contract {}\n",
      "a/src/com/example/http/Main.java":
        "package com.example.http;\n\nimport com.example.shared.Demo;\n\npublic class Main {\n  public Demo create() {\n    return new Demo();\n  }\n}\n",
      "b/src/com/example/shared/Contract.java":
        "package com.example.shared;\n\npublic interface Contract {}\n",
    }),
  },
  {
    id: "java-implements-root-ambiguity",
    family: "java",
    symbolName: "Contract",
    usageKind: "implements",
    referencePath: "src/com/example/app/Demo.java",
    expectedRoot: "src/com/example",
    files: createSmokeFiles({
      "src/com/example/api/Contract.java":
        "package com.example.api;\n\npublic interface Contract {}\n",
      "other/com/example/api/Contract.java":
        "package com.example.api;\n\npublic interface Contract {}\n",
      "src/com/example/app/Demo.java":
        "package com.example.app;\n\nimport com.example.api.Contract;\n\npublic class Demo implements Contract {}\n",
    }),
  },
  {
    id: "java-root-ambiguity",
    family: "java",
    symbolName: "BudgetService",
    usageKind: "new",
    referencePath: "src/com/example/app/Main.java",
    expectedRoot: "src/com/example",
    files: createSmokeFiles({
      "src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {}\n",
      "src/com/demo/api/BudgetService.java":
        "package com.demo.api;\n\npublic class BudgetService {}\n",
      "src/com/example/app/Main.java":
        "package com.example.app;\n\nimport com.example.api.BudgetService;\n\npublic class Main {\n  private final BudgetService service = new BudgetService();\n}\n",
      "src/com/demo/app/Main.java":
        "package com.demo.app;\n\npublic class Main {\n  private final BudgetService service = new BudgetService();\n}\n",
    }),
  },
  {
    id: "java-fully-qualified-new-root-ambiguity",
    family: "java",
    symbolName: "BudgetService",
    usageKind: "new",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\npublic class Main {\n  private final com.example.api.BudgetService service = new com.example.api.BudgetService();\n}\n",
      "b/src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {}\n",
    }),
  },
  {
    id: "java-same-package-new-root-ambiguity",
    family: "java",
    symbolName: "Formatter",
    usageKind: "new",
    referencePath: "a/src/com/example/shared/ReportUtil.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/shared/Formatter.java":
        "package com.example.shared;\n\npublic final class Formatter {\n  public int format(int value) {\n    return value;\n  }\n}\n",
      "a/src/com/example/shared/ReportUtil.java":
        "package com.example.shared;\n\npublic final class ReportUtil {\n  private final Formatter formatter = new Formatter();\n\n  public int render() {\n    return formatter.format(2);\n  }\n}\n",
      "a/src/com/example/http/Main.java":
        "package com.example.http;\n\nimport com.example.shared.ReportUtil;\n\npublic class Main {\n  public int run() {\n    return new ReportUtil().render();\n  }\n}\n",
      "b/src/com/example/shared/Formatter.java":
        "package com.example.shared;\n\npublic final class Formatter {\n  public int format(int value) {\n    return value + 100;\n  }\n}\n",
    }),
  },
  {
    id: "java-imported-instance-call-root-ambiguity",
    family: "java",
    symbolName: "load",
    usageKind: "call",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {\n  public int load() {\n    return 1;\n  }\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport com.example.api.BudgetService;\n\npublic class Main {\n  private final BudgetService service = new BudgetService();\n\n  public int run() {\n    return service.load();\n  }\n}\n",
      "b/src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {\n  public int load() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-fully-qualified-instance-call-root-ambiguity",
    family: "java",
    symbolName: "load",
    usageKind: "call",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {\n  public int load() {\n    return 1;\n  }\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\npublic class Main {\n  private final com.example.api.BudgetService service = new com.example.api.BudgetService();\n\n  public int run() {\n    return service.load();\n  }\n}\n",
      "b/src/com/example/api/BudgetService.java":
        "package com.example.api;\n\npublic class BudgetService {\n  public int load() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-same-package-instance-call-root-ambiguity",
    family: "java",
    symbolName: "format",
    usageKind: "call",
    referencePath: "a/src/com/example/shared/ReportUtil.java",
    expectedRoot: "a/src/com/example",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/com/example/shared/Formatter.java":
        "package com.example.shared;\n\npublic final class Formatter {\n  public int format(int value) {\n    return value;\n  }\n}\n",
      "a/src/com/example/shared/ReportUtil.java":
        "package com.example.shared;\n\npublic final class ReportUtil {\n  private final Formatter formatter = new Formatter();\n\n  public int render() {\n    return formatter.format(2);\n  }\n}\n",
      "a/src/com/example/http/Main.java":
        "package com.example.http;\n\nimport com.example.shared.ReportUtil;\n\npublic class Main {\n  public int run() {\n    return new ReportUtil().render();\n  }\n}\n",
      "b/src/com/example/shared/Formatter.java":
        "package com.example.shared;\n\npublic final class Formatter {\n  public int format(int value) {\n    return value + 100;\n  }\n}\n",
    }),
  },
  {
    id: "java-static-call-root-ambiguity",
    family: "java",
    symbolName: "load",
    usageKind: "call",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 1;\n  }\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport com.example.api.Limits;\n\npublic class Main {\n  public int run() {\n    return Limits.load();\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-gradle-multi-module-import-root-ambiguity",
    family: "java",
    symbolName: "ClockUtil",
    usageKind: "import",
    referencePath:
      "services/orders/src/main/java/com/acme/orders/OrderService.java",
    expectedRoot: "services/orders",
    files: createSmokeFiles({
      "settings.gradle":
        "rootProject.name = 'acme-platform'\ninclude 'services:orders', 'libs:common'\n",
      "services/orders/build.gradle": "plugins { id 'java' }\n",
      "services/orders/src/main/java/com/acme/common/ClockUtil.java":
        "package com.acme.common;\n\npublic final class ClockUtil {\n  public static int SIZE = 1;\n  public static int read() {\n    return 1;\n  }\n}\n",
      "services/orders/src/main/java/com/acme/orders/OrderService.java":
        "package com.acme.orders;\n\nimport com.acme.common.ClockUtil;\n\npublic class OrderService {\n  public int run() {\n    return ClockUtil.read() + ClockUtil.SIZE;\n  }\n\n  public void update() {\n    ClockUtil.SIZE = 2;\n  }\n}\n",
      "libs/common/build.gradle": "plugins { id 'java-library' }\n",
      "libs/common/src/main/java/com/acme/common/ClockUtil.java":
        "package com.acme.common;\n\npublic final class ClockUtil {\n  public static int SIZE = 99;\n  public static int read() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-gradle-multi-module-static-call-root-ambiguity",
    family: "java",
    symbolName: "read",
    usageKind: "call",
    referencePath:
      "services/orders/src/main/java/com/acme/orders/OrderService.java",
    expectedRoot: "services/orders",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "settings.gradle":
        "rootProject.name = 'acme-platform'\ninclude 'services:orders', 'libs:common'\n",
      "services/orders/build.gradle": "plugins { id 'java' }\n",
      "services/orders/src/main/java/com/acme/common/ClockUtil.java":
        "package com.acme.common;\n\npublic final class ClockUtil {\n  public static int SIZE = 1;\n  public static int read() {\n    return 1;\n  }\n}\n",
      "services/orders/src/main/java/com/acme/orders/OrderService.java":
        "package com.acme.orders;\n\nimport com.acme.common.ClockUtil;\n\npublic class OrderService {\n  public int run() {\n    return ClockUtil.read() + ClockUtil.SIZE;\n  }\n\n  public void update() {\n    ClockUtil.SIZE = 2;\n  }\n}\n",
      "libs/common/build.gradle": "plugins { id 'java-library' }\n",
      "libs/common/src/main/java/com/acme/common/ClockUtil.java":
        "package com.acme.common;\n\npublic final class ClockUtil {\n  public static int SIZE = 99;\n  public static int read() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-static-read-root-ambiguity",
    family: "java",
    symbolName: "load",
    usageKind: "read",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 1;\n  }\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport com.example.api.Limits;\n\npublic class Main {\n  public java.util.function.IntSupplier get() {\n    return Limits.load;\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-fully-qualified-static-call-root-ambiguity",
    family: "java",
    symbolName: "load",
    usageKind: "call",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 1;\n  }\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\npublic class Main {\n  public int run() {\n    return com.example.api.Limits.load();\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-fully-qualified-static-read-root-ambiguity",
    family: "java",
    symbolName: "load",
    usageKind: "read",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 1;\n  }\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\npublic class Main {\n  public java.util.function.IntSupplier get() {\n    return com.example.api.Limits.load;\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-same-package-static-call-root-ambiguity",
    family: "java",
    symbolName: "load",
    usageKind: "call",
    referencePath: "a/src/com/example/shared/ReportUtil.java",
    expectedRoot: "a/src/com/example",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/com/example/shared/Limits.java":
        "package com.example.shared;\n\npublic final class Limits {\n  public static int load() {\n    return 1;\n  }\n}\n",
      "a/src/com/example/shared/ReportUtil.java":
        "package com.example.shared;\n\npublic final class ReportUtil {\n  public int render() {\n    return Limits.load();\n  }\n}\n",
      "b/src/com/example/shared/Limits.java":
        "package com.example.shared;\n\npublic final class Limits {\n  public static int load() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-same-package-static-read-root-ambiguity",
    family: "java",
    symbolName: "load",
    usageKind: "read",
    referencePath: "a/src/com/example/shared/ReportUtil.java",
    expectedRoot: "a/src/com/example",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/com/example/shared/Limits.java":
        "package com.example.shared;\n\npublic final class Limits {\n  public static int load() {\n    return 1;\n  }\n}\n",
      "a/src/com/example/shared/ReportUtil.java":
        "package com.example.shared;\n\npublic final class ReportUtil {\n  public java.util.function.IntSupplier get() {\n    return Limits.load;\n  }\n}\n",
      "b/src/com/example/shared/Limits.java":
        "package com.example.shared;\n\npublic final class Limits {\n  public static int load() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-fully-qualified-static-field-read-root-ambiguity",
    family: "java",
    symbolName: "VALUE",
    usageKind: "read",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 1;\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\npublic class Main {\n  public int read() {\n    return com.example.api.Limits.VALUE;\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 99;\n}\n",
    }),
  },
  {
    id: "java-fully-qualified-static-field-write-root-ambiguity",
    family: "java",
    symbolName: "VALUE",
    usageKind: "write",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 1;\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\npublic class Main {\n  public void update() {\n    com.example.api.Limits.VALUE = 2;\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 99;\n}\n",
    }),
  },
  {
    id: "java-same-package-static-field-read-root-ambiguity",
    family: "java",
    symbolName: "VALUE",
    usageKind: "read",
    referencePath: "a/src/com/example/shared/ReportUtil.java",
    expectedRoot: "a/src/com/example",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/com/example/shared/Limits.java":
        "package com.example.shared;\n\npublic final class Limits {\n  public static int VALUE = 1;\n}\n",
      "a/src/com/example/shared/ReportUtil.java":
        "package com.example.shared;\n\npublic final class ReportUtil {\n  public int read() {\n    return Limits.VALUE;\n  }\n}\n",
      "b/src/com/example/shared/Limits.java":
        "package com.example.shared;\n\npublic final class Limits {\n  public static int VALUE = 99;\n}\n",
    }),
  },
  {
    id: "java-same-package-static-field-write-root-ambiguity",
    family: "java",
    symbolName: "VALUE",
    usageKind: "write",
    referencePath: "a/src/com/example/shared/ReportUtil.java",
    expectedRoot: "a/src/com/example",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/com/example/shared/Limits.java":
        "package com.example.shared;\n\npublic final class Limits {\n  public static int VALUE = 1;\n}\n",
      "a/src/com/example/shared/ReportUtil.java":
        "package com.example.shared;\n\npublic final class ReportUtil {\n  public void update() {\n    Limits.VALUE = 2;\n  }\n}\n",
      "b/src/com/example/shared/Limits.java":
        "package com.example.shared;\n\npublic final class Limits {\n  public static int VALUE = 99;\n}\n",
    }),
  },
  {
    id: "java-static-field-read-root-ambiguity",
    family: "java",
    symbolName: "VALUE",
    usageKind: "read",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 1;\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport com.example.api.Limits;\n\npublic class Main {\n  public int read() {\n    return Limits.VALUE;\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 99;\n}\n",
    }),
  },
  {
    id: "java-gradle-multi-module-static-field-read-root-ambiguity",
    family: "java",
    symbolName: "SIZE",
    usageKind: "read",
    referencePath:
      "services/orders/src/main/java/com/acme/orders/OrderService.java",
    expectedRoot: "services/orders",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "settings.gradle":
        "rootProject.name = 'acme-platform'\ninclude 'services:orders', 'libs:common'\n",
      "services/orders/build.gradle": "plugins { id 'java' }\n",
      "services/orders/src/main/java/com/acme/common/ClockUtil.java":
        "package com.acme.common;\n\npublic final class ClockUtil {\n  public static int SIZE = 1;\n  public static int read() {\n    return 1;\n  }\n}\n",
      "services/orders/src/main/java/com/acme/orders/OrderService.java":
        "package com.acme.orders;\n\nimport com.acme.common.ClockUtil;\n\npublic class OrderService {\n  public int run() {\n    return ClockUtil.read() + ClockUtil.SIZE;\n  }\n\n  public void update() {\n    ClockUtil.SIZE = 2;\n  }\n}\n",
      "libs/common/build.gradle": "plugins { id 'java-library' }\n",
      "libs/common/src/main/java/com/acme/common/ClockUtil.java":
        "package com.acme.common;\n\npublic final class ClockUtil {\n  public static int SIZE = 99;\n  public static int read() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-static-field-write-root-ambiguity",
    family: "java",
    symbolName: "VALUE",
    usageKind: "write",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 1;\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport com.example.api.Limits;\n\npublic class Main {\n  public void update() {\n    Limits.VALUE = 2;\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 99;\n}\n",
    }),
  },
  {
    id: "java-gradle-multi-module-static-field-write-root-ambiguity",
    family: "java",
    symbolName: "SIZE",
    usageKind: "write",
    referencePath:
      "services/orders/src/main/java/com/acme/orders/OrderService.java",
    expectedRoot: "services/orders",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "settings.gradle":
        "rootProject.name = 'acme-platform'\ninclude 'services:orders', 'libs:common'\n",
      "services/orders/build.gradle": "plugins { id 'java' }\n",
      "services/orders/src/main/java/com/acme/common/ClockUtil.java":
        "package com.acme.common;\n\npublic final class ClockUtil {\n  public static int SIZE = 1;\n  public static int read() {\n    return 1;\n  }\n}\n",
      "services/orders/src/main/java/com/acme/orders/OrderService.java":
        "package com.acme.orders;\n\nimport com.acme.common.ClockUtil;\n\npublic class OrderService {\n  public int run() {\n    return ClockUtil.read() + ClockUtil.SIZE;\n  }\n\n  public void update() {\n    ClockUtil.SIZE = 2;\n  }\n}\n",
      "libs/common/build.gradle": "plugins { id 'java-library' }\n",
      "libs/common/src/main/java/com/acme/common/ClockUtil.java":
        "package com.acme.common;\n\npublic final class ClockUtil {\n  public static int SIZE = 99;\n  public static int read() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-static-field-imported-import-root-ambiguity",
    family: "java",
    symbolName: "VALUE",
    usageKind: "import",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 1;\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport static com.example.api.Limits.VALUE;\n\npublic class Main {\n  public int run() {\n    return VALUE;\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 99;\n}\n",
    }),
  },
  {
    id: "java-static-field-imported-read-root-ambiguity",
    family: "java",
    symbolName: "VALUE",
    usageKind: "read",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 1;\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport static com.example.api.Limits.VALUE;\n\npublic class Main {\n  public int run() {\n    return VALUE;\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 99;\n}\n",
    }),
  },
  {
    id: "java-static-field-imported-write-root-ambiguity",
    family: "java",
    symbolName: "VALUE",
    usageKind: "write",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 1;\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport static com.example.api.Limits.VALUE;\n\npublic class Main {\n  public void set() {\n    VALUE = 2;\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 99;\n}\n",
    }),
  },
  {
    id: "java-static-imported-import-root-ambiguity",
    family: "java",
    symbolName: "load",
    usageKind: "import",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 1;\n  }\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport static com.example.api.Limits.load;\n\npublic class Main {\n  public int run() {\n    return load();\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-static-imported-read-root-ambiguity",
    family: "java",
    symbolName: "load",
    usageKind: "read",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 1;\n  }\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport static com.example.api.Limits.load;\n\npublic class Main {\n  public java.util.function.IntSupplier get() {\n    return load;\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-static-imported-call-root-ambiguity",
    family: "java",
    symbolName: "load",
    usageKind: "call",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 1;\n  }\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport static com.example.api.Limits.load;\n\npublic class Main {\n  public int update() {\n    return load();\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-static-field-wildcard-import-root-ambiguity",
    family: "java",
    symbolName: "VALUE",
    usageKind: "import",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 1;\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport static com.example.api.Limits.*;\n\npublic class Main {\n  public int run() {\n    return VALUE;\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 99;\n}\n",
    }),
  },
  {
    id: "java-static-field-wildcard-read-root-ambiguity",
    family: "java",
    symbolName: "VALUE",
    usageKind: "read",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 1;\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport static com.example.api.Limits.*;\n\npublic class Main {\n  public int run() {\n    return VALUE;\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 99;\n}\n",
    }),
  },
  {
    id: "java-static-field-wildcard-write-root-ambiguity",
    family: "java",
    symbolName: "VALUE",
    usageKind: "write",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 1;\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport static com.example.api.Limits.*;\n\npublic class Main {\n  public void set() {\n    VALUE = 2;\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int VALUE = 99;\n}\n",
    }),
  },
  {
    id: "java-static-wildcard-import-root-ambiguity",
    family: "java",
    symbolName: "load",
    usageKind: "import",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 1;\n  }\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport static com.example.api.Limits.*;\n\npublic class Main {\n  public int run() {\n    return load();\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-static-wildcard-read-root-ambiguity",
    family: "java",
    symbolName: "load",
    usageKind: "read",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 1;\n  }\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport static com.example.api.Limits.*;\n\npublic class Main {\n  public java.util.function.IntSupplier get() {\n    return load;\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "java-static-wildcard-call-root-ambiguity",
    family: "java",
    symbolName: "load",
    usageKind: "call",
    referencePath: "a/src/com/example/app/Main.java",
    expectedRoot: "a/src/com/example",
    files: createSmokeFiles({
      "a/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 1;\n  }\n}\n",
      "a/src/com/example/app/Main.java":
        "package com.example.app;\n\nimport static com.example.api.Limits.*;\n\npublic class Main {\n  public int update() {\n    return load();\n  }\n}\n",
      "b/src/com/example/api/Limits.java":
        "package com.example.api;\n\npublic final class Limits {\n  public static int load() {\n    return 99;\n  }\n}\n",
    }),
  },
  {
    id: "rust-import-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "import",
    referencePath: "workspace/a/src/app/runner.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/app/runner.rs":
        "use super::config::normalize_limit;\n\npub fn run() -> usize {\n    normalize_limit()\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-direct-qualified-call-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "call",
    referencePath: "a/src/main.rs",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "a/src/main.rs":
        "pub fn run() -> usize {\n    crate::config::normalize_limit()\n}\n",
      "b/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-direct-qualified-read-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "read",
    referencePath: "a/src/main.rs",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "a/src/main.rs":
        "pub fn read_limit() -> fn() -> usize {\n    let current = crate::config::normalize_limit;\n    current\n}\n",
      "b/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-nested-super-call-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "call",
    referencePath: "a/src/app/nested/runner.rs",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "a/src/app/nested/runner.rs":
        "pub fn run() -> usize {\n    super::super::config::normalize_limit()\n}\n",
      "b/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-nested-super-read-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "read",
    referencePath: "a/src/app/nested/runner.rs",
    expectedRoot: "a",
    files: createSmokeFiles({
      "a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "a/src/app/nested/runner.rs":
        "pub fn read_limit() -> fn() -> usize {\n    let current = super::super::config::normalize_limit;\n    current\n}\n",
      "b/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-namespace-import-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "import",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/main.rs":
        "use crate::config as cfg;\n\npub fn run() -> usize {\n    cfg::normalize_limit()\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-brace-namespace-import-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "import",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/main.rs":
        "use crate::config::{self as cfg};\n\npub fn run() -> usize {\n    cfg::normalize_limit()\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-brace-namespace-call-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "call",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/main.rs":
        "use crate::config::{self as cfg};\n\npub fn run() -> usize {\n    cfg::normalize_limit()\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-brace-namespace-read-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "read",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/main.rs":
        "use crate::config::{self as cfg};\n\npub fn read_limit() -> fn() -> usize {\n    let current = cfg::normalize_limit;\n    current\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-brace-namespace-variable-import-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "import",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/main.rs":
        "use crate::config::{self as cfg};\n\npub fn get_limit() -> usize {\n    unsafe { cfg::LIMIT }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-brace-namespace-variable-read-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "read",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/main.rs":
        "use crate::config::{self as cfg};\n\npub fn get_limit() -> usize {\n    unsafe {\n        let current = cfg::LIMIT;\n        current\n    }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-brace-namespace-write-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "write",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/main.rs":
        "use crate::config::{self as cfg};\n\npub fn set_limit() {\n    unsafe {\n        cfg::LIMIT = 2;\n    }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-brace-direct-reexport-read-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "read",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/api.rs":
        "pub use crate::config::{normalize_limit};\n",
      "workspace/a/src/main.rs":
        "use crate::api::normalize_limit;\n\npub fn read_limit() -> fn() -> usize {\n    let current = normalize_limit;\n    current\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-brace-direct-reexport-imported-variable-import-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "import",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    expectedTotalReferenceCount: 2,
    expectedGraphEdgeCount: 2,
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/api.rs":
        "pub use crate::config::{LIMIT};\n",
      "workspace/a/src/main.rs":
        "use crate::api::LIMIT;\n\npub fn get_limit() -> usize {\n    unsafe { LIMIT }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-brace-direct-reexport-imported-variable-read-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "read",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/api.rs":
        "pub use crate::config::{LIMIT};\n",
      "workspace/a/src/main.rs":
        "use crate::api::LIMIT;\n\npub fn get_limit() -> usize {\n    unsafe {\n        let current = LIMIT;\n        current\n    }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-brace-direct-reexport-write-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "write",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/api.rs":
        "pub use crate::config::{LIMIT};\n",
      "workspace/a/src/main.rs":
        "use crate::api::LIMIT;\n\npub fn set_limit() {\n    unsafe {\n        LIMIT = 2;\n    }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-brace-direct-reexport-call-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "call",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/api.rs":
        "pub use crate::config::{normalize_limit};\n",
      "workspace/a/src/main.rs":
        "use crate::api::normalize_limit;\n\npub fn run() -> usize {\n    normalize_limit()\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-reexport-namespace-import-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "import",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    expectedTotalReferenceCount: 2,
    expectedGraphEdgeCount: 2,
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/api.rs":
        "pub use crate::config as cfg;\n",
      "workspace/a/src/main.rs":
        "use crate::api::cfg;\n\npub fn run() -> usize {\n    cfg::normalize_limit()\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-reexport-namespace-call-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "call",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/api.rs":
        "pub use crate::config as cfg;\n",
      "workspace/a/src/main.rs":
        "use crate::api::cfg;\n\npub fn run() -> usize {\n    cfg::normalize_limit()\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-reexport-namespace-read-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "read",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/api.rs":
        "pub use crate::config as cfg;\n",
      "workspace/a/src/main.rs":
        "use crate::api::cfg;\n\npub fn read_limit() -> fn() -> usize {\n    let current = cfg::normalize_limit;\n    current\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-reexport-namespace-variable-read-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "read",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/api.rs":
        "pub use crate::config as cfg;\n",
      "workspace/a/src/main.rs":
        "use crate::api::cfg;\n\npub fn get_limit() -> usize {\n    unsafe {\n        let current = cfg::LIMIT;\n        current\n    }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-reexport-namespace-write-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "write",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/api.rs":
        "pub use crate::config as cfg;\n",
      "workspace/a/src/main.rs":
        "use crate::api::cfg;\n\npub fn set_limit() {\n    unsafe {\n        cfg::LIMIT = 2;\n    }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-reexport-namespace-variable-import-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "import",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    expectedTotalReferenceCount: 2,
    expectedGraphEdgeCount: 2,
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/api.rs":
        "pub use crate::config as cfg;\n",
      "workspace/a/src/main.rs":
        "use crate::api::cfg;\n\npub fn get_limit() -> usize {\n    unsafe { cfg::LIMIT }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-namespace-call-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "call",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/main.rs":
        "use crate::config as cfg;\n\npub fn run() -> usize {\n    cfg::normalize_limit()\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-namespace-read-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "read",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/main.rs":
        "use crate::config as cfg;\n\npub fn read_limit() -> fn() -> usize {\n    let current = cfg::normalize_limit;\n    current\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-namespace-write-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "write",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/main.rs":
        "use crate::config as cfg;\n\npub fn set_limit() {\n    unsafe {\n        cfg::LIMIT = 2;\n    }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-namespace-variable-import-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "import",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/main.rs":
        "use crate::config as cfg;\n\npub fn get_limit() -> usize {\n    unsafe { cfg::LIMIT }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-namespace-variable-read-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "read",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/main.rs":
        "use crate::config as cfg;\n\npub fn get_limit() -> usize {\n    unsafe {\n        let current = cfg::LIMIT;\n        current\n    }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-wildcard-import-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "import",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/api.rs":
        "pub use crate::config::*;\n",
      "workspace/a/src/main.rs":
        "use crate::api::*;\n\npub fn run() -> usize {\n    normalize_limit()\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-wildcard-call-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "call",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/api.rs":
        "pub use crate::config::*;\n",
      "workspace/a/src/main.rs":
        "use crate::api::*;\n\npub fn run() -> usize {\n    normalize_limit()\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-wildcard-read-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "read",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/api.rs":
        "pub use crate::config::*;\n",
      "workspace/a/src/main.rs":
        "use crate::api::*;\n\npub fn read_limit() -> fn() -> usize {\n    let current = normalize_limit;\n    current\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-wildcard-reexport-function-read-root-ambiguity",
    family: "rust",
    symbolName: "load",
    usageKind: "read",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    expectedTotalReferenceCount: 2,
    expectedGraphEdgeCount: 2,
    files: createSmokeFiles({
      "workspace/a/src/shared.rs":
        "pub fn load() -> usize {\n    1\n}\n",
      "workspace/a/src/http.rs":
        "pub fn load() -> usize {\n    10\n}\n",
      "workspace/a/src/api.rs":
        "pub use crate::shared::load as shared_load;\npub use crate::http::load as http_load;\n",
      "workspace/a/src/main.rs":
        "use crate::api::*;\n\npub fn read_loads() -> (fn() -> usize, fn() -> usize) {\n    let left = shared_load;\n    let right = http_load;\n    (left, right)\n}\n",
      "workspace/src/shared.rs":
        "pub fn load() -> usize {\n    99\n}\n",
      "workspace/src/http.rs":
        "pub fn load() -> usize {\n    109\n}\n",
    }),
  },
  {
    id: "rust-wildcard-write-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "write",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/api.rs":
        "pub use crate::config::*;\n",
      "workspace/a/src/main.rs":
        "use crate::api::*;\n\npub fn set_limit() {\n    unsafe {\n        LIMIT = 2;\n    }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-wildcard-variable-import-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "import",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    expectedTotalReferenceCount: 2,
    expectedGraphEdgeCount: 2,
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/api.rs":
        "pub use crate::config::*;\n",
      "workspace/a/src/main.rs":
        "use crate::api::*;\n\npub fn get_limit() -> usize {\n    unsafe { LIMIT }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-wildcard-variable-read-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "read",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/api.rs":
        "pub use crate::config::*;\n",
      "workspace/a/src/main.rs":
        "use crate::api::*;\n\npub fn get_limit() -> usize {\n    unsafe {\n      let current = LIMIT;\n      current\n    }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-wildcard-reexport-variable-import-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "import",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    expectedTotalReferenceCount: 3,
    expectedGraphEdgeCount: 4,
    files: createSmokeFiles({
      "workspace/a/src/shared.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/http.rs":
        "pub static mut LIMIT: usize = 10;\n",
      "workspace/a/src/bridge.rs":
        "pub use crate::shared::LIMIT as shared_limit;\npub use crate::http::LIMIT as http_limit;\n",
      "workspace/a/src/main.rs":
        "mod shared;\nmod http;\nmod bridge;\n\nuse crate::bridge::*;\n\npub fn run() -> usize {\n    unsafe {\n        let left = shared_limit;\n        let right = http_limit;\n        shared_limit = 2;\n        http_limit = 3;\n        left + right\n    }\n}\n",
      "workspace/src/shared.rs":
        "pub static mut LIMIT: usize = 99;\n",
      "workspace/src/http.rs":
        "pub static mut LIMIT: usize = 109;\n",
    }),
  },
  {
    id: "rust-wildcard-reexport-variable-read-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "read",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    expectedTotalReferenceCount: 2,
    expectedGraphEdgeCount: 2,
    files: createSmokeFiles({
      "workspace/a/src/shared.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/http.rs":
        "pub static mut LIMIT: usize = 10;\n",
      "workspace/a/src/bridge.rs":
        "pub use crate::shared::LIMIT as shared_limit;\npub use crate::http::LIMIT as http_limit;\n",
      "workspace/a/src/main.rs":
        "mod shared;\nmod http;\nmod bridge;\n\nuse crate::bridge::*;\n\npub fn run() -> usize {\n    unsafe {\n        let left = shared_limit;\n        let right = http_limit;\n        shared_limit = 2;\n        http_limit = 3;\n        left + right\n    }\n}\n",
      "workspace/src/shared.rs":
        "pub static mut LIMIT: usize = 99;\n",
      "workspace/src/http.rs":
        "pub static mut LIMIT: usize = 109;\n",
    }),
  },
  {
    id: "rust-wildcard-reexport-variable-write-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "write",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    expectedTotalReferenceCount: 2,
    expectedGraphEdgeCount: 2,
    files: createSmokeFiles({
      "workspace/a/src/shared.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/http.rs":
        "pub static mut LIMIT: usize = 10;\n",
      "workspace/a/src/bridge.rs":
        "pub use crate::shared::LIMIT as shared_limit;\npub use crate::http::LIMIT as http_limit;\n",
      "workspace/a/src/main.rs":
        "mod shared;\nmod http;\nmod bridge;\n\nuse crate::bridge::*;\n\npub fn run() -> usize {\n    unsafe {\n        let left = shared_limit;\n        let right = http_limit;\n        shared_limit = 2;\n        http_limit = 3;\n        left + right\n    }\n}\n",
      "workspace/src/shared.rs":
        "pub static mut LIMIT: usize = 99;\n",
      "workspace/src/http.rs":
        "pub static mut LIMIT: usize = 109;\n",
    }),
  },
  {
    id: "rust-read-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "read",
    referencePath: "workspace/a/src/app/runner.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/app/runner.rs":
        "use super::config::normalize_limit;\n\npub fn read_limit() -> usize {\n    let current = normalize_limit;\n    current()\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-imported-write-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "write",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/main.rs":
        "use crate::config::LIMIT;\n\npub fn set_limit() {\n    LIMIT = 2;\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-imported-function-import-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "import",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/main.rs":
        "use crate::config::normalize_limit;\n\npub fn run() -> usize {\n    normalize_limit()\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-imported-call-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "call",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/main.rs":
        "use crate::config::normalize_limit;\n\npub fn run() -> usize {\n    normalize_limit()\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-imported-function-read-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "read",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/main.rs":
        "use crate::config::normalize_limit;\n\npub fn read_limit() -> fn() -> usize {\n    let current = normalize_limit;\n    current\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
    }),
  },
  {
    id: "rust-imported-variable-import-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "import",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    expectedTotalReferenceCount: 1,
    expectedGraphEdgeCount: 1,
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/main.rs":
        "use crate::config::LIMIT;\n\npub fn get_limit() -> usize {\n    unsafe { LIMIT }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-imported-read-variable-root-ambiguity",
    family: "rust",
    symbolName: "LIMIT",
    usageKind: "read",
    referencePath: "workspace/a/src/main.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub static mut LIMIT: usize = 1;\n",
      "workspace/a/src/main.rs":
        "use crate::config::LIMIT;\n\npub fn get_limit() -> usize {\n    unsafe {\n        let current = LIMIT;\n        current\n    }\n}\n",
      "workspace/src/config.rs":
        "pub static mut LIMIT: usize = 99;\n",
    }),
  },
  {
    id: "rust-root-ambiguity",
    family: "rust",
    symbolName: "normalize_limit",
    usageKind: "call",
    referencePath: "workspace/a/src/app/runner.rs",
    expectedRoot: "workspace/a",
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/shared.rs":
        "pub fn render_limit() -> usize {\n    20\n}\n",
      "workspace/a/src/app/runner.rs":
        "use super::super::config::normalize_limit;\nuse super::super::shared::render_limit;\n\npub fn run() -> usize {\n    normalize_limit() + render_limit()\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
      "workspace/src/shared.rs":
        "pub fn render_limit() -> usize {\n    88\n}\n",
      "workspace/src/app/runner.rs":
        "pub fn run() -> usize {\n    normalize_limit()\n}\n",
    }),
  },
]);

async function main(): Promise<void> {
  const smokeRoot = resolve(process.cwd(), SMOKE_ROOT);
  await recreateDirectory(smokeRoot);

  for (const testCase of OWNER_ROOT_SMOKE_CASES) {
    await runOwnerRootSmokeCase(smokeRoot, testCase);
  }

  console.log(
    `P3-H2 owner-root smoke passed for ${OWNER_ROOT_SMOKE_CASES.length} fixtures.`,
  );
}

async function runOwnerRootSmokeCase(
  smokeRoot: string,
  testCase: OwnerRootSmokeCase,
): Promise<void> {
  const workspaceRoot = resolve(smokeRoot, testCase.id);
  await recreateDirectory(workspaceRoot);
  await writeWorkspaceFiles(workspaceRoot, testCase.files);

  const repositoryContext = createWorkspaceRepositoryContext({
    workspaceRoot,
  });
  const projectSignals = await repositoryContext.getProjectSignals({
    path: testCase.referencePath,
    primaryOnly: true,
    forceRefresh: true,
  });
  const primaryProject = projectSignals.primaryProject;
  const primaryRoot = primaryProject?.root ?? null;
  const unscopedSymbolReferences = await repositoryContext.getSymbolReferences({
    name: testCase.symbolName,
    family: testCase.family,
    usageKind: testCase.usageKind,
    forceRefresh: true,
    limit: 20,
    projectLimit: 20,
  });
  const unscopedSymbolGraph = await repositoryContext.getSymbolGraph({
    name: testCase.symbolName,
    family: testCase.family,
    usageKind: testCase.usageKind,
    forceRefresh: true,
    limit: 20,
    projectLimit: 20,
    edgeLimit: 20,
  });

  assertEqual(
    primaryRoot,
    testCase.expectedRoot,
    `${testCase.id}: repo_projects(primaryOnly) primary root`,
  );

  assert(primaryProject !== null, `${testCase.id}: missing primary project`);
  const rootScopedSymbolReferences = await repositoryContext.getSymbolReferences({
    name: testCase.symbolName,
    family: testCase.family,
    root: primaryProject.root,
    usageKind: testCase.usageKind,
    forceRefresh: true,
    limit: 20,
    projectLimit: 20,
  });
  const rootScopedSymbolGraph = await repositoryContext.getSymbolGraph({
    name: testCase.symbolName,
    family: testCase.family,
    root: primaryProject.root,
    usageKind: testCase.usageKind,
    forceRefresh: true,
    limit: 20,
    projectLimit: 20,
    edgeLimit: 20,
  });
  const pathScopedSymbolReferences = await repositoryContext.getSymbolReferences({
    name: testCase.symbolName,
    family: testCase.family,
    path: primaryProject.root,
    usageKind: testCase.usageKind,
    forceRefresh: true,
    limit: 20,
    projectLimit: 20,
  });
  const pathScopedSymbolGraph = await repositoryContext.getSymbolGraph({
    name: testCase.symbolName,
    family: testCase.family,
    path: primaryProject.root,
    usageKind: testCase.usageKind,
    forceRefresh: true,
    limit: 20,
    projectLimit: 20,
    edgeLimit: 20,
  });

  const symbolReferences = testCase.scopeToPrimaryRoot
    ? rootScopedSymbolReferences
    : unscopedSymbolReferences;
  const symbolGraph = testCase.scopeToPrimaryRoot
    ? rootScopedSymbolGraph
    : unscopedSymbolGraph;

  assertSymbolReferencesAlignWithPrimaryRoot({
    testCase,
    primaryProject,
    symbolReferences,
  });
  assertSymbolGraphAlignsWithPrimaryRoot({
    testCase,
    primaryProject,
    symbolGraph,
  });
  assertSymbolReferencesAlignWithPrimaryRoot({
    testCase,
    primaryProject,
    symbolReferences: rootScopedSymbolReferences,
  });
  assertSymbolGraphAlignsWithPrimaryRoot({
    testCase,
    primaryProject,
    symbolGraph: rootScopedSymbolGraph,
  });
  assertSymbolReferencesAlignWithPrimaryRoot({
    testCase,
    primaryProject,
    symbolReferences: pathScopedSymbolReferences,
  });
  assertSymbolGraphAlignsWithPrimaryRoot({
    testCase,
    primaryProject,
    symbolGraph: pathScopedSymbolGraph,
  });
  assertEqual(
    rootScopedSymbolReferences.root,
    primaryProject.root,
    `${testCase.id}: root-scoped symbol references root filter`,
  );
  assertEqual(
    rootScopedSymbolGraph.root,
    primaryProject.root,
    `${testCase.id}: root-scoped symbol graph root filter`,
  );
  assertEqual(
    pathScopedSymbolReferences.path,
    primaryProject.root,
    `${testCase.id}: path-scoped symbol references path filter`,
  );
  assertEqual(
    pathScopedSymbolGraph.path,
    primaryProject.root,
    `${testCase.id}: path-scoped symbol graph path filter`,
  );
  assertEquivalentPathScopedSymbolReferences({
    testCase,
    expectedPath: primaryProject.root,
    baseline: rootScopedSymbolReferences,
    pathScoped: pathScopedSymbolReferences,
  });
  assertEquivalentPathScopedSymbolGraph({
    testCase,
    expectedPath: primaryProject.root,
    baseline: rootScopedSymbolGraph,
    pathScoped: pathScopedSymbolGraph,
  });
  if (!testCase.scopeToPrimaryRoot) {
    assertEquivalentVisibleSymbolReferences({
      testCase,
      expectedRoot: primaryProject.root,
      unscoped: unscopedSymbolReferences,
      rootScoped: rootScopedSymbolReferences,
    });
    assertEquivalentVisibleSymbolGraph({
      testCase,
      expectedRoot: primaryProject.root,
      unscoped: unscopedSymbolGraph,
      rootScoped: rootScopedSymbolGraph,
    });
  }
  const inferredReferenceKind = resolveSingleVisibleDefinitionKind(
    symbolReferences.definitions,
  );
  const inferredGraphKind = resolveSingleVisibleDefinitionKind(
    symbolGraph.definitions,
  );
  assertEqual(
    inferredGraphKind,
    inferredReferenceKind,
    `${testCase.id}: symbol references and graph inferred different definition kinds`,
  );
  if (inferredReferenceKind !== null) {
    const selectedRoot = testCase.scopeToPrimaryRoot
      ? primaryProject.root
      : undefined;
    const kindScopedSymbolReferences = await repositoryContext.getSymbolReferences({
      name: testCase.symbolName,
      family: testCase.family,
      kind: inferredReferenceKind,
      root: selectedRoot,
      usageKind: testCase.usageKind,
      forceRefresh: true,
      limit: 20,
      projectLimit: 20,
    });
    const kindScopedSymbolGraph = await repositoryContext.getSymbolGraph({
      name: testCase.symbolName,
      family: testCase.family,
      kind: inferredReferenceKind,
      root: selectedRoot,
      usageKind: testCase.usageKind,
      forceRefresh: true,
      limit: 20,
      projectLimit: 20,
      edgeLimit: 20,
    });
    assertSymbolReferencesAlignWithPrimaryRoot({
      testCase,
      primaryProject,
      symbolReferences: kindScopedSymbolReferences,
    });
    assertSymbolGraphAlignsWithPrimaryRoot({
      testCase,
      primaryProject,
      symbolGraph: kindScopedSymbolGraph,
    });
    assertEquivalentKindScopedSymbolReferences({
      testCase,
      expectedKind: inferredReferenceKind,
      baseline: symbolReferences,
      kindScoped: kindScopedSymbolReferences,
    });
    assertEquivalentKindScopedSymbolGraph({
      testCase,
      expectedKind: inferredReferenceKind,
      baseline: symbolGraph,
      kindScoped: kindScopedSymbolGraph,
    });
  }
  if (testCase.expectedTotalReferenceCount !== undefined) {
    assertEqual(
      symbolReferences.totalReferenceCount,
      testCase.expectedTotalReferenceCount,
      `${testCase.id}: symbol references total reference count`,
    );
  }
  if (testCase.expectedGraphEdgeCount !== undefined) {
    assertEqual(
      symbolGraph.matchedEdgeCount,
      testCase.expectedGraphEdgeCount,
      `${testCase.id}: symbol graph matched edge count`,
    );
  }

  console.log(
    [
      `${testCase.id}: ok`,
      `family=${testCase.family}`,
      `primaryRoot=${testCase.expectedRoot}`,
      `referenceFiles=${symbolReferences.matchedFileCount}`,
      `graphEdges=${symbolGraph.matchedEdgeCount}`,
    ].join(" | "),
  );
}

function assertSymbolReferencesAlignWithPrimaryRoot(params: {
  testCase: OwnerRootSmokeCase;
  primaryProject: RepositoryProjectModel | null;
  symbolReferences: RepositorySymbolReferences;
}): void {
  const { primaryProject, symbolReferences, testCase } = params;
  assert(primaryProject !== null, `${testCase.id}: missing primary project`);
  assert(symbolReferences.found, `${testCase.id}: symbol references not found`);
  assert(
    symbolReferences.matchedProjectCount > 0,
    `${testCase.id}: symbol references returned no matched projects`,
  );
  assert(
    symbolReferences.projects.some((project) => project.root === primaryProject.root),
    `${testCase.id}: symbol references project aggregation root mismatch`,
  );
  assert(
    symbolReferences.projects.every((project) => project.root === primaryProject.root),
    `${testCase.id}: symbol references leaked a non-primary project root`,
  );
  assert(
    symbolReferences.definitions.length > 0,
    `${testCase.id}: symbol references returned no definitions`,
  );
  assert(
    symbolReferences.definitions.every(
      (definition) => definition.root === primaryProject.root,
    ),
    `${testCase.id}: symbol references definition roots diverged from primary root`,
  );
  assert(
    symbolReferences.files.every((file) =>
      isPathWithinRepositoryProjectRoot(file.path, primaryProject.root),
    ),
    `${testCase.id}: symbol references leaked a non-primary reference file`,
  );
  assert(
    symbolReferences.files.some(
      (file) =>
        file.path === testCase.referencePath &&
        file.usageKinds.includes(testCase.usageKind),
    ),
    `${testCase.id}: symbol references did not keep the expected reference file`,
  );
  assert(
    symbolReferences.hiddenDefinitionCount === 0 &&
      symbolReferences.hiddenFileCount === 0 &&
      symbolReferences.hiddenProjectCount === 0,
    `${testCase.id}: symbol references fixture evidence was hidden by result limits`,
  );
}

function assertSymbolGraphAlignsWithPrimaryRoot(params: {
  testCase: OwnerRootSmokeCase;
  primaryProject: RepositoryProjectModel | null;
  symbolGraph: RepositorySymbolGraph;
}): void {
  const { primaryProject, symbolGraph, testCase } = params;
  assert(primaryProject !== null, `${testCase.id}: missing primary project`);
  assert(symbolGraph.found, `${testCase.id}: symbol graph not found`);
  assert(
    symbolGraph.matchedProjectCount > 0,
    `${testCase.id}: symbol graph returned no matched projects`,
  );
  assert(
    symbolGraph.projects.some((project) => project.root === primaryProject.root),
    `${testCase.id}: symbol graph project aggregation root mismatch`,
  );
  assert(
    symbolGraph.projects.every((project) => project.root === primaryProject.root),
    `${testCase.id}: symbol graph leaked a non-primary project root`,
  );
  assert(
    symbolGraph.definitions.length > 0,
    `${testCase.id}: symbol graph returned no definitions`,
  );
  assert(
    symbolGraph.definitions.every(
      (definition) => definition.root === primaryProject.root,
    ),
    `${testCase.id}: symbol graph definition roots diverged from primary root`,
  );
  assert(
    symbolGraph.files.every((file) =>
      isPathWithinRepositoryProjectRoot(file.path, primaryProject.root),
    ),
    `${testCase.id}: symbol graph leaked a non-primary reference file`,
  );
  assert(
    symbolGraph.edges.every(
      (edge) =>
        isPathWithinRepositoryProjectRoot(edge.definitionPath, primaryProject.root) &&
        isPathWithinRepositoryProjectRoot(edge.referencePath, primaryProject.root),
    ),
    `${testCase.id}: symbol graph leaked a non-primary edge`,
  );
  assert(
    symbolGraph.files.some(
      (file) =>
        file.path === testCase.referencePath &&
        file.usageKinds.includes(testCase.usageKind),
    ),
    `${testCase.id}: symbol graph did not keep the expected reference file`,
  );
  assert(
    symbolGraph.edges.some(
      (edge) =>
        edge.referencePath === testCase.referencePath &&
        edge.usageKind === testCase.usageKind,
    ),
    `${testCase.id}: symbol graph did not expose the expected usage edge`,
  );
  assert(
    symbolGraph.hiddenDefinitionCount === 0 &&
      symbolGraph.hiddenFileCount === 0 &&
      symbolGraph.hiddenProjectCount === 0 &&
      symbolGraph.hiddenEdgeCount === 0,
    `${testCase.id}: symbol graph fixture evidence was hidden by result limits`,
  );
}

function assertEquivalentVisibleSymbolReferences(params: {
  testCase: OwnerRootSmokeCase;
  expectedRoot: string;
  unscoped: RepositorySymbolReferences;
  rootScoped: RepositorySymbolReferences;
}): void {
  const { expectedRoot, rootScoped, testCase, unscoped } = params;
  assertEqual(
    rootScoped.root,
    expectedRoot,
    `${testCase.id}: root-scoped symbol references root filter`,
  );
  assertEqual(
    rootScoped.totalReferenceCount,
    unscoped.totalReferenceCount,
    `${testCase.id}: root-scoped symbol references total reference count`,
  );
  assertEqual(
    rootScoped.matchedFileCount,
    unscoped.matchedFileCount,
    `${testCase.id}: root-scoped symbol references matched file count`,
  );
  assertEqual(
    rootScoped.matchedProjectCount,
    unscoped.matchedProjectCount,
    `${testCase.id}: root-scoped symbol references matched project count`,
  );
  assertEqual(
    serializeDefinitions(rootScoped.definitions),
    serializeDefinitions(unscoped.definitions),
    `${testCase.id}: root-scoped symbol references visible definitions`,
  );
  assertEqual(
    serializeReferenceFiles(rootScoped.files),
    serializeReferenceFiles(unscoped.files),
    `${testCase.id}: root-scoped symbol references visible files`,
  );
}

function assertEquivalentVisibleSymbolGraph(params: {
  testCase: OwnerRootSmokeCase;
  expectedRoot: string;
  unscoped: RepositorySymbolGraph;
  rootScoped: RepositorySymbolGraph;
}): void {
  const { expectedRoot, rootScoped, testCase, unscoped } = params;
  assertEqual(
    rootScoped.root,
    expectedRoot,
    `${testCase.id}: root-scoped symbol graph root filter`,
  );
  assertEqual(
    rootScoped.totalReferenceCount,
    unscoped.totalReferenceCount,
    `${testCase.id}: root-scoped symbol graph total reference count`,
  );
  assertEqual(
    rootScoped.matchedFileCount,
    unscoped.matchedFileCount,
    `${testCase.id}: root-scoped symbol graph matched file count`,
  );
  assertEqual(
    rootScoped.matchedProjectCount,
    unscoped.matchedProjectCount,
    `${testCase.id}: root-scoped symbol graph matched project count`,
  );
  assertEqual(
    rootScoped.matchedEdgeCount,
    unscoped.matchedEdgeCount,
    `${testCase.id}: root-scoped symbol graph matched edge count`,
  );
  assertEqual(
    serializeDefinitions(rootScoped.definitions),
    serializeDefinitions(unscoped.definitions),
    `${testCase.id}: root-scoped symbol graph visible definitions`,
  );
  assertEqual(
    serializeReferenceFiles(rootScoped.files),
    serializeReferenceFiles(unscoped.files),
    `${testCase.id}: root-scoped symbol graph visible files`,
  );
  assertEqual(
    serializeGraphEdges(rootScoped.edges),
    serializeGraphEdges(unscoped.edges),
    `${testCase.id}: root-scoped symbol graph visible edges`,
  );
}

function assertEquivalentPathScopedSymbolReferences(params: {
  testCase: OwnerRootSmokeCase;
  expectedPath: string;
  baseline: RepositorySymbolReferences;
  pathScoped: RepositorySymbolReferences;
}): void {
  const { baseline, expectedPath, pathScoped, testCase } = params;
  assertEqual(
    pathScoped.path,
    expectedPath,
    `${testCase.id}: path-scoped symbol references path filter`,
  );
  assertEqual(
    pathScoped.totalReferenceCount,
    baseline.totalReferenceCount,
    `${testCase.id}: path-scoped symbol references total reference count`,
  );
  assertEqual(
    pathScoped.matchedFileCount,
    baseline.matchedFileCount,
    `${testCase.id}: path-scoped symbol references matched file count`,
  );
  assertEqual(
    pathScoped.matchedProjectCount,
    baseline.matchedProjectCount,
    `${testCase.id}: path-scoped symbol references matched project count`,
  );
  assertEqual(
    serializeDefinitions(pathScoped.definitions),
    serializeDefinitions(baseline.definitions),
    `${testCase.id}: path-scoped symbol references visible definitions`,
  );
  assertEqual(
    serializeReferenceFiles(pathScoped.files),
    serializeReferenceFiles(baseline.files),
    `${testCase.id}: path-scoped symbol references visible files`,
  );
}

function assertEquivalentPathScopedSymbolGraph(params: {
  testCase: OwnerRootSmokeCase;
  expectedPath: string;
  baseline: RepositorySymbolGraph;
  pathScoped: RepositorySymbolGraph;
}): void {
  const { baseline, expectedPath, pathScoped, testCase } = params;
  assertEqual(
    pathScoped.path,
    expectedPath,
    `${testCase.id}: path-scoped symbol graph path filter`,
  );
  assertEqual(
    pathScoped.totalReferenceCount,
    baseline.totalReferenceCount,
    `${testCase.id}: path-scoped symbol graph total reference count`,
  );
  assertEqual(
    pathScoped.matchedFileCount,
    baseline.matchedFileCount,
    `${testCase.id}: path-scoped symbol graph matched file count`,
  );
  assertEqual(
    pathScoped.matchedProjectCount,
    baseline.matchedProjectCount,
    `${testCase.id}: path-scoped symbol graph matched project count`,
  );
  assertEqual(
    pathScoped.matchedEdgeCount,
    baseline.matchedEdgeCount,
    `${testCase.id}: path-scoped symbol graph matched edge count`,
  );
  assertEqual(
    serializeDefinitions(pathScoped.definitions),
    serializeDefinitions(baseline.definitions),
    `${testCase.id}: path-scoped symbol graph visible definitions`,
  );
  assertEqual(
    serializeReferenceFiles(pathScoped.files),
    serializeReferenceFiles(baseline.files),
    `${testCase.id}: path-scoped symbol graph visible files`,
  );
  assertEqual(
    serializeGraphEdges(pathScoped.edges),
    serializeGraphEdges(baseline.edges),
    `${testCase.id}: path-scoped symbol graph visible edges`,
  );
}

function assertEquivalentKindScopedSymbolReferences(params: {
  testCase: OwnerRootSmokeCase;
  expectedKind: RepositorySymbolKind;
  baseline: RepositorySymbolReferences;
  kindScoped: RepositorySymbolReferences;
}): void {
  const { baseline, expectedKind, kindScoped, testCase } = params;
  assertEqual(
    kindScoped.kind,
    expectedKind,
    `${testCase.id}: kind-scoped symbol references kind filter`,
  );
  assertEqual(
    kindScoped.totalReferenceCount,
    baseline.totalReferenceCount,
    `${testCase.id}: kind-scoped symbol references total reference count`,
  );
  assertEqual(
    kindScoped.matchedDefinitionCount,
    baseline.matchedDefinitionCount,
    `${testCase.id}: kind-scoped symbol references matched definition count`,
  );
  assertEqual(
    kindScoped.matchedFileCount,
    baseline.matchedFileCount,
    `${testCase.id}: kind-scoped symbol references matched file count`,
  );
  assertEqual(
    kindScoped.matchedProjectCount,
    baseline.matchedProjectCount,
    `${testCase.id}: kind-scoped symbol references matched project count`,
  );
  assertEqual(
    serializeDefinitions(kindScoped.definitions),
    serializeDefinitions(baseline.definitions),
    `${testCase.id}: kind-scoped symbol references visible definitions`,
  );
  assertEqual(
    serializeReferenceFiles(kindScoped.files),
    serializeReferenceFiles(baseline.files),
    `${testCase.id}: kind-scoped symbol references visible files`,
  );
}

function assertEquivalentKindScopedSymbolGraph(params: {
  testCase: OwnerRootSmokeCase;
  expectedKind: RepositorySymbolKind;
  baseline: RepositorySymbolGraph;
  kindScoped: RepositorySymbolGraph;
}): void {
  const { baseline, expectedKind, kindScoped, testCase } = params;
  assertEqual(
    kindScoped.kind,
    expectedKind,
    `${testCase.id}: kind-scoped symbol graph kind filter`,
  );
  assertEqual(
    kindScoped.totalReferenceCount,
    baseline.totalReferenceCount,
    `${testCase.id}: kind-scoped symbol graph total reference count`,
  );
  assertEqual(
    kindScoped.matchedDefinitionCount,
    baseline.matchedDefinitionCount,
    `${testCase.id}: kind-scoped symbol graph matched definition count`,
  );
  assertEqual(
    kindScoped.matchedFileCount,
    baseline.matchedFileCount,
    `${testCase.id}: kind-scoped symbol graph matched file count`,
  );
  assertEqual(
    kindScoped.matchedProjectCount,
    baseline.matchedProjectCount,
    `${testCase.id}: kind-scoped symbol graph matched project count`,
  );
  assertEqual(
    kindScoped.matchedEdgeCount,
    baseline.matchedEdgeCount,
    `${testCase.id}: kind-scoped symbol graph matched edge count`,
  );
  assertEqual(
    serializeDefinitions(kindScoped.definitions),
    serializeDefinitions(baseline.definitions),
    `${testCase.id}: kind-scoped symbol graph visible definitions`,
  );
  assertEqual(
    serializeReferenceFiles(kindScoped.files),
    serializeReferenceFiles(baseline.files),
    `${testCase.id}: kind-scoped symbol graph visible files`,
  );
  assertEqual(
    serializeGraphEdges(kindScoped.edges),
    serializeGraphEdges(baseline.edges),
    `${testCase.id}: kind-scoped symbol graph visible edges`,
  );
}

async function writeWorkspaceFiles(
  workspaceRoot: string,
  files: Record<string, string>,
): Promise<void> {
  for (const [relativePath, content] of Object.entries(files)) {
    const absolutePath = resolve(workspaceRoot, relativePath);
    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, content, "utf8");
  }
}

async function recreateDirectory(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
  await mkdir(path, { recursive: true });
}

function createSmokeFiles(files: Record<string, string>): Record<string, string> {
  return files;
}

function resolveSingleVisibleDefinitionKind(
  definitions:
    | RepositorySymbolReferences["definitions"]
    | RepositorySymbolGraph["definitions"],
): RepositorySymbolKind | null {
  const kinds = [...new Set(definitions.map((definition) => definition.kind))];
  return kinds.length === 1 ? kinds[0] : null;
}

function serializeDefinitions(
  definitions:
    | RepositorySymbolReferences["definitions"]
    | RepositorySymbolGraph["definitions"],
): string {
  return definitions
    .map(
      (definition) =>
        `${definition.root}:${definition.path}:${definition.line}:${definition.kind}:${definition.name}`,
    )
    .join("|");
}

function serializeReferenceFiles(
  files: RepositorySymbolReferences["files"] | RepositorySymbolGraph["files"],
): string {
  return files
    .map(
      (file) =>
        `${file.path}:${file.lines.join(",")}:${file.definitionLines.join(",")}:${file.usageKinds.join(",")}`,
    )
    .join("|");
}

function serializeGraphEdges(edges: RepositorySymbolGraph["edges"]): string {
  return edges
    .map(
      (edge) =>
        `${edge.definitionPath}:${edge.definitionLine}->${edge.referencePath}:${edge.referenceLine}:${edge.referenceColumn}:${edge.usageKind}:${edge.source}:${edge.resolutionKind ?? ""}:${edge.resolutionDetail ?? ""}`,
    )
    .join("|");
}

function assert(
  condition: unknown,
  message: string,
): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

await main();
