import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import type { ContextCompactionConfig } from "../context/contextCompactionConfig.js";
import { createBasicContextManager } from "../context/contextManager.js";
import { executeContextCommand as executeContextCommandUncached } from "../runtime/contextCommandExecutor.js";
import type { ToolContext, ToolDefinition } from "../tools/base.js";
import { repoDependencyPathTool } from "../tools/repoDependencyPath.js";
import { repoExternalDependencyTool } from "../tools/repoExternalDependency.js";
import { repoImpactTool } from "../tools/repoImpact.js";
import { repoNeighborsTool } from "../tools/repoNeighbors.js";
import { repoOverviewTool } from "../tools/repoOverview.js";
import { repoProjectsTool } from "../tools/repoProjects.js";
import { repoSymbolGraphTool } from "../tools/repoSymbolGraph.js";
import { repoSymbolReferencesTool } from "../tools/repoSymbolReferences.js";
import { repoSymbolsTool } from "../tools/repoSymbols.js";
import { renderRepositoryOverviewText } from "./repositoryOverviewReport.js";
import { InMemoryRepositoryKnowledgeStore } from "./inMemoryRepositoryKnowledgeStore.js";
import { PROMOTED_NON_JS_TS_COVERAGE_CLUSTERS } from "./repositoryNonJsTsCoverageMatrix.js";
import { createWorkspaceRepositoryContext } from "./workspaceRepositoryContext.js";
import type {
  PersistRepositoryKnowledgeRequest,
  RepositoryKnowledgeSnapshot,
} from "./repositoryKnowledgeTypes.js";
import type {
  RepoSummary,
  RepositoryProjectFamily,
  RepositoryProjectModel,
  RepositorySymbolKind,
  RepositorySymbolReferenceEdgeEntry,
  RepositorySymbolReferenceUsageKind,
} from "./types.js";

type RealWorkspaceKnowledgeSmokeCase = {
  id: string;
  workspaceRoot: string;
  minTotalFiles: number;
  minProjectCount: number;
  minSymbolReferenceEdgeCount: number;
  referencePathPrefixes: readonly string[];
  requiredUsageKinds: readonly RepositorySymbolReferenceUsageKind[];
  optional?: boolean;
  environment?: Readonly<Record<string, string>>;
  generatedFiles?: Readonly<Record<string, string>>;
  explicitSymbolCases?: readonly KnowledgeConsumerSymbolCase[];
  explicitDependencyCase?: KnowledgeDependencyCase;
  explicitExternalDependencyCase?: KnowledgeExternalDependencyCase;
  focusedHeavyConsumerCaseIds?: readonly string[];
  focusedToolNarrowingCaseIds?: readonly string[];
  focusedProjectsToolCaseIds?: readonly string[];
  focusedSymbolsToolCaseIds?: readonly string[];
  focusedSymbolReferencesToolCaseIds?: readonly string[];
  focusedSymbolGraphToolCaseIds?: readonly string[];
  focusedHeavyConsumerUsageKinds?: readonly RepositorySymbolReferenceUsageKind[];
  skipForceRefreshBaselineCheck?: boolean;
  runDefaultOriginalToolConsumers?: boolean;
  runDefaultOriginalContextCommandConsumers?: boolean;
  runHeavySymbolOverviewToolConsumers?: boolean;
  runHeavySymbolContextCommandConsumers?: boolean;
  runAlternateDependencyFocusPromptConsumers?: boolean;
};

type KnowledgeConsumerSymbolCase = {
  id?: string;
  name: string;
  kind: RepositorySymbolKind;
  family: RepositoryProjectFamily;
  source: RepositorySymbolReferenceEdgeEntry["source"];
  usageKind: RepositorySymbolReferenceUsageKind;
  root: string;
  definitionPath: string;
  definitionLine: number;
  referencePath: string;
  referenceLine: number;
  referenceColumn: number;
  forbiddenDefinitionPaths?: readonly string[];
  forbiddenRetrievalPaths?: readonly string[];
  expectedResolutionKind?: RepositorySymbolReferenceEdgeEntry["resolutionKind"];
  expectedResolutionDetailIncludes?: string;
  requireResolutionOccurrenceIsolation?: boolean;
  expectedAggregationMode?:
    | "single-definition"
    | "multi-definition"
    | "same-root-multi-definition";
  skipDefinitionScopedToolNarrowing?: boolean;
};

type KnowledgeDependencyCase = {
  dependentPath: string;
  dependencyPath: string;
};

type KnowledgeExternalDependencyCase = {
  name: string;
  path: string;
  count: number;
};

type CandidateGroup = {
  key: string;
  usageKind: RepositorySymbolReferenceUsageKind;
  edges: readonly RepositorySymbolReferenceEdgeEntry[];
  representative: RepositorySymbolReferenceEdgeEntry;
};

type WorkspaceRepositoryContext = ReturnType<typeof createWorkspaceRepositoryContext>;
type ProjectSignalsResult = Awaited<
  ReturnType<WorkspaceRepositoryContext["getProjectSignals"]>
>;
type BuiltTaskContext = Awaited<
  ReturnType<ReturnType<typeof createBasicContextManager>["buildTaskContext"]>
>;
type KnowledgeRealSmokeProfileStat = {
  count: number;
  totalMs: number;
  maxMs: number;
  cacheHits: number;
  cacheMisses: number;
};
type KnowledgeRealSmokeProfileState = {
  workspaceId: string;
  stats: Map<string, KnowledgeRealSmokeProfileStat>;
};

function resolveExpectedAggregationMode(symbolCase: KnowledgeConsumerSymbolCase):
  | "single-definition"
  | "multi-definition"
  | "same-root-multi-definition"
  | null {
  return (
    symbolCase.expectedAggregationMode ??
    (symbolCase.expectedResolutionKind !== undefined ||
    symbolCase.expectedResolutionDetailIncludes !== undefined
      ? "same-root-multi-definition"
      : null)
  );
}

function shouldRequireResolutionOccurrenceIsolation(
  symbolCase: KnowledgeConsumerSymbolCase,
): boolean {
  return (
    symbolCase.requireResolutionOccurrenceIsolation === true &&
    symbolCase.referenceLine !== undefined &&
    symbolCase.referenceColumn !== undefined
  );
}

const MAX_GROUP_REFERENCE_EDGES = 30;
const QUERY_LIMIT = 200;
const TOOL_LIMIT = 200;
const AMBIGUOUS_EXTERNAL_DEPENDENCY_NAMES = new Set(["src"]);
const BARE_NODE_BUILTIN_DEPENDENCY_NAMES = new Set([
  "assert",
  "buffer",
  "child_process",
  "crypto",
  "events",
  "fs",
  "http",
  "https",
  "net",
  "os",
  "path",
  "process",
  "stream",
  "tls",
  "url",
  "util",
]);
const USAGE_PRIORITY: readonly RepositorySymbolReferenceUsageKind[] = [
  "call",
  "import",
  "read",
  "type",
  "new",
  "write",
  "extends",
  "implements",
  "export",
  "jsx",
];
const GENERATED_SMOKE_ROOT = ".auto-code/.tmp-p3-h4-real-workspaces";
const DIRECTORY_RM_MAX_RETRIES = 10;
const DIRECTORY_RM_RETRY_DELAY_MS = 100;
const ENABLE_KNOWLEDGE_REAL_SMOKE_PROFILE =
  process.env.AUTO_CODE_PROFILE_KNOWLEDGE_REAL_SMOKE === "1";

const smokeToolResultCache = new Map<string, string>();
const contextCommandTextCache = new Map<string, string>();
const projectSignalsCache = new WeakMap<
  WorkspaceRepositoryContext,
  Map<string, Promise<ProjectSignalsResult>>
>();
const repositoryContextQueryCache = new WeakMap<
  WorkspaceRepositoryContext,
  Map<string, Promise<unknown>>
>();
const cachedRepositoryContextCache = new WeakMap<
  WorkspaceRepositoryContext,
  WorkspaceRepositoryContext
>();
const contextManagerCache = new WeakMap<
  WorkspaceRepositoryContext,
  ReturnType<typeof createBasicContextManager>
>();
const taskContextCache = new WeakMap<
  WorkspaceRepositoryContext,
  Map<string, Promise<BuiltTaskContext>>
>();
let activeKnowledgeRealSmokeProfile: KnowledgeRealSmokeProfileState | null = null;

const GENERATED_PERSISTED_TEXT_KNOWLEDGE_FILES = Object.freeze<
  Record<string, string>
