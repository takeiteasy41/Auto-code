import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createWorkspaceRepositoryContext } from "./workspaceRepositoryContext.js";
import type {
  RepoSummary,
  RepositoryProjectFactSource,
  RepositoryProjectFamily,
  RepositoryProjectModel,
} from "./types.js";

type ExpectedProjectModel = {
  family: RepositoryProjectFamily;
  root: string;
  expectedRootSource: RepositoryProjectFactSource;
  expectedFactSources: readonly RepositoryProjectFactSource[];
  expectedFileCount: number;
};

type FocusPathAssertion = {
  path: string;
  expectedRoot: string;
  expectedFamily?: RepositoryProjectFamily;
  expectedRootSource: RepositoryProjectFactSource;
};

type ProjectModelSmokeCase = {
  id: string;
  project: ExpectedProjectModel;
  focusPath: FocusPathAssertion;
  additionalProjects?: readonly ExpectedProjectModel[];
  additionalFocusPaths?: readonly FocusPathAssertion[];
  files: Record<string, string>;
};

const SMOKE_ROOT = ".auto-code/.tmp-p3-h1-project-model-smoke";

const PROJECT_MODEL_SMOKE_CASES: readonly ProjectModelSmokeCase[] = Object.freeze([
  {
    id: "java-package-layout-without-imports",
    project: {
      family: "java",
      root: "src/com/example",
      expectedRootSource: "package-layout",
      expectedFactSources: ["package-layout"],
      expectedFileCount: 3,
    },
    focusPath: {
      path: "src/com/example/http/Main.java",
      expectedRoot: "src/com/example",
      expectedRootSource: "package-layout",
    },
    files: createSmokeFiles({
      "src/com/example/domain/Budget.java":
        "package com.example.domain;\n\npublic class Budget {}\n",
      "src/com/example/http/Main.java":
        "package com.example.http;\n\npublic class Main {}\n",
      "src/com/example/http/Helper.java":
        "package com.example.http;\n\npublic class Helper {}\n",
    }),
  },
  {
    id: "js-ts-manifest-priority-over-config-lockfile",
    project: {
      family: "js-ts",
      root: ".",
      expectedRootSource: "manifest",
      expectedFactSources: ["manifest", "config", "lockfile"],
      expectedFileCount: 6,
    },
    focusPath: {
      path: "src/index.ts",
      expectedRoot: ".",
      expectedRootSource: "manifest",
    },
    files: createSmokeFiles({
      "package.json": '{ "name": "manifest-priority", "version": "0.1.0" }\n',
      "package-lock.json": '{ "name": "manifest-priority", "lockfileVersion": 3 }\n',
      "tsconfig.json": '{ "compilerOptions": { "strict": true } }\n',
      "src/index.ts": "export { renderBudget } from './render.js';\n",
      "src/render.ts": "export function renderBudget(): string { return 'ok'; }\n",
      "tests/render.test.ts": "import { renderBudget } from '../src/render.js';\nrenderBudget();\n",
    }),
  },
  {
    id: "js-ts-rootless-source-project",
    project: {
      family: "js-ts",
      root: ".",
      expectedRootSource: "synthetic-source-markers",
      expectedFactSources: ["synthetic-source-markers"],
      expectedFileCount: 5,
    },
    focusPath: {
      path: "src/index.ts",
      expectedRoot: ".",
      expectedFamily: "js-ts",
      expectedRootSource: "synthetic-source-markers",
    },
    files: createSmokeFiles({
      "README.md": "# rootless js-ts\n",
      "src/index.ts": "export { render } from './render.js';\n",
      "src/render.ts": "export function render(): string { return 'ok'; }\n",
      "src/ui/View.tsx": "import { render } from '../render.js';\nexport function View(): string { return render(); }\n",
      "src/services/api/client.ts":
        "export function requestBudget(): string { return 'budget'; }\n",
    }),
  },
  {
    id: "root-level-dot-tmp-workspaces-ignored",
    project: {
      family: "js-ts",
      root: ".",
      expectedRootSource: "manifest",
      expectedFactSources: ["manifest"],
      expectedFileCount: 3,
    },
    focusPath: {
      path: "src/index.ts",
      expectedRoot: ".",
      expectedFamily: "js-ts",
      expectedRootSource: "manifest",
    },
    files: createSmokeFiles({
      "package.json": '{ "name": "ignore-root-dot-tmp", "version": "0.1.0" }\n',
      "src/index.ts": "export { render } from './render.js';\n",
      "src/render.ts": "export function render(): string { return 'ok'; }\n",
      ".tmp-generated/package.json":
        '{ "name": "should-not-count", "version": "0.0.0" }\n',
      ".tmp-generated/src/tmp.ts":
        "export function ignoredWorkspace(): string { return 'ignored'; }\n",
    }),
  },
  {
    id: "java-build-priority-over-package-layout",
    project: {
      family: "java",
      root: "services/billing",
      expectedRootSource: "build",
      expectedFactSources: ["build"],
      expectedFileCount: 5,
    },
    focusPath: {
      path: "services/billing/src/main/java/com/acme/billing/BillingService.java",
      expectedRoot: "services/billing",
      expectedRootSource: "build",
    },
    files: createSmokeFiles({
      "services/billing/build.gradle":
        "plugins { id 'java' }\n\ngroup = 'com.acme'\n",
      "services/billing/settings.gradle": "rootProject.name = 'billing'\n",
      "services/billing/src/main/java/com/acme/billing/BillingService.java":
        "package com.acme.billing;\n\npublic class BillingService {}\n",
      "services/billing/src/main/java/com/acme/billing/Config.java":
        "package com.acme.billing;\n\npublic class Config {}\n",
      "services/billing/src/test/java/com/acme/billing/BillingServiceTest.java":
        "package com.acme.billing;\n\npublic class BillingServiceTest {}\n",
    }),
  },
  {
    id: "python-config-priority-over-package-layout",
    project: {
      family: "python",
      root: "tools/lint",
      expectedRootSource: "config",
      expectedFactSources: ["config"],
      expectedFileCount: 4,
    },
    focusPath: {
      path: "tools/lint/src/lint_tool/check.py",
      expectedRoot: "tools/lint",
      expectedRootSource: "config",
    },
    files: createSmokeFiles({
      "tools/lint/tox.ini": "[tox]\nenvlist = py312\n",
      "tools/lint/src/lint_tool/__init__.py": "",
      "tools/lint/src/lint_tool/check.py": "def check():\n    return True\n",
      "tools/lint/tests/test_check.py":
        "from lint_tool.check import check\n\ndef test_check():\n    assert check()\n",
    }),
  },
  {
    id: "same-root-polyglot-family-primary",
    project: {
      family: "js-ts",
      root: ".",
      expectedRootSource: "manifest",
      expectedFactSources: ["manifest"],
      expectedFileCount: 4,
    },
    focusPath: {
      path: "src/index.ts",
      expectedRoot: ".",
      expectedFamily: "js-ts",
      expectedRootSource: "manifest",
    },
    additionalProjects: [
      {
        family: "python",
        root: ".",
        expectedRootSource: "manifest",
        expectedFactSources: ["manifest"],
        expectedFileCount: 4,
      },
    ],
    additionalFocusPaths: [
      {
        path: "src/app.py",
        expectedRoot: ".",
        expectedFamily: "python",
        expectedRootSource: "manifest",
      },
    ],
    files: createSmokeFiles({
      "package.json": '{ "name": "same-root-polyglot", "version": "0.1.0" }\n',
      "pyproject.toml":
        "[project]\nname = \"same-root-polyglot\"\nversion = \"0.1.0\"\n",
      "src/index.ts": "export const answer = 42;\n",
      "src/app.py": "def answer():\n    return 42\n",
    }),
  },
  {
    id: "nested-js-ts-monorepo-packages",
    project: {
      family: "js-ts",
      root: ".",
      expectedRootSource: "manifest",
      expectedFactSources: ["manifest", "config"],
      expectedFileCount: 3,
    },
    focusPath: {
      path: "package.json",
      expectedRoot: ".",
      expectedRootSource: "manifest",
    },
    additionalProjects: [
      {
        family: "js-ts",
        root: "packages/ui",
        expectedRootSource: "manifest",
        expectedFactSources: ["manifest", "config"],
        expectedFileCount: 4,
      },
      {
        family: "js-ts",
        root: "packages/api",
        expectedRootSource: "manifest",
        expectedFactSources: ["manifest"],
        expectedFileCount: 2,
      },
    ],
    additionalFocusPaths: [
      {
        path: "packages/ui/src/Button.tsx",
        expectedRoot: "packages/ui",
        expectedFamily: "js-ts",
        expectedRootSource: "manifest",
      },
      {
        path: "packages/api/src/index.ts",
        expectedRoot: "packages/api",
        expectedFamily: "js-ts",
        expectedRootSource: "manifest",
      },
    ],
    files: createSmokeFiles({
      "package.json": '{ "name": "nested-monorepo", "private": true }\n',
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "tsconfig.base.json": '{ "compilerOptions": { "strict": true } }\n',
      "packages/ui/package.json": '{ "name": "@acme/ui", "version": "0.1.0" }\n',
      "packages/ui/tsconfig.json": '{ "extends": "../../tsconfig.base.json" }\n',
      "packages/ui/src/Button.tsx":
        "export function Button(): string { return 'button'; }\n",
      "packages/ui/tests/Button.test.tsx":
        "import { Button } from '../src/Button.js';\nButton();\n",
      "packages/api/package.json": '{ "name": "@acme/api", "version": "0.1.0" }\n',
      "packages/api/src/index.ts": "export const api = 'ok';\n",
    }),
  },
  {
    id: "python-manifest-priority-over-import-package-layout",
    project: {
      family: "python",
      root: "services/api",
      expectedRootSource: "manifest",
      expectedFactSources: ["manifest", "import", "package-layout"],
      expectedFileCount: 6,
    },
    focusPath: {
      path: "services/api/src/api/handlers/orders.py",
      expectedRoot: "services/api",
      expectedFamily: "python",
      expectedRootSource: "manifest",
    },
    files: createSmokeFiles({
      "services/api/pyproject.toml":
        "[project]\nname = \"api-service\"\nversion = \"0.1.0\"\n",
      "services/api/src/api/__init__.py": "",
      "services/api/src/api/models/__init__.py": "",
      "services/api/src/api/models/order.py": "class Order:\n    pass\n",
      "services/api/src/api/handlers/orders.py":
        "from api.models.order import Order\n\ndef load_order():\n    return Order()\n",
      "services/api/tests/test_orders.py":
        "from api.handlers.orders import load_order\n\ndef test_load_order():\n    assert load_order()\n",
    }),
  },
  {
    id: "rust-manifest-priority-over-import-package-layout",
    project: {
      family: "rust",
      root: "crates/worker",
      expectedRootSource: "manifest",
      expectedFactSources: ["manifest", "import", "package-layout"],
      expectedFileCount: 4,
    },
    focusPath: {
      path: "crates/worker/src/runner.rs",
      expectedRoot: "crates/worker",
      expectedFamily: "rust",
      expectedRootSource: "manifest",
    },
    files: createSmokeFiles({
      "crates/worker/Cargo.toml":
        "[package]\nname = \"worker\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
      "crates/worker/src/lib.rs": "pub mod config;\npub mod runner;\n",
      "crates/worker/src/config.rs": "pub fn load() -> usize {\n    1\n}\n",
      "crates/worker/src/runner.rs":
        "use crate::config::load;\n\npub fn run() -> usize {\n    load()\n}\n",
    }),
  },
  {
    id: "nested-cross-family-workspace-projects",
    project: {
      family: "js-ts",
      root: ".",
      expectedRootSource: "manifest",
      expectedFactSources: ["manifest", "config"],
      expectedFileCount: 4,
    },
    focusPath: {
      path: "scripts/build.ts",
      expectedRoot: ".",
      expectedFamily: "js-ts",
      expectedRootSource: "manifest",
    },
    additionalProjects: [
      {
        family: "python",
        root: "services/api",
        expectedRootSource: "manifest",
        expectedFactSources: ["manifest", "package-layout"],
        expectedFileCount: 3,
      },
      {
        family: "rust",
        root: "crates/worker",
        expectedRootSource: "manifest",
        expectedFactSources: ["manifest", "package-layout"],
        expectedFileCount: 3,
      },
      {
        family: "go",
        root: "tools/go",
        expectedRootSource: "manifest",
        expectedFactSources: ["manifest"],
        expectedFileCount: 2,
      },
    ],
    additionalFocusPaths: [
      {
        path: "services/api/src/api/app.py",
        expectedRoot: "services/api",
        expectedFamily: "python",
        expectedRootSource: "manifest",
      },
      {
        path: "crates/worker/src/main.rs",
        expectedRoot: "crates/worker",
        expectedFamily: "rust",
        expectedRootSource: "manifest",
      },
      {
        path: "tools/go/cmd/task/main.go",
        expectedRoot: "tools/go",
        expectedFamily: "go",
        expectedRootSource: "manifest",
      },
    ],
    files: createSmokeFiles({
      "package.json": '{ "name": "cross-family-workspace", "private": true }\n',
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - services/*\n",
      "tsconfig.base.json": '{ "compilerOptions": { "strict": true } }\n',
      "scripts/build.ts": "export const build = true;\n",
      "services/api/pyproject.toml":
        "[project]\nname = \"nested-api\"\nversion = \"0.1.0\"\n",
      "services/api/src/api/__init__.py": "",
      "services/api/src/api/app.py": "def app():\n    return 'api'\n",
      "crates/worker/Cargo.toml":
        "[package]\nname = \"nested-worker\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
      "crates/worker/src/main.rs": "mod config;\nfn main() {\n    let _ = config::load();\n}\n",
      "crates/worker/src/config.rs": "pub fn load() -> usize {\n    1\n}\n",
      "tools/go/go.mod": "module example.com/cross/tools\n\ngo 1.23\n",
      "tools/go/cmd/task/main.go": "package main\n\nfunc main() {}\n",
    }),
  },
  {
    id: "python-same-family-nested-sibling-manifests",
    project: {
      family: "python",
      root: ".",
      expectedRootSource: "manifest",
      expectedFactSources: ["manifest"],
      expectedFileCount: 2,
    },
    focusPath: {
      path: "scripts/bootstrap.py",
      expectedRoot: ".",
      expectedFamily: "python",
      expectedRootSource: "manifest",
    },
    additionalProjects: [
      {
        family: "python",
        root: "packages/core",
        expectedRootSource: "manifest",
        expectedFactSources: ["manifest", "package-layout"],
        expectedFileCount: 3,
      },
      {
        family: "python",
        root: "packages/cli",
        expectedRootSource: "manifest",
        expectedFactSources: ["manifest", "import", "package-layout"],
        expectedFileCount: 4,
      },
    ],
    additionalFocusPaths: [
      {
        path: "packages/core/src/core/config.py",
        expectedRoot: "packages/core",
        expectedFamily: "python",
        expectedRootSource: "manifest",
      },
      {
        path: "packages/cli/src/cli/main.py",
        expectedRoot: "packages/cli",
        expectedFamily: "python",
        expectedRootSource: "manifest",
      },
    ],
    files: createSmokeFiles({
      "pyproject.toml":
        "[project]\nname = \"python-workspace\"\nversion = \"0.1.0\"\n",
      "scripts/bootstrap.py": "def bootstrap():\n    return True\n",
      "packages/core/pyproject.toml":
        "[project]\nname = \"core\"\nversion = \"0.1.0\"\n",
      "packages/core/src/core/__init__.py": "",
      "packages/core/src/core/config.py": "def load_config():\n    return 1\n",
      "packages/cli/pyproject.toml":
        "[project]\nname = \"cli\"\nversion = \"0.1.0\"\n",
      "packages/cli/src/cli/__init__.py": "",
      "packages/cli/src/cli/main.py":
        "from cli.commands.run import run\n\ndef main():\n    return run()\n",
      "packages/cli/src/cli/commands/run.py": "def run():\n    return 0\n",
    }),
  },
  {
    id: "go-module-path-import-fact",
    project: {
      family: "go",
      root: "services/go-api",
      expectedRootSource: "manifest",
      expectedFactSources: ["manifest", "import", "package-layout"],
      expectedFileCount: 4,
    },
    focusPath: {
      path: "services/go-api/cmd/server/main.go",
      expectedRoot: "services/go-api",
      expectedFamily: "go",
      expectedRootSource: "manifest",
    },
    files: createSmokeFiles({
      "services/go-api/go.mod": "module example.com/acme/go-api\n\ngo 1.23\n",
      "services/go-api/internal/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
      "services/go-api/pkg/render/render.go":
        "package render\n\nfunc Render() int {\n\treturn 2\n}\n",
      "services/go-api/cmd/server/main.go":
        "package main\n\nimport (\n\t\"example.com/acme/go-api/internal/config\"\n\t\"example.com/acme/go-api/pkg/render\"\n)\n\nfunc main() {\n\t_ = config.Load() + render.Render()\n}\n",
    }),
  },
  {
    id: "go-module-path-import-root-score",
    project: {
      family: "go",
      root: "services/go-api",
      expectedRootSource: "import",
      expectedFactSources: ["import", "package-layout"],
      expectedFileCount: 3,
    },
    focusPath: {
      path: "services/go-api/cmd/server/main.go",
      expectedRoot: "services/go-api",
      expectedFamily: "go",
      expectedRootSource: "import",
    },
    files: createSmokeFiles({
      "services/go-api/internal/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
      "services/go-api/pkg/render/render.go":
        "package render\n\nfunc Render() int {\n\treturn 2\n}\n",
      "services/go-api/cmd/server/main.go":
        "package main\n\nimport (\n\t\"example.com/acme/go-api/internal/config\"\n\t\"example.com/acme/go-api/pkg/render\"\n)\n\nfunc main() {\n\t_ = config.Load() + render.Render()\n}\n",
      "internal/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
      "pkg/render/render.go":
        "package render\n\nfunc Render() int {\n\treturn 88\n}\n",
    }),
  },
  {
    id: "java-maven-multi-module-manifest-boundaries",
    project: {
      family: "java",
      root: ".",
      expectedRootSource: "manifest",
      expectedFactSources: ["manifest"],
      expectedFileCount: 1,
    },
    focusPath: {
      path: "pom.xml",
      expectedRoot: ".",
      expectedFamily: "java",
      expectedRootSource: "manifest",
    },
    additionalProjects: [
      {
        family: "java",
        root: "services/billing",
        expectedRootSource: "manifest",
        expectedFactSources: ["manifest"],
        expectedFileCount: 3,
      },
      {
        family: "java",
        root: "libs/shared",
        expectedRootSource: "manifest",
        expectedFactSources: ["manifest"],
        expectedFileCount: 2,
      },
    ],
    additionalFocusPaths: [
      {
        path: "services/billing/src/main/java/com/acme/billing/BillingService.java",
        expectedRoot: "services/billing",
        expectedFamily: "java",
        expectedRootSource: "manifest",
      },
      {
        path: "libs/shared/src/main/java/com/acme/shared/Money.java",
        expectedRoot: "libs/shared",
        expectedFamily: "java",
        expectedRootSource: "manifest",
      },
    ],
    files: createSmokeFiles({
      "pom.xml":
        "<project><modelVersion>4.0.0</modelVersion><groupId>com.acme</groupId><artifactId>acme-parent</artifactId><version>0.1.0</version><packaging>pom</packaging><modules><module>services/billing</module><module>libs/shared</module></modules></project>\n",
      "services/billing/pom.xml":
        "<project><modelVersion>4.0.0</modelVersion><parent><groupId>com.acme</groupId><artifactId>acme-parent</artifactId><version>0.1.0</version></parent><artifactId>billing</artifactId></project>\n",
      "services/billing/src/main/java/com/acme/billing/BillingService.java":
        "package com.acme.billing;\n\nimport com.acme.shared.Money;\n\npublic class BillingService {\n  private Money money;\n}\n",
      "services/billing/src/test/java/com/acme/billing/BillingServiceTest.java":
        "package com.acme.billing;\n\npublic class BillingServiceTest {}\n",
      "libs/shared/pom.xml":
        "<project><modelVersion>4.0.0</modelVersion><parent><groupId>com.acme</groupId><artifactId>acme-parent</artifactId><version>0.1.0</version></parent><artifactId>shared</artifactId></project>\n",
      "libs/shared/src/main/java/com/acme/shared/Money.java":
        "package com.acme.shared;\n\npublic class Money {}\n",
    }),
  },
  {
    id: "java-gradle-multi-module-build-boundaries",
    project: {
      family: "java",
      root: ".",
      expectedRootSource: "build",
      expectedFactSources: ["build"],
      expectedFileCount: 1,
    },
    focusPath: {
      path: "settings.gradle",
      expectedRoot: ".",
      expectedFamily: "java",
      expectedRootSource: "build",
    },
    additionalProjects: [
      {
        family: "java",
        root: "services/orders",
        expectedRootSource: "build",
        expectedFactSources: ["build"],
        expectedFileCount: 2,
      },
      {
        family: "java",
        root: "libs/common",
        expectedRootSource: "build",
        expectedFactSources: ["build"],
        expectedFileCount: 2,
      },
    ],
    additionalFocusPaths: [
      {
        path: "services/orders/src/main/java/com/acme/orders/OrderService.java",
        expectedRoot: "services/orders",
        expectedFamily: "java",
        expectedRootSource: "build",
      },
      {
        path: "libs/common/src/main/java/com/acme/common/Clock.java",
        expectedRoot: "libs/common",
        expectedFamily: "java",
        expectedRootSource: "build",
      },
    ],
    files: createSmokeFiles({
      "settings.gradle":
        "rootProject.name = 'acme-platform'\ninclude 'services:orders', 'libs:common'\n",
      "services/orders/build.gradle": "plugins { id 'java' }\n",
      "services/orders/src/main/java/com/acme/orders/OrderService.java":
        "package com.acme.orders;\n\nimport com.acme.common.Clock;\n\npublic class OrderService {\n  private Clock clock;\n}\n",
      "libs/common/build.gradle": "plugins { id 'java-library' }\n",
      "libs/common/src/main/java/com/acme/common/Clock.java":
        "package com.acme.common;\n\npublic class Clock {}\n",
    }),
  },
  {
    id: "python-editable-src-layout-cross-package-import",
    project: {
      family: "python",
      root: "services/api",
      expectedRootSource: "manifest",
      expectedFactSources: ["manifest", "import", "package-layout"],
      expectedFileCount: 8,
    },
    focusPath: {
      path: "services/api/src/acme_api/handlers/orders.py",
      expectedRoot: "services/api",
      expectedFamily: "python",
      expectedRootSource: "manifest",
    },
    files: createSmokeFiles({
      "services/api/pyproject.toml":
        "[project]\nname = \"acme-api\"\nversion = \"0.1.0\"\n\n[tool.setuptools.packages.find]\nwhere = [\"src\"]\n",
      "services/api/src/acme_api/__init__.py": "",
      "services/api/src/acme_api/handlers/__init__.py": "",
      "services/api/src/acme_api/handlers/orders.py":
        "from acme_api.models.order import Order\nfrom acme_common.money import Money\n\ndef load_order():\n    return Order(Money())\n",
      "services/api/src/acme_api/models/__init__.py": "",
      "services/api/src/acme_api/models/order.py":
        "class Order:\n    def __init__(self, money):\n        self.money = money\n",
      "services/api/src/acme_common/__init__.py": "",
      "services/api/src/acme_common/money.py": "class Money:\n    pass\n",
    }),
  },
  {
    id: "rust-unqualified-module-import-root-score",
    project: {
      family: "rust",
      root: "workspace/a",
      expectedRootSource: "import",
      expectedFactSources: ["import", "package-layout"],
      expectedFileCount: 3,
    },
    focusPath: {
      path: "workspace/a/src/main.rs",
      expectedRoot: "workspace/a",
      expectedRootSource: "import",
    },
    files: createSmokeFiles({
      "workspace/a/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    10\n}\n",
      "workspace/a/src/shared.rs":
        "pub fn render_limit() -> usize {\n    20\n}\n",
      "workspace/a/src/main.rs":
        "mod config;\nmod shared;\nuse config::normalize_limit;\nuse shared::render_limit;\n\npub fn run() -> usize {\n    normalize_limit() + render_limit()\n}\n",
      "workspace/src/config.rs":
        "pub fn normalize_limit() -> usize {\n    99\n}\n",
      "workspace/src/shared.rs":
        "pub fn render_limit() -> usize {\n    88\n}\n",
    }),
  },
  {
    id: "python-import-coverage-root-score",
    project: {
      family: "python",
      root: ".",
      expectedRootSource: "import",
      expectedFactSources: ["import"],
      expectedFileCount: 5,
    },
    focusPath: {
      path: "src/app/use.py",
      expectedRoot: ".",
      expectedRootSource: "import",
    },
    files: createSmokeFiles({
      "pkg/config.py": "def normalize_limit():\n    return 99\n",
      "shared/util.py": "def render_limit():\n    return 20\n",
      "src/pkg/config.py": "def normalize_limit():\n    return 1\n",
      "src/app/use.py":
        "from pkg.config import normalize_limit\nfrom shared.util import render_limit\n\nvalue = normalize_limit() + render_limit()\n",
      "src/app/alt_use.py":
        "from shared.util import render_limit\nfrom pkg.config import normalize_limit\n\nvalue = render_limit() + normalize_limit()\n",
    }),
  },
  {
    id: "go-import-coverage-root-score",
    project: {
      family: "go",
      root: ".",
      expectedRootSource: "import",
      expectedFactSources: ["import"],
      expectedFileCount: 5,
    },
    focusPath: {
      path: "src/app/runner.go",
      expectedRoot: ".",
      expectedRootSource: "import",
    },
    files: createSmokeFiles({
      "config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
      "shared/util/render.go":
        "package util\n\nfunc Render() int {\n\treturn 20\n}\n",
      "src/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
      "src/app/runner.go":
        "package app\n\nimport (\n\t\"config\"\n\t\"shared/util\"\n)\n\nfunc Run() int {\n\treturn config.Load() + util.Render()\n}\n",
      "src/app/alt_runner.go":
        "package app\n\nimport (\n\t\"shared/util\"\n\t\"config\"\n)\n\nfunc RunAlt() int {\n\treturn util.Render() + config.Load()\n}\n",
    }),
  },
  {
    id: "multi-dir-polyglot-workspace-projects",
    project: {
      family: "js-ts",
      root: "apps/web",
      expectedRootSource: "manifest",
      expectedFactSources: ["manifest", "config"],
      expectedFileCount: 5,
    },
    focusPath: {
      path: "apps/web/src/index.ts",
      expectedRoot: "apps/web",
      expectedRootSource: "manifest",
    },
    additionalProjects: [
      {
        family: "python",
        root: "services/api",
        expectedRootSource: "manifest",
        expectedFactSources: ["manifest"],
        expectedFileCount: 5,
      },
      {
        family: "java",
        root: "services/billing",
        expectedRootSource: "build",
        expectedFactSources: ["build"],
        expectedFileCount: 4,
      },
      {
        family: "rust",
        root: "libs/rust",
        expectedRootSource: "manifest",
        expectedFactSources: ["manifest"],
        expectedFileCount: 4,
      },
      {
        family: "go",
        root: "shared/go",
        expectedRootSource: "manifest",
        expectedFactSources: ["manifest"],
        expectedFileCount: 3,
      },
    ],
    additionalFocusPaths: [
      {
        path: "services/api/src/api/handlers/orders.py",
        expectedRoot: "services/api",
        expectedRootSource: "manifest",
      },
      {
        path: "services/billing/src/main/java/com/acme/billing/BillingService.java",
        expectedRoot: "services/billing",
        expectedRootSource: "build",
      },
      {
        path: "libs/rust/src/bin/worker.rs",
        expectedRoot: "libs/rust",
        expectedRootSource: "manifest",
      },
      {
        path: "shared/go/cmd/server/main.go",
        expectedRoot: "shared/go",
        expectedRootSource: "manifest",
      },
    ],
    files: createSmokeFiles({
      "apps/web/package.json": '{ "name": "@acme/web", "version": "0.1.0" }\n',
      "apps/web/tsconfig.json": '{ "extends": "../../tsconfig.base.json" }\n',
      "apps/web/src/index.ts": "export * from './api/client.js';\n",
      "apps/web/src/api/client.ts": "export function requestBudget(): string { return 'budget'; }\n",
      "apps/web/tests/client.test.ts":
        "import { requestBudget } from '../src/api/client.js';\nrequestBudget();\n",
      "services/api/pyproject.toml":
        "[project]\nname = \"acme-api\"\nversion = \"0.1.0\"\n",
      "services/api/src/api/__init__.py": "",
      "services/api/src/api/handlers/orders.py":
        "from api.models.order import Order\n\ndef load_order():\n    return Order()\n",
      "services/api/src/api/models/order.py": "class Order:\n    pass\n",
      "services/api/tests/test_orders.py":
        "from api.handlers.orders import load_order\n\ndef test_load_order():\n    assert load_order()\n",
      "services/billing/build.gradle":
        "plugins { id 'java' }\n\ngroup = 'com.acme'\n",
      "services/billing/src/main/java/com/acme/billing/BillingService.java":
        "package com.acme.billing;\n\npublic class BillingService {}\n",
      "services/billing/src/main/java/com/acme/billing/Config.java":
        "package com.acme.billing;\n\npublic class Config {}\n",
      "services/billing/src/test/java/com/acme/billing/BillingServiceTest.java":
        "package com.acme.billing;\n\npublic class BillingServiceTest {}\n",
      "libs/rust/Cargo.toml":
        "[package]\nname = \"acme-runtime\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
      "libs/rust/src/lib.rs": "pub mod config;\n",
      "libs/rust/src/config.rs": "pub fn load() -> usize {\n    1\n}\n",
      "libs/rust/src/bin/worker.rs":
        "use acme_runtime::config::load;\n\nfn main() {\n    let _ = load();\n}\n",
      "shared/go/go.mod": "module example.com/acme/shared\n\ngo 1.23\n",
      "shared/go/internal/config/load.go":
        "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
      "shared/go/cmd/server/main.go":
        "package main\n\nimport \"example.com/acme/shared/internal/config\"\n\nfunc main() {\n\t_ = config.Load()\n}\n",
      "docs/architecture.md": "# Architecture\n",
      "tsconfig.base.json": "{ \"compilerOptions\": { \"strict\": true } }\n",
    }),
  },
]);

async function main(): Promise<void> {
  const smokeRoot = resolve(process.cwd(), SMOKE_ROOT);
  await recreateDirectory(smokeRoot);

  for (const testCase of PROJECT_MODEL_SMOKE_CASES) {
    await runProjectModelSmokeCase(smokeRoot, testCase);
  }

  await runCurrentWorkspaceProjectModelSmoke();

  console.log(
    `P3-H1 project-model smoke passed for ${PROJECT_MODEL_SMOKE_CASES.length} fixtures plus current workspace self-check.`,
  );
}

async function runProjectModelSmokeCase(
  smokeRoot: string,
  testCase: ProjectModelSmokeCase,
): Promise<void> {
  const workspaceRoot = resolve(smokeRoot, testCase.id);
  await recreateDirectory(workspaceRoot);
  await writeWorkspaceFiles(workspaceRoot, testCase.files);
  const expectedProjects = [testCase.project, ...(testCase.additionalProjects ?? [])];
  const focusPathAssertions = [
    testCase.focusPath,
    ...(testCase.additionalFocusPaths ?? []),
  ];

  const refreshedContext = createWorkspaceRepositoryContext({ workspaceRoot });
  const refreshedSummary = await refreshedContext.getSummary({
    forceRefresh: true,
  });
  for (const expectedProject of expectedProjects) {
    assertProjectModel(testCase, expectedProject, refreshedSummary, "forceRefresh summary");
  }

  const cachedContext = createWorkspaceRepositoryContext({ workspaceRoot });
  const cachedSummary = await cachedContext.getSummary();
  const cachedProjects = expectedProjects.map((expectedProject) =>
    assertProjectModel(testCase, expectedProject, cachedSummary, "persisted summary"),
  );

  for (const focusPathAssertion of focusPathAssertions) {
    await assertFocusPathProject(testCase, cachedContext, focusPathAssertion);
  }

  console.log(
    [
      `${testCase.id}: ok`,
      `projects=${cachedProjects
        .map((project) => `${project.family}:${project.root}:${project.rootSource}`)
        .join(",")}`,
      `focusPaths=${focusPathAssertions.length}`,
    ].join(" | "),
  );
}

function assertProjectModel(
  testCase: ProjectModelSmokeCase,
  expectedProject: ExpectedProjectModel,
  summary: RepoSummary,
  label: string,
): RepositoryProjectModel {
  const project = summary.projects.find(
    (candidate) =>
      candidate.family === expectedProject.family &&
      candidate.root === expectedProject.root,
  );
  assert(project, `${testCase.id}: ${label} missing expected project`);
  assertEqual(
    project.rootSource,
    expectedProject.expectedRootSource,
    `${testCase.id}: ${label} rootSource`,
  );
  assertEqual(
    project.fileCount,
    expectedProject.expectedFileCount,
    `${testCase.id}: ${label} fileCount`,
  );

  for (const factSource of expectedProject.expectedFactSources) {
    assert(
      project.factSources.includes(factSource),
      `${testCase.id}: ${label} missing fact source ${factSource}`,
    );
  }

  return project;
}

async function assertFocusPathProject(
  testCase: ProjectModelSmokeCase,
  context: ReturnType<typeof createWorkspaceRepositoryContext>,
  focusPathAssertion: FocusPathAssertion,
): Promise<void> {
  const projectSignals = await context.getProjectSignals({
    path: focusPathAssertion.path,
    primaryOnly: true,
  });
  assertEqual(
    projectSignals.primaryProject?.root ?? null,
    focusPathAssertion.expectedRoot,
    `${testCase.id}: repo_projects(primaryOnly) primary root for ${focusPathAssertion.path}`,
  );
  assertEqual(
    projectSignals.primaryProject?.rootSource ?? null,
    focusPathAssertion.expectedRootSource,
    `${testCase.id}: repo_projects(primaryOnly) primary rootSource for ${focusPathAssertion.path}`,
  );
  if (focusPathAssertion.expectedFamily) {
    assertEqual(
      projectSignals.primaryProject?.family ?? null,
      focusPathAssertion.expectedFamily,
      `${testCase.id}: repo_projects(primaryOnly) primary family for ${focusPathAssertion.path}`,
    );
  }
}

async function runCurrentWorkspaceProjectModelSmoke(): Promise<void> {
  const workspaceRoot = process.cwd();
  const refreshedContext = createWorkspaceRepositoryContext({ workspaceRoot });
  const refreshedSummary = await refreshedContext.getSummary({
    forceRefresh: true,
  });
  const cachedContext = createWorkspaceRepositoryContext({ workspaceRoot });
  const cachedSummary = await cachedContext.getSummary();

  assertProjectIdentityListEqual(
    refreshedSummary,
    cachedSummary,
    "current-workspace-project-model",
  );

  const rootProject = cachedSummary.projects.find(
    (project) => project.family === "js-ts" && project.root === ".",
  );
  assert(
    rootProject,
    "current-workspace-project-model: missing root js-ts project",
  );
  assertEqual(
    rootProject.rootSource,
    "manifest",
    "current-workspace-project-model: root js-ts rootSource",
  );
  for (const factSource of ["manifest", "config", "lockfile"] as const) {
    assert(
      rootProject.factSources.includes(factSource),
      `current-workspace-project-model: missing root js-ts fact source ${factSource}`,
    );
  }

  for (const focusPath of [
    "package.json",
    "src/index.ts",
    "src/repo/repositoryProjectDetection.ts",
  ]) {
    await assertWorkspaceFocusPathProject(cachedContext, {
      path: focusPath,
      expectedRoot: ".",
      expectedFamily: "js-ts",
      expectedRootSource: "manifest",
    });
  }

  console.log(
    `current-workspace-project-model: ok | projects=${cachedSummary.projects.length} | root=js-ts:.:manifest | focusPaths=3`,
  );
}

function assertProjectIdentityListEqual(
  refreshedSummary: RepoSummary,
  cachedSummary: RepoSummary,
  label: string,
): void {
  const refreshedIdentities = formatProjectIdentityList(refreshedSummary.projects);
  const cachedIdentities = formatProjectIdentityList(cachedSummary.projects);
  assertEqual(cachedIdentities, refreshedIdentities, `${label}: persisted projects`);
}

function formatProjectIdentityList(
  projects: readonly RepositoryProjectModel[],
): string {
  return projects
    .map((project) =>
      [
        project.family,
        project.root,
        project.rootSource,
        [...project.factSources].join("+"),
      ].join(":"),
    )
    .sort()
    .join("|");
}

async function assertWorkspaceFocusPathProject(
  context: ReturnType<typeof createWorkspaceRepositoryContext>,
  focusPathAssertion: FocusPathAssertion,
): Promise<void> {
  const projectSignals = await context.getProjectSignals({
    path: focusPathAssertion.path,
    primaryOnly: true,
  });
  assertEqual(
    projectSignals.primaryProject?.root ?? null,
    focusPathAssertion.expectedRoot,
    `current-workspace-project-model: repo_projects(primaryOnly) primary root for ${focusPathAssertion.path}`,
  );
  assertEqual(
    projectSignals.primaryProject?.rootSource ?? null,
    focusPathAssertion.expectedRootSource,
    `current-workspace-project-model: repo_projects(primaryOnly) primary rootSource for ${focusPathAssertion.path}`,
  );
  if (focusPathAssertion.expectedFamily) {
    assertEqual(
      projectSignals.primaryProject?.family ?? null,
      focusPathAssertion.expectedFamily,
      `current-workspace-project-model: repo_projects(primaryOnly) primary family for ${focusPathAssertion.path}`,
    );
  }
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