>({
  "package.json": JSON.stringify(
    {
      name: "p3-h4-real-workspace-smoke",
      private: true,
      type: "module",
      dependencies: {
        zod: "^3.24.2",
      },
    },
    null,
    2,
  ),
  "src/tool.ts": [
    'import { z } from "zod";',
    "",
    "export const schema = z.object({",
    "  value: z.number(),",
    "});",
    "",
  ].join("\n"),
  "src/index.ts": [
    'import { schema } from "./tool";',
    "",
    "export const parsed = schema.parse({ value: 1 });",
    "",
  ].join("\n"),
  "python/a/src/pkg/__init__.py": "",
  "python/a/src/pkg/config.py": "VALUE = 1\n",
  "python/a/src/pkg/main.py": "from .config import VALUE\n\ncurrent = VALUE\n",
  "python/b/src/pkg/__init__.py": "",
  "python/b/src/pkg/config.py": "VALUE = 99\n",
  "python-reexport/a/src/pkg/__init__.py": "",
  "python-reexport/a/src/pkg/shared.py": "def load():\n    return 1\n",
  "python-reexport/a/src/pkg/http.py": "def load():\n    return 10\n",
  "python-reexport/a/src/pkg/bridge.py": [
    "from .shared import load as left_edge",
    "from .http import load as right_edge",
    "",
  ].join("\n"),
  "python-reexport/a/src/pkg/bridge_main.py": [
    "from pkg import bridge as api",
    "",
    "left_ref = api.left_edge",
    "right_ref = api.right_edge",
    "",
    "def run():",
    "    return api.left_edge() + api.right_edge()",
    "",
  ].join("\n"),
  "python-reexport/b/src/pkg/__init__.py": "",
  "python-reexport/b/src/pkg/shared.py": "def load():\n    return 99\n",
  "python-reexport/b/src/pkg/http.py": "def load():\n    return 109\n",
  "python-reexport-tri/a/src/pkg/__init__.py": "",
  "python-reexport-tri/a/src/pkg/shared.py": "def load():\n    return 1\n",
  "python-reexport-tri/a/src/pkg/http.py": "def load():\n    return 10\n",
  "python-reexport-tri/a/src/pkg/metrics.py": "def load():\n    return 20\n",
  "python-reexport-tri/a/src/pkg/bridge.py": [
    "from .shared import load as left_edge",
    "from .http import load as right_edge",
    "from .metrics import load as metrics_edge",
    "",
  ].join("\n"),
  "python-reexport-tri/a/src/pkg/bridge_main.py": [
    "from pkg import bridge as api",
    "",
    "left_ref = api.left_edge",
    "right_ref = api.right_edge",
    "metrics_ref = api.metrics_edge",
    "",
    "def run():",
    "    return api.left_edge() + api.right_edge() + api.metrics_edge()",
    "",
  ].join("\n"),
  "python-reexport-tri/b/src/pkg/__init__.py": "",
  "python-reexport-tri/b/src/pkg/shared.py": "def load():\n    return 99\n",
  "python-reexport-tri/b/src/pkg/http.py": "def load():\n    return 109\n",
  "python-reexport-tri/b/src/pkg/metrics.py": "def load():\n    return 209\n",
  "python-editable/services/api/pyproject.toml":
    '[project]\nname = "acme-api"\nversion = "0.1.0"\n\n[tool.setuptools.packages.find]\nwhere = ["src"]\n',
  "python-editable/services/api/src/acme_api/__init__.py": "",
  "python-editable/services/api/src/acme_api/handlers/__init__.py": "",
  "python-editable/services/api/src/acme_api/handlers/orders.py": [
    "from acme_api.models.order import Order",
    "from acme_common.money import Money",
    "",
    "def load_order():",
    "    return Order(Money())",
    "",
  ].join("\n"),
  "python-editable/services/api/src/acme_api/models/__init__.py": "",
  "python-editable/services/api/src/acme_api/models/order.py":
    "class Order:\n    def __init__(self, money):\n        self.money = money\n",
  "python-editable/services/api/src/acme_common/__init__.py": "",
  "python-editable/services/api/src/acme_common/money.py":
    "class Money:\n    pass\n",
  "python-editable/services/api/acme_api/models/order.py":
    "class Order:\n    pass\n",
  "python-editable/services/api/acme_common/__init__.py": "",
  "python-editable/services/api/acme_common/money.py":
    "class Money:\n    pass\n",
  ...Object.fromEntries(
    Array.from({ length: 210 }, (_, index) => {
      const name = String(index).padStart(3, "0");
      return [
        `python-editable/services/api/src/noise/${name}.py`,
        `def unused_${name}():\n    return 0\n`,
      ] as const;
    }),
  ),
  "services/go-api/go.mod": "module example.com/acme/go-api\n\ngo 1.23\n",
  "services/go-api/internal/config/load.go":
    "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
  "services/go-api/pkg/render/render.go":
    "package render\n\nfunc Render() int {\n\treturn 2\n}\n",
  "services/go-api/cmd/server/main.go": [
    "package main",
    "",
    "import (",
    '\t"example.com/acme/go-api/internal/config"',
    '\t"example.com/acme/go-api/pkg/render"',
    ")",
    "",
    "func main() {",
    "\t_ = config.Load() + render.Render()",
    "}",
    "",
  ].join("\n"),
  "go-root-score/services/go-api/internal/config/load.go":
    "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
  "go-root-score/services/go-api/pkg/render/render.go":
    "package render\n\nfunc Render() int {\n\treturn 2\n}\n",
  "go-root-score/services/go-api/cmd/server/main.go": [
    "package main",
    "",
    "import (",
    '\t"example.com/acme/go-api/internal/config"',
    '\t"example.com/acme/go-api/pkg/render"',
    ")",
    "",
    "func main() {",
    "\t_ = config.Load() + render.Render()",
    "}",
    "",
  ].join("\n"),
  "go-root-score/internal/config/load.go":
    "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
  "go-root-score/pkg/render/render.go":
    "package render\n\nfunc Render() int {\n\treturn 88\n}\n",
  "go-root-ambiguity/a/src/config/load.go":
    "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
  "go-root-ambiguity/a/src/shared/util/render.go":
    "package util\n\nfunc Render() int {\n\treturn 2\n}\n",
  "go-root-ambiguity/a/src/app/runner.go": [
    "package app",
    "",
    "import (",
    '\tcfg "config"',
    '\t"shared/util"',
    ")",
    "",
    "var current = cfg.Load",
    "",
    "func Run() int {",
    "\treturn cfg.Load() + util.Render()",
    "}",
    "",
  ].join("\n"),
  "go-root-ambiguity/b/src/config/load.go":
    "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
  "go-root-ambiguity-over-limit/a/src/config/load.go":
    "package config\n\nfunc Load() int {\n\treturn 1\n}\n",
  "go-root-ambiguity-over-limit/a/src/shared/util/render.go":
    "package util\n\nfunc Render() int {\n\treturn 2\n}\n",
  "go-root-ambiguity-over-limit/a/src/app/runner.go": [
    "package app",
    "",
    "import (",
    '\tcfg "config"',
    '\t"shared/util"',
    ")",
    "",
    "var current = cfg.Load",
    "",
    "func Run() int {",
    "\treturn cfg.Load() + util.Render()",
    "}",
    "",
  ].join("\n"),
  "go-root-ambiguity-over-limit/b/src/config/load.go":
    "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
  ...Object.fromEntries(
    Array.from({ length: 49 }, (_, index) => {
      const name = String(index).padStart(3, "0");
      return [
        `go-root-ambiguity-over-limit/a/src/config/noise/${name}.go`,
        [
          "package noise",
          "",
          `func configNoise${name}() int {`,
          "\treturn 0",
          "}",
          "",
        ].join("\n"),
      ] as const;
    }),
  ),
  "java-maven/pom.xml":
    "<project><modelVersion>4.0.0</modelVersion><groupId>com.acme</groupId><artifactId>acme-parent</artifactId><version>0.1.0</version><packaging>pom</packaging><modules><module>services/billing</module><module>libs/shared</module></modules></project>\n",
  "java-maven/services/billing/pom.xml":
    "<project><modelVersion>4.0.0</modelVersion><parent><groupId>com.acme</groupId><artifactId>acme-parent</artifactId><version>0.1.0</version></parent><artifactId>billing</artifactId></project>\n",
  "java-maven/services/billing/src/main/java/com/acme/shared/Money.java":
    "package com.acme.shared;\n\npublic class Money {}\n",
  "java-maven/services/billing/src/main/java/com/acme/billing/BillingService.java": [
    "package com.acme.billing;",
    "",
    "import com.acme.shared.Money;",
    "",
    "public class BillingService {",
    "  private final Money money = new Money();",
    "}",
    "",
  ].join("\n"),
  "java-maven/libs/shared/pom.xml":
    "<project><modelVersion>4.0.0</modelVersion><parent><groupId>com.acme</groupId><artifactId>acme-parent</artifactId><version>0.1.0</version></parent><artifactId>shared</artifactId></project>\n",
  "java-maven/libs/shared/src/main/java/com/acme/shared/Money.java":
    "package com.acme.shared;\n\npublic class Money {}\n",
  "java-gradle/settings.gradle":
    "rootProject.name = 'acme-platform'\ninclude 'services:orders', 'libs:common'\n",
  "java-gradle/services/orders/build.gradle": "plugins { id 'java' }\n",
  "java-gradle/services/orders/src/main/java/com/acme/common/ClockUtil.java": [
    "package com.acme.common;",
    "",
    "public final class ClockUtil {",
    "  public static int SIZE = 1;",
    "  public static int read() {",
    "    return 1;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-gradle/services/orders/src/main/java/com/acme/orders/OrderService.java": [
    "package com.acme.orders;",
    "",
    "import com.acme.common.ClockUtil;",
    "",
    "public class OrderService {",
    "  public int run() {",
    "    return ClockUtil.read() + ClockUtil.SIZE;",
    "  }",
    "",
    "  public void update() {",
    "    ClockUtil.SIZE = 2;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-gradle/libs/common/build.gradle": "plugins { id 'java-library' }\n",
  "java-gradle/libs/common/src/main/java/com/acme/common/ClockUtil.java": [
    "package com.acme.common;",
    "",
    "public final class ClockUtil {",
    "  public static int SIZE = 99;",
    "  public static int read() {",
    "    return 99;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "python-module-alias/a/src/pkg/__init__.py": [
    "from .config import load",
    "from .config import value",
    "",
  ].join("\n"),
  "python-module-alias/a/src/pkg/config.py": [
    "def load():",
    "    return 1",
    "",
    "value = 1",
    "",
  ].join("\n"),
  "python-module-alias/a/src/app/use.py": [
    "import pkg as api",
    "",
    "call_result = api.load()",
    "load_ref = api.load",
    "current = api.value",
    "api.value = 2",
    "",
  ].join("\n"),
  "python-module-alias/b/src/pkg/__init__.py": [
    "from .config import load",
    "from .config import value",
    "",
  ].join("\n"),
  "python-module-alias/b/src/pkg/config.py": [
    "def load():",
    "    return 99",
    "",
    "value = 99",
    "",
  ].join("\n"),
  "python-wildcard-reexport/a/src/pkg/__init__.py": "",
  "python-wildcard-reexport/a/src/pkg/shared.py": "def load():\n    return 1\n",
  "python-wildcard-reexport/a/src/pkg/http.py": "def load():\n    return 10\n",
  "python-wildcard-reexport/a/src/pkg/bridge.py": [
    "from .shared import load as shared_load",
    "from .http import load as http_load",
    "",
  ].join("\n"),
  "python-wildcard-reexport/a/src/pkg/main.py": [
    "from .bridge import *",
    "",
    "shared_ref = shared_load",
    "http_ref = http_load",
    "",
    "def run():",
    "    left = shared_load()",
    "    right = http_load()",
    "    return left + right",
    "",
  ].join("\n"),
  "python-wildcard-reexport/b/src/pkg/__init__.py": "",
  "python-wildcard-reexport/b/src/pkg/shared.py": "def load():\n    return 99\n",
  "python-wildcard-reexport/b/src/pkg/http.py": "def load():\n    return 109\n",
  "python-wildcard-reexport-variable/a/src/pkg/__init__.py": "",
  "python-wildcard-reexport-variable/a/src/pkg/shared.py": "value = 1\n",
  "python-wildcard-reexport-variable/a/src/pkg/http.py": "value = 10\n",
  "python-wildcard-reexport-variable/a/src/pkg/bridge.py": [
    "from .shared import value as shared_value",
    "from .http import value as http_value",
    "",
  ].join("\n"),
  "python-wildcard-reexport-variable/a/src/pkg/main.py": [
    "from .bridge import *",
    "",
    "shared_current = shared_value",
    "http_current = http_value",
    "shared_value = 2",
    "http_value = 3",
    "",
  ].join("\n"),
  "python-wildcard-reexport-variable/b/src/pkg/__init__.py": "",
  "python-wildcard-reexport-variable/b/src/pkg/shared.py": "value = 99\n",
  "python-wildcard-reexport-variable/b/src/pkg/http.py": "value = 109\n",
  "python-call/a/src/pkg/__init__.py": "",
  "python-call/a/src/pkg/helper.py": "def load():\n    return 1\n",
  "python-call/a/src/pkg/main.py": "from .helper import load\n\nvalue = load()\n",
  "python-call/b/src/pkg/__init__.py": "",
  "python-call/b/src/pkg/helper.py": "def load():\n    return 99\n",
  "go/a/src/config/limit.go": "package config\n\nvar Limit = 1\n",
  "go/a/src/alt/limit.go": "package alt\n\nvar Limit = 2\n",
  "go/a/src/app/runner.go": [
    "package app",
    "",
    "import (",
    '\tcfg "config"',
    '\taltcfg "alt"',
    ")",
    "",
    "func ReadBoth() int {",
    "\treturn cfg.Limit + altcfg.Limit",
    "}",
    "",
    "func WriteBoth() {",
    "\tcfg.Limit = 3",
    "\taltcfg.Limit = 4",
    "}",
    "",
  ].join("\n"),
  "go/b/src/config/limit.go": "package config\n\nvar Limit = 99\n",
  "go/b/src/alt/limit.go": "package alt\n\nvar Limit = 199\n",
  "go-dot/a/src/config/load.go": [
    "package config",
    "",
    "func Load() int {",
    "\treturn 1",
    "}",
    "",
  ].join("\n"),
  "go-dot/a/src/config/limit.go": "package config\n\nvar Limit = 1\n",
  "go-dot/a/src/app/runner.go": [
    "package app",
    "",
    'import . "config"',
    "",
    "func Set() int {",
    "\tcurrent := Limit",
    "\tLimit = 2",
    "\treturn current",
    "}",
    "",
  ].join("\n"),
  "go-dot/a/src/app/blank.go": [
    "package app",
    "",
    'import _ "config"',
    "",
    "func blank() int {",
    "\treturn 1",
    "}",
    "",
  ].join("\n"),
  "go-dot/b/src/config/load.go": [
    "package config",
    "",
    "func Load() int {",
    "\treturn 99",
    "}",
    "",
  ].join("\n"),
  "go-dot/b/src/config/limit.go": "package config\n\nvar Limit = 99\n",
  "go-local/a/src/app/helper.go": [
    "package app",
    "",
    "func load() int {",
    "    return 1",
    "}",
    "",
  ].join("\n"),
  "go-local/a/src/app/runner.go": [
    "package app",
    "",
    "func run() int {",
    "    return load()",
    "}",
    "",
  ].join("\n"),
  "go-local/a/src/other/helper.go": [
    "package other",
    "",
    "func load() int {",
    "    return 2",
    "}",
    "",
  ].join("\n"),
  "go-local/b/src/app/helper.go": [
    "package app",
    "",
    "func load() int {",
    "    return 99",
    "}",
    "",
  ].join("\n"),
  "go-local-var/a/src/app/state.go": "package app\n\nvar Limit = 1\n",
  "go-local-var/a/src/app/reader.go": [
    "package app",
    "",
    "func read() int {",
    "    return Limit",
    "}",
    "",
  ].join("\n"),
  "go-local-var/a/src/app/writer.go": [
    "package app",
    "",
    "func write() {",
    "    Limit = 2",
    "}",
    "",
  ].join("\n"),
  "go-local-var/a/src/other/state.go": "package other\n\nvar Limit = 2\n",
  "go-local-var/b/src/app/state.go": "package app\n\nvar Limit = 99\n",
  "rust/workspace/a/src/helper.rs": [
    "pub fn load() -> usize {",
    "    10",
    "}",
    "",
    "pub const LIMIT: usize = 10;",
    "",
  ].join("\n"),
  "rust/workspace/a/src/alt.rs": [
    "pub fn load() -> usize {",
    "    20",
    "}",
    "",
    "pub const LIMIT: usize = 20;",
    "",
  ].join("\n"),
  "rust/workspace/a/src/main.rs": [
    "mod helper;",
    "mod alt;",
    "",
    "pub fn run() -> usize {",
    "    helper::load()",
    "}",
    "",
    "pub fn read_limit() -> usize {",
    "    helper::LIMIT",
    "}",
    "",
  ].join("\n"),
  "rust/workspace/src/helper.rs": [
    "pub fn load() -> usize {",
    "    99",
    "}",
    "",
    "pub const LIMIT: usize = 99;",
    "",
  ].join("\n"),
  "rust-imported/a/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    10",
    "}",
    "",
    "pub static mut LIMIT: usize = 1;",
    "",
  ].join("\n"),
  "rust-imported/a/src/main.rs": [
    "mod config;",
    "",
    "use crate::config::{normalize_limit, LIMIT};",
    "",
    "pub fn run() -> usize {",
    "    let current = normalize_limit;",
    "    unsafe {",
    "        let current_limit = LIMIT;",
    "        LIMIT = 2;",
    "        current() + current_limit + normalize_limit()",
    "    }",
    "}",
    "",
  ].join("\n"),
  "rust-imported/b/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    99",
    "}",
    "",
    "pub static mut LIMIT: usize = 99;",
    "",
  ].join("\n"),
  "rust-alias/a/src/shared.rs": "pub fn load() -> usize {\n    1\n}\n",
  "rust-alias/a/src/http.rs": "pub fn load() -> usize {\n    10\n}\n",
  "rust-alias/a/src/main.rs": [
    "mod shared;",
    "mod http;",
    "",
    "use crate::shared as shared_cfg;",
    "use crate::http as http_cfg;",
    "",
    "pub fn run() -> usize {",
    "    let left = shared_cfg::load();",
    "    let right = http_cfg::load();",
    "    left + right",
    "}",
    "",
  ].join("\n"),
  "rust-alias/b/src/shared.rs": "pub fn load() -> usize {\n    99\n}\n",
  "rust-alias/b/src/http.rs": "pub fn load() -> usize {\n    109\n}\n",
  "rust-qualified-reexport/a/src/shared.rs": "pub fn load() -> usize {\n    1\n}\n",
  "rust-qualified-reexport/a/src/http.rs": "pub fn load() -> usize {\n    10\n}\n",
  "rust-qualified-reexport/a/src/bridge.rs": [
    "pub(crate) use crate::shared::load as shared_load;",
    "pub(crate) use crate::http::load as http_load;",
    "",
  ].join("\n"),
  "rust-qualified-reexport/a/src/main.rs": [
    "mod shared;",
    "mod http;",
    "mod bridge;",
    "",
    "pub fn run() -> usize {",
    "    let left = bridge::shared_load();",
    "    let right = bridge::http_load();",
    "    left + right",
    "}",
    "",
  ].join("\n"),
  "rust-qualified-reexport/b/src/shared.rs": "pub fn load() -> usize {\n    99\n}\n",
  "rust-qualified-reexport/b/src/http.rs": "pub fn load() -> usize {\n    109\n}\n",
  "rust-imported-reexport/a/src/shared.rs": "pub fn load() -> usize {\n    1\n}\n",
  "rust-imported-reexport/a/src/http.rs": "pub fn load() -> usize {\n    10\n}\n",
  "rust-imported-reexport/a/src/bridge.rs": [
    "pub use crate::shared::load as shared_load;",
    "pub use crate::http::load as http_load;",
    "",
  ].join("\n"),
  "rust-imported-reexport/a/src/main.rs": [
    "mod shared;",
    "mod http;",
    "mod bridge;",
    "",
    "use crate::bridge::shared_load;",
    "use crate::bridge::http_load;",
    "",
    "pub fn run() -> usize {",
    "    let left = shared_load();",
    "    let right = http_load();",
    "    left + right",
    "}",
    "",
  ].join("\n"),
  "rust-imported-reexport/b/src/shared.rs":
    "pub fn load() -> usize {\n    99\n}\n",
  "rust-imported-reexport/b/src/http.rs":
    "pub fn load() -> usize {\n    109\n}\n",
  "rust-imported-namespace-reexport/a/src/shared.rs":
    "pub fn load() -> usize {\n    1\n}\n",
  "rust-imported-namespace-reexport/a/src/http.rs":
    "pub fn load() -> usize {\n    10\n}\n",
  "rust-imported-namespace-reexport/a/src/nested/bridge.rs": [
    "pub(super) use crate::shared::load as shared_load;",
    "pub(super) use crate::http::load as http_load;",
    "",
  ].join("\n"),
  "rust-imported-namespace-reexport/a/src/nested/consumer.rs": [
    "use crate::nested::bridge;",
    "",
    "pub fn run() -> usize {",
    "    bridge::shared_load() + bridge::http_load()",
    "}",
    "",
  ].join("\n"),
  "rust-imported-namespace-reexport/a/src/main.rs": [
    "mod shared;",
    "mod http;",
    "pub mod nested {",
    "    pub mod bridge;",
    "    pub mod consumer;",
    "}",
    "",
    "pub fn run() -> usize {",
    "    nested::consumer::run()",
    "}",
    "",
  ].join("\n"),
  "rust-imported-namespace-reexport/b/src/shared.rs":
    "pub fn load() -> usize {\n    99\n}\n",
  "rust-imported-namespace-reexport/b/src/http.rs":
    "pub fn load() -> usize {\n    109\n}\n",
  "rust-wildcard-reexport/a/src/shared.rs": "pub fn load() -> usize {\n    1\n}\n",
  "rust-wildcard-reexport/a/src/http.rs": "pub fn load() -> usize {\n    10\n}\n",
  "rust-wildcard-reexport/a/src/bridge.rs": [
    "pub use crate::shared::load as shared_load;",
    "pub use crate::http::load as http_load;",
    "",
  ].join("\n"),
  "rust-wildcard-reexport/a/src/main.rs": [
    "mod shared;",
    "mod http;",
    "mod bridge;",
    "",
    "use crate::bridge::*;",
    "",
    "pub fn refs() -> (fn() -> usize, fn() -> usize) {",
    "    let left = shared_load;",
    "    let right = http_load;",
    "    (left, right)",
    "}",
    "",
    "pub fn run() -> usize {",
    "    let left = shared_load();",
    "    let right = http_load();",
    "    left + right",
    "}",
    "",
  ].join("\n"),
  "rust-wildcard-reexport/b/src/shared.rs":
    "pub fn load() -> usize {\n    99\n}\n",
  "rust-wildcard-reexport/b/src/http.rs":
    "pub fn load() -> usize {\n    109\n}\n",
  "rust-wildcard-reexport-var/a/src/shared.rs":
    "pub static mut LIMIT: usize = 1;\n",
  "rust-wildcard-reexport-var/a/src/http.rs":
    "pub static mut LIMIT: usize = 10;\n",
  "rust-wildcard-reexport-var/a/src/bridge.rs": [
    "pub use crate::shared::LIMIT as shared_limit;",
    "pub use crate::http::LIMIT as http_limit;",
    "",
  ].join("\n"),
  "rust-wildcard-reexport-var/a/src/main.rs": [
    "mod shared;",
    "mod http;",
    "mod bridge;",
    "",
    "use crate::bridge::*;",
    "",
    "pub fn run() -> usize {",
    "    unsafe {",
    "        let left = shared_limit;",
    "        let right = http_limit;",
    "        shared_limit = 2;",
    "        http_limit = 3;",
    "        left + right",
    "    }",
    "}",
    "",
  ].join("\n"),
  "rust-wildcard-reexport-var/b/src/shared.rs":
    "pub static mut LIMIT: usize = 99;\n",
  "rust-wildcard-reexport-var/b/src/http.rs":
    "pub static mut LIMIT: usize = 109;\n",
  "rust-direct-wildcard/a/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    10",
    "}",
    "",
    "pub static mut LIMIT: usize = 1;",
    "",
  ].join("\n"),
  "rust-direct-wildcard/a/src/api.rs": "pub use crate::config::*;\n",
  "rust-direct-wildcard/a/src/main.rs": [
    "mod config;",
    "mod api;",
    "",
    "use crate::api::*;",
    "",
    "pub fn run() -> usize {",
    "    let current = normalize_limit;",
    "    unsafe {",
    "        let current_limit = LIMIT;",
    "        LIMIT = 2;",
    "        normalize_limit() + current_limit",
    "    }",
    "}",
    "",
  ].join("\n"),
  "rust-direct-wildcard/b/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    99",
    "}",
    "",
    "pub static mut LIMIT: usize = 99;",
    "",
  ].join("\n"),
  "rust-direct-namespace/a/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    10",
    "}",
    "",
    "pub static mut LIMIT: usize = 1;",
    "",
  ].join("\n"),
  "rust-direct-namespace/a/src/main.rs": [
    "mod config;",
    "",
    "use crate::config as cfg;",
    "",
    "pub fn run() -> usize {",
    "    let current = cfg::normalize_limit;",
    "    unsafe {",
    "        let current_limit = cfg::LIMIT;",
    "        cfg::LIMIT = 2;",
    "        cfg::normalize_limit() + current_limit",
    "    }",
    "}",
    "",
  ].join("\n"),
  "rust-direct-namespace/b/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    99",
    "}",
    "",
    "pub static mut LIMIT: usize = 99;",
    "",
  ].join("\n"),
  "rust-reexport-namespace/a/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    10",
    "}",
    "",
    "pub static mut LIMIT: usize = 1;",
    "",
  ].join("\n"),
  "rust-reexport-namespace/a/src/api.rs": "pub use crate::config as cfg;\n",
  "rust-reexport-namespace/a/src/main.rs": [
    "mod config;",
    "mod api;",
    "",
    "use crate::api::cfg;",
    "",
    "pub fn run() -> usize {",
    "    let current = cfg::normalize_limit;",
    "    unsafe {",
    "        let current_limit = cfg::LIMIT;",
    "        cfg::LIMIT = 2;",
    "        current() + current_limit + cfg::normalize_limit()",
    "    }",
    "}",
    "",
  ].join("\n"),
  "rust-reexport-namespace/b/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    99",
    "}",
    "",
    "pub static mut LIMIT: usize = 99;",
    "",
  ].join("\n"),
  "rust-brace-namespace/a/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    10",
    "}",
    "",
    "pub static mut LIMIT: usize = 1;",
    "",
  ].join("\n"),
  "rust-brace-namespace/a/src/main.rs": [
    "mod config;",
    "",
    "use crate::config::{self as cfg};",
    "",
    "pub fn run() -> usize {",
    "    let current = cfg::normalize_limit;",
    "    unsafe {",
    "        let current_limit = cfg::LIMIT;",
    "        cfg::LIMIT = 2;",
    "        cfg::normalize_limit() + current_limit",
    "    }",
    "}",
    "",
  ].join("\n"),
  "rust-brace-namespace/b/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    99",
    "}",
    "",
    "pub static mut LIMIT: usize = 99;",
    "",
  ].join("\n"),
  "rust-brace-direct-reexport/a/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    10",
    "}",
    "",
    "pub static mut LIMIT: usize = 1;",
    "",
  ].join("\n"),
  "rust-brace-direct-reexport/a/src/api.rs":
    "pub use crate::config::{normalize_limit, LIMIT};\n",
  "rust-brace-direct-reexport/a/src/main.rs": [
    "mod config;",
    "mod api;",
    "",
    "use crate::api::{normalize_limit, LIMIT};",
    "",
    "pub fn run() -> usize {",
    "    let current = normalize_limit;",
    "    unsafe {",
    "        let current_limit = LIMIT;",
    "        LIMIT = 2;",
    "        normalize_limit() + current_limit",
    "    }",
    "}",
    "",
  ].join("\n"),
  "rust-brace-direct-reexport/b/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    99",
    "}",
    "",
    "pub static mut LIMIT: usize = 99;",
    "",
  ].join("\n"),
  "java/a/src/com/example/shared/Formatter.java": [
    "package com.example.shared;",
    "",
    "public final class Formatter {",
    "  public int format(int value) {",
    "    return value;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java/a/src/com/example/http/Formatter.java": [
    "package com.example.http;",
    "",
    "public final class Formatter {",
    "  public int format(int value) {",
    "    return value + 10;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java/a/src/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 1;",
    "  }",
    "",
    "  public static int SIZE = 1;",
    "}",
    "",
  ].join("\n"),
  "java/a/src/com/example/http/FormatterUtil.java": [
    "package com.example.http;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 2;",
    "  }",
    "",
    "  public static int SIZE = 2;",
    "}",
    "",
  ].join("\n"),
  "java/a/src/com/example/shared/Base.java": [
    "package com.example.shared;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "java/a/src/com/example/shared/Contract.java": [
    "package com.example.shared;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
  "java/a/src/com/example/shared/TypeConsumer.java": [
    "package com.example.shared;",
    "",
    "public final class TypeConsumer extends Base implements Contract {",
    "  private final Formatter formatter = new Formatter();",
    "}",
    "",
  ].join("\n"),
  "java/a/src/com/example/shared/ReportUtil.java": [
    "package com.example.shared;",
    "",
    "public final class ReportUtil {",
    "  private final Formatter formatter;",
    "",
    "  public int value() {",
    "    return FormatterUtil.read() + FormatterUtil.SIZE;",
    "  }",
    "",
    "  public void update() {",
    "    FormatterUtil.SIZE = 2;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java/b/src/com/example/shared/Formatter.java": [
    "package com.example.shared;",
    "",
    "public final class Formatter {",
    "  public int format(int value) {",
    "    return value + 100;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-qualified/a/src/com/example/shared/Formatter.java": [
    "package com.example.shared;",
    "",
    "public final class Formatter {",
    "  public int format(int value) {",
    "    return value;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-qualified/a/src/com/example/http/Formatter.java": [
    "package com.example.http;",
    "",
    "public final class Formatter {",
    "  public int format(int value) {",
    "    return value + 10;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-qualified/a/src/com/example/app/MixedMain.java": [
    "package com.example.app;",
    "",
    "public final class MixedMain {",
    "  private final com.example.http.Formatter httpFormatter;",
    "",
    "  public MixedMain(com.example.http.Formatter httpFormatter) {",
    "    this.httpFormatter = httpFormatter;",
    "  }",
    "",
    "  public Object createShared() {",
    "    return new com.example.shared.Formatter();",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-qualified/b/src/com/example/shared/Formatter.java": [
    "package com.example.shared;",
    "",
    "public final class Formatter {",
    "  public int format(int value) {",
    "    return value + 100;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-qualified/b/src/com/example/http/Formatter.java": [
    "package com.example.http;",
    "",
    "public final class Formatter {",
    "  public int format(int value) {",
    "    return value + 110;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-fully-qualified/a/src/com/example/api/BudgetService.java": [
    "package com.example.api;",
    "",
    "public class BudgetService {",
    "  public int load() {",
    "    return 1;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-fully-qualified/a/src/com/example/api/Base.java": [
    "package com.example.api;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "java-fully-qualified/a/src/com/example/api/Contract.java": [
    "package com.example.api;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
  "java-fully-qualified/a/src/com/example/app/Main.java": [
    "package com.example.app;",
    "",
    "public final class Main {",
    "  private final com.example.api.BudgetService service;",
    "",
    "  public Main(com.example.api.BudgetService service) {",
    "    this.service = service;",
    "  }",
    "",
    "  public int run() {",
    "    return new com.example.api.BudgetService().load() + service.load();",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-fully-qualified/a/src/com/example/app/Demo.java": [
    "package com.example.app;",
    "",
    "public class Demo extends com.example.api.Base {}",
    "",
  ].join("\n"),
  "java-fully-qualified/a/src/com/example/app/Worker.java": [
    "package com.example.app;",
    "",
    "public class Worker implements com.example.api.Contract {}",
    "",
  ].join("\n"),
  "java-fully-qualified/b/src/com/example/api/BudgetService.java": [
    "package com.example.api;",
    "",
    "public class BudgetService {",
    "  public int load() {",
    "    return 99;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-fully-qualified/b/src/com/example/api/Base.java": [
    "package com.example.api;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "java-fully-qualified/b/src/com/example/api/Contract.java": [
    "package com.example.api;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
  "java/b/src/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 99;",
    "  }",
    "",
    "  public static int SIZE = 99;",
    "}",
    "",
  ].join("\n"),
  "java/b/src/com/example/shared/Base.java": [
    "package com.example.shared;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "java/b/src/com/example/shared/Contract.java": [
    "package com.example.shared;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
  "java-static-import/src/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 1;",
    "  }",
    "",
    "  public static int SIZE = 1;",
    "}",
    "",
  ].join("\n"),
  "java-static-import/other/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 99;",
    "  }",
    "",
    "  public static int SIZE = 99;",
    "}",
    "",
  ].join("\n"),
  "java-static-import/src/com/example/http/Main.java": [
    "package com.example.http;",
    "",
    "import static com.example.shared.FormatterUtil.read;",
    "import static com.example.shared.FormatterUtil.SIZE;",
    "",
    "public class Main {",
    "  public int run() {",
    "    return read() + SIZE;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-static-wildcard/src/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 5;",
    "  }",
    "",
    "  public static int SIZE = 5;",
    "}",
    "",
  ].join("\n"),
  "java-static-wildcard/other/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 55;",
    "  }",
    "",
    "  public static int SIZE = 55;",
    "}",
    "",
  ].join("\n"),
  "java-static-wildcard/src/com/example/http/Main.java": [
    "package com.example.http;",
    "",
    "import static com.example.shared.FormatterUtil.*;",
    "",
    "public class Main {",
    "  public int run() {",
    "    return read() + SIZE;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-qualified-static/a/src/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 1;",
    "  }",
    "  public static int SIZE = 1;",
    "}",
    "",
  ].join("\n"),
  "java-qualified-static/a/src/com/example/http/FormatterUtil.java": [
    "package com.example.http;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 10;",
    "  }",
    "  public static int SIZE = 10;",
    "}",
    "",
  ].join("\n"),
  "java-qualified-static/a/src/com/example/app/MixedMain.java": [
    "package com.example.app;",
    "",
    "public final class MixedMain {",
    "  public int compute() {",
    "    return com.example.shared.FormatterUtil.read() +",
    "      com.example.http.FormatterUtil.read() +",
    "      com.example.shared.FormatterUtil.SIZE +",
    "      com.example.http.FormatterUtil.SIZE;",
    "  }",
    "",
    "  public void update() {",
    "    com.example.shared.FormatterUtil.SIZE = 2;",
    "    com.example.http.FormatterUtil.SIZE = 3;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-qualified-static/b/src/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 99;",
    "  }",
    "  public static int SIZE = 99;",
    "}",
    "",
  ].join("\n"),
  "java-qualified-static/b/src/com/example/http/FormatterUtil.java": [
    "package com.example.http;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 109;",
    "  }",
    "  public static int SIZE = 109;",
    "}",
    "",
  ].join("\n"),
  "java-overload/a/src/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 1;",
    "  }",
    "",
    "  public static int read(int value) {",
    "    return value;",
    "  }",
    "",
    "  public static int read(int left, int right) {",
    "    return left + right;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-overload/a/src/com/example/app/Main.java": [
    "package com.example.app;",
    "",
    "import com.example.shared.FormatterUtil;",
    "",
    "public final class Main {",
    "  public int run() {",
    "    int left = FormatterUtil.read();",
    "    int center = FormatterUtil.read(1);",
    "    int right = FormatterUtil.read(1, 2);",
    "    return left + center + right;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-overload/b/src/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 99;",
    "  }",
    "",
    "  public static int read(int value) {",
    "    return value + 99;",
    "  }",
    "",
    "  public static int read(int left, int right) {",
    "    return left + right + 99;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-rootless/src/com/example/api/BudgetService.java": [
    "package com.example.api;",
    "",
    "public class BudgetService {",
    "  public int resolve() {",
    "    return 1;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-rootless/other/com/example/api/BudgetService.java": [
    "package com.example.api;",
    "",
    "public class BudgetService {",
    "  public int resolve() {",
    "    return 99;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-rootless/src/com/example/http/Main.java": [
    "package com.example.http;",
    "",
    "import com.example.api.BudgetService;",
    "",
    "public class Main {",
    "  private final BudgetService service = new BudgetService();",
    "}",
    "",
  ].join("\n"),
  "java-extends/src/com/example/api/Base.java": [
    "package com.example.api;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "java-extends/other/com/example/api/Base.java": [
    "package com.example.api;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "java-extends/src/com/example/app/Demo.java": [
    "package com.example.app;",
    "",
    "import com.example.api.Base;",
    "",
    "public class Demo extends Base {}",
    "",
  ].join("\n"),
  "java-implements/src/com/example/api/Contract.java": [
    "package com.example.api;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
  "java-implements/other/com/example/api/Contract.java": [
    "package com.example.api;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
  "java-implements/src/com/example/app/Demo.java": [
    "package com.example.app;",
    "",
    "import com.example.api.Contract;",
    "",
    "public class Demo implements Contract {}",
    "",
  ].join("\n"),
  "java-wildcard/src/com/example/service/BudgetService.java": [
    "package com.example.service;",
    "",
    "public class BudgetService {",
    "  public int resolve() {",
    "    return 1;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-wildcard/other/com/example/service/BudgetService.java": [
    "package com.example.service;",
    "",
    "public class BudgetService {",
    "  public int resolve() {",
    "    return 99;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-wildcard/src/com/example/base/Base.java": [
    "package com.example.base;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "java-wildcard/other/com/example/base/Base.java": [
    "package com.example.base;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "java-wildcard/src/com/example/contract/Contract.java": [
    "package com.example.contract;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
  "java-wildcard/other/com/example/contract/Contract.java": [
    "package com.example.contract;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
  "java-wildcard/src/com/example/app/Main.java": [
    "package com.example.app;",
    "",
    "import com.example.service.*;",
    "",
    "public class Main {",
    "  private final BudgetService service = new BudgetService();",
    "}",
    "",
  ].join("\n"),
  "java-wildcard/src/com/example/app/BaseDemo.java": [
    "package com.example.app;",
    "",
    "import com.example.base.*;",
    "",
    "public class BaseDemo extends Base {}",
    "",
  ].join("\n"),
  "java-wildcard/src/com/example/app/ContractDemo.java": [
    "package com.example.app;",
    "",
    "import com.example.contract.*;",
    "",
    "public class ContractDemo implements Contract {}",
    "",
  ].join("\n"),
});

const BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_KNOWLEDGE_FILES =
  Object.freeze<Record<string, string>>({
    "python-reexport-tri-budgeted/a/src/pkg/__init__.py": "",
    "python-reexport-tri-budgeted/a/src/pkg/shared.py": [
      "def load_alpha():",
      "    return 1",
      "",
      "def load_omega():",
      "    return 2",
      "",
    ].join("\n"),
    "python-reexport-tri-budgeted/a/src/pkg/http.py": [
      "def load_alpha():",
      "    return 10",
      "",
      "def load_omega():",
      "    return 20",
      "",
    ].join("\n"),
    "python-reexport-tri-budgeted/a/src/pkg/metrics.py": [
      "def load_alpha():",
      "    return 100",
      "",
      "def load_omega():",
      "    return 200",
      "",
    ].join("\n"),
    "python-reexport-tri-budgeted/a/src/pkg/bridge.py": [
      "from .shared import load_alpha as left_alpha",
      "from .http import load_alpha as right_alpha",
      "from .metrics import load_alpha as metrics_alpha",
      "from .shared import load_omega as left_omega",
      "from .http import load_omega as right_omega",
      "from .metrics import load_omega as metrics_omega",
      "",
    ].join("\n"),
    "python-reexport-tri-budgeted/a/src/pkg/bridge_main.py": [
      "from pkg import bridge as api",
      "",
      "alpha_left = api.left_alpha",
      "alpha_right = api.right_alpha",
      "alpha_metrics = api.metrics_alpha",
      "",
      "omega_left = api.left_omega",
      "omega_right = api.right_omega",
      "omega_metrics = api.metrics_omega",
      "",
      "def run_alpha():",
      "    return api.left_alpha() + api.right_alpha() + api.metrics_alpha()",
      "",
      "def run_omega():",
      "    return api.left_omega() + api.right_omega() + api.metrics_omega()",
      "",
    ].join("\n"),
    "python-reexport-tri-budgeted/b/src/pkg/__init__.py": "",
    "python-reexport-tri-budgeted/b/src/pkg/shared.py": [
      "def load_alpha():",
      "    return 99",
      "",
      "def load_omega():",
      "    return 199",
      "",
    ].join("\n"),
    "python-reexport-tri-budgeted/b/src/pkg/http.py": [
      "def load_alpha():",
      "    return 109",
      "",
      "def load_omega():",
      "    return 209",
      "",
    ].join("\n"),
    "python-reexport-tri-budgeted/b/src/pkg/metrics.py": [
      "def load_alpha():",
      "    return 119",
      "",
      "def load_omega():",
      "    return 219",
      "",
    ].join("\n"),
  });

const LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_KNOWLEDGE_FILES =
  Object.freeze<Record<string, string>>({
    "python-imported-budget/package.json": JSON.stringify(
      {
        name: "python-imported-budget-knowledge",
        private: true,
        type: "module",
        dependencies: {
          zod: "^3.24.2",
        },
      },
      null,
      2,
    ),
    "python-imported-budget/src/helper.ts": [
      "export const budgetValue = 1;",
      "",
    ].join("\n"),
    "python-imported-budget/src/index.ts": [
      'import { z } from "zod";',
      'import { budgetValue } from "./helper";',
      "",
      "export const parsedBudgetValue = z.number().parse(budgetValue);",
      "",
    ].join("\n"),
    "python-imported-budget/a/src/pkg/__init__.py": "",
    "python-imported-budget/a/src/pkg/config.py": "value = 1\n",
    "python-imported-budget/a/src/app/use.py": [
      "from pkg.config import value",
      "",
      "current = value",
      "",
      "def update():",
      "    value = 2",
      "",
    ].join("\n"),
    "python-imported-budget/b/src/pkg/__init__.py": "",
    "python-imported-budget/b/src/pkg/config.py": "value = 99\n",
    ...Object.fromEntries(
      Array.from({ length: 45 }, (_, index) => {
        const name = String(index).padStart(3, "0");
        return [
          `python-imported-budget/a/src/refs/ref-${name}.py`,
          [
            "from pkg.config import value",
            "",
            `current_${name} = value`,
            "",
          ].join("\n"),
        ] as const;
      }),
    ),
  });

const TOTAL_PYTHON_CANDIDATE_BUDGET_KNOWLEDGE_FILES = (() => {
  const files: Record<string, string> = {
    "python-total-budget/package.json": JSON.stringify(
      {
        name: "python-total-budget-knowledge",
        private: true,
        type: "module",
        dependencies: {
          zod: "^3.24.2",
        },
      },
      null,
      2,
    ),
    "python-total-budget/src/helper.ts": [
      "export const totalBudgetValue = 39;",
      "",
    ].join("\n"),
    "python-total-budget/src/index.ts": [
      'import { z } from "zod";',
      'import { totalBudgetValue } from "./helper";',
      "",
      "export const parsedTotalBudgetValue = z.number().parse(totalBudgetValue);",
      "",
    ].join("\n"),
    "python-total-budget/a/src/pkg/__init__.py": "",
    "python-total-budget/b/src/pkg/__init__.py": "",
    "python-total-budget/a/src/pkg/values.py": "",
    "python-total-budget/b/src/pkg/values.py": "",
  };

  for (let index = 0; index < 40; index += 1) {
    const suffix = String(index).padStart(3, "0");
    files["python-total-budget/a/src/pkg/values.py"] +=
      `VALUE_${suffix} = ${index}\n`;
    files["python-total-budget/b/src/pkg/values.py"] +=
      `VALUE_${suffix} = ${index + 1000}\n`;
  }

  for (let referenceIndex = 0; referenceIndex < 12; referenceIndex += 1) {
    const referenceSuffix = String(referenceIndex).padStart(2, "0");
    const lines: string[] = [];
    for (let index = 0; index < 40; index += 1) {
      const suffix = String(index).padStart(3, "0");
      lines.push(`from pkg.values import VALUE_${suffix}`);
      lines.push(`current_${suffix} = VALUE_${suffix}`);
      lines.push("");
    }
    files[`python-total-budget/a/src/app/use${referenceSuffix}.py`] =
      lines.join("\n");
  }

  return Object.freeze(files);
})();

const HEAVY_PYTHON_ROOT_KNOWLEDGE_FILES = Object.freeze<Record<string, string>>({
  "python-heavy-root/package.json": JSON.stringify(
    {
      name: "python-heavy-root-knowledge",
      private: true,
      type: "module",
      dependencies: {
        zod: "^3.24.2",
      },
    },
    null,
    2,
  ),
  "python-heavy-root/src/helper.ts": [
    "export const heavyRootValue = 1;",
    "",
  ].join("\n"),
  "python-heavy-root/src/index.ts": [
    'import { z } from "zod";',
    'import { heavyRootValue } from "./helper";',
    "",
    "export const parsedHeavyRootValue = z.number().parse(heavyRootValue);",
    "",
  ].join("\n"),
  "python-heavy-root/a/src/pkg/__init__.py": "",
  "python-heavy-root/a/src/pkg/config.py": "VALUE = 1\n",
  "python-heavy-root/a/src/pkg/main.py":
    "from .config import VALUE\n\ncurrent = VALUE\n",
  "python-heavy-root/b/src/pkg/__init__.py": "",
  "python-heavy-root/b/src/pkg/config.py": "VALUE = 99\n",
  ...Object.fromEntries(
    Array.from({ length: 210 }, (_, index) => {
      const name = String(index).padStart(3, "0");
      return [
        `python-heavy-root/a/src/pkg/noise-${name}.py`,
        `# python heavy-root padding ${name}\n`,
      ] as const;
    }),
  ),
});

const HEAVY_PYTHON_PACKAGE_NOISE_KNOWLEDGE_FILES = Object.freeze<
  Record<string, string>
>({
  "python-heavy-package-noise/package.json": JSON.stringify(
    {
      name: "python-heavy-package-noise-knowledge",
      private: true,
      type: "module",
      dependencies: {
        zod: "^3.24.2",
      },
    },
    null,
    2,
  ),
  "python-heavy-package-noise/src/helper.ts": [
    "export const heavyPackageNoiseValue = 1;",
    "",
  ].join("\n"),
  "python-heavy-package-noise/src/index.ts": [
    'import { z } from "zod";',
    'import { heavyPackageNoiseValue } from "./helper";',
    "",
    "export const parsedHeavyPackageNoiseValue = z.number().parse(heavyPackageNoiseValue);",
    "",
  ].join("\n"),
  "python-heavy-package-noise/a/src/pkg/__init__.py": "",
  "python-heavy-package-noise/a/src/pkg/helper.py": "def load():\n    return 1\n",
  "python-heavy-package-noise/a/src/pkg/main.py":
    "from .helper import load\n\nvalue = load()\n",
  "python-heavy-package-noise/b/src/pkg/__init__.py": "",
  "python-heavy-package-noise/b/src/pkg/helper.py": "def load():\n    return 99\n",
  ...Object.fromEntries(
    Array.from({ length: 210 }, (_, index) => {
      const name = String(index).padStart(3, "0");
      return [
        `python-heavy-package-noise/a/src/noise/noise-${name}.py`,
        "def load():\n    return 1\n",
      ] as const;
    }),
  ),
});

const GENERATED_PERSISTED_TEXT_KNOWLEDGE_SYMBOL_CASES = Object.freeze<
  readonly KnowledgeConsumerSymbolCase[]
>([
  {
    id: "python-local-variable-import",
    name: "VALUE",
    kind: "variable",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 1,
    referenceColumn: 21,
    forbiddenDefinitionPaths: ["python/b/src/pkg/config.py"],
  },
  {
    id: "python-local-variable-read",
    name: "VALUE",
    kind: "variable",
    family: "python",
    source: "semantic",
    usageKind: "read",
    root: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 3,
    referenceColumn: 11,
    forbiddenDefinitionPaths: ["python/b/src/pkg/config.py"],
  },
  {
    id: "python-module-alias-reexport-left-import",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-reexport/a/src",
    definitionPath: "python-reexport/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python-reexport/a/src/pkg/bridge_main.py",
    referenceLine: 1,
    referenceColumn: 27,
    forbiddenDefinitionPaths: [
      "python-reexport/b/src/pkg/shared.py",
      "python-reexport/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-reexport/b/src/pkg/shared.py",
      "python-reexport/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "bridge.py:left_edge",
  },
  {
    id: "python-module-alias-reexport-right-import",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-reexport/a/src",
    definitionPath: "python-reexport/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python-reexport/a/src/pkg/bridge_main.py",
    referenceLine: 1,
    referenceColumn: 27,
    forbiddenDefinitionPaths: [
      "python-reexport/b/src/pkg/shared.py",
      "python-reexport/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-reexport/b/src/pkg/shared.py",
      "python-reexport/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "bridge.py:right_edge",
  },
  {
    id: "python-module-alias-reexport-left-call",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "call",
    root: "python-reexport/a/src",
    definitionPath: "python-reexport/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python-reexport/a/src/pkg/bridge_main.py",
    referenceLine: 7,
    referenceColumn: 12,
    forbiddenDefinitionPaths: [
      "python-reexport/b/src/pkg/shared.py",
      "python-reexport/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-reexport/b/src/pkg/shared.py",
      "python-reexport/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "api.left_edge",
  },
  {
    id: "python-module-alias-reexport-right-call",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "call",
    root: "python-reexport/a/src",
    definitionPath: "python-reexport/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python-reexport/a/src/pkg/bridge_main.py",
    referenceLine: 7,
    referenceColumn: 30,
    forbiddenDefinitionPaths: [
      "python-reexport/b/src/pkg/shared.py",
      "python-reexport/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-reexport/b/src/pkg/shared.py",
      "python-reexport/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "api.right_edge",
  },
  {
    id: "python-module-alias-reexport-tri-left-import",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-reexport-tri/a/src",
    definitionPath: "python-reexport-tri/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python-reexport-tri/a/src/pkg/bridge_main.py",
    referenceLine: 1,
    referenceColumn: 27,
    forbiddenDefinitionPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    forbiddenRetrievalPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "bridge.py:left_edge",
  },
  {
    id: "python-module-alias-reexport-tri-right-import",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-reexport-tri/a/src",
    definitionPath: "python-reexport-tri/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python-reexport-tri/a/src/pkg/bridge_main.py",
    referenceLine: 1,
    referenceColumn: 27,
    forbiddenDefinitionPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    forbiddenRetrievalPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "bridge.py:right_edge",
  },
  {
    id: "python-module-alias-reexport-tri-metrics-import",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-reexport-tri/a/src",
    definitionPath: "python-reexport-tri/a/src/pkg/metrics.py",
    definitionLine: 1,
    referencePath: "python-reexport-tri/a/src/pkg/bridge_main.py",
    referenceLine: 1,
    referenceColumn: 27,
    forbiddenDefinitionPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    forbiddenRetrievalPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "bridge.py:metrics_edge",
  },
  {
    id: "python-module-alias-reexport-tri-left-read",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "read",
    root: "python-reexport-tri/a/src",
    definitionPath: "python-reexport-tri/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python-reexport-tri/a/src/pkg/bridge_main.py",
    referenceLine: 3,
    referenceColumn: 12,
    forbiddenDefinitionPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    forbiddenRetrievalPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "api.left_edge",
  },
  {
    id: "python-module-alias-reexport-tri-right-read",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "read",
    root: "python-reexport-tri/a/src",
    definitionPath: "python-reexport-tri/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python-reexport-tri/a/src/pkg/bridge_main.py",
    referenceLine: 4,
    referenceColumn: 13,
    forbiddenDefinitionPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    forbiddenRetrievalPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "api.right_edge",
  },
  {
    id: "python-module-alias-reexport-tri-metrics-read",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "read",
    root: "python-reexport-tri/a/src",
    definitionPath: "python-reexport-tri/a/src/pkg/metrics.py",
    definitionLine: 1,
    referencePath: "python-reexport-tri/a/src/pkg/bridge_main.py",
    referenceLine: 5,
    referenceColumn: 15,
    forbiddenDefinitionPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    forbiddenRetrievalPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "api.metrics_edge",
  },
  {
    id: "python-module-alias-reexport-tri-left-call",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "call",
    root: "python-reexport-tri/a/src",
    definitionPath: "python-reexport-tri/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python-reexport-tri/a/src/pkg/bridge_main.py",
    referenceLine: 8,
    referenceColumn: 12,
    forbiddenDefinitionPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    forbiddenRetrievalPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "api.left_edge",
  },
  {
    id: "python-module-alias-reexport-tri-right-call",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "call",
    root: "python-reexport-tri/a/src",
    definitionPath: "python-reexport-tri/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python-reexport-tri/a/src/pkg/bridge_main.py",
    referenceLine: 8,
    referenceColumn: 30,
    forbiddenDefinitionPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    forbiddenRetrievalPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "api.right_edge",
  },
  {
    id: "python-module-alias-reexport-tri-metrics-call",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "call",
    root: "python-reexport-tri/a/src",
    definitionPath: "python-reexport-tri/a/src/pkg/metrics.py",
    definitionLine: 1,
    referencePath: "python-reexport-tri/a/src/pkg/bridge_main.py",
    referenceLine: 8,
    referenceColumn: 49,
    forbiddenDefinitionPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    forbiddenRetrievalPaths: [
      "python-reexport-tri/b/src/pkg/shared.py",
      "python-reexport-tri/b/src/pkg/http.py",
      "python-reexport-tri/b/src/pkg/metrics.py",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "api.metrics_edge",
  },
  {
    id: "python-module-alias-function-import",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-module-alias/a/src",
    definitionPath: "python-module-alias/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python-module-alias/a/src/app/use.py",
    referenceLine: 1,
    referenceColumn: 15,
    forbiddenDefinitionPaths: ["python-module-alias/b/src/pkg/config.py"],
    forbiddenRetrievalPaths: ["python-module-alias/b/src/pkg/config.py"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "__init__.py:load",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-module-alias-function-call",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "call",
    root: "python-module-alias/a/src",
    definitionPath: "python-module-alias/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python-module-alias/a/src/app/use.py",
    referenceLine: 3,
    referenceColumn: 15,
    forbiddenDefinitionPaths: ["python-module-alias/b/src/pkg/config.py"],
    forbiddenRetrievalPaths: ["python-module-alias/b/src/pkg/config.py"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "api.load",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-module-alias-function-read",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "read",
    root: "python-module-alias/a/src",
    definitionPath: "python-module-alias/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python-module-alias/a/src/app/use.py",
    referenceLine: 4,
    referenceColumn: 12,
    forbiddenDefinitionPaths: ["python-module-alias/b/src/pkg/config.py"],
    forbiddenRetrievalPaths: ["python-module-alias/b/src/pkg/config.py"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "api.load",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-module-alias-variable-import",
    name: "value",
    kind: "variable",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-module-alias/a/src",
    definitionPath: "python-module-alias/a/src/pkg/config.py",
    definitionLine: 4,
    referencePath: "python-module-alias/a/src/app/use.py",
    referenceLine: 1,
    referenceColumn: 15,
    forbiddenDefinitionPaths: ["python-module-alias/b/src/pkg/config.py"],
    forbiddenRetrievalPaths: ["python-module-alias/b/src/pkg/config.py"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "__init__.py:value",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-module-alias-variable-read",
    name: "value",
    kind: "variable",
    family: "python",
    source: "semantic",
    usageKind: "read",
    root: "python-module-alias/a/src",
    definitionPath: "python-module-alias/a/src/pkg/config.py",
    definitionLine: 4,
    referencePath: "python-module-alias/a/src/app/use.py",
    referenceLine: 5,
    referenceColumn: 11,
    forbiddenDefinitionPaths: ["python-module-alias/b/src/pkg/config.py"],
    forbiddenRetrievalPaths: ["python-module-alias/b/src/pkg/config.py"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "api.value",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-module-alias-variable-write",
    name: "value",
    kind: "variable",
    family: "python",
    source: "semantic",
    usageKind: "write",
    root: "python-module-alias/a/src",
    definitionPath: "python-module-alias/a/src/pkg/config.py",
    definitionLine: 4,
    referencePath: "python-module-alias/a/src/app/use.py",
    referenceLine: 6,
    referenceColumn: 1,
    forbiddenDefinitionPaths: ["python-module-alias/b/src/pkg/config.py"],
    forbiddenRetrievalPaths: ["python-module-alias/b/src/pkg/config.py"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "api.value",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-wildcard-reexport-shared-import",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-wildcard-reexport/a/src",
    definitionPath: "python-wildcard-reexport/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python-wildcard-reexport/a/src/pkg/main.py",
    referenceLine: 1,
    referenceColumn: 21,
    forbiddenDefinitionPaths: [
      "python-wildcard-reexport/b/src/pkg/shared.py",
      "python-wildcard-reexport/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-wildcard-reexport/b/src/pkg/shared.py",
      "python-wildcard-reexport/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes:
      "shared_load:python-wildcard-reexport/a/src/pkg/bridge.py",
  },
  {
    id: "python-wildcard-reexport-http-import",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-wildcard-reexport/a/src",
    definitionPath: "python-wildcard-reexport/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python-wildcard-reexport/a/src/pkg/main.py",
    referenceLine: 1,
    referenceColumn: 21,
    forbiddenDefinitionPaths: [
      "python-wildcard-reexport/b/src/pkg/shared.py",
      "python-wildcard-reexport/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-wildcard-reexport/b/src/pkg/shared.py",
      "python-wildcard-reexport/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes:
      "http_load:python-wildcard-reexport/a/src/pkg/bridge.py",
  },
  {
    id: "python-wildcard-reexport-shared-read",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "read",
    root: "python-wildcard-reexport/a/src",
    definitionPath: "python-wildcard-reexport/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python-wildcard-reexport/a/src/pkg/main.py",
    referenceLine: 3,
    referenceColumn: 14,
    forbiddenDefinitionPaths: [
      "python-wildcard-reexport/b/src/pkg/shared.py",
      "python-wildcard-reexport/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-wildcard-reexport/b/src/pkg/shared.py",
      "python-wildcard-reexport/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes:
      "shared_load:python-wildcard-reexport/a/src/pkg/bridge.py",
  },
  {
    id: "python-wildcard-reexport-http-read",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "read",
    root: "python-wildcard-reexport/a/src",
    definitionPath: "python-wildcard-reexport/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python-wildcard-reexport/a/src/pkg/main.py",
    referenceLine: 4,
    referenceColumn: 12,
    forbiddenDefinitionPaths: [
      "python-wildcard-reexport/b/src/pkg/shared.py",
      "python-wildcard-reexport/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-wildcard-reexport/b/src/pkg/shared.py",
      "python-wildcard-reexport/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes:
      "http_load:python-wildcard-reexport/a/src/pkg/bridge.py",
  },
  {
    id: "python-wildcard-reexport-shared-call",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "call",
    root: "python-wildcard-reexport/a/src",
    definitionPath: "python-wildcard-reexport/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python-wildcard-reexport/a/src/pkg/main.py",
    referenceLine: 7,
    referenceColumn: 12,
    forbiddenDefinitionPaths: [
      "python-wildcard-reexport/b/src/pkg/shared.py",
      "python-wildcard-reexport/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-wildcard-reexport/b/src/pkg/shared.py",
      "python-wildcard-reexport/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes:
      "shared_load:python-wildcard-reexport/a/src/pkg/bridge.py",
  },
  {
    id: "python-wildcard-reexport-http-call",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "call",
    root: "python-wildcard-reexport/a/src",
    definitionPath: "python-wildcard-reexport/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python-wildcard-reexport/a/src/pkg/main.py",
    referenceLine: 8,
    referenceColumn: 13,
    forbiddenDefinitionPaths: [
      "python-wildcard-reexport/b/src/pkg/shared.py",
      "python-wildcard-reexport/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-wildcard-reexport/b/src/pkg/shared.py",
      "python-wildcard-reexport/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes:
      "http_load:python-wildcard-reexport/a/src/pkg/bridge.py",
  },
  {
    id: "python-wildcard-reexport-shared-variable-import",
    name: "value",
    kind: "variable",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-wildcard-reexport-variable/a/src",
    definitionPath: "python-wildcard-reexport-variable/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python-wildcard-reexport-variable/a/src/pkg/main.py",
    referenceLine: 1,
    referenceColumn: 21,
    forbiddenDefinitionPaths: [
      "python-wildcard-reexport-variable/b/src/pkg/shared.py",
      "python-wildcard-reexport-variable/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-wildcard-reexport-variable/b/src/pkg/shared.py",
      "python-wildcard-reexport-variable/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes:
      "shared_value:python-wildcard-reexport-variable/a/src/pkg/bridge.py",
  },
  {
    id: "python-wildcard-reexport-http-variable-import",
    name: "value",
    kind: "variable",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-wildcard-reexport-variable/a/src",
    definitionPath: "python-wildcard-reexport-variable/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python-wildcard-reexport-variable/a/src/pkg/main.py",
    referenceLine: 1,
    referenceColumn: 21,
    forbiddenDefinitionPaths: [
      "python-wildcard-reexport-variable/b/src/pkg/shared.py",
      "python-wildcard-reexport-variable/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-wildcard-reexport-variable/b/src/pkg/shared.py",
      "python-wildcard-reexport-variable/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes:
      "http_value:python-wildcard-reexport-variable/a/src/pkg/bridge.py",
  },
  {
    id: "python-wildcard-reexport-shared-variable-read",
    name: "value",
    kind: "variable",
    family: "python",
    source: "semantic",
    usageKind: "read",
    root: "python-wildcard-reexport-variable/a/src",
    definitionPath: "python-wildcard-reexport-variable/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python-wildcard-reexport-variable/a/src/pkg/main.py",
    referenceLine: 3,
    referenceColumn: 18,
    forbiddenDefinitionPaths: [
      "python-wildcard-reexport-variable/b/src/pkg/shared.py",
      "python-wildcard-reexport-variable/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-wildcard-reexport-variable/b/src/pkg/shared.py",
      "python-wildcard-reexport-variable/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes:
      "shared_value:python-wildcard-reexport-variable/a/src/pkg/bridge.py",
  },
  {
    id: "python-wildcard-reexport-http-variable-read",
    name: "value",
    kind: "variable",
    family: "python",
    source: "semantic",
    usageKind: "read",
    root: "python-wildcard-reexport-variable/a/src",
    definitionPath: "python-wildcard-reexport-variable/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python-wildcard-reexport-variable/a/src/pkg/main.py",
    referenceLine: 4,
    referenceColumn: 16,
    forbiddenDefinitionPaths: [
      "python-wildcard-reexport-variable/b/src/pkg/shared.py",
      "python-wildcard-reexport-variable/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-wildcard-reexport-variable/b/src/pkg/shared.py",
      "python-wildcard-reexport-variable/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes:
      "http_value:python-wildcard-reexport-variable/a/src/pkg/bridge.py",
  },
  {
    id: "python-wildcard-reexport-shared-variable-write",
    name: "value",
    kind: "variable",
    family: "python",
    source: "semantic",
    usageKind: "write",
    root: "python-wildcard-reexport-variable/a/src",
    definitionPath: "python-wildcard-reexport-variable/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python-wildcard-reexport-variable/a/src/pkg/main.py",
    referenceLine: 5,
    referenceColumn: 1,
    forbiddenDefinitionPaths: [
      "python-wildcard-reexport-variable/b/src/pkg/shared.py",
      "python-wildcard-reexport-variable/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-wildcard-reexport-variable/b/src/pkg/shared.py",
      "python-wildcard-reexport-variable/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes:
      "shared_value:python-wildcard-reexport-variable/a/src/pkg/bridge.py",
  },
  {
    id: "python-wildcard-reexport-http-variable-write",
    name: "value",
    kind: "variable",
    family: "python",
    source: "semantic",
    usageKind: "write",
    root: "python-wildcard-reexport-variable/a/src",
    definitionPath: "python-wildcard-reexport-variable/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python-wildcard-reexport-variable/a/src/pkg/main.py",
    referenceLine: 6,
    referenceColumn: 1,
    forbiddenDefinitionPaths: [
      "python-wildcard-reexport-variable/b/src/pkg/shared.py",
      "python-wildcard-reexport-variable/b/src/pkg/http.py",
    ],
    forbiddenRetrievalPaths: [
      "python-wildcard-reexport-variable/b/src/pkg/shared.py",
      "python-wildcard-reexport-variable/b/src/pkg/http.py",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes:
      "http_value:python-wildcard-reexport-variable/a/src/pkg/bridge.py",
  },
  {
    id: "python-local-function-import",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-call/a/src",
    definitionPath: "python-call/a/src/pkg/helper.py",
    definitionLine: 1,
    referencePath: "python-call/a/src/pkg/main.py",
    referenceLine: 1,
    referenceColumn: 21,
    forbiddenDefinitionPaths: ["python-call/b/src/pkg/helper.py"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "load:python-call/a/src/pkg/helper.py",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-local-function-call",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "call",
    root: "python-call/a/src",
    definitionPath: "python-call/a/src/pkg/helper.py",
    definitionLine: 1,
    referencePath: "python-call/a/src/pkg/main.py",
    referenceLine: 3,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["python-call/b/src/pkg/helper.py"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "load:python-call/a/src/pkg/helper.py",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-editable-order-import",
    name: "Order",
    kind: "class",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-editable/services/api",
    definitionPath: "python-editable/services/api/src/acme_api/models/order.py",
    definitionLine: 1,
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    referenceLine: 1,
    referenceColumn: 35,
    forbiddenDefinitionPaths: [
      "python-editable/services/api/acme_api/models/order.py",
    ],
    forbiddenRetrievalPaths: [
      "python-editable/services/api/acme_api/models/order.py",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes:
      "Order:python-editable/services/api/src/acme_api/models/order.py",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-editable-money-import",
    name: "Money",
    kind: "class",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-editable/services/api",
    definitionPath: "python-editable/services/api/src/acme_common/money.py",
    definitionLine: 1,
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    referenceLine: 2,
    referenceColumn: 31,
    forbiddenDefinitionPaths: [
      "python-editable/services/api/acme_common/money.py",
    ],
    forbiddenRetrievalPaths: [
      "python-editable/services/api/acme_common/money.py",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes:
      "Money:python-editable/services/api/src/acme_common/money.py",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-editable-order-call",
    name: "Order",
    kind: "class",
    family: "python",
    source: "semantic",
    usageKind: "call",
    root: "python-editable/services/api",
    definitionPath: "python-editable/services/api/src/acme_api/models/order.py",
    definitionLine: 1,
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    referenceLine: 5,
    referenceColumn: 12,
    forbiddenDefinitionPaths: [
      "python-editable/services/api/acme_api/models/order.py",
    ],
    forbiddenRetrievalPaths: [
      "python-editable/services/api/acme_api/models/order.py",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes:
      "Order:python-editable/services/api/src/acme_api/models/order.py",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-editable-money-call",
    name: "Money",
    kind: "class",
    family: "python",
    source: "semantic",
    usageKind: "call",
    root: "python-editable/services/api",
    definitionPath: "python-editable/services/api/src/acme_common/money.py",
    definitionLine: 1,
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    referenceLine: 5,
    referenceColumn: 18,
    forbiddenDefinitionPaths: [
      "python-editable/services/api/acme_common/money.py",
    ],
    forbiddenRetrievalPaths: [
      "python-editable/services/api/acme_common/money.py",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes:
      "Money:python-editable/services/api/src/acme_common/money.py",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-local-function-call",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust/workspace/a",
    definitionPath: "rust/workspace/a/src/helper.rs",
    definitionLine: 1,
    referencePath: "rust/workspace/a/src/main.rs",
    referenceLine: 5,
    referenceColumn: 5,
    forbiddenDefinitionPaths: [
      "rust/workspace/a/src/alt.rs",
      "rust/workspace/src/helper.rs",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "helper::load",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-local-const-read",
    name: "LIMIT",
    kind: "const",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust/workspace/a",
    definitionPath: "rust/workspace/a/src/helper.rs",
    definitionLine: 5,
    referencePath: "rust/workspace/a/src/main.rs",
    referenceLine: 9,
    referenceColumn: 5,
    forbiddenDefinitionPaths: [
      "rust/workspace/a/src/alt.rs",
      "rust/workspace/src/helper.rs",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "helper::LIMIT",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-imported-function-import",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-imported/a",
    definitionPath: "rust-imported/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-imported/a/src/main.rs",
    referenceLine: 3,
    referenceColumn: 21,
    forbiddenDefinitionPaths: ["rust-imported/b/src/config.rs"],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "normalize_limit",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-imported-function-read",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-imported/a",
    definitionPath: "rust-imported/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-imported/a/src/main.rs",
    referenceLine: 6,
    referenceColumn: 19,
    forbiddenDefinitionPaths: ["rust-imported/b/src/config.rs"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "normalize_limit:crate::config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-imported-function-call",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-imported/a",
    definitionPath: "rust-imported/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-imported/a/src/main.rs",
    referenceLine: 10,
    referenceColumn: 37,
    forbiddenDefinitionPaths: ["rust-imported/b/src/config.rs"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "normalize_limit:crate::config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-imported-variable-import",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-imported/a",
    definitionPath: "rust-imported/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-imported/a/src/main.rs",
    referenceLine: 3,
    referenceColumn: 38,
    forbiddenDefinitionPaths: ["rust-imported/b/src/config.rs"],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "LIMIT",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-imported-variable-read",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-imported/a",
    definitionPath: "rust-imported/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-imported/a/src/main.rs",
    referenceLine: 8,
    referenceColumn: 29,
    forbiddenDefinitionPaths: ["rust-imported/b/src/config.rs"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "LIMIT:crate::config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-imported-variable-write",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "write",
    root: "rust-imported/a",
    definitionPath: "rust-imported/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-imported/a/src/main.rs",
    referenceLine: 9,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["rust-imported/b/src/config.rs"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "LIMIT:crate::config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-qualified-reexport-shared-import",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-qualified-reexport/a",
    definitionPath: "rust-qualified-reexport/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust-qualified-reexport/a/src/bridge.rs",
    referenceLine: 1,
    referenceColumn: 39,
    forbiddenDefinitionPaths: [
      "rust-qualified-reexport/b/src/shared.rs",
      "rust-qualified-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "shared_load",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-qualified-reexport-http-import",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-qualified-reexport/a",
    definitionPath: "rust-qualified-reexport/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust-qualified-reexport/a/src/bridge.rs",
    referenceLine: 2,
    referenceColumn: 37,
    forbiddenDefinitionPaths: [
      "rust-qualified-reexport/b/src/shared.rs",
      "rust-qualified-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "http_load",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-qualified-reexport-shared-call",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-qualified-reexport/a",
    definitionPath: "rust-qualified-reexport/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust-qualified-reexport/a/src/main.rs",
    referenceLine: 6,
    referenceColumn: 16,
    forbiddenDefinitionPaths: [
      "rust-qualified-reexport/b/src/shared.rs",
      "rust-qualified-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "bridge::shared_load",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-qualified-reexport-http-call",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-qualified-reexport/a",
    definitionPath: "rust-qualified-reexport/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust-qualified-reexport/a/src/main.rs",
    referenceLine: 7,
    referenceColumn: 17,
    forbiddenDefinitionPaths: [
      "rust-qualified-reexport/b/src/shared.rs",
      "rust-qualified-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "bridge::http_load",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-imported-reexport-shared-call",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-imported-reexport/a",
    definitionPath: "rust-imported-reexport/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust-imported-reexport/a/src/main.rs",
    referenceLine: 9,
    referenceColumn: 16,
    forbiddenDefinitionPaths: [
      "rust-imported-reexport/b/src/shared.rs",
      "rust-imported-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "shared_load:crate::bridge",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-imported-reexport-http-call",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-imported-reexport/a",
    definitionPath: "rust-imported-reexport/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust-imported-reexport/a/src/main.rs",
    referenceLine: 10,
    referenceColumn: 17,
    forbiddenDefinitionPaths: [
      "rust-imported-reexport/b/src/shared.rs",
      "rust-imported-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "http_load:crate::bridge",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-imported-namespace-reexport-shared-import",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-imported-namespace-reexport/a",
    definitionPath: "rust-imported-namespace-reexport/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust-imported-namespace-reexport/a/src/nested/bridge.rs",
    referenceLine: 1,
    referenceColumn: 39,
    forbiddenDefinitionPaths: [
      "rust-imported-namespace-reexport/b/src/shared.rs",
      "rust-imported-namespace-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "shared_load",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-imported-namespace-reexport-http-import",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-imported-namespace-reexport/a",
    definitionPath: "rust-imported-namespace-reexport/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust-imported-namespace-reexport/a/src/nested/bridge.rs",
    referenceLine: 2,
    referenceColumn: 37,
    forbiddenDefinitionPaths: [
      "rust-imported-namespace-reexport/b/src/shared.rs",
      "rust-imported-namespace-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "http_load",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-imported-namespace-reexport-shared-call",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-imported-namespace-reexport/a",
    definitionPath: "rust-imported-namespace-reexport/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust-imported-namespace-reexport/a/src/nested/consumer.rs",
    referenceLine: 4,
    referenceColumn: 5,
    forbiddenDefinitionPaths: [
      "rust-imported-namespace-reexport/b/src/shared.rs",
      "rust-imported-namespace-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "bridge::shared_load",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-imported-namespace-reexport-http-call",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-imported-namespace-reexport/a",
    definitionPath: "rust-imported-namespace-reexport/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust-imported-namespace-reexport/a/src/nested/consumer.rs",
    referenceLine: 4,
    referenceColumn: 29,
    forbiddenDefinitionPaths: [
      "rust-imported-namespace-reexport/b/src/shared.rs",
      "rust-imported-namespace-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "bridge::http_load",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-wildcard-reexport-shared-import",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-wildcard-reexport/a",
    definitionPath: "rust-wildcard-reexport/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust-wildcard-reexport/a/src/main.rs",
    referenceLine: 5,
    referenceColumn: 1,
    forbiddenDefinitionPaths: [
      "rust-wildcard-reexport/b/src/shared.rs",
      "rust-wildcard-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "shared_load:crate::bridge",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-wildcard-reexport-http-import",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-wildcard-reexport/a",
    definitionPath: "rust-wildcard-reexport/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust-wildcard-reexport/a/src/main.rs",
    referenceLine: 5,
    referenceColumn: 1,
    forbiddenDefinitionPaths: [
      "rust-wildcard-reexport/b/src/shared.rs",
      "rust-wildcard-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "http_load:crate::bridge",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-wildcard-reexport-shared-read",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-wildcard-reexport/a",
    definitionPath: "rust-wildcard-reexport/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust-wildcard-reexport/a/src/main.rs",
    referenceLine: 8,
    referenceColumn: 16,
    forbiddenDefinitionPaths: [
      "rust-wildcard-reexport/b/src/shared.rs",
      "rust-wildcard-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "shared_load:crate::bridge",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-wildcard-reexport-http-read",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-wildcard-reexport/a",
    definitionPath: "rust-wildcard-reexport/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust-wildcard-reexport/a/src/main.rs",
    referenceLine: 9,
    referenceColumn: 17,
    forbiddenDefinitionPaths: [
      "rust-wildcard-reexport/b/src/shared.rs",
      "rust-wildcard-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "http_load:crate::bridge",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-wildcard-reexport-shared-call",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-wildcard-reexport/a",
    definitionPath: "rust-wildcard-reexport/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust-wildcard-reexport/a/src/main.rs",
    referenceLine: 14,
    referenceColumn: 16,
    forbiddenDefinitionPaths: [
      "rust-wildcard-reexport/b/src/shared.rs",
      "rust-wildcard-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "shared_load:crate::bridge",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-wildcard-reexport-http-call",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-wildcard-reexport/a",
    definitionPath: "rust-wildcard-reexport/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust-wildcard-reexport/a/src/main.rs",
    referenceLine: 15,
    referenceColumn: 17,
    forbiddenDefinitionPaths: [
      "rust-wildcard-reexport/b/src/shared.rs",
      "rust-wildcard-reexport/b/src/http.rs",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "http_load:crate::bridge",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-wildcard-reexport-shared-variable-import",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-wildcard-reexport-var/a",
    definitionPath: "rust-wildcard-reexport-var/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust-wildcard-reexport-var/a/src/main.rs",
    referenceLine: 5,
    referenceColumn: 1,
    forbiddenDefinitionPaths: [
      "rust-wildcard-reexport-var/b/src/shared.rs",
      "rust-wildcard-reexport-var/b/src/http.rs",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "shared_limit:crate::bridge",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-wildcard-reexport-http-variable-import",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-wildcard-reexport-var/a",
    definitionPath: "rust-wildcard-reexport-var/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust-wildcard-reexport-var/a/src/main.rs",
    referenceLine: 5,
    referenceColumn: 1,
    forbiddenDefinitionPaths: [
      "rust-wildcard-reexport-var/b/src/shared.rs",
      "rust-wildcard-reexport-var/b/src/http.rs",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "http_limit:crate::bridge",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-wildcard-reexport-shared-variable-read",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-wildcard-reexport-var/a",
    definitionPath: "rust-wildcard-reexport-var/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust-wildcard-reexport-var/a/src/main.rs",
    referenceLine: 9,
    referenceColumn: 20,
    forbiddenDefinitionPaths: [
      "rust-wildcard-reexport-var/b/src/shared.rs",
      "rust-wildcard-reexport-var/b/src/http.rs",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "shared_limit:crate::bridge",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-wildcard-reexport-http-variable-read",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-wildcard-reexport-var/a",
    definitionPath: "rust-wildcard-reexport-var/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust-wildcard-reexport-var/a/src/main.rs",
    referenceLine: 10,
    referenceColumn: 21,
    forbiddenDefinitionPaths: [
      "rust-wildcard-reexport-var/b/src/shared.rs",
      "rust-wildcard-reexport-var/b/src/http.rs",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "http_limit:crate::bridge",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-wildcard-reexport-shared-variable-write",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "write",
    root: "rust-wildcard-reexport-var/a",
    definitionPath: "rust-wildcard-reexport-var/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust-wildcard-reexport-var/a/src/main.rs",
    referenceLine: 11,
    referenceColumn: 9,
    forbiddenDefinitionPaths: [
      "rust-wildcard-reexport-var/b/src/shared.rs",
      "rust-wildcard-reexport-var/b/src/http.rs",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "shared_limit:crate::bridge",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-wildcard-reexport-http-variable-write",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "write",
    root: "rust-wildcard-reexport-var/a",
    definitionPath: "rust-wildcard-reexport-var/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust-wildcard-reexport-var/a/src/main.rs",
    referenceLine: 12,
    referenceColumn: 9,
    forbiddenDefinitionPaths: [
      "rust-wildcard-reexport-var/b/src/shared.rs",
      "rust-wildcard-reexport-var/b/src/http.rs",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "http_limit:crate::bridge",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-direct-wildcard-function-import",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-direct-wildcard/a",
    definitionPath: "rust-direct-wildcard/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-direct-wildcard/a/src/main.rs",
    referenceLine: 4,
    referenceColumn: 1,
    forbiddenDefinitionPaths: ["rust-direct-wildcard/b/src/config.rs"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "normalize_limit:crate::api",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-direct-wildcard-function-read",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-direct-wildcard/a",
    definitionPath: "rust-direct-wildcard/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-direct-wildcard/a/src/main.rs",
    referenceLine: 7,
    referenceColumn: 19,
    forbiddenDefinitionPaths: ["rust-direct-wildcard/b/src/config.rs"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "normalize_limit:crate::api",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-direct-wildcard-function-call",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-direct-wildcard/a",
    definitionPath: "rust-direct-wildcard/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-direct-wildcard/a/src/main.rs",
    referenceLine: 11,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["rust-direct-wildcard/b/src/config.rs"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "normalize_limit:crate::api",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-direct-wildcard-variable-import",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-direct-wildcard/a",
    definitionPath: "rust-direct-wildcard/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-direct-wildcard/a/src/main.rs",
    referenceLine: 4,
    referenceColumn: 1,
    forbiddenDefinitionPaths: ["rust-direct-wildcard/b/src/config.rs"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "LIMIT:crate::api",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-direct-wildcard-variable-read",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-direct-wildcard/a",
    definitionPath: "rust-direct-wildcard/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-direct-wildcard/a/src/main.rs",
    referenceLine: 9,
    referenceColumn: 29,
    forbiddenDefinitionPaths: ["rust-direct-wildcard/b/src/config.rs"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "LIMIT:crate::api",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-direct-wildcard-variable-write",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "write",
    root: "rust-direct-wildcard/a",
    definitionPath: "rust-direct-wildcard/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-direct-wildcard/a/src/main.rs",
    referenceLine: 10,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["rust-direct-wildcard/b/src/config.rs"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "LIMIT:crate::api",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-direct-namespace-function-import",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-direct-namespace/a",
    definitionPath: "rust-direct-namespace/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-direct-namespace/a/src/main.rs",
    referenceLine: 3,
    referenceColumn: 22,
    forbiddenDefinitionPaths: ["rust-direct-namespace/b/src/config.rs"],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "cfg",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-direct-namespace-function-read",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-direct-namespace/a",
    definitionPath: "rust-direct-namespace/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-direct-namespace/a/src/main.rs",
    referenceLine: 6,
    referenceColumn: 19,
    forbiddenDefinitionPaths: ["rust-direct-namespace/b/src/config.rs"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg::normalize_limit",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-direct-namespace-function-call",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-direct-namespace/a",
    definitionPath: "rust-direct-namespace/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-direct-namespace/a/src/main.rs",
    referenceLine: 10,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["rust-direct-namespace/b/src/config.rs"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg::normalize_limit",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-direct-namespace-variable-import",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-direct-namespace/a",
    definitionPath: "rust-direct-namespace/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-direct-namespace/a/src/main.rs",
    referenceLine: 3,
    referenceColumn: 22,
    forbiddenDefinitionPaths: ["rust-direct-namespace/b/src/config.rs"],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "cfg",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-direct-namespace-variable-read",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-direct-namespace/a",
    definitionPath: "rust-direct-namespace/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-direct-namespace/a/src/main.rs",
    referenceLine: 8,
    referenceColumn: 29,
    forbiddenDefinitionPaths: ["rust-direct-namespace/b/src/config.rs"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg::LIMIT",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-direct-namespace-variable-write",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "write",
    root: "rust-direct-namespace/a",
    definitionPath: "rust-direct-namespace/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-direct-namespace/a/src/main.rs",
    referenceLine: 9,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["rust-direct-namespace/b/src/config.rs"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg::LIMIT",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-reexport-namespace-function-import",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-reexport-namespace/a",
    definitionPath: "rust-reexport-namespace/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-reexport-namespace/a/src/main.rs",
    referenceLine: 4,
    referenceColumn: 17,
    forbiddenDefinitionPaths: ["rust-reexport-namespace/b/src/config.rs"],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "cfg",
    expectedAggregationMode: "single-definition",
    skipDefinitionScopedToolNarrowing: true,
  },
  {
    id: "rust-reexport-namespace-function-read",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-reexport-namespace/a",
    definitionPath: "rust-reexport-namespace/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-reexport-namespace/a/src/main.rs",
    referenceLine: 7,
    referenceColumn: 19,
    forbiddenDefinitionPaths: ["rust-reexport-namespace/b/src/config.rs"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg::normalize_limit",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-reexport-namespace-function-call",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-reexport-namespace/a",
    definitionPath: "rust-reexport-namespace/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-reexport-namespace/a/src/main.rs",
    referenceLine: 11,
    referenceColumn: 37,
    forbiddenDefinitionPaths: ["rust-reexport-namespace/b/src/config.rs"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg::normalize_limit",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-reexport-namespace-variable-import",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-reexport-namespace/a",
    definitionPath: "rust-reexport-namespace/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-reexport-namespace/a/src/main.rs",
    referenceLine: 4,
    referenceColumn: 17,
    forbiddenDefinitionPaths: ["rust-reexport-namespace/b/src/config.rs"],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "cfg",
    requireResolutionOccurrenceIsolation: true,
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-reexport-namespace-variable-read",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-reexport-namespace/a",
    definitionPath: "rust-reexport-namespace/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-reexport-namespace/a/src/main.rs",
    referenceLine: 9,
    referenceColumn: 29,
    forbiddenDefinitionPaths: ["rust-reexport-namespace/b/src/config.rs"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg::LIMIT",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-reexport-namespace-variable-write",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "write",
    root: "rust-reexport-namespace/a",
    definitionPath: "rust-reexport-namespace/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-reexport-namespace/a/src/main.rs",
    referenceLine: 10,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["rust-reexport-namespace/b/src/config.rs"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg::LIMIT",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-brace-namespace-function-import",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-brace-namespace/a",
    definitionPath: "rust-brace-namespace/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-brace-namespace/a/src/main.rs",
    referenceLine: 3,
    referenceColumn: 29,
    forbiddenDefinitionPaths: ["rust-brace-namespace/b/src/config.rs"],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "cfg",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-brace-namespace-function-read",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-brace-namespace/a",
    definitionPath: "rust-brace-namespace/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-brace-namespace/a/src/main.rs",
    referenceLine: 6,
    referenceColumn: 19,
    forbiddenDefinitionPaths: ["rust-brace-namespace/b/src/config.rs"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg::normalize_limit",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-brace-namespace-function-call",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-brace-namespace/a",
    definitionPath: "rust-brace-namespace/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-brace-namespace/a/src/main.rs",
    referenceLine: 10,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["rust-brace-namespace/b/src/config.rs"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg::normalize_limit",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-brace-namespace-variable-import",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-brace-namespace/a",
    definitionPath: "rust-brace-namespace/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-brace-namespace/a/src/main.rs",
    referenceLine: 3,
    referenceColumn: 29,
    forbiddenDefinitionPaths: ["rust-brace-namespace/b/src/config.rs"],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "cfg",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-brace-namespace-variable-read",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-brace-namespace/a",
    definitionPath: "rust-brace-namespace/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-brace-namespace/a/src/main.rs",
    referenceLine: 8,
    referenceColumn: 29,
    forbiddenDefinitionPaths: ["rust-brace-namespace/b/src/config.rs"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg::LIMIT",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-brace-namespace-variable-write",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "write",
    root: "rust-brace-namespace/a",
    definitionPath: "rust-brace-namespace/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-brace-namespace/a/src/main.rs",
    referenceLine: 9,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["rust-brace-namespace/b/src/config.rs"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg::LIMIT",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-brace-direct-reexport-function-read",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-brace-direct-reexport/a",
    definitionPath: "rust-brace-direct-reexport/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-brace-direct-reexport/a/src/main.rs",
    referenceLine: 7,
    referenceColumn: 19,
    forbiddenDefinitionPaths: ["rust-brace-direct-reexport/b/src/config.rs"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "normalize_limit:crate::api",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-brace-direct-reexport-function-call",
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-brace-direct-reexport/a",
    definitionPath: "rust-brace-direct-reexport/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-brace-direct-reexport/a/src/main.rs",
    referenceLine: 11,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["rust-brace-direct-reexport/b/src/config.rs"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "normalize_limit:crate::api",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-brace-direct-reexport-variable-read",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "read",
    root: "rust-brace-direct-reexport/a",
    definitionPath: "rust-brace-direct-reexport/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-brace-direct-reexport/a/src/main.rs",
    referenceLine: 9,
    referenceColumn: 29,
    forbiddenDefinitionPaths: ["rust-brace-direct-reexport/b/src/config.rs"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "LIMIT:crate::api",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-brace-direct-reexport-variable-write",
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    source: "semantic",
    usageKind: "write",
    root: "rust-brace-direct-reexport/a",
    definitionPath: "rust-brace-direct-reexport/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-brace-direct-reexport/a/src/main.rs",
    referenceLine: 10,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["rust-brace-direct-reexport/b/src/config.rs"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "LIMIT:crate::api",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-alias-shared-import",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-alias/a",
    definitionPath: "rust-alias/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust-alias/a/src/main.rs",
    referenceLine: 4,
    referenceColumn: 22,
    forbiddenDefinitionPaths: [
      "rust-alias/b/src/shared.rs",
      "rust-alias/b/src/http.rs",
    ],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "shared_cfg",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-alias-http-import",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "import",
    root: "rust-alias/a",
    definitionPath: "rust-alias/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust-alias/a/src/main.rs",
    referenceLine: 5,
    referenceColumn: 20,
    forbiddenDefinitionPaths: [
      "rust-alias/b/src/shared.rs",
      "rust-alias/b/src/http.rs",
    ],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "http_cfg",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-alias-shared-call",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-alias/a",
    definitionPath: "rust-alias/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust-alias/a/src/main.rs",
    referenceLine: 8,
    referenceColumn: 16,
    forbiddenDefinitionPaths: [
      "rust-alias/b/src/shared.rs",
      "rust-alias/b/src/http.rs",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "shared_cfg",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "rust-alias-http-call",
    name: "load",
    kind: "function",
    family: "rust",
    source: "semantic",
    usageKind: "call",
    root: "rust-alias/a",
    definitionPath: "rust-alias/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust-alias/a/src/main.rs",
    referenceLine: 9,
    referenceColumn: 17,
    forbiddenDefinitionPaths: [
      "rust-alias/b/src/shared.rs",
      "rust-alias/b/src/http.rs",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "http_cfg",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "go-alias-config-import",
    name: "Limit",
    kind: "variable",
    family: "go",
    source: "semantic",
    usageKind: "import",
    root: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 4,
    referenceColumn: 2,
    forbiddenDefinitionPaths: [
      "go/b/src/config/limit.go",
      "go/b/src/alt/limit.go",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "cfg:config",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "go-module-path-import-fact-import",
    name: "Load",
    kind: "function",
    family: "go",
    source: "text",
    usageKind: "import",
    root: "services/go-api",
    definitionPath: "services/go-api/internal/config/load.go",
    definitionLine: 3,
    referencePath: "services/go-api/cmd/server/main.go",
    referenceLine: 4,
    referenceColumn: 3,
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-module-path-root-score-import",
    name: "Load",
    kind: "function",
    family: "go",
    source: "text",
    usageKind: "import",
    root: "go-root-score/services/go-api",
    definitionPath: "go-root-score/services/go-api/internal/config/load.go",
    definitionLine: 3,
    referencePath: "go-root-score/services/go-api/cmd/server/main.go",
    referenceLine: 4,
    referenceColumn: 3,
    forbiddenDefinitionPaths: ["go-root-score/internal/config/load.go"],
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-module-path-root-score-call",
    name: "Load",
    kind: "function",
    family: "go",
    source: "text",
    usageKind: "call",
    root: "go-root-score/services/go-api",
    definitionPath: "go-root-score/services/go-api/internal/config/load.go",
    definitionLine: 3,
    referencePath: "go-root-score/services/go-api/cmd/server/main.go",
    referenceLine: 9,
    referenceColumn: 13,
    forbiddenDefinitionPaths: ["go-root-score/internal/config/load.go"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-root-ambiguity-import",
    name: "Load",
    kind: "function",
    family: "go",
    source: "semantic",
    usageKind: "import",
    root: "go-root-ambiguity/a/src",
    definitionPath: "go-root-ambiguity/a/src/config/load.go",
    definitionLine: 3,
    referencePath: "go-root-ambiguity/a/src/app/runner.go",
    referenceLine: 4,
    referenceColumn: 2,
    forbiddenDefinitionPaths: ["go-root-ambiguity/b/src/config/load.go"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "cfg:config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-root-ambiguity-read",
    name: "Load",
    kind: "function",
    family: "go",
    source: "semantic",
    usageKind: "read",
    root: "go-root-ambiguity/a/src",
    definitionPath: "go-root-ambiguity/a/src/config/load.go",
    definitionLine: 3,
    referencePath: "go-root-ambiguity/a/src/app/runner.go",
    referenceLine: 8,
    referenceColumn: 15,
    forbiddenDefinitionPaths: ["go-root-ambiguity/b/src/config/load.go"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-root-ambiguity-call",
    name: "Load",
    kind: "function",
    family: "go",
    source: "semantic",
    usageKind: "call",
    root: "go-root-ambiguity/a/src",
    definitionPath: "go-root-ambiguity/a/src/config/load.go",
    definitionLine: 3,
    referencePath: "go-root-ambiguity/a/src/app/runner.go",
    referenceLine: 11,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["go-root-ambiguity/b/src/config/load.go"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-root-ambiguity-over-limit-import",
    name: "Load",
    kind: "function",
    family: "go",
    source: "semantic",
    usageKind: "import",
    root: "go-root-ambiguity-over-limit/a/src",
    definitionPath: "go-root-ambiguity-over-limit/a/src/config/load.go",
    definitionLine: 3,
    referencePath: "go-root-ambiguity-over-limit/a/src/app/runner.go",
    referenceLine: 4,
    referenceColumn: 2,
    forbiddenDefinitionPaths: [
      "go-root-ambiguity-over-limit/b/src/config/load.go",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "cfg:config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-root-ambiguity-over-limit-read",
    name: "Load",
    kind: "function",
    family: "go",
    source: "semantic",
    usageKind: "read",
    root: "go-root-ambiguity-over-limit/a/src",
    definitionPath: "go-root-ambiguity-over-limit/a/src/config/load.go",
    definitionLine: 3,
    referencePath: "go-root-ambiguity-over-limit/a/src/app/runner.go",
    referenceLine: 8,
    referenceColumn: 15,
    forbiddenDefinitionPaths: [
      "go-root-ambiguity-over-limit/b/src/config/load.go",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-root-ambiguity-over-limit-call",
    name: "Load",
    kind: "function",
    family: "go",
    source: "semantic",
    usageKind: "call",
    root: "go-root-ambiguity-over-limit/a/src",
    definitionPath: "go-root-ambiguity-over-limit/a/src/config/load.go",
    definitionLine: 3,
    referencePath: "go-root-ambiguity-over-limit/a/src/app/runner.go",
    referenceLine: 11,
    referenceColumn: 9,
    forbiddenDefinitionPaths: [
      "go-root-ambiguity-over-limit/b/src/config/load.go",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-maven-multi-module-money-import",
    name: "Money",
    kind: "class",
    family: "java",
    source: "semantic",
    usageKind: "import",
    root: "java-maven/services/billing",
    definitionPath: "java-maven/services/billing/src/main/java/com/acme/shared/Money.java",
    definitionLine: 3,
    referencePath: "java-maven/services/billing/src/main/java/com/acme/billing/BillingService.java",
    referenceLine: 3,
    referenceColumn: 24,
    forbiddenDefinitionPaths: [
      "java-maven/libs/shared/src/main/java/com/acme/shared/Money.java",
    ],
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-maven-multi-module-money-new",
    name: "Money",
    kind: "class",
    family: "java",
    source: "semantic",
    usageKind: "new",
    root: "java-maven/services/billing",
    definitionPath: "java-maven/services/billing/src/main/java/com/acme/shared/Money.java",
    definitionLine: 3,
    referencePath: "java-maven/services/billing/src/main/java/com/acme/billing/BillingService.java",
    referenceLine: 6,
    referenceColumn: 35,
    forbiddenDefinitionPaths: [
      "java-maven/libs/shared/src/main/java/com/acme/shared/Money.java",
    ],
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-gradle-multi-module-clockutil-import",
    name: "ClockUtil",
    kind: "class",
    family: "java",
    source: "semantic",
    usageKind: "import",
    root: "java-gradle/services/orders",
    definitionPath:
      "java-gradle/services/orders/src/main/java/com/acme/common/ClockUtil.java",
    definitionLine: 3,
    referencePath:
      "java-gradle/services/orders/src/main/java/com/acme/orders/OrderService.java",
    referenceLine: 3,
    referenceColumn: 24,
    forbiddenDefinitionPaths: [
      "java-gradle/libs/common/src/main/java/com/acme/common/ClockUtil.java",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.acme.common.ClockUtil",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-gradle-multi-module-read-call",
    name: "read",
    kind: "function",
    family: "java",
    source: "text",
    usageKind: "call",
    root: "java-gradle/services/orders",
    definitionPath:
      "java-gradle/services/orders/src/main/java/com/acme/common/ClockUtil.java",
    definitionLine: 5,
    referencePath:
      "java-gradle/services/orders/src/main/java/com/acme/orders/OrderService.java",
    referenceLine: 7,
    referenceColumn: 22,
    forbiddenDefinitionPaths: [
      "java-gradle/libs/common/src/main/java/com/acme/common/ClockUtil.java",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "ClockUtil.read",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-gradle-multi-module-size-read",
    name: "SIZE",
    kind: "variable",
    family: "java",
    source: "text",
    usageKind: "read",
    root: "java-gradle/services/orders",
    definitionPath:
      "java-gradle/services/orders/src/main/java/com/acme/common/ClockUtil.java",
    definitionLine: 4,
    referencePath:
      "java-gradle/services/orders/src/main/java/com/acme/orders/OrderService.java",
    referenceLine: 7,
    referenceColumn: 41,
    forbiddenDefinitionPaths: [
      "java-gradle/libs/common/src/main/java/com/acme/common/ClockUtil.java",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "ClockUtil.SIZE",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-gradle-multi-module-size-write",
    name: "SIZE",
    kind: "variable",
    family: "java",
    source: "text",
    usageKind: "write",
    root: "java-gradle/services/orders",
    definitionPath:
      "java-gradle/services/orders/src/main/java/com/acme/common/ClockUtil.java",
    definitionLine: 4,
    referencePath:
      "java-gradle/services/orders/src/main/java/com/acme/orders/OrderService.java",
    referenceLine: 11,
    referenceColumn: 15,
    forbiddenDefinitionPaths: [
      "java-gradle/libs/common/src/main/java/com/acme/common/ClockUtil.java",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "ClockUtil.SIZE",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-alias-config-read",
    name: "Limit",
    kind: "variable",
    family: "go",
    source: "semantic",
    usageKind: "read",
    root: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 9,
    referenceColumn: 9,
    forbiddenDefinitionPaths: [
      "go/b/src/config/limit.go",
      "go/b/src/alt/limit.go",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "go-alias-config-write",
    name: "Limit",
    kind: "variable",
    family: "go",
    source: "semantic",
    usageKind: "write",
    root: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 13,
    referenceColumn: 2,
    forbiddenDefinitionPaths: [
      "go/b/src/config/limit.go",
      "go/b/src/alt/limit.go",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "go-alias-alt-import",
    name: "Limit",
    kind: "variable",
    family: "go",
    source: "semantic",
    usageKind: "import",
    root: "go/a/src",
    definitionPath: "go/a/src/alt/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 5,
    referenceColumn: 2,
    forbiddenDefinitionPaths: [
      "go/b/src/config/limit.go",
      "go/b/src/alt/limit.go",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "altcfg:alt",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "go-alias-alt-read",
    name: "Limit",
    kind: "variable",
    family: "go",
    source: "semantic",
    usageKind: "read",
    root: "go/a/src",
    definitionPath: "go/a/src/alt/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 9,
    referenceColumn: 21,
    forbiddenDefinitionPaths: [
      "go/b/src/config/limit.go",
      "go/b/src/alt/limit.go",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "altcfg",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "go-alias-alt-write",
    name: "Limit",
    kind: "variable",
    family: "go",
    source: "semantic",
    usageKind: "write",
    root: "go/a/src",
    definitionPath: "go/a/src/alt/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 14,
    referenceColumn: 2,
    forbiddenDefinitionPaths: [
      "go/b/src/config/limit.go",
      "go/b/src/alt/limit.go",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "altcfg",
    expectedAggregationMode: "same-root-multi-definition",
  },
  {
    id: "go-dot-import-variable-import",
    name: "Limit",
    kind: "variable",
    family: "go",
    source: "semantic",
    usageKind: "import",
    root: "go-dot/a/src",
    definitionPath: "go-dot/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go-dot/a/src/app/runner.go",
    referenceLine: 3,
    referenceColumn: 11,
    forbiddenDefinitionPaths: ["go-dot/b/src/config/limit.go"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: ".:config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-dot-import-variable-read",
    name: "Limit",
    kind: "variable",
    family: "go",
    source: "semantic",
    usageKind: "read",
    root: "go-dot/a/src",
    definitionPath: "go-dot/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go-dot/a/src/app/runner.go",
    referenceLine: 6,
    referenceColumn: 13,
    forbiddenDefinitionPaths: ["go-dot/b/src/config/limit.go"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: ".:config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-dot-import-variable-write",
    name: "Limit",
    kind: "variable",
    family: "go",
    source: "semantic",
    usageKind: "write",
    root: "go-dot/a/src",
    definitionPath: "go-dot/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go-dot/a/src/app/runner.go",
    referenceLine: 7,
    referenceColumn: 2,
    forbiddenDefinitionPaths: ["go-dot/b/src/config/limit.go"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: ".:config",
    expectedAggregationMode: "single-definition",
  },
  {
    name: "Load",
    kind: "function",
    family: "go",
    source: "semantic",
    usageKind: "import",
    root: "go-dot/a/src",
    definitionPath: "go-dot/a/src/config/load.go",
    definitionLine: 3,
    referencePath: "go-dot/a/src/app/blank.go",
    referenceLine: 3,
    referenceColumn: 8,
    forbiddenDefinitionPaths: ["go-dot/b/src/config/load.go"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "_:config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-same-package-function-call",
    name: "load",
    kind: "function",
    family: "go",
    source: "semantic",
    usageKind: "call",
    root: "go-local/a/src",
    definitionPath: "go-local/a/src/app/helper.go",
    definitionLine: 3,
    referencePath: "go-local/a/src/app/runner.go",
    referenceLine: 4,
    referenceColumn: 12,
    forbiddenDefinitionPaths: [
      "go-local/a/src/other/helper.go",
      "go-local/b/src/app/helper.go",
    ],
    expectedResolutionKind: "same-package",
    expectedResolutionDetailIncludes: "app",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-module-path-import-fact-call",
    name: "Load",
    kind: "function",
    family: "go",
    source: "text",
    usageKind: "call",
    root: "services/go-api",
    definitionPath: "services/go-api/internal/config/load.go",
    definitionLine: 3,
    referencePath: "services/go-api/cmd/server/main.go",
    referenceLine: 9,
    referenceColumn: 13,
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-same-package-variable-read",
    name: "Limit",
    kind: "variable",
    family: "go",
    source: "semantic",
    usageKind: "read",
    root: "go-local-var/a/src",
    definitionPath: "go-local-var/a/src/app/state.go",
    definitionLine: 3,
    referencePath: "go-local-var/a/src/app/reader.go",
    referenceLine: 4,
    referenceColumn: 12,
    forbiddenDefinitionPaths: [
      "go-local-var/a/src/other/state.go",
      "go-local-var/b/src/app/state.go",
    ],
    expectedResolutionKind: "same-package",
    expectedResolutionDetailIncludes: "app",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-same-package-variable-write",
    name: "Limit",
    kind: "variable",
    family: "go",
    source: "semantic",
    usageKind: "write",
    root: "go-local-var/a/src",
    definitionPath: "go-local-var/a/src/app/state.go",
    definitionLine: 3,
    referencePath: "go-local-var/a/src/app/writer.go",
    referenceLine: 4,
    referenceColumn: 5,
    forbiddenDefinitionPaths: [
      "go-local-var/a/src/other/state.go",
      "go-local-var/b/src/app/state.go",
    ],
    expectedResolutionKind: "same-package",
    expectedResolutionDetailIncludes: "app",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-path-scoped-class-read",
    name: "Formatter",
    kind: "class",
    family: "java",
    source: "semantic",
    usageKind: "read",
    root: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    referenceLine: 4,
    referenceColumn: 17,
    forbiddenDefinitionPaths: [
      "java/a/src/com/example/http/Formatter.java",
      "java/b/src/com/example/shared/Formatter.java",
    ],
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-path-scoped-base-extends",
    name: "Base",
    kind: "class",
    family: "java",
    source: "semantic",
    usageKind: "extends",
    root: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Base.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/TypeConsumer.java",
    referenceLine: 3,
    referenceColumn: 41,
    forbiddenDefinitionPaths: ["java/b/src/com/example/shared/Base.java"],
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-path-scoped-contract-implements",
    name: "Contract",
    kind: "interface",
    family: "java",
    source: "semantic",
    usageKind: "implements",
    root: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Contract.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/TypeConsumer.java",
    referenceLine: 3,
    referenceColumn: 57,
    forbiddenDefinitionPaths: ["java/b/src/com/example/shared/Contract.java"],
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-path-scoped-class-new",
    name: "Formatter",
    kind: "class",
    family: "java",
    source: "semantic",
    usageKind: "new",
    root: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/TypeConsumer.java",
    referenceLine: 4,
    referenceColumn: 43,
    forbiddenDefinitionPaths: [
      "java/a/src/com/example/http/Formatter.java",
      "java/b/src/com/example/shared/Formatter.java",
    ],
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-qualified-class-read",
    name: "Formatter",
    kind: "class",
    family: "java",
    source: "text",
    usageKind: "read",
    root: "java-qualified/a/src/com/example",
    definitionPath: "java-qualified/a/src/com/example/http/Formatter.java",
    definitionLine: 3,
    referencePath: "java-qualified/a/src/com/example/app/MixedMain.java",
    referenceLine: 4,
    referenceColumn: 34,
    expectedAggregationMode: "same-root-multi-definition",
    forbiddenDefinitionPaths: [
      "java-qualified/b/src/com/example/shared/Formatter.java",
      "java-qualified/b/src/com/example/http/Formatter.java",
    ],
  },
  {
    id: "java-qualified-class-new",
    name: "Formatter",
    kind: "class",
    family: "java",
    source: "text",
    usageKind: "new",
    root: "java-qualified/a/src/com/example",
    definitionPath: "java-qualified/a/src/com/example/shared/Formatter.java",
    definitionLine: 3,
    referencePath: "java-qualified/a/src/com/example/app/MixedMain.java",
    referenceLine: 11,
    referenceColumn: 35,
    expectedAggregationMode: "same-root-multi-definition",
    forbiddenDefinitionPaths: [
      "java-qualified/b/src/com/example/shared/Formatter.java",
      "java-qualified/b/src/com/example/http/Formatter.java",
    ],
  },
  {
    id: "java-fully-qualified-class-read",
    name: "BudgetService",
    kind: "class",
    family: "java",
    source: "text",
    usageKind: "read",
    root: "java-fully-qualified/a/src/com/example",
    definitionPath: "java-fully-qualified/a/src/com/example/api/BudgetService.java",
    definitionLine: 3,
    referencePath: "java-fully-qualified/a/src/com/example/app/Main.java",
    referenceLine: 4,
    referenceColumn: 33,
    forbiddenDefinitionPaths: [
      "java-fully-qualified/b/src/com/example/api/BudgetService.java",
    ],
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-fully-qualified-class-new",
    name: "BudgetService",
    kind: "class",
    family: "java",
    source: "text",
    usageKind: "new",
    root: "java-fully-qualified/a/src/com/example",
    definitionPath: "java-fully-qualified/a/src/com/example/api/BudgetService.java",
    definitionLine: 3,
    referencePath: "java-fully-qualified/a/src/com/example/app/Main.java",
    referenceLine: 11,
    referenceColumn: 32,
    forbiddenDefinitionPaths: [
      "java-fully-qualified/b/src/com/example/api/BudgetService.java",
    ],
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-fully-qualified-base-extends",
    name: "Base",
    kind: "class",
    family: "java",
    source: "text",
    usageKind: "extends",
    root: "java-fully-qualified/a/src/com/example",
    definitionPath: "java-fully-qualified/a/src/com/example/api/Base.java",
    definitionLine: 3,
    referencePath: "java-fully-qualified/a/src/com/example/app/Demo.java",
    referenceLine: 3,
    referenceColumn: 43,
    forbiddenDefinitionPaths: ["java-fully-qualified/b/src/com/example/api/Base.java"],
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-fully-qualified-contract-implements",
    name: "Contract",
    kind: "interface",
    family: "java",
    source: "text",
    usageKind: "implements",
    root: "java-fully-qualified/a/src/com/example",
    definitionPath: "java-fully-qualified/a/src/com/example/api/Contract.java",
    definitionLine: 3,
    referencePath: "java-fully-qualified/a/src/com/example/app/Worker.java",
    referenceLine: 3,
    referenceColumn: 48,
    forbiddenDefinitionPaths: [
      "java-fully-qualified/b/src/com/example/api/Contract.java",
    ],
    expectedAggregationMode: "single-definition",
  },
  {
    name: "BudgetService",
    kind: "class",
    family: "java",
    source: "semantic",
    usageKind: "import",
    root: "java-rootless/src/com/example",
    definitionPath: "java-rootless/src/com/example/api/BudgetService.java",
    definitionLine: 3,
    referencePath: "java-rootless/src/com/example/http/Main.java",
    referenceLine: 3,
    referenceColumn: 24,
    forbiddenDefinitionPaths: [
      "java-rootless/other/com/example/api/BudgetService.java",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.api.BudgetService",
    expectedAggregationMode: "single-definition",
  },
  {
    name: "BudgetService",
    kind: "class",
    family: "java",
    source: "semantic",
    usageKind: "new",
    root: "java-rootless/src/com/example",
    definitionPath: "java-rootless/src/com/example/api/BudgetService.java",
    definitionLine: 3,
    referencePath: "java-rootless/src/com/example/http/Main.java",
    referenceLine: 6,
    referenceColumn: 45,
    forbiddenDefinitionPaths: [
      "java-rootless/other/com/example/api/BudgetService.java",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.api.BudgetService",
    expectedAggregationMode: "single-definition",
  },
  {
    name: "Base",
    kind: "class",
    family: "java",
    source: "semantic",
    usageKind: "import",
    root: "java-extends/src/com/example",
    definitionPath: "java-extends/src/com/example/api/Base.java",
    definitionLine: 3,
    referencePath: "java-extends/src/com/example/app/Demo.java",
    referenceLine: 3,
    referenceColumn: 24,
    forbiddenDefinitionPaths: [
      "java-extends/other/com/example/api/Base.java",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.api.Base",
    expectedAggregationMode: "single-definition",
  },
  {
    name: "Base",
    kind: "class",
    family: "java",
    source: "semantic",
    usageKind: "extends",
    root: "java-extends/src/com/example",
    definitionPath: "java-extends/src/com/example/api/Base.java",
    definitionLine: 3,
    referencePath: "java-extends/src/com/example/app/Demo.java",
    referenceLine: 5,
    referenceColumn: 27,
    forbiddenDefinitionPaths: [
      "java-extends/other/com/example/api/Base.java",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.api.Base",
    expectedAggregationMode: "single-definition",
  },
  {
    name: "Contract",
    kind: "interface",
    family: "java",
    source: "semantic",
    usageKind: "import",
    root: "java-implements/src/com/example",
    definitionPath: "java-implements/src/com/example/api/Contract.java",
    definitionLine: 3,
    referencePath: "java-implements/src/com/example/app/Demo.java",
    referenceLine: 3,
    referenceColumn: 24,
    forbiddenDefinitionPaths: [
      "java-implements/other/com/example/api/Contract.java",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.api.Contract",
    expectedAggregationMode: "single-definition",
  },
  {
    name: "Contract",
    kind: "interface",
    family: "java",
    source: "semantic",
    usageKind: "implements",
    root: "java-implements/src/com/example",
    definitionPath: "java-implements/src/com/example/api/Contract.java",
    definitionLine: 3,
    referencePath: "java-implements/src/com/example/app/Demo.java",
    referenceLine: 5,
    referenceColumn: 30,
    forbiddenDefinitionPaths: [
      "java-implements/other/com/example/api/Contract.java",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.api.Contract",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-same-package-static-method-call",
    name: "read",
    kind: "function",
    family: "java",
    source: "semantic",
    usageKind: "call",
    root: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    referenceLine: 7,
    referenceColumn: 26,
    forbiddenDefinitionPaths: [
      "java/a/src/com/example/http/FormatterUtil.java",
      "java/b/src/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "FormatterUtil.read",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-same-package-static-field-read",
    name: "SIZE",
    kind: "variable",
    family: "java",
    source: "semantic",
    usageKind: "read",
    root: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 8,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    referenceLine: 7,
    referenceColumn: 49,
    forbiddenDefinitionPaths: [
      "java/a/src/com/example/http/FormatterUtil.java",
      "java/b/src/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "FormatterUtil.SIZE",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-same-package-static-field-write",
    name: "SIZE",
    kind: "variable",
    family: "java",
    source: "semantic",
    usageKind: "write",
    root: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 8,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    referenceLine: 11,
    referenceColumn: 19,
    forbiddenDefinitionPaths: [
      "java/a/src/com/example/http/FormatterUtil.java",
      "java/b/src/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "FormatterUtil.SIZE",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-same-file-overload-call-0",
    name: "read",
    kind: "function",
    family: "java",
    source: "text",
    usageKind: "call",
    root: "java-overload/a/src/com/example",
    definitionPath: "java-overload/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java-overload/a/src/com/example/app/Main.java",
    referenceLine: 7,
    referenceColumn: 30,
    forbiddenDefinitionPaths: [
      "java-overload/b/src/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "call-arity",
    expectedResolutionDetailIncludes: "read/0",
  },
  {
    id: "java-same-file-overload-call-1",
    name: "read",
    kind: "function",
    family: "java",
    source: "text",
    usageKind: "call",
    root: "java-overload/a/src/com/example",
    definitionPath: "java-overload/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 8,
    referencePath: "java-overload/a/src/com/example/app/Main.java",
    referenceLine: 8,
    referenceColumn: 32,
    forbiddenDefinitionPaths: [
      "java-overload/b/src/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "call-arity",
    expectedResolutionDetailIncludes: "read/1",
  },
  {
    id: "java-same-file-overload-call-2",
    name: "read",
    kind: "function",
    family: "java",
    source: "text",
    usageKind: "call",
    root: "java-overload/a/src/com/example",
    definitionPath: "java-overload/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 12,
    referencePath: "java-overload/a/src/com/example/app/Main.java",
    referenceLine: 9,
    referenceColumn: 31,
    forbiddenDefinitionPaths: [
      "java-overload/b/src/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "call-arity",
    expectedResolutionDetailIncludes: "read/2",
  },
  {
    id: "java-static-wildcard-method-import",
    name: "read",
    kind: "function",
    family: "java",
    source: "semantic",
    usageKind: "import",
    root: "java-static-import/src/com/example",
    definitionPath: "java-static-import/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java-static-import/src/com/example/http/Main.java",
    referenceLine: 3,
    referenceColumn: 48,
    forbiddenDefinitionPaths: [
      "java-static-import/other/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.shared.FormatterUtil.read",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-static-wildcard-method-import",
    name: "read",
    kind: "function",
    family: "java",
    source: "semantic",
    usageKind: "call",
    root: "java-static-import/src/com/example",
    definitionPath: "java-static-import/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java-static-import/src/com/example/http/Main.java",
    referenceLine: 8,
    referenceColumn: 12,
    forbiddenDefinitionPaths: [
      "java-static-import/other/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.shared.FormatterUtil.read",
    expectedAggregationMode: "single-definition",
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    source: "semantic",
    usageKind: "import",
    root: "java-static-import/src/com/example",
    definitionPath: "java-static-import/src/com/example/shared/FormatterUtil.java",
    definitionLine: 8,
    referencePath: "java-static-import/src/com/example/http/Main.java",
    referenceLine: 4,
    referenceColumn: 48,
    forbiddenDefinitionPaths: [
      "java-static-import/other/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.shared.FormatterUtil.SIZE",
    expectedAggregationMode: "single-definition",
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    source: "semantic",
    usageKind: "read",
    root: "java-static-import/src/com/example",
    definitionPath: "java-static-import/src/com/example/shared/FormatterUtil.java",
    definitionLine: 8,
    referencePath: "java-static-import/src/com/example/http/Main.java",
    referenceLine: 8,
    referenceColumn: 21,
    forbiddenDefinitionPaths: [
      "java-static-import/other/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.shared.FormatterUtil.SIZE",
    expectedAggregationMode: "single-definition",
  },
  {
    name: "read",
    kind: "function",
    family: "java",
    source: "semantic",
    usageKind: "import",
    root: "java-static-wildcard/src/com/example",
    definitionPath: "java-static-wildcard/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java-static-wildcard/src/com/example/http/Main.java",
    referenceLine: 3,
    referenceColumn: 1,
    forbiddenDefinitionPaths: [
      "java-static-wildcard/other/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.shared.FormatterUtil.*",
    expectedAggregationMode: "single-definition",
  },
  {
    name: "read",
    kind: "function",
    family: "java",
    source: "text",
    usageKind: "call",
    root: "java-qualified-static/a/src/com/example",
    definitionPath:
      "java-qualified-static/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java-qualified-static/a/src/com/example/app/MixedMain.java",
    referenceLine: 5,
    referenceColumn: 45,
    forbiddenDefinitionPaths: [
      "java-qualified-static/b/src/com/example/shared/FormatterUtil.java",
      "java-qualified-static/b/src/com/example/http/FormatterUtil.java",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "com.example.shared.FormatterUtil.read",
  },
  {
    name: "read",
    kind: "function",
    family: "java",
    source: "text",
    usageKind: "call",
    root: "java-qualified-static/a/src/com/example",
    definitionPath:
      "java-qualified-static/a/src/com/example/http/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java-qualified-static/a/src/com/example/app/MixedMain.java",
    referenceLine: 6,
    referenceColumn: 38,
    forbiddenDefinitionPaths: [
      "java-qualified-static/b/src/com/example/shared/FormatterUtil.java",
      "java-qualified-static/b/src/com/example/http/FormatterUtil.java",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "com.example.http.FormatterUtil.read",
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    source: "text",
    usageKind: "read",
    root: "java-qualified-static/a/src/com/example",
    definitionPath:
      "java-qualified-static/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 7,
    referencePath: "java-qualified-static/a/src/com/example/app/MixedMain.java",
    referenceLine: 7,
    referenceColumn: 40,
    forbiddenDefinitionPaths: [
      "java-qualified-static/b/src/com/example/shared/FormatterUtil.java",
      "java-qualified-static/b/src/com/example/http/FormatterUtil.java",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "com.example.shared.FormatterUtil.SIZE",
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    source: "text",
    usageKind: "read",
    root: "java-qualified-static/a/src/com/example",
    definitionPath:
      "java-qualified-static/a/src/com/example/http/FormatterUtil.java",
    definitionLine: 7,
    referencePath: "java-qualified-static/a/src/com/example/app/MixedMain.java",
    referenceLine: 8,
    referenceColumn: 38,
    forbiddenDefinitionPaths: [
      "java-qualified-static/b/src/com/example/shared/FormatterUtil.java",
      "java-qualified-static/b/src/com/example/http/FormatterUtil.java",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "com.example.http.FormatterUtil.SIZE",
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    source: "text",
    usageKind: "write",
    root: "java-qualified-static/a/src/com/example",
    definitionPath:
      "java-qualified-static/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 7,
    referencePath: "java-qualified-static/a/src/com/example/app/MixedMain.java",
    referenceLine: 12,
    referenceColumn: 38,
    forbiddenDefinitionPaths: [
      "java-qualified-static/b/src/com/example/shared/FormatterUtil.java",
      "java-qualified-static/b/src/com/example/http/FormatterUtil.java",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "com.example.shared.FormatterUtil.SIZE",
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    source: "text",
    usageKind: "write",
    root: "java-qualified-static/a/src/com/example",
    definitionPath:
      "java-qualified-static/a/src/com/example/http/FormatterUtil.java",
    definitionLine: 7,
    referencePath: "java-qualified-static/a/src/com/example/app/MixedMain.java",
    referenceLine: 13,
    referenceColumn: 36,
    forbiddenDefinitionPaths: [
      "java-qualified-static/b/src/com/example/shared/FormatterUtil.java",
      "java-qualified-static/b/src/com/example/http/FormatterUtil.java",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "com.example.http.FormatterUtil.SIZE",
  },
  {
    name: "read",
    kind: "function",
    family: "java",
    source: "text",
    usageKind: "call",
    root: "java-overload/a/src/com/example",
    definitionPath: "java-overload/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java-overload/a/src/com/example/app/Main.java",
    referenceLine: 7,
    referenceColumn: 30,
    forbiddenDefinitionPaths: [
      "java-overload/b/src/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "call-arity",
    expectedResolutionDetailIncludes: "read/0",
  },
  {
    name: "read",
    kind: "function",
    family: "java",
    source: "text",
    usageKind: "call",
    root: "java-overload/a/src/com/example",
    definitionPath: "java-overload/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 8,
    referencePath: "java-overload/a/src/com/example/app/Main.java",
    referenceLine: 8,
    referenceColumn: 32,
    forbiddenDefinitionPaths: [
      "java-overload/b/src/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "call-arity",
    expectedResolutionDetailIncludes: "read/1",
  },
  {
    name: "read",
    kind: "function",
    family: "java",
    source: "text",
    usageKind: "call",
    root: "java-overload/a/src/com/example",
    definitionPath: "java-overload/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 12,
    referencePath: "java-overload/a/src/com/example/app/Main.java",
    referenceLine: 9,
    referenceColumn: 31,
    forbiddenDefinitionPaths: [
      "java-overload/b/src/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "call-arity",
    expectedResolutionDetailIncludes: "read/2",
  },
  {
    id: "java-static-wildcard-method-call",
    name: "read",
    kind: "function",
    family: "java",
    source: "semantic",
    usageKind: "call",
    root: "java-static-wildcard/src/com/example",
    definitionPath: "java-static-wildcard/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java-static-wildcard/src/com/example/http/Main.java",
    referenceLine: 7,
    referenceColumn: 12,
    forbiddenDefinitionPaths: [
      "java-static-wildcard/other/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.shared.FormatterUtil.*",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-static-wildcard-variable-import",
    name: "SIZE",
    kind: "variable",
    family: "java",
    source: "semantic",
    usageKind: "import",
    root: "java-static-wildcard/src/com/example",
    definitionPath: "java-static-wildcard/src/com/example/shared/FormatterUtil.java",
    definitionLine: 8,
    referencePath: "java-static-wildcard/src/com/example/http/Main.java",
    referenceLine: 3,
    referenceColumn: 1,
    forbiddenDefinitionPaths: [
      "java-static-wildcard/other/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.shared.FormatterUtil.*",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-static-wildcard-variable-read",
    name: "SIZE",
    kind: "variable",
    family: "java",
    source: "semantic",
    usageKind: "read",
    root: "java-static-wildcard/src/com/example",
    definitionPath: "java-static-wildcard/src/com/example/shared/FormatterUtil.java",
    definitionLine: 8,
    referencePath: "java-static-wildcard/src/com/example/http/Main.java",
    referenceLine: 7,
    referenceColumn: 21,
    forbiddenDefinitionPaths: [
      "java-static-wildcard/other/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.shared.FormatterUtil.*",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-wildcard-class-import",
    name: "BudgetService",
    kind: "class",
    family: "java",
    source: "semantic",
    usageKind: "import",
    root: "java-wildcard/src/com/example",
    definitionPath: "java-wildcard/src/com/example/service/BudgetService.java",
    definitionLine: 3,
    referencePath: "java-wildcard/src/com/example/app/Main.java",
    referenceLine: 3,
    referenceColumn: 1,
    forbiddenDefinitionPaths: [
      "java-wildcard/other/com/example/service/BudgetService.java",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.service.*",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-wildcard-class-new",
    name: "BudgetService",
    kind: "class",
    family: "java",
    source: "semantic",
    usageKind: "new",
    root: "java-wildcard/src/com/example",
    definitionPath: "java-wildcard/src/com/example/service/BudgetService.java",
    definitionLine: 3,
    referencePath: "java-wildcard/src/com/example/app/Main.java",
    referenceLine: 6,
    referenceColumn: 45,
    forbiddenDefinitionPaths: [
      "java-wildcard/other/com/example/service/BudgetService.java",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.service.*",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-wildcard-class-read",
    name: "BudgetService",
    kind: "class",
    family: "java",
    source: "semantic",
    usageKind: "read",
    root: "java-wildcard/src/com/example",
    definitionPath: "java-wildcard/src/com/example/service/BudgetService.java",
    definitionLine: 3,
    referencePath: "java-wildcard/src/com/example/app/Main.java",
    referenceLine: 6,
    referenceColumn: 17,
    forbiddenDefinitionPaths: [
      "java-wildcard/other/com/example/service/BudgetService.java",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.service.*",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-wildcard-class-import-for-extends",
    name: "Base",
    kind: "class",
    family: "java",
    source: "semantic",
    usageKind: "import",
    root: "java-wildcard/src/com/example",
    definitionPath: "java-wildcard/src/com/example/base/Base.java",
    definitionLine: 3,
    referencePath: "java-wildcard/src/com/example/app/BaseDemo.java",
    referenceLine: 3,
    referenceColumn: 1,
    forbiddenDefinitionPaths: [
      "java-wildcard/other/com/example/base/Base.java",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.base.*",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-wildcard-class-extends",
    name: "Base",
    kind: "class",
    family: "java",
    source: "semantic",
    usageKind: "extends",
    root: "java-wildcard/src/com/example",
    definitionPath: "java-wildcard/src/com/example/base/Base.java",
    definitionLine: 3,
    referencePath: "java-wildcard/src/com/example/app/BaseDemo.java",
    referenceLine: 5,
    referenceColumn: 31,
    forbiddenDefinitionPaths: [
      "java-wildcard/other/com/example/base/Base.java",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.base.*",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-wildcard-interface-import-for-implements",
    name: "Contract",
    kind: "interface",
    family: "java",
    source: "semantic",
    usageKind: "import",
    root: "java-wildcard/src/com/example",
    definitionPath: "java-wildcard/src/com/example/contract/Contract.java",
    definitionLine: 3,
    referencePath: "java-wildcard/src/com/example/app/ContractDemo.java",
    referenceLine: 3,
    referenceColumn: 1,
    forbiddenDefinitionPaths: [
      "java-wildcard/other/com/example/contract/Contract.java",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.contract.*",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-wildcard-interface-implements",
    name: "Contract",
    kind: "interface",
    family: "java",
    source: "semantic",
    usageKind: "implements",
    root: "java-wildcard/src/com/example",
    definitionPath: "java-wildcard/src/com/example/contract/Contract.java",
    definitionLine: 3,
    referencePath: "java-wildcard/src/com/example/app/ContractDemo.java",
    referenceLine: 5,
    referenceColumn: 38,
    forbiddenDefinitionPaths: [
      "java-wildcard/other/com/example/contract/Contract.java",
    ],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.contract.*",
    expectedAggregationMode: "single-definition",
  },
]);

const BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_KNOWLEDGE_SYMBOL_CASES =
  Object.freeze<readonly KnowledgeConsumerSymbolCase[]>([
    {
      id: "python-module-alias-reexport-tri-budgeted-left-import",
      name: "load_alpha",
      kind: "function",
      family: "python",
      source: "semantic",
      usageKind: "import",
      root: "python-reexport-tri-budgeted/a/src",
      definitionPath: "python-reexport-tri-budgeted/a/src/pkg/shared.py",
      definitionLine: 1,
      referencePath: "python-reexport-tri-budgeted/a/src/pkg/bridge_main.py",
      referenceLine: 1,
      referenceColumn: 27,
      forbiddenDefinitionPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      forbiddenRetrievalPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      expectedResolutionKind: "import-path",
      expectedResolutionDetailIncludes: "bridge.py:left_alpha",
    },
    {
      id: "python-module-alias-reexport-tri-budgeted-right-import",
      name: "load_alpha",
      kind: "function",
      family: "python",
      source: "semantic",
      usageKind: "import",
      root: "python-reexport-tri-budgeted/a/src",
      definitionPath: "python-reexport-tri-budgeted/a/src/pkg/http.py",
      definitionLine: 1,
      referencePath: "python-reexport-tri-budgeted/a/src/pkg/bridge_main.py",
      referenceLine: 1,
      referenceColumn: 27,
      forbiddenDefinitionPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      forbiddenRetrievalPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      expectedResolutionKind: "import-path",
      expectedResolutionDetailIncludes: "bridge.py:right_alpha",
    },
    {
      id: "python-module-alias-reexport-tri-budgeted-metrics-import",
      name: "load_alpha",
      kind: "function",
      family: "python",
      source: "semantic",
      usageKind: "import",
      root: "python-reexport-tri-budgeted/a/src",
      definitionPath: "python-reexport-tri-budgeted/a/src/pkg/metrics.py",
      definitionLine: 1,
      referencePath: "python-reexport-tri-budgeted/a/src/pkg/bridge_main.py",
      referenceLine: 1,
      referenceColumn: 27,
      forbiddenDefinitionPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      forbiddenRetrievalPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      expectedResolutionKind: "import-path",
      expectedResolutionDetailIncludes: "bridge.py:metrics_alpha",
    },
    {
      id: "python-module-alias-reexport-tri-budgeted-left-read",
      name: "load_alpha",
      kind: "function",
      family: "python",
      source: "semantic",
      usageKind: "read",
      root: "python-reexport-tri-budgeted/a/src",
      definitionPath: "python-reexport-tri-budgeted/a/src/pkg/shared.py",
      definitionLine: 1,
      referencePath: "python-reexport-tri-budgeted/a/src/pkg/bridge_main.py",
      referenceLine: 3,
      referenceColumn: 14,
      forbiddenDefinitionPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      forbiddenRetrievalPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      expectedResolutionKind: "qualified",
      expectedResolutionDetailIncludes: "api.left_alpha",
    },
    {
      id: "python-module-alias-reexport-tri-budgeted-right-read",
      name: "load_alpha",
      kind: "function",
      family: "python",
      source: "semantic",
      usageKind: "read",
      root: "python-reexport-tri-budgeted/a/src",
      definitionPath: "python-reexport-tri-budgeted/a/src/pkg/http.py",
      definitionLine: 1,
      referencePath: "python-reexport-tri-budgeted/a/src/pkg/bridge_main.py",
      referenceLine: 4,
      referenceColumn: 15,
      forbiddenDefinitionPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      forbiddenRetrievalPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      expectedResolutionKind: "qualified",
      expectedResolutionDetailIncludes: "api.right_alpha",
    },
    {
      id: "python-module-alias-reexport-tri-budgeted-metrics-read",
      name: "load_alpha",
      kind: "function",
      family: "python",
      source: "semantic",
      usageKind: "read",
      root: "python-reexport-tri-budgeted/a/src",
      definitionPath: "python-reexport-tri-budgeted/a/src/pkg/metrics.py",
      definitionLine: 1,
      referencePath: "python-reexport-tri-budgeted/a/src/pkg/bridge_main.py",
      referenceLine: 5,
      referenceColumn: 17,
      forbiddenDefinitionPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      forbiddenRetrievalPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      expectedResolutionKind: "qualified",
      expectedResolutionDetailIncludes: "api.metrics_alpha",
    },
    {
      id: "python-module-alias-reexport-tri-budgeted-left-call",
      name: "load_alpha",
      kind: "function",
      family: "python",
      source: "semantic",
      usageKind: "call",
      root: "python-reexport-tri-budgeted/a/src",
      definitionPath: "python-reexport-tri-budgeted/a/src/pkg/shared.py",
      definitionLine: 1,
      referencePath: "python-reexport-tri-budgeted/a/src/pkg/bridge_main.py",
      referenceLine: 12,
      referenceColumn: 12,
      forbiddenDefinitionPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      forbiddenRetrievalPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      expectedResolutionKind: "qualified",
      expectedResolutionDetailIncludes: "api.left_alpha",
    },
    {
      id: "python-module-alias-reexport-tri-budgeted-right-call",
      name: "load_alpha",
      kind: "function",
      family: "python",
      source: "semantic",
      usageKind: "call",
      root: "python-reexport-tri-budgeted/a/src",
      definitionPath: "python-reexport-tri-budgeted/a/src/pkg/http.py",
      definitionLine: 1,
      referencePath: "python-reexport-tri-budgeted/a/src/pkg/bridge_main.py",
      referenceLine: 12,
      referenceColumn: 31,
      forbiddenDefinitionPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      forbiddenRetrievalPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      expectedResolutionKind: "qualified",
      expectedResolutionDetailIncludes: "api.right_alpha",
    },
    {
      id: "python-module-alias-reexport-tri-budgeted-metrics-call",
      name: "load_alpha",
      kind: "function",
      family: "python",
      source: "semantic",
      usageKind: "call",
      root: "python-reexport-tri-budgeted/a/src",
      definitionPath: "python-reexport-tri-budgeted/a/src/pkg/metrics.py",
      definitionLine: 1,
      referencePath: "python-reexport-tri-budgeted/a/src/pkg/bridge_main.py",
      referenceLine: 12,
      referenceColumn: 51,
      forbiddenDefinitionPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      forbiddenRetrievalPaths: [
        "python-reexport-tri-budgeted/b/src/pkg/shared.py",
        "python-reexport-tri-budgeted/b/src/pkg/http.py",
        "python-reexport-tri-budgeted/b/src/pkg/metrics.py",
      ],
      expectedResolutionKind: "qualified",
      expectedResolutionDetailIncludes: "api.metrics_alpha",
    },
  ]);

const BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_KNOWLEDGE_FOCUSED_CASE_IDS =
  Object.freeze([
    "python-module-alias-reexport-tri-budgeted-left-import",
    "python-module-alias-reexport-tri-budgeted-metrics-read",
    "python-module-alias-reexport-tri-budgeted-right-call",
  ]);

const LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_KNOWLEDGE_SYMBOL_CASES =
  Object.freeze<readonly KnowledgeConsumerSymbolCase[]>([
    {
      id: "python-imported-candidate-budget-import",
      name: "value",
      kind: "variable",
      family: "python",
      source: "semantic",
      usageKind: "import",
      root: "python-imported-budget/a/src",
      definitionPath: "python-imported-budget/a/src/pkg/config.py",
      definitionLine: 1,
      referencePath: "python-imported-budget/a/src/app/use.py",
      referenceLine: 1,
      referenceColumn: 24,
      forbiddenDefinitionPaths: ["python-imported-budget/b/src/pkg/config.py"],
      forbiddenRetrievalPaths: ["python-imported-budget/b/src/pkg/config.py"],
      expectedAggregationMode: "single-definition",
    },
    {
      id: "python-imported-candidate-budget-read",
      name: "value",
      kind: "variable",
      family: "python",
      source: "semantic",
      usageKind: "read",
      root: "python-imported-budget/a/src",
      definitionPath: "python-imported-budget/a/src/pkg/config.py",
      definitionLine: 1,
      referencePath: "python-imported-budget/a/src/app/use.py",
      referenceLine: 3,
      referenceColumn: 11,
      forbiddenDefinitionPaths: ["python-imported-budget/b/src/pkg/config.py"],
      forbiddenRetrievalPaths: ["python-imported-budget/b/src/pkg/config.py"],
      expectedAggregationMode: "single-definition",
    },
    {
      id: "python-imported-candidate-budget-write",
      name: "value",
      kind: "variable",
      family: "python",
      source: "semantic",
      usageKind: "write",
      root: "python-imported-budget/a/src",
      definitionPath: "python-imported-budget/a/src/pkg/config.py",
      definitionLine: 1,
      referencePath: "python-imported-budget/a/src/app/use.py",
      referenceLine: 6,
      referenceColumn: 5,
      forbiddenDefinitionPaths: ["python-imported-budget/b/src/pkg/config.py"],
      forbiddenRetrievalPaths: ["python-imported-budget/b/src/pkg/config.py"],
      expectedAggregationMode: "single-definition",
    },
  ]);

const LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_KNOWLEDGE_FOCUSED_CASE_IDS =
  Object.freeze([
    "python-imported-candidate-budget-import",
    "python-imported-candidate-budget-read",
    "python-imported-candidate-budget-write",
  ]);

const TOTAL_PYTHON_CANDIDATE_BUDGET_KNOWLEDGE_SYMBOL_CASES = Object.freeze<
  readonly KnowledgeConsumerSymbolCase[]
>([
  {
    id: "python-total-candidate-budget-import",
    name: "VALUE_039",
    kind: "variable",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-total-budget/a/src",
    definitionPath: "python-total-budget/a/src/pkg/values.py",
    definitionLine: 40,
    referencePath: "python-total-budget/a/src/app/use00.py",
    referenceLine: 118,
    referenceColumn: 24,
    forbiddenDefinitionPaths: ["python-total-budget/b/src/pkg/values.py"],
    forbiddenRetrievalPaths: ["python-total-budget/b/src/pkg/values.py"],
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-total-candidate-budget-read",
    name: "VALUE_039",
    kind: "variable",
    family: "python",
    source: "semantic",
    usageKind: "read",
    root: "python-total-budget/a/src",
    definitionPath: "python-total-budget/a/src/pkg/values.py",
    definitionLine: 40,
    referencePath: "python-total-budget/a/src/app/use00.py",
    referenceLine: 119,
    referenceColumn: 15,
    forbiddenDefinitionPaths: ["python-total-budget/b/src/pkg/values.py"],
    forbiddenRetrievalPaths: ["python-total-budget/b/src/pkg/values.py"],
    expectedAggregationMode: "single-definition",
  },
]);

const TOTAL_PYTHON_CANDIDATE_BUDGET_KNOWLEDGE_FOCUSED_CASE_IDS = Object.freeze([
  "python-total-candidate-budget-import",
  "python-total-candidate-budget-read",
]);

const HEAVY_PYTHON_ROOT_KNOWLEDGE_SYMBOL_CASES = Object.freeze<
  readonly KnowledgeConsumerSymbolCase[]
>([
  {
    id: "python-heavy-root-import",
    name: "VALUE",
    kind: "variable",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-heavy-root/a/src",
    definitionPath: "python-heavy-root/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python-heavy-root/a/src/pkg/main.py",
    referenceLine: 1,
    referenceColumn: 21,
    forbiddenDefinitionPaths: ["python-heavy-root/b/src/pkg/config.py"],
    forbiddenRetrievalPaths: ["python-heavy-root/b/src/pkg/config.py"],
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-heavy-root-read",
    name: "VALUE",
    kind: "variable",
    family: "python",
    source: "semantic",
    usageKind: "read",
    root: "python-heavy-root/a/src",
    definitionPath: "python-heavy-root/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python-heavy-root/a/src/pkg/main.py",
    referenceLine: 3,
    referenceColumn: 11,
    forbiddenDefinitionPaths: ["python-heavy-root/b/src/pkg/config.py"],
    forbiddenRetrievalPaths: ["python-heavy-root/b/src/pkg/config.py"],
    expectedAggregationMode: "single-definition",
  },
]);

const HEAVY_PYTHON_ROOT_KNOWLEDGE_FOCUSED_CASE_IDS = Object.freeze([
  "python-heavy-root-import",
  "python-heavy-root-read",
]);

const HEAVY_PYTHON_PACKAGE_NOISE_KNOWLEDGE_SYMBOL_CASES = Object.freeze<
  readonly KnowledgeConsumerSymbolCase[]
>([
  {
    id: "python-heavy-package-noise-import",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "import",
    root: "python-heavy-package-noise/a/src",
    definitionPath: "python-heavy-package-noise/a/src/pkg/helper.py",
    definitionLine: 1,
    referencePath: "python-heavy-package-noise/a/src/pkg/main.py",
    referenceLine: 1,
    referenceColumn: 21,
    forbiddenDefinitionPaths: ["python-heavy-package-noise/b/src/pkg/helper.py"],
    forbiddenRetrievalPaths: ["python-heavy-package-noise/b/src/pkg/helper.py"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes:
      "load:python-heavy-package-noise/a/src/pkg/helper.py",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-heavy-package-noise-call",
    name: "load",
    kind: "function",
    family: "python",
    source: "semantic",
    usageKind: "call",
    root: "python-heavy-package-noise/a/src",
    definitionPath: "python-heavy-package-noise/a/src/pkg/helper.py",
    definitionLine: 1,
    referencePath: "python-heavy-package-noise/a/src/pkg/main.py",
    referenceLine: 3,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["python-heavy-package-noise/b/src/pkg/helper.py"],
    forbiddenRetrievalPaths: ["python-heavy-package-noise/b/src/pkg/helper.py"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes:
      "load:python-heavy-package-noise/a/src/pkg/helper.py",
    expectedAggregationMode: "single-definition",
  },
]);

const HEAVY_PYTHON_PACKAGE_NOISE_KNOWLEDGE_FOCUSED_CASE_IDS = Object.freeze([
  "python-heavy-package-noise-import",
  "python-heavy-package-noise-call",
]);

const GENERATED_PERSISTED_TEXT_KNOWLEDGE_HEAVY_CONSUMER_CASE_IDS = Object.freeze(
  (() => {
    const selectedCaseIds = new Set<string>();

    for (const usageKind of ["import", "call", "read", "write"] as const) {
      const representative = GENERATED_PERSISTED_TEXT_KNOWLEDGE_SYMBOL_CASES.find(
        (symbolCase) => symbolCase.usageKind === usageKind && symbolCase.id,
      );
      if (representative?.id) {
        selectedCaseIds.add(representative.id);
      }
    }

    for (const symbolCase of GENERATED_PERSISTED_TEXT_KNOWLEDGE_SYMBOL_CASES) {
      if (
        symbolCase.requireResolutionOccurrenceIsolation &&
        symbolCase.id
      ) {
        selectedCaseIds.add(symbolCase.id);
      }
    }

    for (const resolutionKind of [
      "alias-local",
      "import-path",
      "same-package",
      "wildcard",
      "qualified",
      "call-arity",
    ] as const) {
      const representative = GENERATED_PERSISTED_TEXT_KNOWLEDGE_SYMBOL_CASES.find(
        (symbolCase) => symbolCase.expectedResolutionKind === resolutionKind,
      );
      if (representative?.id) {
        selectedCaseIds.add(representative.id);
      }
    }

    selectedCaseIds.add("rust-reexport-namespace-function-import");
    selectedCaseIds.add("rust-brace-namespace-function-import");
    selectedCaseIds.add("rust-brace-direct-reexport-variable-read");
    selectedCaseIds.add("rust-brace-direct-reexport-function-call");
    selectedCaseIds.add("go-module-path-import-fact-import");
    selectedCaseIds.add("go-module-path-root-score-import");
    selectedCaseIds.add("go-root-ambiguity-import");
    selectedCaseIds.add("go-root-ambiguity-over-limit-import");
    selectedCaseIds.add("java-maven-multi-module-money-import");
    selectedCaseIds.add("java-gradle-multi-module-size-read");
    selectedCaseIds.add("java-path-scoped-class-read");
    selectedCaseIds.add("java-qualified-class-read");
    selectedCaseIds.add("java-fully-qualified-class-read");
    selectedCaseIds.add("python-editable-money-import");
    selectedCaseIds.add("python-editable-order-call");

    return [...selectedCaseIds].sort();
  })(),
);

const GENERATED_PERSISTED_TEXT_KNOWLEDGE_TOOL_NARROWING_CASE_IDS = Object.freeze([
  "rust-reexport-namespace-function-import",
  "rust-imported-reexport-shared-call",
]);

const GENERATED_PERSISTED_TEXT_KNOWLEDGE_PROJECTS_TOOL_CASE_IDS = Object.freeze([
  "python-local-variable-import",
  "rust-reexport-namespace-function-import",
  "rust-imported-reexport-shared-call",
  "go-module-path-root-score-import",
  "go-root-ambiguity-import",
  "go-root-ambiguity-over-limit-import",
]);

const GENERATED_PERSISTED_TEXT_KNOWLEDGE_SYMBOLS_TOOL_CASE_IDS = Object.freeze([
  "python-local-variable-import",
  "rust-reexport-namespace-function-import",
  "rust-imported-reexport-shared-call",
]);

const GENERATED_PERSISTED_TEXT_KNOWLEDGE_SYMBOL_REFERENCES_TOOL_CASE_IDS =
  Object.freeze([
    "rust-reexport-namespace-function-import",
    "rust-imported-reexport-shared-call",
    "go-module-path-root-score-import",
    "go-root-ambiguity-import",
    "go-root-ambiguity-over-limit-import",
    "java-path-scoped-class-read",
    "java-maven-multi-module-money-import",
    "java-gradle-multi-module-size-read",
    "java-qualified-class-read",
    "java-fully-qualified-class-read",
  ]);

const GENERATED_PERSISTED_TEXT_KNOWLEDGE_SYMBOL_GRAPH_TOOL_CASE_IDS = Object.freeze([
  "python-wildcard-reexport-shared-import",
  "rust-imported-reexport-shared-call",
  "go-module-path-root-score-import",
  "go-root-ambiguity-import",
  "go-root-ambiguity-over-limit-import",
  "java-path-scoped-class-read",
  "java-maven-multi-module-money-import",
  "java-gradle-multi-module-size-read",
  "java-qualified-class-read",
  "java-fully-qualified-class-read",
]);

async function main(): Promise<void> {
  const optionalReferenceWorkspaceRoot =
    process.env.AUTO_CODE_OPTIONAL_REAL_WORKSPACE ??
    resolve(process.cwd(), "..", "external-reference-workspace");

  const smokeCases: RealWorkspaceKnowledgeSmokeCase[] = [
    {
      id: "current-auto-code-knowledge-workspace",
      workspaceRoot: process.cwd(),
      minTotalFiles: 150,
      minProjectCount: 1,
      minSymbolReferenceEdgeCount: 1000,
      referencePathPrefixes: ["src/"],
      requiredUsageKinds: [
        "import",
        "read",
        "call",
        "type",
        "new",
        "write",
        "extends",
        "implements",
        "export",
      ],
      focusedHeavyConsumerUsageKinds: [
        "import",
        "call",
        "type",
      ],
    },
    {
      id: "local-reference-rootless-js-ts-knowledge-workspace",
      workspaceRoot: optionalReferenceWorkspaceRoot,
      minTotalFiles: 1000,
      minProjectCount: 1,
      minSymbolReferenceEdgeCount: 1000,
      referencePathPrefixes: ["src/"],
      requiredUsageKinds: [
        "import",
        "read",
        "call",
        "type",
        "new",
        "write",
        "extends",
        "implements",
        "export",
        "jsx",
      ],
      focusedHeavyConsumerUsageKinds: ["import"],
      skipForceRefreshBaselineCheck: true,
      runDefaultOriginalToolConsumers: false,
      runDefaultOriginalContextCommandConsumers: false,
      runHeavySymbolOverviewToolConsumers: false,
      runHeavySymbolContextCommandConsumers: false,
      runAlternateDependencyFocusPromptConsumers: false,
      optional: true,
    },
    {
      id: "generated-persisted-text-knowledge-workspace",
      workspaceRoot: resolve(
        process.cwd(),
        GENERATED_SMOKE_ROOT,
        "generated-persisted-text-knowledge-workspace",
      ),
      minTotalFiles: 20,
      minProjectCount: 5,
      minSymbolReferenceEdgeCount: 10,
      referencePathPrefixes: ["python", "go", "rust", "java", "src/"],
      requiredUsageKinds: ["import", "call", "read", "write"],
      environment: {
        AUTOCODE_TEXT_EDGE_CONTENT_SCAN_FILES_PER_TARGET: "50",
      },
      generatedFiles: GENERATED_PERSISTED_TEXT_KNOWLEDGE_FILES,
      explicitSymbolCases: GENERATED_PERSISTED_TEXT_KNOWLEDGE_SYMBOL_CASES,
      focusedHeavyConsumerCaseIds:
        GENERATED_PERSISTED_TEXT_KNOWLEDGE_HEAVY_CONSUMER_CASE_IDS,
      focusedToolNarrowingCaseIds:
        GENERATED_PERSISTED_TEXT_KNOWLEDGE_TOOL_NARROWING_CASE_IDS,
      focusedProjectsToolCaseIds:
        GENERATED_PERSISTED_TEXT_KNOWLEDGE_PROJECTS_TOOL_CASE_IDS,
      focusedSymbolsToolCaseIds:
        GENERATED_PERSISTED_TEXT_KNOWLEDGE_SYMBOLS_TOOL_CASE_IDS,
      focusedSymbolReferencesToolCaseIds:
        GENERATED_PERSISTED_TEXT_KNOWLEDGE_SYMBOL_REFERENCES_TOOL_CASE_IDS,
      focusedSymbolGraphToolCaseIds:
        GENERATED_PERSISTED_TEXT_KNOWLEDGE_SYMBOL_GRAPH_TOOL_CASE_IDS,
      explicitDependencyCase: {
        dependentPath: "src/index.ts",
        dependencyPath: "src/tool.ts",
      },
      explicitExternalDependencyCase: {
        name: "zod",
        path: "src/tool.ts",
        count: 1,
      },
      runHeavySymbolOverviewToolConsumers: false,
      runHeavySymbolContextCommandConsumers: false,
      runAlternateDependencyFocusPromptConsumers: false,
    },
    {
      id: "generated-budgeted-python-module-alias-reexport-tri-definition-knowledge-workspace",
      workspaceRoot: resolve(
        process.cwd(),
        GENERATED_SMOKE_ROOT,
        "generated-budgeted-python-module-alias-reexport-tri-definition-knowledge-workspace",
      ),
      minTotalFiles: 10,
      minProjectCount: 2,
      minSymbolReferenceEdgeCount: 9,
      referencePathPrefixes: ["python-reexport-tri-budgeted/"],
      requiredUsageKinds: ["import", "read", "call"],
      environment: {
        AUTOCODE_TEXT_EDGE_TOTAL_CANDIDATE_FILES: "7",
      },
      generatedFiles: BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_KNOWLEDGE_FILES,
      explicitSymbolCases:
        BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_KNOWLEDGE_SYMBOL_CASES,
      focusedHeavyConsumerCaseIds:
        BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedToolNarrowingCaseIds:
        BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedProjectsToolCaseIds:
        BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedSymbolsToolCaseIds:
        BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedSymbolReferencesToolCaseIds:
        BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedSymbolGraphToolCaseIds:
        BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_KNOWLEDGE_FOCUSED_CASE_IDS,
      runHeavySymbolOverviewToolConsumers: false,
      runHeavySymbolContextCommandConsumers: false,
      runAlternateDependencyFocusPromptConsumers: false,
    },
    {
      id: "generated-large-python-imported-candidate-budget-knowledge-workspace",
      workspaceRoot: resolve(
        process.cwd(),
        GENERATED_SMOKE_ROOT,
        "generated-large-python-imported-candidate-budget-knowledge-workspace",
      ),
      minTotalFiles: 50,
      minProjectCount: 2,
      minSymbolReferenceEdgeCount: 3,
      referencePathPrefixes: ["python-imported-budget/"],
      requiredUsageKinds: ["import", "read", "write"],
      environment: {
        AUTOCODE_TEXT_EDGE_FILES_PER_TARGET: "40",
      },
      generatedFiles: LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_KNOWLEDGE_FILES,
      explicitSymbolCases:
        LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_KNOWLEDGE_SYMBOL_CASES,
      explicitDependencyCase: {
        dependentPath: "python-imported-budget/src/index.ts",
        dependencyPath: "python-imported-budget/src/helper.ts",
      },
      explicitExternalDependencyCase: {
        name: "zod",
        path: "python-imported-budget/src/index.ts",
        count: 1,
      },
      focusedHeavyConsumerCaseIds:
        LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedToolNarrowingCaseIds:
        LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedProjectsToolCaseIds:
        LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedSymbolsToolCaseIds:
        LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedSymbolReferencesToolCaseIds:
        LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedSymbolGraphToolCaseIds:
        LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_KNOWLEDGE_FOCUSED_CASE_IDS,
      runHeavySymbolOverviewToolConsumers: false,
      runHeavySymbolContextCommandConsumers: false,
      runAlternateDependencyFocusPromptConsumers: false,
    },
    {
      id: "generated-total-candidate-budget-knowledge-workspace",
      workspaceRoot: resolve(
        process.cwd(),
        GENERATED_SMOKE_ROOT,
        "generated-total-candidate-budget-knowledge-workspace",
      ),
      minTotalFiles: 19,
      minProjectCount: 3,
      minSymbolReferenceEdgeCount: 2,
      referencePathPrefixes: ["python-total-budget/"],
      requiredUsageKinds: ["import", "read"],
      environment: {
        AUTOCODE_TEXT_EDGE_TOTAL_CANDIDATE_FILES: "7",
      },
      generatedFiles: TOTAL_PYTHON_CANDIDATE_BUDGET_KNOWLEDGE_FILES,
      explicitSymbolCases: TOTAL_PYTHON_CANDIDATE_BUDGET_KNOWLEDGE_SYMBOL_CASES,
      explicitDependencyCase: {
        dependentPath: "python-total-budget/src/index.ts",
        dependencyPath: "python-total-budget/src/helper.ts",
      },
      explicitExternalDependencyCase: {
        name: "zod",
        path: "python-total-budget/src/index.ts",
        count: 1,
      },
      focusedHeavyConsumerCaseIds:
        TOTAL_PYTHON_CANDIDATE_BUDGET_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedToolNarrowingCaseIds:
        TOTAL_PYTHON_CANDIDATE_BUDGET_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedProjectsToolCaseIds:
        TOTAL_PYTHON_CANDIDATE_BUDGET_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedSymbolsToolCaseIds:
        TOTAL_PYTHON_CANDIDATE_BUDGET_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedSymbolReferencesToolCaseIds:
        TOTAL_PYTHON_CANDIDATE_BUDGET_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedSymbolGraphToolCaseIds:
        TOTAL_PYTHON_CANDIDATE_BUDGET_KNOWLEDGE_FOCUSED_CASE_IDS,
      runHeavySymbolOverviewToolConsumers: false,
      runHeavySymbolContextCommandConsumers: false,
      runAlternateDependencyFocusPromptConsumers: false,
    },
    {
      id: "generated-heavy-python-root-knowledge-workspace",
      workspaceRoot: resolve(
        process.cwd(),
        GENERATED_SMOKE_ROOT,
        "generated-heavy-python-root-knowledge-workspace",
      ),
      minTotalFiles: 218,
      minProjectCount: 3,
      minSymbolReferenceEdgeCount: 2,
      referencePathPrefixes: ["python-heavy-root/"],
      requiredUsageKinds: ["import", "read"],
      generatedFiles: HEAVY_PYTHON_ROOT_KNOWLEDGE_FILES,
      explicitSymbolCases: HEAVY_PYTHON_ROOT_KNOWLEDGE_SYMBOL_CASES,
      explicitDependencyCase: {
        dependentPath: "python-heavy-root/src/index.ts",
        dependencyPath: "python-heavy-root/src/helper.ts",
      },
      explicitExternalDependencyCase: {
        name: "zod",
        path: "python-heavy-root/src/index.ts",
        count: 1,
      },
      focusedHeavyConsumerCaseIds: HEAVY_PYTHON_ROOT_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedToolNarrowingCaseIds: HEAVY_PYTHON_ROOT_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedProjectsToolCaseIds: HEAVY_PYTHON_ROOT_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedSymbolsToolCaseIds: HEAVY_PYTHON_ROOT_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedSymbolReferencesToolCaseIds:
        HEAVY_PYTHON_ROOT_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedSymbolGraphToolCaseIds:
        HEAVY_PYTHON_ROOT_KNOWLEDGE_FOCUSED_CASE_IDS,
      runHeavySymbolOverviewToolConsumers: false,
      runHeavySymbolContextCommandConsumers: false,
      runAlternateDependencyFocusPromptConsumers: false,
    },
    {
      id: "generated-heavy-python-package-noise-knowledge-workspace",
      workspaceRoot: resolve(
        process.cwd(),
        GENERATED_SMOKE_ROOT,
        "generated-heavy-python-package-noise-knowledge-workspace",
      ),
      minTotalFiles: 218,
      minProjectCount: 3,
      minSymbolReferenceEdgeCount: 2,
      referencePathPrefixes: ["python-heavy-package-noise/"],
      requiredUsageKinds: ["import", "call"],
      generatedFiles: HEAVY_PYTHON_PACKAGE_NOISE_KNOWLEDGE_FILES,
      explicitSymbolCases: HEAVY_PYTHON_PACKAGE_NOISE_KNOWLEDGE_SYMBOL_CASES,
      explicitDependencyCase: {
        dependentPath: "python-heavy-package-noise/src/index.ts",
        dependencyPath: "python-heavy-package-noise/src/helper.ts",
      },
      explicitExternalDependencyCase: {
        name: "zod",
        path: "python-heavy-package-noise/src/index.ts",
        count: 1,
      },
      focusedHeavyConsumerCaseIds:
        HEAVY_PYTHON_PACKAGE_NOISE_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedToolNarrowingCaseIds:
        HEAVY_PYTHON_PACKAGE_NOISE_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedProjectsToolCaseIds:
        HEAVY_PYTHON_PACKAGE_NOISE_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedSymbolsToolCaseIds:
        HEAVY_PYTHON_PACKAGE_NOISE_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedSymbolReferencesToolCaseIds:
        HEAVY_PYTHON_PACKAGE_NOISE_KNOWLEDGE_FOCUSED_CASE_IDS,
      focusedSymbolGraphToolCaseIds:
        HEAVY_PYTHON_PACKAGE_NOISE_KNOWLEDGE_FOCUSED_CASE_IDS,
      runHeavySymbolOverviewToolConsumers: false,
      runHeavySymbolContextCommandConsumers: false,
      runAlternateDependencyFocusPromptConsumers: false,
    },
  ];

  assertPromotedNonJsTsKnowledgeRealCoverage(
    smokeCases.flatMap((smokeCase) => smokeCase.explicitSymbolCases ?? []),
  );

  const generatedSmokeRoot = resolve(process.cwd(), GENERATED_SMOKE_ROOT);
  const hasGeneratedSmokeCases = smokeCases.some(
    (smokeCase) => smokeCase.generatedFiles !== undefined,
  );
  if (hasGeneratedSmokeCases) {
    await recreateDirectory(generatedSmokeRoot);
  }

  let executedCount = 0;
  try {
    for (const smokeCase of smokeCases) {
      if (smokeCase.generatedFiles) {
        await recreateDirectory(smokeCase.workspaceRoot);
        await writeWorkspaceFiles(smokeCase.workspaceRoot, smokeCase.generatedFiles);
      }

      if (smokeCase.optional && !(await pathExists(smokeCase.workspaceRoot))) {
        console.log(`${smokeCase.id}: skipped | workspace not found`);
        continue;
      }

      try {
        await runRealWorkspaceKnowledgeSmokeCase(smokeCase);
      } catch (error) {
        if (!smokeCase.optional) {
          throw error;
        }

        const message =
          error instanceof Error ? error.message : String(error);
        console.log(`${smokeCase.id}: skipped | ${message}`);
        continue;
      }
      executedCount += 1;
    }
  } finally {
    if (hasGeneratedSmokeCases) {
      await rm(generatedSmokeRoot, {
        recursive: true,
        force: true,
        maxRetries: DIRECTORY_RM_MAX_RETRIES,
        retryDelay: DIRECTORY_RM_RETRY_DELAY_MS,
      });
    }
  }

  assert(executedCount > 0, "no real workspace knowledge smoke cases executed");
  console.log(
    `P3-H4 real-workspace knowledge consumer smoke passed for ${executedCount} workspaces.`,
  );
}

async function runRealWorkspaceKnowledgeSmokeCase(
  smokeCase: RealWorkspaceKnowledgeSmokeCase,
): Promise<void> {
  const previousProfileState = activeKnowledgeRealSmokeProfile;
  activeKnowledgeRealSmokeProfile = ENABLE_KNOWLEDGE_REAL_SMOKE_PROFILE
    ? {
        workspaceId: smokeCase.id,
        stats: new Map<string, KnowledgeRealSmokeProfileStat>(),
      }
    : null;

  try {
  await withEnvironmentOverrides(smokeCase.environment, async () => {
  const knowledgeStore = new InstrumentedInMemoryRepositoryKnowledgeStore();
  const refreshContext = createWorkspaceRepositoryContext({
    workspaceRoot: smokeCase.workspaceRoot,
    repositoryKnowledgeStore: knowledgeStore,
  });
  const cachedContext = getCachedRepositoryContext(
    createWorkspaceRepositoryContext({
      workspaceRoot: smokeCase.workspaceRoot,
      repositoryKnowledgeStore: knowledgeStore,
    }),
  );
  const refreshedSummary = smokeCase.skipForceRefreshBaselineCheck
    ? null
    : await refreshContext.getSummary({
        forceRefresh: true,
      });
  const cachedSummary = await cachedContext.getSummary();
  const baselineSummary = refreshedSummary ?? cachedSummary;

  assert(
    cachedSummary.totalFiles >= smokeCase.minTotalFiles,
    `${smokeCase.id}: expected at least ${smokeCase.minTotalFiles} files, got ${cachedSummary.totalFiles}`,
  );
  assert(
    cachedSummary.projects.length >= smokeCase.minProjectCount,
    `${smokeCase.id}: expected at least ${smokeCase.minProjectCount} projects, got ${cachedSummary.projects.length}`,
  );
  assert(
    cachedSummary.symbolReferenceEdges.length >=
      smokeCase.minSymbolReferenceEdgeCount,
    `${smokeCase.id}: expected at least ${smokeCase.minSymbolReferenceEdgeCount} symbol reference edges, got ${cachedSummary.symbolReferenceEdges.length}`,
  );
  assertEqual(
    cachedSummary.totalFiles,
    baselineSummary.totalFiles,
    `${smokeCase.id}: cached totalFiles diverged from baseline result`,
  );
  assertEqual(
    cachedSummary.projects.length,
    baselineSummary.projects.length,
    `${smokeCase.id}: cached project count diverged from baseline result`,
  );
  assertEqual(
    cachedSummary.symbolReferenceEdges.length,
    baselineSummary.symbolReferenceEdges.length,
    `${smokeCase.id}: cached symbol reference edge count diverged from baseline result`,
  );

  const symbolCases = smokeCase.explicitSymbolCases
    ? smokeCase.explicitSymbolCases
    : selectKnowledgeConsumerSymbolCases(cachedSummary, smokeCase);
  if (smokeCase.explicitSymbolCases) {
    assertExplicitSymbolCasesCoverUsageKinds({
      workspaceId: smokeCase.id,
      symbolCases,
      requiredUsageKinds: smokeCase.requiredUsageKinds,
    });
  } else {
    assertEqual(
      symbolCases.map((symbolCase) => symbolCase.usageKind).join(","),
      smokeCase.requiredUsageKinds.join(","),
      `${smokeCase.id}: selected usage kinds`,
    );
  }
  if (smokeCase.focusedHeavyConsumerCaseIds) {
    assertFocusedHeavyConsumerCoverage({
      workspaceId: smokeCase.id,
      symbolCases,
      focusedHeavyConsumerCaseIds: smokeCase.focusedHeavyConsumerCaseIds,
      requiredUsageKinds: smokeCase.requiredUsageKinds,
    });
  }
  if (smokeCase.focusedHeavyConsumerUsageKinds) {
    assertFocusedHeavyConsumerUsageCoverage({
      workspaceId: smokeCase.id,
      symbolCases,
      focusedHeavyConsumerUsageKinds: smokeCase.focusedHeavyConsumerUsageKinds,
    });
  }
  const defaultOriginalExportCase = selectOptionalDefaultOriginalSymbolCase(
    cachedSummary,
    smokeCase,
    "export",
  );
  const defaultOriginalImportCase = selectOptionalDefaultOriginalSymbolCase(
    cachedSummary,
    smokeCase,
    "import",
  );
  const dependencyCase =
    smokeCase.explicitDependencyCase ??
    selectKnowledgeDependencyCase(cachedSummary, smokeCase);
  const externalDependencyCase =
    smokeCase.explicitExternalDependencyCase ??
    selectKnowledgeExternalDependencyCase(cachedSummary, smokeCase);
  const focusedHeavyConsumerCaseIds = smokeCase.focusedHeavyConsumerCaseIds
    ? new Set(smokeCase.focusedHeavyConsumerCaseIds)
    : null;
  const focusedToolNarrowingCaseIds = smokeCase.focusedToolNarrowingCaseIds
    ? new Set(smokeCase.focusedToolNarrowingCaseIds)
    : null;
  const focusedProjectsToolCaseIds = smokeCase.focusedProjectsToolCaseIds
    ? new Set(smokeCase.focusedProjectsToolCaseIds)
    : null;
  const focusedSymbolsToolCaseIds = smokeCase.focusedSymbolsToolCaseIds
    ? new Set(smokeCase.focusedSymbolsToolCaseIds)
    : null;
  const focusedSymbolReferencesToolCaseIds =
    smokeCase.focusedSymbolReferencesToolCaseIds
      ? new Set(smokeCase.focusedSymbolReferencesToolCaseIds)
      : null;
  const focusedSymbolGraphToolCaseIds = smokeCase.focusedSymbolGraphToolCaseIds
    ? new Set(smokeCase.focusedSymbolGraphToolCaseIds)
    : null;
  const focusedHeavyConsumerUsageKinds = smokeCase.focusedHeavyConsumerUsageKinds
    ? new Set(smokeCase.focusedHeavyConsumerUsageKinds)
    : null;
  const runDefaultOriginalToolConsumers =
    smokeCase.runDefaultOriginalToolConsumers ?? true;
  const runDefaultOriginalContextCommandConsumers =
    smokeCase.runDefaultOriginalContextCommandConsumers ?? true;
  const runHeavySymbolOverviewToolConsumers =
    smokeCase.runHeavySymbolOverviewToolConsumers ?? true;
  const runHeavySymbolContextCommandConsumers =
    smokeCase.runHeavySymbolContextCommandConsumers ?? true;
  const runAlternateDependencyFocusPromptConsumers =
    smokeCase.runAlternateDependencyFocusPromptConsumers ?? true;
  const shouldRunHeavyConsumerForSymbolCase = (
    symbolCase: KnowledgeConsumerSymbolCase,
  ): boolean =>
    (focusedHeavyConsumerCaseIds === null ||
      (symbolCase.id !== undefined &&
        focusedHeavyConsumerCaseIds.has(symbolCase.id))) &&
    (focusedHeavyConsumerUsageKinds === null ||
      focusedHeavyConsumerUsageKinds.has(symbolCase.usageKind));
  const heavyConsumerCaseCount =
    symbolCases.filter(
      (symbolCase) => shouldRunHeavyConsumerForSymbolCase(symbolCase),
    ).length +
    Number(
      defaultOriginalExportCase !== null &&
        (runDefaultOriginalToolConsumers ||
          runDefaultOriginalContextCommandConsumers),
    ) +
    Number(
      defaultOriginalImportCase !== null &&
        (runDefaultOriginalToolConsumers ||
          runDefaultOriginalContextCommandConsumers),
    );

  for (const symbolCase of symbolCases) {
    await assertDirectRepositoryConsumers({
      workspaceId: smokeCase.id,
      workspaceRoot: smokeCase.workspaceRoot,
      context: cachedContext,
      summary: cachedSummary,
      symbolCase,
    });
    if (shouldRunHeavyConsumerForSymbolCase(symbolCase)) {
      await assertToolRepositoryConsumers({
        workspaceId: smokeCase.id,
        workspaceRoot: smokeCase.workspaceRoot,
        context: cachedContext,
        symbolCase,
        runOverviewToolConsumer: runHeavySymbolOverviewToolConsumers,
        runFilteredNarrowingConsumers:
          focusedToolNarrowingCaseIds === null ||
          (symbolCase.id !== undefined &&
            focusedToolNarrowingCaseIds.has(symbolCase.id)),
        runProjectsToolConsumer:
          focusedProjectsToolCaseIds === null ||
          (symbolCase.id !== undefined &&
            focusedProjectsToolCaseIds.has(symbolCase.id)),
        runSymbolsToolConsumer:
          focusedSymbolsToolCaseIds === null ||
          (symbolCase.id !== undefined &&
            focusedSymbolsToolCaseIds.has(symbolCase.id)),
        runSymbolReferencesToolConsumer:
          focusedSymbolReferencesToolCaseIds === null ||
          (symbolCase.id !== undefined &&
            focusedSymbolReferencesToolCaseIds.has(symbolCase.id)),
        runSymbolGraphToolConsumer:
          focusedSymbolGraphToolCaseIds === null ||
          (symbolCase.id !== undefined &&
            focusedSymbolGraphToolCaseIds.has(symbolCase.id)),
      });
      if (runHeavySymbolContextCommandConsumers) {
        await assertContextCommandConsumers({
          workspaceId: smokeCase.id,
          workspaceRoot: smokeCase.workspaceRoot,
          knowledgeStore,
          context: cachedContext,
          symbolCase,
        });
      }
    }
  }
  if (defaultOriginalExportCase) {
    await assertDirectRepositoryConsumers({
      workspaceId: smokeCase.id,
      workspaceRoot: smokeCase.workspaceRoot,
      context: cachedContext,
      summary: cachedSummary,
      symbolCase: defaultOriginalExportCase,
    });
    if (runDefaultOriginalToolConsumers) {
      await assertToolRepositoryConsumers({
        workspaceId: smokeCase.id,
        workspaceRoot: smokeCase.workspaceRoot,
        context: cachedContext,
        symbolCase: defaultOriginalExportCase,
        runOverviewToolConsumer: runHeavySymbolOverviewToolConsumers,
        runFilteredNarrowingConsumers:
          focusedToolNarrowingCaseIds === null ||
          (defaultOriginalExportCase.id !== undefined &&
            focusedToolNarrowingCaseIds.has(defaultOriginalExportCase.id)),
        runProjectsToolConsumer:
          focusedProjectsToolCaseIds === null ||
          (defaultOriginalExportCase.id !== undefined &&
            focusedProjectsToolCaseIds.has(defaultOriginalExportCase.id)),
        runSymbolsToolConsumer:
          focusedSymbolsToolCaseIds === null ||
          (defaultOriginalExportCase.id !== undefined &&
            focusedSymbolsToolCaseIds.has(defaultOriginalExportCase.id)),
        runSymbolReferencesToolConsumer:
          focusedSymbolReferencesToolCaseIds === null ||
          (defaultOriginalExportCase.id !== undefined &&
            focusedSymbolReferencesToolCaseIds.has(defaultOriginalExportCase.id)),
        runSymbolGraphToolConsumer:
          focusedSymbolGraphToolCaseIds === null ||
          (defaultOriginalExportCase.id !== undefined &&
            focusedSymbolGraphToolCaseIds.has(defaultOriginalExportCase.id)),
      });
    }
    if (runDefaultOriginalContextCommandConsumers) {
      await assertContextCommandConsumers({
        workspaceId: smokeCase.id,
        workspaceRoot: smokeCase.workspaceRoot,
        knowledgeStore,
        context: cachedContext,
        symbolCase: defaultOriginalExportCase,
      });
    }
  }
  if (defaultOriginalImportCase) {
    await assertDirectRepositoryConsumers({
      workspaceId: smokeCase.id,
      workspaceRoot: smokeCase.workspaceRoot,
      context: cachedContext,
      summary: cachedSummary,
      symbolCase: defaultOriginalImportCase,
    });
    if (runDefaultOriginalToolConsumers) {
      await assertToolRepositoryConsumers({
        workspaceId: smokeCase.id,
        workspaceRoot: smokeCase.workspaceRoot,
        context: cachedContext,
        symbolCase: defaultOriginalImportCase,
        runOverviewToolConsumer: runHeavySymbolOverviewToolConsumers,
        runFilteredNarrowingConsumers:
          focusedToolNarrowingCaseIds === null ||
          (defaultOriginalImportCase.id !== undefined &&
            focusedToolNarrowingCaseIds.has(defaultOriginalImportCase.id)),
        runProjectsToolConsumer:
          focusedProjectsToolCaseIds === null ||
          (defaultOriginalImportCase.id !== undefined &&
            focusedProjectsToolCaseIds.has(defaultOriginalImportCase.id)),
        runSymbolsToolConsumer:
          focusedSymbolsToolCaseIds === null ||
          (defaultOriginalImportCase.id !== undefined &&
            focusedSymbolsToolCaseIds.has(defaultOriginalImportCase.id)),
        runSymbolReferencesToolConsumer:
          focusedSymbolReferencesToolCaseIds === null ||
          (defaultOriginalImportCase.id !== undefined &&
            focusedSymbolReferencesToolCaseIds.has(defaultOriginalImportCase.id)),
        runSymbolGraphToolConsumer:
          focusedSymbolGraphToolCaseIds === null ||
          (defaultOriginalImportCase.id !== undefined &&
            focusedSymbolGraphToolCaseIds.has(defaultOriginalImportCase.id)),
      });
    }
    if (runDefaultOriginalContextCommandConsumers) {
      await assertContextCommandConsumers({
        workspaceId: smokeCase.id,
        workspaceRoot: smokeCase.workspaceRoot,
        knowledgeStore,
        context: cachedContext,
        symbolCase: defaultOriginalImportCase,
      });
    }
  }
  await assertDirectDependencyConsumers({
    workspaceId: smokeCase.id,
    context: cachedContext,
    dependencyCase,
  });
  await assertToolDependencyConsumers({
    workspaceId: smokeCase.id,
    workspaceRoot: smokeCase.workspaceRoot,
    context: cachedContext,
    dependencyCase,
  });
  await assertDependencyFocusPromptConsumers({
    workspaceId: smokeCase.id,
    workspaceRoot: smokeCase.workspaceRoot,
    knowledgeStore,
    context: cachedContext,
    dependencyCase,
    runAlternateFocus: runAlternateDependencyFocusPromptConsumers,
  });
  await assertDirectExternalDependencyConsumers({
    workspaceId: smokeCase.id,
    context: cachedContext,
    externalDependencyCase,
  });
  await assertToolExternalDependencyConsumers({
    workspaceId: smokeCase.id,
    workspaceRoot: smokeCase.workspaceRoot,
    context: cachedContext,
    externalDependencyCase,
  });

  assertEqual(
    knowledgeStore.writeCount,
    1,
    `${smokeCase.id}: consumers should not force extra knowledge snapshot writes`,
  );
  assert(
    knowledgeStore.readCount >= 1,
    `${smokeCase.id}: cached context did not read the in-memory snapshot`,
  );

  console.log(
    [
      `${smokeCase.id}: ok`,
      `totalFiles=${cachedSummary.totalFiles}`,
      `projects=${cachedSummary.projects.length}`,
      `edges=${cachedSummary.symbolReferenceEdges.length}`,
      `cases=${symbolCases.length}`,
      `heavyCases=${heavyConsumerCaseCount}`,
      `usage=${symbolCases.map((symbolCase) => symbolCase.usageKind).join(",")}`,
      `defaultOriginalExport=${defaultOriginalExportCase?.usageKind ?? "none"}`,
      `defaultOriginalImport=${defaultOriginalImportCase?.usageKind ?? "none"}`,
      `snapshotWrites=${knowledgeStore.writeCount}`,
    ].join(" | "),
  );
  if (ENABLE_KNOWLEDGE_REAL_SMOKE_PROFILE) {
    for (const line of renderKnowledgeRealSmokeProfileSummary()) {
      console.log(line);
    }
  }
  });
  } finally {
    activeKnowledgeRealSmokeProfile = previousProfileState;
  }
}

async function withEnvironmentOverrides<T>(
  environment: Readonly<Record<string, string>> | undefined,
  run: () => Promise<T>,
): Promise<T> {
  if (!environment || Object.keys(environment).length === 0) {
    return run();
  }

  const previousValues = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(environment)) {
    previousValues.set(key, process.env[key]);
    process.env[key] = value;
  }

  try {
    return await run();
  } finally {
    for (const [key, previousValue] of previousValues.entries()) {
      if (previousValue === undefined) {
        delete process.env[key];
        continue;
      }
      process.env[key] = previousValue;
    }
  }
}

async function assertDirectRepositoryConsumers(params: {
  workspaceId: string;
  workspaceRoot: string;
  context: ReturnType<typeof createWorkspaceRepositoryContext>;
  summary: RepoSummary;
  symbolCase: KnowledgeConsumerSymbolCase;
}): Promise<void> {
  const { context, symbolCase, workspaceId } = params;
  const query = createKnowledgeConsumerQuery(symbolCase);
  const projectSignals = await getCachedProjectSignals({
    context,
    path: symbolCase.referencePath,
    primaryOnly: true,
  });
  const retrieval = await context.retrieve({
    query,
    focusPath: symbolCase.referencePath,
    limit: 5,
  });
  const definitions = await context.getSymbolDefinitions({
    name: symbolCase.name,
    kind: symbolCase.kind,
    family: symbolCase.family,
    root: symbolCase.root,
    path: symbolCase.definitionPath,
    limit: QUERY_LIMIT,
  });
  const symbolReferences = await context.getSymbolReferences({
    name: symbolCase.name,
    kind: symbolCase.kind,
    family: symbolCase.family,
    root: symbolCase.root,
    usageKind: symbolCase.usageKind,
    limit: QUERY_LIMIT,
    projectLimit: QUERY_LIMIT,
  });
  const symbolGraph = await context.getSymbolGraph({
    name: symbolCase.name,
    kind: symbolCase.kind,
    family: symbolCase.family,
    root: symbolCase.root,
    usageKind: symbolCase.usageKind,
    limit: QUERY_LIMIT,
    projectLimit: QUERY_LIMIT,
    edgeLimit: QUERY_LIMIT,
  });
  const overviewText = await renderRepositoryOverviewText({
    repositoryContext: context,
    query,
    focusPath: symbolCase.referencePath,
    limit: 5,
  });
  const taskContext = await getCachedTaskContext({
    context,
    task: query,
    focusPath: symbolCase.referencePath,
  });

  assert(
    projectSignals.primaryProject !== null,
    `${workspaceId}: cached repo_projects consumer returned no primary project`,
  );
  assertEqual(
    projectSignals.primaryProject.root,
    symbolCase.root,
    `${workspaceId}: cached primary owner root`,
  );
  assertEqual(
    projectSignals.primaryProject.family,
    symbolCase.family,
    `${workspaceId}: cached primary owner family`,
  );
  assert(
    retrieval.matches.some(
      (match) =>
        match.path === symbolCase.referencePath ||
        match.path === symbolCase.definitionPath,
    ),
    `${workspaceId}: cached retrieval missed selected reference/definition paths`,
  );
  assertForbiddenPathsNotInRetrievalMatches({
    workspaceId,
    label: `cached retrieval (${symbolCase.family}:${symbolCase.name}:${symbolCase.kind}:${symbolCase.usageKind}:${symbolCase.referencePath})`,
    matches: retrieval.matches,
    forbiddenPaths: getForbiddenRetrievalPaths(symbolCase),
  });
  if (symbolCase.source === "text") {
    assertSymbolCaseRetrievalFocusEvidence({
      workspaceId,
      label: `cached retrieval (${symbolCase.family}:${symbolCase.name}:${symbolCase.kind}:${symbolCase.usageKind}:${symbolCase.referencePath})`,
      retrieval,
      symbolCase,
    });
  }
  assert(
    definitions.definitions.some(
      (definition) =>
        definition.path === symbolCase.definitionPath &&
        definition.line === symbolCase.definitionLine &&
        definition.root === symbolCase.root,
    ),
    `${workspaceId}: cached symbol definitions missed selected definition`,
  );
  assert(
    definitions.definitions.every(
      (definition) =>
        !(
          symbolCase.forbiddenDefinitionPaths?.includes(definition.path) ?? false
        ),
    ),
    `${workspaceId}: cached symbol definitions leaked a forbidden definition`,
  );
  assert(
    symbolReferences.definitions.every(
      (definition) =>
        !(
          symbolCase.forbiddenDefinitionPaths?.includes(definition.path) ?? false
        ),
    ),
    `${workspaceId}: cached symbol references leaked a forbidden definition`,
  );
  assert(
    symbolReferences.files.some(
      (file) =>
        file.path === symbolCase.referencePath &&
        file.usageKinds.includes(symbolCase.usageKind),
    ),
    `${workspaceId}: cached symbol references missed selected reference file | case=${symbolCase.family}:${symbolCase.name}:${symbolCase.kind}:${symbolCase.usageKind}:${symbolCase.referencePath} | files=${symbolReferences.files
      .map((file) => `${file.path}:${file.usageKinds.join(",")}`)
      .join("|")}`,
  );
  assert(
    symbolGraph.edges.some(
      (edge) =>
        edge.source === symbolCase.source &&
        edge.definitionPath === symbolCase.definitionPath &&
        edge.definitionLine === symbolCase.definitionLine &&
        edge.referencePath === symbolCase.referencePath &&
        edge.referenceLine === symbolCase.referenceLine &&
        edge.referenceColumn === symbolCase.referenceColumn &&
        edge.usageKind === symbolCase.usageKind &&
        (symbolCase.expectedResolutionKind === undefined ||
          edge.resolutionKind === symbolCase.expectedResolutionKind) &&
        (symbolCase.expectedResolutionDetailIncludes === undefined ||
          edge.resolutionDetail?.includes(
            symbolCase.expectedResolutionDetailIncludes,
          ) === true),
    ),
    `${workspaceId}: cached symbol graph missed selected ${symbolCase.source} edge | expected=${symbolCase.definitionPath}:${symbolCase.definitionLine}->${symbolCase.referencePath}:${symbolCase.referenceLine}:${symbolCase.referenceColumn}:${symbolCase.usageKind} | actual=${symbolGraph.edges
      .filter(
        (edge) =>
          edge.definitionPath === symbolCase.definitionPath &&
          edge.referencePath === symbolCase.referencePath &&
          edge.usageKind === symbolCase.usageKind,
      )
      .map(
        (edge) =>
          `${edge.definitionPath}:${edge.definitionLine}->${edge.referencePath}:${edge.referenceLine}:${edge.referenceColumn}:${edge.usageKind}:${edge.source}`,
      )
      .join("|")}`,
  );
  assert(
    symbolGraph.definitions.every(
      (definition) =>
        !(
          symbolCase.forbiddenDefinitionPaths?.includes(definition.path) ?? false
        ),
    ),
    `${workspaceId}: cached symbol graph leaked a forbidden definition`,
  );
  assert(
    symbolGraph.edges.every(
      (edge) =>
        !(
          symbolCase.forbiddenDefinitionPaths?.includes(edge.definitionPath) ?? false
        ),
    ),
    `${workspaceId}: cached symbol graph leaked a forbidden edge`,
  );
  if (resolveExpectedAggregationMode(symbolCase) === "same-root-multi-definition") {
    assertEqual(
      symbolReferences.aggregationMode,
      "same-root-multi-definition",
      `${workspaceId}: cached symbol references aggregation mode`,
    );
    assert(
      symbolReferences.narrowingFilters.includes("definitionPath/definitionLine") &&
        symbolReferences.narrowingFilters.includes("resolutionKind/resolutionDetail"),
      `${workspaceId}: cached symbol references missed narrowing filters`,
    );
    if (symbolCase.usageKind !== "import") {
      assert(
        symbolReferences.narrowingFilters.includes(
          "referenceLine/referenceColumn",
        ),
        `${workspaceId}: cached symbol references missed occurrence narrowing filter`,
      );
    }
    assertEqual(
      symbolGraph.aggregationMode,
      "same-root-multi-definition",
      `${workspaceId}: cached symbol graph aggregation mode`,
    );
    assert(
      symbolGraph.narrowingFilters.includes("definitionPath/definitionLine") &&
        symbolGraph.narrowingFilters.includes("resolutionKind/resolutionDetail"),
      `${workspaceId}: cached symbol graph missed narrowing filters`,
    );
    if (symbolCase.usageKind !== "import") {
      assert(
        symbolGraph.narrowingFilters.includes("referenceLine/referenceColumn"),
        `${workspaceId}: cached symbol graph missed occurrence narrowing filter`,
      );
    }
  }
  if (
    symbolCase.expectedResolutionKind !== undefined ||
    symbolCase.expectedResolutionDetailIncludes !== undefined
  ) {
    const requiresResolutionOccurrenceIsolation =
      shouldRequireResolutionOccurrenceIsolation(symbolCase);
    const definitionScopedSymbolReferences = await context.getSymbolReferences({
      name: symbolCase.name,
      kind: symbolCase.kind,
      family: symbolCase.family,
      root: symbolCase.root,
      definitionPath: symbolCase.definitionPath,
      definitionLine: symbolCase.definitionLine,
      usageKind: symbolCase.usageKind,
      limit: QUERY_LIMIT,
      projectLimit: QUERY_LIMIT,
    });
    assert(
      definitionScopedSymbolReferences.found &&
        definitionScopedSymbolReferences.matchedDefinitionCount === 1 &&
        definitionScopedSymbolReferences.definitions.length === 1 &&
        definitionScopedSymbolReferences.definitions[0]?.path ===
          symbolCase.definitionPath &&
        definitionScopedSymbolReferences.definitions[0]?.line ===
          symbolCase.definitionLine,
      `${workspaceId}: definition-scoped symbol references did not isolate the selected definition`,
    );

    const definitionScopedSymbolGraph = await context.getSymbolGraph({
      name: symbolCase.name,
      kind: symbolCase.kind,
      family: symbolCase.family,
      root: symbolCase.root,
      definitionPath: symbolCase.definitionPath,
      definitionLine: symbolCase.definitionLine,
      usageKind: symbolCase.usageKind,
      limit: QUERY_LIMIT,
      projectLimit: QUERY_LIMIT,
      edgeLimit: QUERY_LIMIT,
    });
    assert(
      definitionScopedSymbolGraph.found &&
        definitionScopedSymbolGraph.matchedDefinitionCount === 1 &&
        definitionScopedSymbolGraph.definitions.length === 1 &&
        definitionScopedSymbolGraph.definitions[0]?.path ===
          symbolCase.definitionPath &&
        definitionScopedSymbolGraph.definitions[0]?.line ===
          symbolCase.definitionLine &&
        definitionScopedSymbolGraph.edges.some(
          (edge) =>
            edge.definitionPath === symbolCase.definitionPath &&
            edge.referencePath === symbolCase.referencePath,
        ),
      `${workspaceId}: definition-scoped symbol graph did not isolate the selected definition`,
    );

    const resolvedSymbolReferences = await context.getSymbolReferences({
      name: symbolCase.name,
      kind: symbolCase.kind,
      family: symbolCase.family,
      root: symbolCase.root,
      usageKind: symbolCase.usageKind,
      resolutionKind: symbolCase.expectedResolutionKind ?? undefined,
      resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
      limit: QUERY_LIMIT,
      projectLimit: QUERY_LIMIT,
    });
    assert(
      resolvedSymbolReferences.found &&
        resolvedSymbolReferences.matchedDefinitionCount === 1 &&
        resolvedSymbolReferences.definitions.length === 1 &&
        resolvedSymbolReferences.definitions[0]?.path === symbolCase.definitionPath &&
        resolvedSymbolReferences.definitions[0]?.line === symbolCase.definitionLine &&
        resolvedSymbolReferences.files.some(
          (file) =>
            file.path === symbolCase.referencePath &&
            file.usageKinds.includes(symbolCase.usageKind),
        ),
      `${workspaceId}: resolved symbol references did not isolate the selected definition`,
    );

    const resolvedSymbolGraph = await context.getSymbolGraph({
      name: symbolCase.name,
      kind: symbolCase.kind,
      family: symbolCase.family,
      root: symbolCase.root,
      usageKind: symbolCase.usageKind,
      resolutionKind: symbolCase.expectedResolutionKind ?? undefined,
      resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
      limit: QUERY_LIMIT,
      projectLimit: QUERY_LIMIT,
      edgeLimit: QUERY_LIMIT,
    });
    assert(
      resolvedSymbolGraph.found &&
        resolvedSymbolGraph.matchedDefinitionCount === 1 &&
        resolvedSymbolGraph.definitions.length === 1 &&
        resolvedSymbolGraph.definitions[0]?.path === symbolCase.definitionPath &&
        resolvedSymbolGraph.definitions[0]?.line === symbolCase.definitionLine &&
        resolvedSymbolGraph.matchedEdgeCount === 1 &&
        resolvedSymbolGraph.edges.length === 1 &&
        resolvedSymbolGraph.edges[0]?.definitionPath === symbolCase.definitionPath &&
        resolvedSymbolGraph.edges[0]?.referencePath === symbolCase.referencePath,
      `${workspaceId}: resolved symbol graph did not isolate the selected definition`,
    );
    if (requiresResolutionOccurrenceIsolation) {
      const resolvedOccurrenceSymbolReferences = await context.getSymbolReferences({
        name: symbolCase.name,
        kind: symbolCase.kind,
        family: symbolCase.family,
        root: symbolCase.root,
        usageKind: symbolCase.usageKind,
        resolutionKind: symbolCase.expectedResolutionKind ?? undefined,
        resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
        referenceLine: symbolCase.referenceLine,
        referenceColumn: symbolCase.referenceColumn,
        limit: QUERY_LIMIT,
        projectLimit: QUERY_LIMIT,
      });
      assert(
        resolvedOccurrenceSymbolReferences.found &&
          resolvedOccurrenceSymbolReferences.matchedDefinitionCount === 1 &&
          resolvedOccurrenceSymbolReferences.definitions.length === 1 &&
          resolvedOccurrenceSymbolReferences.definitions[0]?.path ===
            symbolCase.definitionPath &&
          resolvedOccurrenceSymbolReferences.definitions[0]?.line ===
            symbolCase.definitionLine &&
          resolvedOccurrenceSymbolReferences.matchedFileCount === 1 &&
          resolvedOccurrenceSymbolReferences.totalReferenceCount === 1 &&
          resolvedOccurrenceSymbolReferences.files.length === 1 &&
          resolvedOccurrenceSymbolReferences.files[0]?.path ===
            symbolCase.referencePath,
        `${workspaceId}: resolution + occurrence symbol references did not isolate the selected definition`,
      );

      const resolvedOccurrenceSymbolGraph = await context.getSymbolGraph({
        name: symbolCase.name,
        kind: symbolCase.kind,
        family: symbolCase.family,
        root: symbolCase.root,
        usageKind: symbolCase.usageKind,
        resolutionKind: symbolCase.expectedResolutionKind ?? undefined,
        resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
        referenceLine: symbolCase.referenceLine,
        referenceColumn: symbolCase.referenceColumn,
        limit: QUERY_LIMIT,
        projectLimit: QUERY_LIMIT,
        edgeLimit: QUERY_LIMIT,
      });
      assert(
        resolvedOccurrenceSymbolGraph.found &&
          resolvedOccurrenceSymbolGraph.matchedDefinitionCount === 1 &&
          resolvedOccurrenceSymbolGraph.definitions.length === 1 &&
          resolvedOccurrenceSymbolGraph.definitions[0]?.path ===
            symbolCase.definitionPath &&
          resolvedOccurrenceSymbolGraph.definitions[0]?.line ===
            symbolCase.definitionLine &&
          resolvedOccurrenceSymbolGraph.matchedEdgeCount === 1 &&
          resolvedOccurrenceSymbolGraph.edges.length === 1 &&
          resolvedOccurrenceSymbolGraph.edges[0]?.definitionPath ===
            symbolCase.definitionPath &&
          resolvedOccurrenceSymbolGraph.edges[0]?.definitionLine ===
            symbolCase.definitionLine &&
          resolvedOccurrenceSymbolGraph.edges[0]?.referencePath ===
            symbolCase.referencePath &&
          resolvedOccurrenceSymbolGraph.edges[0]?.referenceLine ===
            symbolCase.referenceLine &&
          resolvedOccurrenceSymbolGraph.edges[0]?.referenceColumn ===
            symbolCase.referenceColumn,
        `${workspaceId}: resolution + occurrence symbol graph did not isolate the selected definition`,
      );
    }
    if (symbolCase.usageKind !== "import") {
      const occurrenceScopedSymbolReferences = await context.getSymbolReferences({
        name: symbolCase.name,
        kind: symbolCase.kind,
        family: symbolCase.family,
        root: symbolCase.root,
        usageKind: symbolCase.usageKind,
        referenceLine: symbolCase.referenceLine,
        referenceColumn: symbolCase.referenceColumn,
        limit: QUERY_LIMIT,
        projectLimit: QUERY_LIMIT,
      });
      assert(
        occurrenceScopedSymbolReferences.found &&
          occurrenceScopedSymbolReferences.matchedDefinitionCount === 1 &&
          occurrenceScopedSymbolReferences.definitions.length === 1 &&
          occurrenceScopedSymbolReferences.definitions[0]?.path ===
            symbolCase.definitionPath &&
          occurrenceScopedSymbolReferences.definitions[0]?.line ===
            symbolCase.definitionLine,
        `${workspaceId}: occurrence-scoped symbol references did not isolate the selected definition`,
      );

      const occurrenceScopedSymbolGraph = await context.getSymbolGraph({
        name: symbolCase.name,
        kind: symbolCase.kind,
        family: symbolCase.family,
        root: symbolCase.root,
        usageKind: symbolCase.usageKind,
        referenceLine: symbolCase.referenceLine,
        referenceColumn: symbolCase.referenceColumn,
        limit: QUERY_LIMIT,
        projectLimit: QUERY_LIMIT,
        edgeLimit: QUERY_LIMIT,
      });
      assert(
        occurrenceScopedSymbolGraph.found &&
          occurrenceScopedSymbolGraph.matchedDefinitionCount === 1 &&
          occurrenceScopedSymbolGraph.definitions.length === 1 &&
          occurrenceScopedSymbolGraph.definitions[0]?.path ===
            symbolCase.definitionPath &&
          occurrenceScopedSymbolGraph.matchedEdgeCount === 1 &&
          occurrenceScopedSymbolGraph.edges.length === 1 &&
          occurrenceScopedSymbolGraph.edges[0]?.definitionPath ===
            symbolCase.definitionPath,
        `${workspaceId}: occurrence-scoped symbol graph did not isolate the selected definition`,
      );
    }
  }
  assertRepositoryPromptContainsFocusEvidence({
    workspaceId,
    label: "overview",
    text: overviewText,
    symbolCase,
  });
  assertPromptProjectFactEvidence({
    workspaceId,
    label: "overview",
    text: overviewText,
    project: projectSignals.primaryProject,
  });
  assertForbiddenPathsNotInPromptRetrievalLines({
    workspaceId,
    label: "overview",
    text: overviewText,
    forbiddenPaths: getForbiddenRetrievalPaths(symbolCase),
  });
  if (symbolCase.source === "text") {
    assertSymbolCasePromptRetrievalEvidence({
      workspaceId,
      label: "overview",
      text: overviewText,
      symbolCase,
    });
  }
  assertRepositoryPromptContainsFocusEvidence({
    workspaceId,
    label: "task context",
    text: taskContext.prompt,
    symbolCase,
  });
  assertPromptProjectFactEvidence({
    workspaceId,
    label: "task context",
    text: taskContext.prompt,
    project: projectSignals.primaryProject,
  });
  assertForbiddenPathsNotInPromptRetrievalLines({
    workspaceId,
    label: "task context",
    text: taskContext.prompt,
    forbiddenPaths: getForbiddenRetrievalPaths(symbolCase),
  });
  if (symbolCase.source === "text") {
    assertSymbolCasePromptRetrievalEvidence({
      workspaceId,
      label: "task context",
      text: taskContext.prompt,
      symbolCase,
    });
  }
  assertEqual(
    taskContext.summary.totalFiles,
    params.summary.totalFiles,
    `${workspaceId}: task context summary did not come from cached repository knowledge`,
  );
}

async function assertDirectDependencyConsumers(params: {
  workspaceId: string;
  context: ReturnType<typeof createWorkspaceRepositoryContext>;
  dependencyCase: KnowledgeDependencyCase;
}): Promise<void> {
  const { context, dependencyCase, workspaceId } = params;
  const dependencyNeighborhood = await context.getDependencyNeighborhood({
    path: dependencyCase.dependencyPath,
    direction: "both",
    depth: 1,
    limit: QUERY_LIMIT,
  });
  const dependencyPath = await context.getDependencyPath({
    fromPath: dependencyCase.dependentPath,
    toPath: dependencyCase.dependencyPath,
    direction: "outgoing",
    maxDepth: 5,
  });
  const impactReport = await context.getImpactReport({
    path: dependencyCase.dependencyPath,
    maxDepth: 1,
    limit: QUERY_LIMIT,
    projectLimit: QUERY_LIMIT,
  });
  const dependentProject = await getCachedProjectSignals({
    context,
    path: dependencyCase.dependentPath,
    primaryOnly: true,
  });

  assert(
    hasDependencyNeighbor(dependencyNeighborhood, dependencyCase.dependentPath, 1),
    `${workspaceId}: cached dependency neighborhood missed selected dependent file`,
  );
  assertEqual(
    dependencyPath.found,
    true,
    `${workspaceId}: cached dependency path should find selected direct edge`,
  );
  assertEqual(
    dependencyPath.edgeCount,
    1,
    `${workspaceId}: cached dependency path should stay on selected direct edge`,
  );
  assertEqual(
    dependencyPath.path.join("\0"),
    [dependencyCase.dependentPath, dependencyCase.dependencyPath].join("\0"),
    `${workspaceId}: cached dependency path`,
  );
  assert(
    impactReport.files.some(
      (file) => file.path === dependencyCase.dependentPath && file.depth === 1,
    ),
    `${workspaceId}: cached impact report missed selected dependent file`,
  );
  if (dependentProject.primaryProject) {
    assert(
      impactReport.projects.some(
        (project) =>
          project.root === dependentProject.primaryProject?.root &&
          project.families.includes(dependentProject.primaryProject.family),
      ),
      `${workspaceId}: cached impact report missed selected dependent project root`,
    );
  }
}

async function assertToolRepositoryConsumers(params: {
  workspaceId: string;
  workspaceRoot: string;
  context: ReturnType<typeof createWorkspaceRepositoryContext>;
  symbolCase: KnowledgeConsumerSymbolCase;
  runOverviewToolConsumer: boolean;
  runFilteredNarrowingConsumers: boolean;
  runProjectsToolConsumer: boolean;
  runSymbolsToolConsumer: boolean;
  runSymbolReferencesToolConsumer: boolean;
  runSymbolGraphToolConsumer: boolean;
}): Promise<void> {
  const {
    context,
    runFilteredNarrowingConsumers,
    runOverviewToolConsumer,
    runProjectsToolConsumer,
    runSymbolGraphToolConsumer,
    runSymbolReferencesToolConsumer,
    runSymbolsToolConsumer,
    symbolCase,
    workspaceId,
    workspaceRoot,
  } = params;
  const query = createKnowledgeConsumerQuery(symbolCase);
  const projectSignals = await getCachedProjectSignals({
    context,
    path: symbolCase.referencePath,
    primaryOnly: true,
  });
  const toolContext: ToolContext = {
    workspaceRoot,
    approvalMode: "always",
    role: "single-agent",
    runId: `knowledge-real-smoke:${workspaceId}`,
    repositoryContext: context,
  };
  const projectText = runProjectsToolConsumer
    ? await runSmokeTool({
        label: workspaceId,
        tool: repoProjectsTool,
        rawArgs: {
          path: symbolCase.referencePath,
          primaryOnly: true,
        },
        context: toolContext,
      })
    : null;
  const symbolsText = runSymbolsToolConsumer
    ? await runSmokeTool({
        label: workspaceId,
        tool: repoSymbolsTool,
        rawArgs: {
          name: symbolCase.name,
          kind: symbolCase.kind,
          family: symbolCase.family,
          root: symbolCase.root,
          path: symbolCase.definitionPath,
          limit: TOOL_LIMIT,
        },
        context: toolContext,
      })
    : null;
  const symbolReferencesText = runSymbolReferencesToolConsumer
    ? await runSmokeTool({
        label: workspaceId,
        tool: repoSymbolReferencesTool,
        rawArgs: {
          name: symbolCase.name,
          kind: symbolCase.kind,
          family: symbolCase.family,
          root: symbolCase.root,
          usageKind: symbolCase.usageKind,
          limit: TOOL_LIMIT,
          projectLimit: TOOL_LIMIT,
        },
        context: toolContext,
      })
    : null;
  const symbolGraphText = runSymbolGraphToolConsumer
    ? await runSmokeTool({
        label: workspaceId,
        tool: repoSymbolGraphTool,
        rawArgs: {
          name: symbolCase.name,
          kind: symbolCase.kind,
          family: symbolCase.family,
          root: symbolCase.root,
          usageKind: symbolCase.usageKind,
          limit: TOOL_LIMIT,
          projectLimit: TOOL_LIMIT,
          edgeLimit: TOOL_LIMIT,
        },
        context: toolContext,
      })
    : null;
  const overviewText = runOverviewToolConsumer
    ? await runSmokeTool({
        label: workspaceId,
        tool: repoOverviewTool,
        rawArgs: {
          query,
          focusPath: symbolCase.referencePath,
          limit: 5,
        },
        context: toolContext,
      })
    : null;

  if (projectText !== null) {
    assert(
      projectText.includes("Primary owner:") &&
        projectText.includes(`${symbolCase.root} [`),
      `${workspaceId}: repo_projects tool missed cached owner root evidence`,
    );
    assertRepoProjectsToolFactEvidence({
      workspaceId,
      text: projectText,
      project: projectSignals.primaryProject,
    });
  }
  if (symbolsText !== null) {
    assert(
      symbolsText.includes("Matched definitions:") &&
        symbolsText.includes(
          `path=${symbolCase.definitionPath}:${symbolCase.definitionLine}`,
        ),
      `${workspaceId}: repo_symbols tool missed cached definition evidence`,
    );
    assert(
      !(
        symbolCase.forbiddenDefinitionPaths?.some((path) => symbolsText.includes(path)) ??
        false
      ),
      `${workspaceId}: repo_symbols tool leaked a forbidden definition`,
    );
  }
  if (symbolReferencesText !== null) {
    assert(
      symbolReferencesText.includes("Matched files:") &&
        symbolReferencesText.includes(`- ${symbolCase.referencePath} |`) &&
        symbolReferencesText.includes(`usage=${symbolCase.usageKind}`),
      `${workspaceId}: repo_symbol_references tool missed cached reference evidence`,
    );
    assert(
      !(
        symbolCase.forbiddenDefinitionPaths?.some((path) =>
          symbolReferencesText.includes(path),
        ) ?? false
      ),
      `${workspaceId}: repo_symbol_references tool leaked a forbidden definition`,
    );
  }
  if (symbolGraphText !== null) {
    assert(
      symbolGraphText.includes("Matched edges:") &&
        symbolGraphText.includes(
          `-> ${symbolCase.referencePath}:${symbolCase.referenceLine}:${symbolCase.referenceColumn}`,
        ) &&
        symbolGraphText.includes(`usage=${symbolCase.usageKind}`) &&
        symbolGraphText.includes(`source=${symbolCase.source}`),
      `${workspaceId}: repo_symbol_graph tool missed cached ${symbolCase.source} edge evidence`,
    );
  }
  if (
    symbolGraphText !== null &&
    (symbolCase.expectedResolutionKind !== undefined ||
      symbolCase.expectedResolutionDetailIncludes !== undefined)
  ) {
    const matchingToolGraphLine = symbolGraphText
      .split(/\r?\n/)
      .find(
        (line) =>
          line.includes(
            `${symbolCase.definitionPath}:${symbolCase.definitionLine}:${symbolCase.kind}:${symbolCase.name} -> ${symbolCase.referencePath}:${symbolCase.referenceLine}:${symbolCase.referenceColumn}`,
          ) && line.includes(`| usage=${symbolCase.usageKind}`),
      );
    assert(
      matchingToolGraphLine,
      `${workspaceId}: repo_symbol_graph tool missed cached resolution evidence line`,
    );
    if (symbolCase.expectedResolutionKind !== undefined) {
      assert(
        matchingToolGraphLine.includes(
          `resolution=${symbolCase.expectedResolutionKind}`,
        ),
        `${workspaceId}: repo_symbol_graph tool missed cached resolution kind`,
      );
    }
    if (symbolCase.expectedResolutionDetailIncludes !== undefined) {
      assert(
        matchingToolGraphLine.includes(
          symbolCase.expectedResolutionDetailIncludes,
        ),
        `${workspaceId}: repo_symbol_graph tool missed cached resolution detail`,
      );
    }
  }
  assert(
    symbolGraphText === null ||
      !(
        symbolCase.forbiddenDefinitionPaths?.some((path) =>
          symbolGraphText.includes(path),
        ) ?? false
      ),
    `${workspaceId}: repo_symbol_graph tool leaked a forbidden definition`,
  );
  if (resolveExpectedAggregationMode(symbolCase) === "same-root-multi-definition") {
    if (symbolReferencesText !== null) {
      assert(
        symbolReferencesText.includes(
          "Aggregation mode: same-root-multi-definition",
        ) &&
          symbolReferencesText.includes(
            "Narrowing filters: definitionPath/definitionLine",
          ) &&
          symbolReferencesText.includes("resolutionKind/resolutionDetail"),
        `${workspaceId}: repo_symbol_references tool missed aggregation guidance`,
      );
      if (symbolCase.usageKind !== "import") {
        assert(
          symbolReferencesText.includes("referenceLine/referenceColumn"),
          `${workspaceId}: repo_symbol_references tool missed occurrence narrowing guidance`,
        );
      }
    }
    if (symbolGraphText !== null) {
      assert(
        symbolGraphText.includes("Aggregation mode: same-root-multi-definition") &&
          symbolGraphText.includes(
            "Narrowing filters: definitionPath/definitionLine",
          ) &&
          symbolGraphText.includes("resolutionKind/resolutionDetail"),
        `${workspaceId}: repo_symbol_graph tool missed aggregation guidance`,
      );
      if (symbolCase.usageKind !== "import") {
        assert(
          symbolGraphText.includes("referenceLine/referenceColumn"),
          `${workspaceId}: repo_symbol_graph tool missed occurrence narrowing guidance`,
        );
      }
    }
  }
  if (
    runFilteredNarrowingConsumers &&
    (symbolCase.expectedResolutionKind !== undefined ||
      symbolCase.expectedResolutionDetailIncludes !== undefined)
  ) {
    const requiresResolutionOccurrenceIsolation =
      shouldRequireResolutionOccurrenceIsolation(symbolCase);
    if (runSymbolReferencesToolConsumer) {
      const resolvedSymbolReferencesText = await runSmokeTool({
        label: workspaceId,
        tool: repoSymbolReferencesTool,
        rawArgs: {
          name: symbolCase.name,
          kind: symbolCase.kind,
          family: symbolCase.family,
          root: symbolCase.root,
          usageKind: symbolCase.usageKind,
          resolutionKind: symbolCase.expectedResolutionKind,
          resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
          limit: TOOL_LIMIT,
          projectLimit: TOOL_LIMIT,
        },
        context: toolContext,
      });
      if (!symbolCase.skipDefinitionScopedToolNarrowing) {
        const definitionScopedSymbolReferencesText = await runSmokeTool({
          label: workspaceId,
          tool: repoSymbolReferencesTool,
          rawArgs: {
            name: symbolCase.name,
            kind: symbolCase.kind,
            family: symbolCase.family,
            root: symbolCase.root,
            definitionPath: symbolCase.definitionPath,
            definitionLine: symbolCase.definitionLine,
            usageKind: symbolCase.usageKind,
            limit: TOOL_LIMIT,
            projectLimit: TOOL_LIMIT,
          },
          context: toolContext,
        });
        assert(
          definitionScopedSymbolReferencesText.includes("Matched definitions: 1") &&
            definitionScopedSymbolReferencesText.includes(
              `Definition path filter: ${symbolCase.definitionPath}`,
            ) &&
            definitionScopedSymbolReferencesText.includes(
              `Definition line filter: ${symbolCase.definitionLine}`,
            ) &&
            definitionScopedSymbolReferencesText.includes(
              `${symbolCase.definitionPath}:${symbolCase.definitionLine}`,
            ),
          `${workspaceId}: repo_symbol_references tool did not isolate the definition-scoped definition`,
        );
      }
      assert(
        resolvedSymbolReferencesText.includes("Matched definitions: 1") &&
          resolvedSymbolReferencesText.includes(
            `Resolution kind filter: ${symbolCase.expectedResolutionKind ?? "(none)"}`,
          ) &&
          resolvedSymbolReferencesText.includes(
            `Resolution detail filter: ${symbolCase.expectedResolutionDetailIncludes ?? "(none)"}`,
          ) &&
          resolvedSymbolReferencesText.includes(
            `${symbolCase.definitionPath}:${symbolCase.definitionLine}`,
          ),
        `${workspaceId}: repo_symbol_references tool did not isolate the resolved definition`,
      );
      if (requiresResolutionOccurrenceIsolation) {
        const resolvedOccurrenceSymbolReferencesText = await runSmokeTool({
          label: workspaceId,
          tool: repoSymbolReferencesTool,
          rawArgs: {
            name: symbolCase.name,
            kind: symbolCase.kind,
            family: symbolCase.family,
            root: symbolCase.root,
            usageKind: symbolCase.usageKind,
            resolutionKind: symbolCase.expectedResolutionKind ?? undefined,
            resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
            referenceLine: symbolCase.referenceLine,
            referenceColumn: symbolCase.referenceColumn,
            limit: TOOL_LIMIT,
            projectLimit: TOOL_LIMIT,
          },
          context: toolContext,
        });
        assert(
          resolvedOccurrenceSymbolReferencesText.includes("Matched definitions: 1") &&
            resolvedOccurrenceSymbolReferencesText.includes(
              `Resolution kind filter: ${symbolCase.expectedResolutionKind ?? "(none)"}`,
            ) &&
            resolvedOccurrenceSymbolReferencesText.includes(
              `Resolution detail filter: ${symbolCase.expectedResolutionDetailIncludes ?? "(none)"}`,
            ) &&
            resolvedOccurrenceSymbolReferencesText.includes(
              `Reference line filter: ${symbolCase.referenceLine}`,
            ) &&
            resolvedOccurrenceSymbolReferencesText.includes(
              `Reference column filter: ${symbolCase.referenceColumn}`,
            ),
          `${workspaceId}: repo_symbol_references tool did not isolate the resolution + occurrence definition`,
        );
      }
      if (symbolCase.usageKind !== "import") {
        const occurrenceScopedSymbolReferencesText = await runSmokeTool({
          label: workspaceId,
          tool: repoSymbolReferencesTool,
          rawArgs: {
            name: symbolCase.name,
            kind: symbolCase.kind,
            family: symbolCase.family,
            root: symbolCase.root,
            usageKind: symbolCase.usageKind,
            referenceLine: symbolCase.referenceLine,
            referenceColumn: symbolCase.referenceColumn,
            limit: TOOL_LIMIT,
            projectLimit: TOOL_LIMIT,
          },
          context: toolContext,
        });
        assert(
          occurrenceScopedSymbolReferencesText.includes("Matched definitions: 1") &&
            occurrenceScopedSymbolReferencesText.includes(
              `Reference line filter: ${symbolCase.referenceLine}`,
            ) &&
            occurrenceScopedSymbolReferencesText.includes(
              `Reference column filter: ${symbolCase.referenceColumn}`,
            ),
          `${workspaceId}: repo_symbol_references tool did not isolate the occurrence-scoped definition`,
        );
      }
    }
    if (runSymbolGraphToolConsumer) {
      const resolvedSymbolGraphText = await runSmokeTool({
        label: workspaceId,
        tool: repoSymbolGraphTool,
        rawArgs: {
          name: symbolCase.name,
          kind: symbolCase.kind,
          family: symbolCase.family,
          root: symbolCase.root,
          usageKind: symbolCase.usageKind,
          resolutionKind: symbolCase.expectedResolutionKind,
          resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
          limit: TOOL_LIMIT,
          projectLimit: TOOL_LIMIT,
          edgeLimit: TOOL_LIMIT,
        },
        context: toolContext,
      });
      if (!symbolCase.skipDefinitionScopedToolNarrowing) {
        const definitionScopedSymbolGraphText = await runSmokeTool({
          label: workspaceId,
          tool: repoSymbolGraphTool,
          rawArgs: {
            name: symbolCase.name,
            kind: symbolCase.kind,
            family: symbolCase.family,
            root: symbolCase.root,
            definitionPath: symbolCase.definitionPath,
            definitionLine: symbolCase.definitionLine,
            usageKind: symbolCase.usageKind,
            limit: TOOL_LIMIT,
            projectLimit: TOOL_LIMIT,
            edgeLimit: TOOL_LIMIT,
          },
          context: toolContext,
        });
        assert(
          definitionScopedSymbolGraphText.includes("Matched definitions: 1") &&
            definitionScopedSymbolGraphText.includes(
              `Definition path filter: ${symbolCase.definitionPath}`,
            ) &&
            definitionScopedSymbolGraphText.includes(
              `Definition line filter: ${symbolCase.definitionLine}`,
            ) &&
            definitionScopedSymbolGraphText.includes(
              `${symbolCase.definitionPath}:${symbolCase.definitionLine}:${symbolCase.kind}:${symbolCase.name}`,
            ),
          `${workspaceId}: repo_symbol_graph tool did not isolate the definition-scoped definition`,
        );
      }
      assert(
        resolvedSymbolGraphText.includes("Matched definitions: 1") &&
          resolvedSymbolGraphText.includes("Matched edges: 1") &&
          resolvedSymbolGraphText.includes(
            `Resolution kind filter: ${symbolCase.expectedResolutionKind ?? "(none)"}`,
          ) &&
          resolvedSymbolGraphText.includes(
            `Resolution detail filter: ${symbolCase.expectedResolutionDetailIncludes ?? "(none)"}`,
          ) &&
          resolvedSymbolGraphText.includes(
            `${symbolCase.definitionPath}:${symbolCase.definitionLine}:${symbolCase.kind}:${symbolCase.name} -> ${symbolCase.referencePath}:${symbolCase.referenceLine}:${symbolCase.referenceColumn}`,
          ),
        `${workspaceId}: repo_symbol_graph tool did not isolate the resolved definition`,
      );
      if (requiresResolutionOccurrenceIsolation) {
        const resolvedOccurrenceSymbolGraphText = await runSmokeTool({
          label: workspaceId,
          tool: repoSymbolGraphTool,
          rawArgs: {
            name: symbolCase.name,
            kind: symbolCase.kind,
            family: symbolCase.family,
            root: symbolCase.root,
            usageKind: symbolCase.usageKind,
            resolutionKind: symbolCase.expectedResolutionKind ?? undefined,
            resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
            referenceLine: symbolCase.referenceLine,
            referenceColumn: symbolCase.referenceColumn,
            limit: TOOL_LIMIT,
            projectLimit: TOOL_LIMIT,
            edgeLimit: TOOL_LIMIT,
          },
          context: toolContext,
        });
        assert(
          resolvedOccurrenceSymbolGraphText.includes("Matched definitions: 1") &&
            resolvedOccurrenceSymbolGraphText.includes("Matched edges: 1") &&
            resolvedOccurrenceSymbolGraphText.includes(
              `Resolution kind filter: ${symbolCase.expectedResolutionKind ?? "(none)"}`,
            ) &&
            resolvedOccurrenceSymbolGraphText.includes(
              `Resolution detail filter: ${symbolCase.expectedResolutionDetailIncludes ?? "(none)"}`,
            ) &&
            resolvedOccurrenceSymbolGraphText.includes(
              `Reference line filter: ${symbolCase.referenceLine}`,
            ) &&
            resolvedOccurrenceSymbolGraphText.includes(
              `Reference column filter: ${symbolCase.referenceColumn}`,
            ),
          `${workspaceId}: repo_symbol_graph tool did not isolate the resolution + occurrence definition`,
        );
      }
      if (symbolCase.usageKind !== "import") {
        const occurrenceScopedSymbolGraphText = await runSmokeTool({
          label: workspaceId,
          tool: repoSymbolGraphTool,
          rawArgs: {
            name: symbolCase.name,
            kind: symbolCase.kind,
            family: symbolCase.family,
            root: symbolCase.root,
            usageKind: symbolCase.usageKind,
            referenceLine: symbolCase.referenceLine,
            referenceColumn: symbolCase.referenceColumn,
            limit: TOOL_LIMIT,
            projectLimit: TOOL_LIMIT,
            edgeLimit: TOOL_LIMIT,
          },
          context: toolContext,
        });
        assert(
          occurrenceScopedSymbolGraphText.includes("Matched definitions: 1") &&
            occurrenceScopedSymbolGraphText.includes("Matched edges: 1") &&
            occurrenceScopedSymbolGraphText.includes(
              `Reference line filter: ${symbolCase.referenceLine}`,
            ) &&
            occurrenceScopedSymbolGraphText.includes(
              `Reference column filter: ${symbolCase.referenceColumn}`,
            ),
          `${workspaceId}: repo_symbol_graph tool did not isolate the occurrence-scoped definition`,
        );
      }
    }
  }
  if (overviewText !== null) {
    assertRepositoryPromptContainsFocusEvidence({
      workspaceId,
      label: "repo_overview tool",
      text: overviewText,
      symbolCase,
    });
    assertPromptProjectFactEvidence({
      workspaceId,
      label: "repo_overview tool",
      text: overviewText,
      project: projectSignals.primaryProject,
    });
    assertForbiddenPathsNotInPromptRetrievalLines({
      workspaceId,
      label: "repo_overview tool",
      text: overviewText,
      forbiddenPaths: getForbiddenRetrievalPaths(symbolCase),
    });
    if (symbolCase.source === "text") {
      assertSymbolCasePromptRetrievalEvidence({
        workspaceId,
        label: "repo_overview tool",
        text: overviewText,
        symbolCase,
      });
    }
  }
}

async function assertToolDependencyConsumers(params: {
  workspaceId: string;
  workspaceRoot: string;
  context: ReturnType<typeof createWorkspaceRepositoryContext>;
  dependencyCase: KnowledgeDependencyCase;
}): Promise<void> {
  const { context, dependencyCase, workspaceId, workspaceRoot } = params;
  const toolContext: ToolContext = {
    workspaceRoot,
    approvalMode: "always",
    role: "single-agent",
    runId: `knowledge-real-smoke:${workspaceId}`,
    repositoryContext: context,
  };
  const neighborsText = await runSmokeTool({
    label: workspaceId,
    tool: repoNeighborsTool,
    rawArgs: {
      path: dependencyCase.dependencyPath,
      direction: "both",
      depth: 1,
      limit: TOOL_LIMIT,
    },
    context: toolContext,
  });
  const dependencyPathText = await runSmokeTool({
    label: workspaceId,
    tool: repoDependencyPathTool,
    rawArgs: {
      fromPath: dependencyCase.dependentPath,
      toPath: dependencyCase.dependencyPath,
      direction: "outgoing",
      maxDepth: 5,
    },
    context: toolContext,
  });
  const impactText = await runSmokeTool({
    label: workspaceId,
    tool: repoImpactTool,
    rawArgs: {
      path: dependencyCase.dependencyPath,
      maxDepth: 1,
      limit: TOOL_LIMIT,
      projectLimit: TOOL_LIMIT,
    },
    context: toolContext,
  });
  const dependentProject = await getCachedProjectSignals({
    context,
    path: dependencyCase.dependentPath,
    primaryOnly: true,
  });

  assert(
    neighborsText.includes(`Dependency neighborhood for: ${dependencyCase.dependencyPath}`),
    `${workspaceId}: repo_neighbors tool missed selected dependency path`,
  );
  assert(
    neighborsText.includes(`${dependencyCase.dependentPath} (depth 1)`),
    `${workspaceId}: repo_neighbors tool missed selected dependent file`,
  );
  assert(
    dependencyPathText.includes("Found: yes"),
    `${workspaceId}: repo_dependency_path tool did not report a path`,
  );
  assert(
    dependencyPathText.includes(`- ${dependencyCase.dependentPath}`) &&
      dependencyPathText.includes(`- ${dependencyCase.dependencyPath}`),
    `${workspaceId}: repo_dependency_path tool missed selected path endpoints`,
  );
  assert(
    dependencyPathText.includes(
      `${dependencyCase.dependentPath} -> ${dependencyCase.dependencyPath} (depends on)`,
    ) ||
      dependencyPathText.includes(
        `${dependencyCase.dependentPath} <-> ${dependencyCase.dependencyPath} (local dependency cycle)`,
      ),
    `${workspaceId}: repo_dependency_path tool missed selected dependency hop`,
  );
  assert(
    impactText.includes(`Path: ${dependencyCase.dependencyPath}`),
    `${workspaceId}: repo_impact tool missed selected dependency path`,
  );
  assert(
    impactText.includes(`- ${dependencyCase.dependentPath} | depth=1`),
    `${workspaceId}: repo_impact tool missed selected dependent file`,
  );
  if (dependentProject.primaryProject) {
    assert(
      impactText.includes(`- ${dependentProject.primaryProject.root} |`),
      `${workspaceId}: repo_impact tool missed selected dependent project root`,
    );
  }
}

async function assertDirectExternalDependencyConsumers(params: {
  workspaceId: string;
  context: ReturnType<typeof createWorkspaceRepositoryContext>;
  externalDependencyCase: KnowledgeExternalDependencyCase;
}): Promise<void> {
  const { context, externalDependencyCase, workspaceId } = params;
  const projectSignals = await getCachedProjectSignals({
    context,
    path: externalDependencyCase.path,
    primaryOnly: true,
  });
  const externalDependencyReferences =
    await context.getExternalDependencyReferences({
      name: externalDependencyCase.name,
      family: projectSignals.primaryProject?.family,
      root: projectSignals.primaryProject?.root,
      path: externalDependencyCase.path,
      limit: QUERY_LIMIT,
      projectLimit: QUERY_LIMIT,
    });

  assertEqual(
    externalDependencyReferences.found,
    true,
    `${workspaceId}: cached external dependency lookup should find the selected reference`,
  );
  assertEqual(
    externalDependencyReferences.matchedFileCount,
    1,
    `${workspaceId}: cached external dependency lookup should stay scoped to one file`,
  );
  assert(
    externalDependencyReferences.normalizedName.length > 0,
    `${workspaceId}: cached external dependency lookup returned an empty normalized dependency`,
  );
  assert(
    externalDependencyReferences.files.some(
      (file) =>
        file.path === externalDependencyCase.path &&
        file.count === externalDependencyCase.count,
    ),
    `${workspaceId}: cached external dependency lookup missed the selected file`,
  );
  if (projectSignals.primaryProject) {
    assertEqual(
      externalDependencyReferences.matchedProjectCount,
      1,
      `${workspaceId}: cached external dependency lookup should stay scoped to one project root`,
    );
    assert(
      externalDependencyReferences.projects.some(
        (project) =>
          project.root === projectSignals.primaryProject?.root &&
          project.families.includes(projectSignals.primaryProject.family),
      ),
      `${workspaceId}: cached external dependency lookup missed the selected project root`,
    );
  }
}

async function assertToolExternalDependencyConsumers(params: {
  workspaceId: string;
  workspaceRoot: string;
  context: ReturnType<typeof createWorkspaceRepositoryContext>;
  externalDependencyCase: KnowledgeExternalDependencyCase;
}): Promise<void> {
  const { context, externalDependencyCase, workspaceId, workspaceRoot } = params;
  const projectSignals = await getCachedProjectSignals({
    context,
    path: externalDependencyCase.path,
    primaryOnly: true,
  });
  const externalDependencyReferences =
    await context.getExternalDependencyReferences({
      name: externalDependencyCase.name,
      family: projectSignals.primaryProject?.family,
      root: projectSignals.primaryProject?.root,
      path: externalDependencyCase.path,
      limit: QUERY_LIMIT,
      projectLimit: QUERY_LIMIT,
    });
  const toolContext: ToolContext = {
    workspaceRoot,
    approvalMode: "always",
    role: "single-agent",
    runId: `knowledge-real-smoke:${workspaceId}`,
    repositoryContext: context,
  };
  const externalDependencyText = await runSmokeTool({
    label: workspaceId,
    tool: repoExternalDependencyTool,
    rawArgs: {
      name: externalDependencyCase.name,
      family: projectSignals.primaryProject?.family,
      root: projectSignals.primaryProject?.root,
      path: externalDependencyCase.path,
      limit: TOOL_LIMIT,
      projectLimit: TOOL_LIMIT,
    },
    context: toolContext,
  });

  assert(
    externalDependencyText.includes(
      `Requested dependency: ${externalDependencyCase.name}`,
    ),
    `${workspaceId}: repo_external_dependency tool missed the requested dependency`,
  );
  assert(
    externalDependencyText.includes(
      `Normalized dependency: ${externalDependencyReferences.normalizedName}`,
    ),
    `${workspaceId}: repo_external_dependency tool missed the normalized dependency`,
  );
  assert(
    externalDependencyText.includes(`Path filter: ${externalDependencyCase.path}`),
    `${workspaceId}: repo_external_dependency tool missed the selected path filter`,
  );
  assert(
    externalDependencyText.includes(
      `- ${externalDependencyCase.path} | count=${externalDependencyCase.count}`,
    ),
    `${workspaceId}: repo_external_dependency tool missed the selected file`,
  );
  if (projectSignals.primaryProject) {
    assert(
      externalDependencyText.includes(
        `Root filter: ${projectSignals.primaryProject.root}`,
      ),
      `${workspaceId}: repo_external_dependency tool missed the selected root filter`,
    );
    assert(
      externalDependencyText.includes(`- ${projectSignals.primaryProject.root} |`),
      `${workspaceId}: repo_external_dependency tool missed the selected project root`,
    );
  }
}

async function assertContextCommandConsumers(params: {
  workspaceId: string;
  workspaceRoot: string;
  knowledgeStore: InstrumentedInMemoryRepositoryKnowledgeStore;
  context: ReturnType<typeof createWorkspaceRepositoryContext>;
  symbolCase: KnowledgeConsumerSymbolCase;
}): Promise<void> {
  const { context, knowledgeStore, symbolCase, workspaceId, workspaceRoot } = params;
  const query = createKnowledgeConsumerQuery(symbolCase);
  const projectSignals = await getCachedProjectSignals({
    context,
    path: symbolCase.referencePath,
    primaryOnly: true,
  });
  const readCountBefore = knowledgeStore.readCount;
  const overviewText = await executeContextCommand({
    workspaceRoot,
    query,
    focusPath: symbolCase.referencePath,
    repositoryKnowledgeStore: knowledgeStore,
    context,
  });
  const taskPrompt = await executeContextCommand({
    workspaceRoot,
    query,
    focusPath: symbolCase.referencePath,
    repositoryKnowledgeStore: knowledgeStore,
    taskContextPrompt: true,
    context,
  });

  assert(
    knowledgeStore.readCount >= readCountBefore + 2,
    `${workspaceId}: executeContextCommand did not read the cached in-memory snapshot`,
  );
  assertRepositoryPromptContainsFocusEvidence({
    workspaceId,
    label: "context command overview",
    text: overviewText,
    symbolCase,
  });
  assertPromptProjectFactEvidence({
    workspaceId,
    label: "context command overview",
    text: overviewText,
    project: projectSignals.primaryProject,
  });
  assertForbiddenPathsNotInPromptRetrievalLines({
    workspaceId,
    label: "context command overview",
    text: overviewText,
    forbiddenPaths: getForbiddenRetrievalPaths(symbolCase),
  });
  if (symbolCase.source === "text") {
    assertSymbolCasePromptRetrievalEvidence({
      workspaceId,
      label: "context command overview",
      text: overviewText,
      symbolCase,
    });
  }
  assertRepositoryPromptContainsFocusEvidence({
    workspaceId,
    label: "context command task prompt",
    text: taskPrompt,
    symbolCase,
  });
  assertPromptProjectFactEvidence({
    workspaceId,
    label: "context command task prompt",
    text: taskPrompt,
    project: projectSignals.primaryProject,
  });
  assertForbiddenPathsNotInPromptRetrievalLines({
    workspaceId,
    label: "context command task prompt",
    text: taskPrompt,
    forbiddenPaths: getForbiddenRetrievalPaths(symbolCase),
  });
  if (symbolCase.source === "text") {
    assertSymbolCasePromptRetrievalEvidence({
      workspaceId,
      label: "context command task prompt",
      text: taskPrompt,
      symbolCase,
    });
  }
  assert(
    overviewText.includes("Project signals:"),
    `${workspaceId}: context command overview missed project signals`,
  );
  assert(
    taskPrompt.includes("Relevant files for the current task:"),
    `${workspaceId}: context command task prompt missed retrieval heading`,
  );
  assert(
    taskPrompt.includes("Workspace summary"),
    `${workspaceId}: context command task prompt missed workspace summary heading`,
  );
}

async function assertDependencyFocusPromptConsumers(params: {
  workspaceId: string;
  workspaceRoot: string;
  knowledgeStore: InstrumentedInMemoryRepositoryKnowledgeStore;
  context: ReturnType<typeof createWorkspaceRepositoryContext>;
  dependencyCase: KnowledgeDependencyCase;
  runAlternateFocus: boolean;
}): Promise<void> {
  const { context, dependencyCase, knowledgeStore, workspaceId, workspaceRoot } =
    params;
  const readCountBefore = knowledgeStore.readCount;
  await assertDependencyFocusPromptConsumersForFocus({
    workspaceId,
    workspaceRoot,
    knowledgeStore,
    context,
    focusPath: dependencyCase.dependencyPath,
    query: dependencyCase.dependentPath,
    expectedEvidencePath: dependencyCase.dependentPath,
    labelPrefix: "primary focus",
  });
  if (params.runAlternateFocus) {
    await assertDependencyFocusPromptConsumersForFocus({
      workspaceId,
      workspaceRoot,
      knowledgeStore,
      context,
      focusPath: dependencyCase.dependentPath,
      query: dependencyCase.dependencyPath,
      expectedEvidencePath: dependencyCase.dependencyPath,
      labelPrefix: "alternate focus",
    });
  }
  assert(
    knowledgeStore.readCount >=
      readCountBefore + (params.runAlternateFocus ? 4 : 2),
    `${workspaceId}: dependency focus context commands did not read the cached in-memory snapshot for the selected focus paths`,
  );
}

async function assertDependencyFocusPromptConsumersForFocus(params: {
  workspaceId: string;
  workspaceRoot: string;
  knowledgeStore: InstrumentedInMemoryRepositoryKnowledgeStore;
  context: ReturnType<typeof createWorkspaceRepositoryContext>;
  focusPath: string;
  query: string;
  expectedEvidencePath: string;
  labelPrefix: string;
}): Promise<void> {
  const {
    context,
    expectedEvidencePath,
    focusPath,
    knowledgeStore,
    labelPrefix,
    query,
    workspaceId,
    workspaceRoot,
  } = params;
  const retrieval = await context.retrieve({
    query,
    focusPath,
    limit: 5,
  });
  const overviewText = await renderRepositoryOverviewText({
    repositoryContext: context,
    query,
    focusPath,
    limit: 5,
  });
  const taskContext = await getCachedTaskContext({
    context,
    task: query,
    focusPath,
  });
  const contextCommandOverviewText = await executeContextCommand({
    workspaceRoot,
    query,
    focusPath,
    contextCompaction: {
      retrievalLimit: 5,
    },
    repositoryKnowledgeStore: knowledgeStore,
    context,
  });
  const contextCommandTaskPrompt = await executeContextCommand({
    workspaceRoot,
    query,
    focusPath,
    repositoryKnowledgeStore: knowledgeStore,
    taskContextPrompt: true,
    context,
  });
  const toolContext: ToolContext = {
    workspaceRoot,
    approvalMode: "always",
    role: "single-agent",
    runId: `knowledge-real-smoke:${workspaceId}`,
    repositoryContext: context,
  };
  const repoOverviewText = await runSmokeTool({
    label: workspaceId,
    tool: repoOverviewTool,
    rawArgs: {
      query,
      focusPath,
      limit: 5,
    },
    context: toolContext,
  });

  assertDependencyFocusPromptEvidence({
    workspaceId,
    label: `${labelPrefix} overview`,
    text: overviewText,
    focusPath,
    expectedEvidencePath,
  });
  assertPromptRetrievalEvidence({
    workspaceId,
    label: `${labelPrefix} overview`,
    text: overviewText,
    expectedPath: expectedEvidencePath,
  });
  assertDependencyFocusPromptEvidence({
    workspaceId,
    label: `${labelPrefix} task context`,
    text: taskContext.prompt,
    focusPath,
    expectedEvidencePath,
  });
  assertPromptRetrievalEvidence({
    workspaceId,
    label: `${labelPrefix} task context`,
    text: taskContext.prompt,
    expectedPath: expectedEvidencePath,
  });
  assertDependencyFocusPromptEvidence({
    workspaceId,
    label: `${labelPrefix} context command overview`,
    text: contextCommandOverviewText,
    focusPath,
    expectedEvidencePath,
  });
  assertPromptRetrievalEvidence({
    workspaceId,
    label: `${labelPrefix} context command overview`,
    text: contextCommandOverviewText,
    expectedPath: expectedEvidencePath,
  });
  assertDependencyFocusPromptEvidence({
    workspaceId,
    label: `${labelPrefix} context command task prompt`,
    text: contextCommandTaskPrompt,
    focusPath,
    expectedEvidencePath,
  });
  assertPromptRetrievalEvidence({
    workspaceId,
    label: `${labelPrefix} context command task prompt`,
    text: contextCommandTaskPrompt,
    expectedPath: expectedEvidencePath,
  });
  assertDependencyFocusPromptEvidence({
    workspaceId,
    label: `${labelPrefix} repo_overview tool`,
    text: repoOverviewText,
    focusPath,
    expectedEvidencePath,
  });
  assertPromptRetrievalEvidence({
    workspaceId,
    label: `${labelPrefix} repo_overview tool`,
    text: repoOverviewText,
    expectedPath: expectedEvidencePath,
  });
  assertRetrievalFocusEvidence({
    workspaceId,
    label: `${labelPrefix} retrieval`,
    retrieval,
    expectedPath: expectedEvidencePath,
  });
}

async function writeWorkspaceFiles(
  workspaceRoot: string,
  files: Readonly<Record<string, string>>,
): Promise<void> {
  for (const [relativePath, content] of Object.entries(files)) {
    const absolutePath = resolve(workspaceRoot, relativePath);
    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, content, "utf8");
  }
}

async function recreateDirectory(path: string): Promise<void> {
  await rm(path, {
    recursive: true,
    force: true,
    maxRetries: DIRECTORY_RM_MAX_RETRIES,
    retryDelay: DIRECTORY_RM_RETRY_DELAY_MS,
  });
  await mkdir(path, { recursive: true });
}

function selectKnowledgeConsumerSymbolCases(
  summary: RepoSummary,
  smokeCase: RealWorkspaceKnowledgeSmokeCase,
): readonly KnowledgeConsumerSymbolCase[] {
  const groupsByKey = new Map<string, RepositorySymbolReferenceEdgeEntry[]>();
  for (const edge of summary.symbolReferenceEdges) {
    if (edge.family !== "js-ts" || !edge.root || edge.definitionName === "default") {
      continue;
    }

    const key = createEdgeGroupKey(edge);
    const group = groupsByKey.get(key) ?? [];
    group.push(edge);
    groupsByKey.set(key, group);
  }

  const candidateGroups = [...groupsByKey.entries()]
    .map(([key, edges]) =>
      createCandidateGroup({
        key,
        edges,
        smokeCase,
      }),
    )
    .filter((group): group is CandidateGroup => group !== null)
    .sort(compareCandidateGroups);

  const selectedCases: KnowledgeConsumerSymbolCase[] = [];
  const selectedNames = new Set<string>();
  for (const usageKind of smokeCase.requiredUsageKinds) {
    const candidateGroup = candidateGroups.find(
      (group) =>
        group.usageKind === usageKind &&
        !selectedNames.has(group.representative.definitionName),
    );
    assert(
      candidateGroup,
      `${smokeCase.id}: missing JS/TS semantic symbol case for knowledge consumers ${usageKind}`,
    );
    selectedCases.push(createKnowledgeConsumerSymbolCase(candidateGroup));
    selectedNames.add(candidateGroup.representative.definitionName);
  }

  return Object.freeze(selectedCases);
}

function assertExplicitSymbolCasesCoverUsageKinds(params: {
  workspaceId: string;
  symbolCases: readonly KnowledgeConsumerSymbolCase[];
  requiredUsageKinds: readonly RepositorySymbolReferenceUsageKind[];
}): void {
  const seenUsageKinds = new Set(
    params.symbolCases.map((symbolCase) => symbolCase.usageKind),
  );
  for (const usageKind of params.requiredUsageKinds) {
    assert(
      seenUsageKinds.has(usageKind),
      `${params.workspaceId}: explicit symbol cases missed required usage kind ${usageKind}`,
    );
  }
}

function assertFocusedHeavyConsumerCoverage(params: {
  workspaceId: string;
  symbolCases: readonly KnowledgeConsumerSymbolCase[];
  focusedHeavyConsumerCaseIds: readonly string[];
  requiredUsageKinds: readonly RepositorySymbolReferenceUsageKind[];
}): void {
  const selectedCaseIds = new Set(params.focusedHeavyConsumerCaseIds);
  const selectedCases = params.symbolCases.filter(
    (symbolCase) => symbolCase.id && selectedCaseIds.has(symbolCase.id),
  );

  assertEqual(
    selectedCases.length,
    selectedCaseIds.size,
    `${params.workspaceId}: focused heavy-consumer case ids should resolve to known symbol cases`,
  );

  const selectedUsageKinds = new Set(
    selectedCases.map((symbolCase) => symbolCase.usageKind),
  );
  for (const usageKind of params.requiredUsageKinds) {
    assert(
      selectedUsageKinds.has(usageKind),
      `${params.workspaceId}: focused heavy-consumer coverage missed required usage kind ${usageKind}`,
    );
  }

  for (const symbolCase of params.symbolCases) {
    if (!symbolCase.requireResolutionOccurrenceIsolation || !symbolCase.id) {
      continue;
    }

    assert(
      selectedCaseIds.has(symbolCase.id),
      `${params.workspaceId}: focused heavy-consumer coverage missed resolution + occurrence case ${symbolCase.id}`,
    );
  }
}

function assertFocusedHeavyConsumerUsageCoverage(params: {
  workspaceId: string;
  symbolCases: readonly KnowledgeConsumerSymbolCase[];
  focusedHeavyConsumerUsageKinds: readonly RepositorySymbolReferenceUsageKind[];
}): void {
  const selectedUsageKinds = new Set(params.focusedHeavyConsumerUsageKinds);
  const matchingUsageKinds = new Set(
    params.symbolCases
      .map((symbolCase) => symbolCase.usageKind)
      .filter((usageKind) => selectedUsageKinds.has(usageKind)),
  );

  assertEqual(
    matchingUsageKinds.size,
    selectedUsageKinds.size,
    `${params.workspaceId}: focused heavy-consumer usage kinds should resolve to known symbol cases`,
  );
}

function assertPromotedNonJsTsKnowledgeRealCoverage(
  symbolCases: readonly KnowledgeConsumerSymbolCase[],
): void {
  const caseIds = new Set(
    symbolCases
      .map((symbolCase) => symbolCase.id)
      .filter((caseId): caseId is string => typeof caseId === "string"),
  );

  for (const cluster of PROMOTED_NON_JS_TS_COVERAGE_CLUSTERS) {
    for (const caseId of cluster.knowledgeRealCaseIds) {
      assert(
        caseIds.has(caseId),
        `knowledge coverage audit: missing promoted case ${caseId} for ${cluster.ownerRootWorkspaceId}`,
      );
    }
  }
}

function selectOptionalDefaultOriginalSymbolCase(
  summary: RepoSummary,
  smokeCase: RealWorkspaceKnowledgeSmokeCase,
  usageKind: RepositorySymbolReferenceUsageKind,
): KnowledgeConsumerSymbolCase | null {
  const groupsByKey = new Map<string, RepositorySymbolReferenceEdgeEntry[]>();
  for (const edge of summary.symbolReferenceEdges) {
    if (
      edge.family !== "js-ts" ||
      !edge.root ||
      edge.definitionName !== "default" ||
      edge.usageKind !== usageKind
    ) {
      continue;
    }

    const key = createEdgeGroupKey(edge);
    const group = groupsByKey.get(key) ?? [];
    group.push(edge);
    groupsByKey.set(key, group);
  }

  const candidateGroups = [...groupsByKey.entries()]
    .map(([key, edges]) =>
      createCandidateGroup({
        key,
        edges,
        smokeCase,
      }),
    )
    .filter((group): group is CandidateGroup => group !== null)
    .sort(compareCandidateGroups);

  const selectedGroup = candidateGroups[0];
  return selectedGroup ? createKnowledgeConsumerSymbolCase(selectedGroup) : null;
}

function selectKnowledgeDependencyCase(
  summary: RepoSummary,
  smokeCase: RealWorkspaceKnowledgeSmokeCase,
): KnowledgeDependencyCase {
  const localEdgeKeys = new Set(
    summary.edges
      .filter((edge) => edge.kind === "local")
      .map((edge) => createDependencyEdgeKey(edge.from, edge.to)),
  );
  const candidates = summary.edges
    .filter(
      (edge) =>
        edge.kind === "local" &&
        edge.from !== edge.to &&
        isWithinAnyPrefix(edge.from, smokeCase.referencePathPrefixes) &&
        isWithinAnyPrefix(edge.to, smokeCase.referencePathPrefixes),
    )
    .map((edge) => ({
      dependentPath: edge.from,
      dependencyPath: edge.to,
      hasReverseEdge: localEdgeKeys.has(createDependencyEdgeKey(edge.to, edge.from)),
    }))
    .sort((left, right) => {
      if (left.hasReverseEdge !== right.hasReverseEdge) {
        return left.hasReverseEdge ? 1 : -1;
      }

      const dependentDifference = left.dependentPath.localeCompare(right.dependentPath);
      if (dependentDifference !== 0) {
        return dependentDifference;
      }

      return left.dependencyPath.localeCompare(right.dependencyPath);
    });
  const [candidate] = candidates;
  assert(candidate, `${smokeCase.id}: missing local dependency case for knowledge consumers`);
  return Object.freeze({
    dependentPath: candidate.dependentPath,
    dependencyPath: candidate.dependencyPath,
  });
}

function selectKnowledgeExternalDependencyCase(
  summary: RepoSummary,
  smokeCase: RealWorkspaceKnowledgeSmokeCase,
): KnowledgeExternalDependencyCase {
  const candidates = summary.externalDependencyReferences
    .filter(
      (reference) =>
        isWithinAnyPrefix(reference.path, smokeCase.referencePathPrefixes) &&
        !AMBIGUOUS_EXTERNAL_DEPENDENCY_NAMES.has(reference.name),
    )
    .sort((left, right) => {
      const priorityDifference =
        getExternalDependencySelectionPriority(left.name) -
        getExternalDependencySelectionPriority(right.name);
      if (priorityDifference !== 0) {
        return priorityDifference;
      }

      const countDifference = right.count - left.count;
      if (countDifference !== 0) {
        return countDifference;
      }

      const nameDifference = left.name.localeCompare(right.name);
      if (nameDifference !== 0) {
        return nameDifference;
      }

      return left.path.localeCompare(right.path);
    });
  const [candidate] = candidates;
  assert(
    candidate,
    `${smokeCase.id}: missing external dependency case for knowledge consumers`,
  );
  return Object.freeze({
    name: candidate.name,
    path: candidate.path,
    count: candidate.count,
  });
}

function createCandidateGroup(params: {
  key: string;
  edges: readonly RepositorySymbolReferenceEdgeEntry[];
  smokeCase: RealWorkspaceKnowledgeSmokeCase;
}): CandidateGroup | null {
  if (params.edges.length === 0 || params.edges.length > MAX_GROUP_REFERENCE_EDGES) {
    return null;
  }

  const [firstEdge] = params.edges;
  if (!firstEdge || firstEdge.family === null || !firstEdge.root) {
    return null;
  }

  if (!params.smokeCase.requiredUsageKinds.includes(firstEdge.usageKind)) {
    return null;
  }

  const roots = new Set(params.edges.map((edge) => edge.root));
  if (roots.size !== 1) {
    return null;
  }

  const candidateEdges = params.edges
    .filter((edge) =>
      isWithinAnyPrefix(edge.definitionPath, params.smokeCase.referencePathPrefixes),
    )
    .filter((edge) =>
      isWithinAnyPrefix(edge.referencePath, params.smokeCase.referencePathPrefixes),
    )
    .sort(compareReferenceEdges);
  const representative =
    candidateEdges.find(
      (edge) => edge.referencePath !== edge.definitionPath,
    ) ?? candidateEdges[0];
  if (!representative || representative.family === null || !representative.root) {
    return null;
  }

  return {
    key: params.key,
    usageKind: representative.usageKind,
    edges: Object.freeze([...params.edges].sort(compareReferenceEdges)),
    representative,
  };
}

function createKnowledgeConsumerSymbolCase(
  group: CandidateGroup,
): KnowledgeConsumerSymbolCase {
  return Object.freeze({
    name: group.representative.definitionName,
    kind: group.representative.definitionKind,
    family: group.representative.family ?? "js-ts",
    source: group.representative.source,
    usageKind: group.representative.usageKind,
    root: group.representative.root ?? ".",
    definitionPath: group.representative.definitionPath,
    definitionLine: group.representative.definitionLine,
    referencePath: group.representative.referencePath,
    referenceLine: group.representative.referenceLine,
    referenceColumn: group.representative.referenceColumn,
  });
}

function assertRepositoryPromptContainsFocusEvidence(params: {
  workspaceId: string;
  label: string;
  text: string;
  symbolCase: KnowledgeConsumerSymbolCase;
}): void {
  assert(
    params.text.includes("Workspace summary") ||
      params.text.includes("Workspace:"),
    `${params.workspaceId}: ${params.label} missed repository summary`,
  );
  assert(
    params.text.includes("Project signals:"),
    `${params.workspaceId}: ${params.label} missed project signals`,
  );
  assert(
    params.text.includes("Focus path projects:"),
    `${params.workspaceId}: ${params.label} missed focus path project evidence`,
  );
  assert(
    params.text.includes(params.symbolCase.referencePath) ||
      params.text.includes(params.symbolCase.definitionPath),
    `${params.workspaceId}: ${params.label} missed selected focus/definition path`,
  );
}

function assertDependencyFocusPromptEvidence(params: {
  workspaceId: string;
  label: string;
  text: string;
  focusPath: string;
  expectedEvidencePath: string;
}): void {
  assert(
    params.text.includes("Focus path projects:"),
    `${params.workspaceId}: ${params.label} missed focus path projects`,
  );
  assert(
    params.text.includes("Focus path neighbors:"),
    `${params.workspaceId}: ${params.label} missed focus path neighbors`,
  );
  assert(
    params.text.includes("Focus path top match path:"),
    `${params.workspaceId}: ${params.label} missed focus dependency path`,
  );
  assert(
    params.text.includes("Focus path impact:"),
    `${params.workspaceId}: ${params.label} missed focus impact`,
  );
  assert(
    params.text.includes(params.focusPath),
    `${params.workspaceId}: ${params.label} missed selected focus-path evidence`,
  );
  assert(
    params.text.includes(params.expectedEvidencePath),
    `${params.workspaceId}: ${params.label} missed selected counterpart-path evidence`,
  );
}

function assertRetrievalFocusEvidence(params: {
  workspaceId: string;
  label: string;
  retrieval: { matches: readonly { path: string; reasons: readonly string[] }[] };
  expectedPath: string;
}): void {
  const matched = params.retrieval.matches.find(
    (match) => match.path === params.expectedPath,
  );
  assert(
    matched,
    `${params.workspaceId}: ${params.label} missed selected retrieval path`,
  );
  assert(
    matched.reasons.some(isGraphAwareRetrievalReason),
    `${params.workspaceId}: ${params.label} missed graph-aware retrieval reason`,
  );
}

function assertPromptRetrievalEvidence(params: {
  workspaceId: string;
  label: string;
  text: string;
  expectedPath: string;
}): void {
  const matchedLine = params.text
    .split("\n")
    .find((line) => line.includes(params.expectedPath) && line.includes("score="));
  assert(
    matchedLine,
    `${params.workspaceId}: ${params.label} missed retrieval line for selected path`,
  );
  assert(
    isGraphAwareRetrievalReasonLine(matchedLine),
    `${params.workspaceId}: ${params.label} missed graph-aware retrieval reason in prompt text`,
  );
}

function assertSymbolCaseRetrievalFocusEvidence(params: {
  workspaceId: string;
  label: string;
  retrieval: { matches: readonly { path: string; reasons: readonly string[] }[] };
  symbolCase: KnowledgeConsumerSymbolCase;
}): void {
  const matched = params.retrieval.matches.find(
    (match) =>
      match.path === params.symbolCase.referencePath ||
      match.path === params.symbolCase.definitionPath,
  );
  assert(
    matched,
    `${params.workspaceId}: ${params.label} missed selected retrieval path`,
  );
  assert(
    matched.reasons.some(isGraphAwareRetrievalReason),
    `${params.workspaceId}: ${params.label} missed graph-aware retrieval reason`,
  );
}

function assertSymbolCasePromptRetrievalEvidence(params: {
  workspaceId: string;
  label: string;
  text: string;
  symbolCase: KnowledgeConsumerSymbolCase;
}): void {
  const matchedLine = params.text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(
      (line) =>
        line.includes("score=") &&
        (line.includes(params.symbolCase.referencePath) ||
          line.includes(params.symbolCase.definitionPath)),
    );
  assert(
    matchedLine,
    `${params.workspaceId}: ${params.label} missed retrieval line for selected symbol paths`,
  );
  assert(
    isGraphAwareRetrievalReasonLine(matchedLine),
    `${params.workspaceId}: ${params.label} missed graph-aware retrieval reason in prompt text`,
  );
}

function assertForbiddenPathsNotInRetrievalMatches(params: {
  workspaceId: string;
  label: string;
  matches: readonly { path: string }[];
  forbiddenPaths?: readonly string[];
}): void {
  const forbiddenPath = params.forbiddenPaths?.find((path) =>
    params.matches.some((match) => match.path === path),
  );
  assert(
    !forbiddenPath,
    `${params.workspaceId}: ${params.label} leaked forbidden retrieval path ${forbiddenPath} | matches=${params.matches
      .map((match) => match.path)
      .join("|")}`,
  );
}

function assertForbiddenPathsNotInPromptRetrievalLines(params: {
  workspaceId: string;
  label: string;
  text: string;
  forbiddenPaths?: readonly string[];
}): void {
  const retrievalLines = params.text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.includes("score="));
  const forbiddenPath = params.forbiddenPaths?.find((path) =>
    retrievalLines.some((line) => line.includes(path)),
  );
  assert(
    !forbiddenPath,
    `${params.workspaceId}: ${params.label} leaked forbidden retrieval path ${forbiddenPath}`,
  );
}

function assertPromptProjectFactEvidence(params: {
  workspaceId: string;
  label: string;
  text: string;
  project: RepositoryProjectModel | null;
}): void {
  assert(params.project, `${params.workspaceId}: ${params.label} missing primary project`);
  const factSources = params.project.factSources.join(", ");
  assert(
    params.text.includes(`root_source=${params.project.rootSource}`),
    `${params.workspaceId}: ${params.label} missed durable root_source fact`,
  );
  assert(
    params.text.includes(`fact_sources=${factSources}`),
    `${params.workspaceId}: ${params.label} missed durable fact_sources fact`,
  );
  assert(
    params.text.includes(`files=${params.project.fileCount}`),
    `${params.workspaceId}: ${params.label} missed durable fileCount fact`,
  );
  assert(
    params.text.includes(`code=${params.project.codeFileCount}`),
    `${params.workspaceId}: ${params.label} missed durable codeFileCount fact`,
  );
}

function assertRepoProjectsToolFactEvidence(params: {
  workspaceId: string;
  text: string;
  project: RepositoryProjectModel | null;
}): void {
  assert(
    params.project,
    `${params.workspaceId}: repo_projects tool missing primary project`,
  );
  const factSources = params.project.factSources.join(", ");
  assert(
    params.text.includes(`root_source=${params.project.rootSource}`),
    `${params.workspaceId}: repo_projects tool missed durable root_source fact`,
  );
  assert(
    params.text.includes(`fact_sources=${factSources}`),
    `${params.workspaceId}: repo_projects tool missed durable fact_sources fact`,
  );
  assert(
    params.text.includes(`files=${params.project.fileCount}`),
    `${params.workspaceId}: repo_projects tool missed durable fileCount fact`,
  );
  assert(
    params.text.includes(`code_files=${params.project.codeFileCount}`),
    `${params.workspaceId}: repo_projects tool missed durable codeFileCount fact`,
  );
}

function isGraphAwareRetrievalReason(reason: string): boolean {
  return (
    reason.includes("focus path") ||
    reason.includes("project root") ||
    reason.includes("graph distance")
  );
}

function isGraphAwareRetrievalReasonLine(line: string): boolean {
  return (
    line.includes("focus path") ||
    line.includes("project root") ||
    line.includes("graph distance")
  );
}

function createKnowledgeConsumerQuery(
  symbolCase: KnowledgeConsumerSymbolCase,
): string {
  return [
    symbolCase.name,
    symbolCase.kind,
    symbolCase.usageKind,
    symbolCase.referencePath,
  ].join(" ");
}

function getForbiddenRetrievalPaths(
  symbolCase: KnowledgeConsumerSymbolCase,
): readonly string[] | undefined {
  return symbolCase.forbiddenRetrievalPaths ?? symbolCase.forbiddenDefinitionPaths;
}

function createDependencyFocusQuery(
  dependencyCase: KnowledgeDependencyCase,
): string {
  return dependencyCase.dependentPath;
}

function createEdgeGroupKey(edge: RepositorySymbolReferenceEdgeEntry): string {
  return [
    edge.definitionName,
    edge.definitionKind,
    edge.family ?? "",
    edge.usageKind,
  ].join("\0");
}

function compareCandidateGroups(left: CandidateGroup, right: CandidateGroup): number {
  const usageDifference =
    getUsagePriority(left.usageKind) - getUsagePriority(right.usageKind);
  if (usageDifference !== 0) {
    return usageDifference;
  }

  const edgeCountDifference = left.edges.length - right.edges.length;
  if (edgeCountDifference !== 0) {
    return edgeCountDifference;
  }

  return left.key.localeCompare(right.key);
}

function getUsagePriority(usageKind: RepositorySymbolReferenceUsageKind): number {
  const index = USAGE_PRIORITY.indexOf(usageKind);
  return index >= 0 ? index : USAGE_PRIORITY.length;
}

function compareReferenceEdges(
  left: RepositorySymbolReferenceEdgeEntry,
  right: RepositorySymbolReferenceEdgeEntry,
): number {
  const referencePathDifference = left.referencePath.localeCompare(
    right.referencePath,
  );
  if (referencePathDifference !== 0) {
    return referencePathDifference;
  }

  const referenceLineDifference = left.referenceLine - right.referenceLine;
  if (referenceLineDifference !== 0) {
    return referenceLineDifference;
  }

  return left.referenceColumn - right.referenceColumn;
}

function hasDependencyNeighbor(
  neighborhood: {
    shared: readonly { path: string; depth: number }[];
    incoming: readonly { path: string; depth: number }[];
    outgoing: readonly { path: string; depth: number }[];
  },
  path: string,
  depth: number,
): boolean {
  return [...neighborhood.shared, ...neighborhood.incoming, ...neighborhood.outgoing].some(
    (neighbor) => neighbor.path === path && neighbor.depth === depth,
  );
}

function createDependencyEdgeKey(fromPath: string, toPath: string): string {
  return `${fromPath}\0${toPath}`;
}

function getExternalDependencySelectionPriority(name: string): number {
  if (name.startsWith("node:")) {
    return 1;
  }

  if (BARE_NODE_BUILTIN_DEPENDENCY_NAMES.has(name)) {
    return 2;
  }

  return 0;
}

function isWithinAnyPrefix(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => path === prefix || path.startsWith(prefix));
}

function isPathWithinProjectRoot(path: string, root: string): boolean {
  return root === "." || path === root || path.startsWith(`${root}/`);
}

function resolveProjectsForPathFromSummary(params: {
  summary: RepoSummary;
  path: string;
  limit?: number;
}): readonly RepositoryProjectModel[] {
  const matches = params.summary.projects
    .filter((project) => isPathWithinProjectRoot(params.path, project.root))
    .sort((left, right) => {
      const specificityDifference = right.root.length - left.root.length;
      if (specificityDifference !== 0) {
        return specificityDifference;
      }

      const familyDifference = left.family.localeCompare(right.family);
      if (familyDifference !== 0) {
        return familyDifference;
      }

      return left.root.localeCompare(right.root);
    });
  if (params.limit === undefined) {
    return matches;
  }

  return matches.slice(0, params.limit);
}

function stableStringify(value: unknown): string {
  return JSON.stringify(sortStableValue(value));
}

function sortStableValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => sortStableValue(entry));
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entryValue]) => [key, sortStableValue(entryValue)] as const),
  );
}

function recordKnowledgeRealSmokeProfile(
  label: string,
  durationMs: number,
  cacheStatus: "hit" | "miss" | "none" = "none",
): void {
  if (!activeKnowledgeRealSmokeProfile) {
    return;
  }

  const stats =
    activeKnowledgeRealSmokeProfile.stats.get(label) ?? {
      count: 0,
      totalMs: 0,
      maxMs: 0,
      cacheHits: 0,
      cacheMisses: 0,
    };
  stats.count += 1;
  stats.totalMs += durationMs;
  stats.maxMs = Math.max(stats.maxMs, durationMs);
  if (cacheStatus === "hit") {
    stats.cacheHits += 1;
  } else if (cacheStatus === "miss") {
    stats.cacheMisses += 1;
  }
  activeKnowledgeRealSmokeProfile.stats.set(label, stats);
}

async function measureKnowledgeRealSmoke<T>(
  label: string,
  action: () => Promise<T>,
  cacheStatus: "hit" | "miss" | "none" = "none",
): Promise<T> {
  const start = performance.now();
  try {
    return await action();
  } finally {
    recordKnowledgeRealSmokeProfile(label, performance.now() - start, cacheStatus);
  }
}

function renderKnowledgeRealSmokeProfileSummary(): string[] {
  if (!activeKnowledgeRealSmokeProfile) {
    return [];
  }

  return [...activeKnowledgeRealSmokeProfile.stats.entries()]
    .sort((left, right) => right[1].totalMs - left[1].totalMs)
    .slice(0, 12)
    .map(([label, stat]) =>
      [
        `[profile:${activeKnowledgeRealSmokeProfile?.workspaceId}]`,
        label,
        `count=${stat.count}`,
        `totalMs=${stat.totalMs.toFixed(1)}`,
        `avgMs=${(stat.totalMs / stat.count).toFixed(1)}`,
        `maxMs=${stat.maxMs.toFixed(1)}`,
        `cacheHits=${stat.cacheHits}`,
        `cacheMisses=${stat.cacheMisses}`,
      ].join(" | "),
    );
}

async function getCachedProjectSignals(params: {
  context: WorkspaceRepositoryContext;
  path: string;
  primaryOnly: boolean;
  limit?: number;
}): Promise<ProjectSignalsResult> {
  const limit = params.limit ?? 3;
  const cacheForContext =
    projectSignalsCache.get(params.context) ??
    new Map<string, Promise<ProjectSignalsResult>>();
  projectSignalsCache.set(params.context, cacheForContext);

  const cacheKey = stableStringify({
    path: params.path,
    primaryOnly: params.primaryOnly,
    limit,
  });
  const cached = cacheForContext.get(cacheKey);
  if (cached) {
    return measureKnowledgeRealSmoke(
      "projectSignals",
      () => cached,
      "hit",
    );
  }

  const pending = (async () => {
    const summary = await params.context.getSummary();
    const matchedProjects = resolveProjectsForPathFromSummary({
      summary,
      path: params.path,
      limit,
    });
    const primaryProject = matchedProjects[0] ?? null;
    const projects = params.primaryOnly
      ? primaryProject
        ? [primaryProject]
        : []
      : matchedProjects;

    return Object.freeze<ProjectSignalsResult>({
      workspaceRoot: summary.workspaceRoot,
      family: primaryProject?.family ?? null,
      root: primaryProject?.root ?? null,
      path: params.path,
      primaryOnly: params.primaryOnly,
      totalProjectCount: summary.projects.length,
      matchedProjectCount: matchedProjects.length,
      hiddenMatchedProjectCount: Math.max(0, matchedProjects.length - projects.length),
      primaryProject,
      projects: Object.freeze(projects),
    });
  })();
  cacheForContext.set(cacheKey, pending);
  return measureKnowledgeRealSmoke(
    "projectSignals",
    () => pending,
    "miss",
  );
}

function getCachedContextManager(
  context: WorkspaceRepositoryContext,
): ReturnType<typeof createBasicContextManager> {
  const existing = contextManagerCache.get(context);
  if (existing) {
    return existing;
  }

  const created = createBasicContextManager({
    repositoryContext: context,
  });
  contextManagerCache.set(context, created);
  return created;
}

async function getCachedTaskContext(params: {
  context: WorkspaceRepositoryContext;
  task: string;
  focusPath?: string;
  forceRefresh?: boolean;
}): Promise<BuiltTaskContext> {
  if (params.forceRefresh) {
    return getCachedContextManager(params.context).buildTaskContext({
      task: params.task,
      focusPath: params.focusPath,
      forceRefresh: params.forceRefresh,
    });
  }

  const cacheForContext =
    taskContextCache.get(params.context) ?? new Map<string, Promise<BuiltTaskContext>>();
  taskContextCache.set(params.context, cacheForContext);
  const cacheKey = stableStringify({
    task: params.task,
    focusPath: params.focusPath ?? null,
  });
  const cached = cacheForContext.get(cacheKey);
  if (cached) {
    return cached;
  }

  const pending = getCachedContextManager(params.context).buildTaskContext({
    task: params.task,
    focusPath: params.focusPath,
    forceRefresh: false,
  });
  cacheForContext.set(cacheKey, pending);
  return pending;
}

function getCachedRepositoryContext(
  context: WorkspaceRepositoryContext,
): WorkspaceRepositoryContext {
  const existing = cachedRepositoryContextCache.get(context);
  if (existing) {
    return existing;
  }

  const queryCache = new Map<string, Promise<unknown>>();
  repositoryContextQueryCache.set(context, queryCache);

  const cacheMethod = (
    methodName: string,
    method: (...args: unknown[]) => Promise<unknown>,
  ) => {
    return (...args: unknown[]) => {
      const firstArg =
        args.length > 0 && typeof args[0] === "object" && args[0] !== null
          ? (args[0] as { forceRefresh?: boolean })
          : null;
      if (firstArg?.forceRefresh === true) {
        return method(...args);
      }

      const cacheKey = stableStringify({
        methodName,
        args,
      });
      const cached = queryCache.get(cacheKey);
      if (cached) {
        return cached;
      }

      const pending = method(...args);
      queryCache.set(cacheKey, pending);
      return pending;
    };
  };

  const cachedMethods = new Map<PropertyKey, unknown>([
    ["getSummary", cacheMethod("getSummary", (...args) => context.getSummary(args[0] as never))],
    ["retrieve", cacheMethod("retrieve", (...args) => context.retrieve(args[0] as never))],
    [
      "getProjectSignals",
      cacheMethod("getProjectSignals", (...args) =>
        context.getProjectSignals(args[0] as never),
      ),
    ],
    [
      "getDependencyPath",
      cacheMethod("getDependencyPath", (...args) =>
        context.getDependencyPath(args[0] as never),
      ),
    ],
    [
      "getDependencyNeighborhood",
      cacheMethod("getDependencyNeighborhood", (...args) =>
        context.getDependencyNeighborhood(args[0] as never),
      ),
    ],
    [
      "getImpactReport",
      cacheMethod("getImpactReport", (...args) =>
        context.getImpactReport(args[0] as never),
      ),
    ],
    [
      "getExternalDependencyReferences",
      cacheMethod("getExternalDependencyReferences", (...args) =>
        context.getExternalDependencyReferences(args[0] as never),
      ),
    ],
    [
      "getSymbolDefinitions",
      cacheMethod("getSymbolDefinitions", (...args) =>
        context.getSymbolDefinitions(args[0] as never),
      ),
    ],
    [
      "getSymbolGraph",
      cacheMethod("getSymbolGraph", (...args) =>
        context.getSymbolGraph(args[0] as never),
      ),
    ],
    [
      "getSymbolReferences",
      cacheMethod("getSymbolReferences", (...args) =>
        context.getSymbolReferences(args[0] as never),
      ),
    ],
  ]);

  const wrapped = new Proxy(context, {
    get(target, property, receiver) {
      if (cachedMethods.has(property)) {
        return cachedMethods.get(property);
      }

      return Reflect.get(target, property, receiver);
    },
  });

  cachedRepositoryContextCache.set(context, wrapped);
  return wrapped;
}

async function executeContextCommand(params: {
  workspaceRoot: string;
  query: string;
  focusPath?: string;
  contextCompaction?: ContextCompactionConfig;
  repositoryKnowledgeStore?: InstrumentedInMemoryRepositoryKnowledgeStore;
  taskContextPrompt?: boolean;
  context?: WorkspaceRepositoryContext;
}): Promise<string> {
  const cacheKey = stableStringify(params);
  const cached = contextCommandTextCache.get(cacheKey);
  if (cached !== undefined) {
    return measureKnowledgeRealSmoke(
      `contextCommand:${params.taskContextPrompt ? "task" : "overview"}`,
      async () => cached,
      "hit",
    );
  }

  const result = await measureKnowledgeRealSmoke(
    `contextCommand:${params.taskContextPrompt ? "task" : "overview"}`,
    async () => {
      if (!params.context) {
        return executeContextCommandUncached(params);
      }

      if (params.repositoryKnowledgeStore) {
        await params.repositoryKnowledgeStore.readSummarySnapshot();
      }

      if (params.taskContextPrompt) {
        const taskContext = await getCachedTaskContext({
          context: params.context,
          task: params.query,
          focusPath: params.focusPath,
          forceRefresh: false,
        });
        return taskContext.prompt;
      }

      return renderRepositoryOverviewText({
        repositoryContext: params.context,
        query: params.query,
        focusPath: params.focusPath,
        limit: params.contextCompaction?.retrievalLimit,
        budget: params.contextCompaction?.promptBudget,
      });
    },
    "miss",
  );
  contextCommandTextCache.set(cacheKey, result);
  return result;
}

async function runSmokeTool(params: {
  label: string;
  tool: ToolDefinition;
  rawArgs: Record<string, unknown>;
  context: ToolContext;
}): Promise<string> {
  const cacheKey = stableStringify({
    workspaceRoot: params.context.workspaceRoot,
    tool: params.tool.name,
    rawArgs: params.rawArgs,
  });
  const cached = smokeToolResultCache.get(cacheKey);
  if (cached !== undefined) {
    return measureKnowledgeRealSmoke(
      `tool:${params.tool.name}`,
      async () => cached,
      "hit",
    );
  }

  const result = await measureKnowledgeRealSmoke(
    `tool:${params.tool.name}`,
    () => params.tool.run(params.rawArgs, params.context),
    "miss",
  );
  assert(result.ok, `${params.label}: ${params.tool.name} did not succeed`);
  smokeToolResultCache.set(cacheKey, result.content);
  return result.content;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

class InstrumentedInMemoryRepositoryKnowledgeStore extends InMemoryRepositoryKnowledgeStore {
  readCount = 0;
  writeCount = 0;

  override async readSummarySnapshot(): Promise<RepositoryKnowledgeSnapshot | null> {
    this.readCount += 1;
    return super.readSummarySnapshot();
  }

  override async writeSummarySnapshot(
    params: PersistRepositoryKnowledgeRequest,
  ): Promise<RepositoryKnowledgeSnapshot> {
    this.writeCount += 1;
    return super.writeSummarySnapshot(params);
  }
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
