import { createHash } from "node:crypto";
import { execFile as execFileCallback } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { getRepositorySummaryKnowledgePath } from "./repositoryKnowledgeLayout.js";
import { createWorkspaceRepositoryContext } from "./workspaceRepositoryContext.js";
import { createWorkspaceRepositoryServices } from "./workspaceRepositoryServices.js";
import { renderRepositoryOverviewText } from "./repositoryOverviewReport.js";
import { createRepositorySummaryFingerprint } from "./repositorySummaryFingerprint.js";
import { createBasicContextManager } from "../context/contextManager.js";
import { executeContextCommand } from "../runtime/contextCommandExecutor.js";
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
import { PROMOTED_NON_JS_TS_COVERAGE_CLUSTERS } from "./repositoryNonJsTsCoverageMatrix.js";
import { CURRENT_REPOSITORY_SEMANTIC_SCHEMA_VERSION } from "./repositorySemanticSchema.js";
import type {
  RepoSummary,
  RepositorySymbolReferenceResolutionKind,
} from "./types.js";

const SMOKE_ROOT = ".auto-code/.tmp-p3-h4-knowledge-smoke";
const DIRECTORY_RM_MAX_RETRIES = 10;
const DIRECTORY_RM_RETRY_DELAY_MS = 100;
const SNAPSHOT_HASH_HELPER_FLAG = "--snapshot-hash-for-workspace";
const SNAPSHOT_REFRESH_ROUNDS = 1;
const HEAVY_SNAPSHOT_REFRESH_ROUNDS = 1;
const execFile = promisify(execFileCallback);
const CURRENT_REPO_PROJECT_PATH = "src/index.ts";
const CURRENT_REPO_CONTEXT_COMMAND_PATH = "src/runtime/contextCommandExecutor.ts";
const CURRENT_REPO_CONTEXT_REQUEST_PATH = "src/runtime/contextCommandRequest.ts";
const CURRENT_REPO_EXTERNAL_DEPENDENCY = "commander";
const CURRENT_REPO_RETRIEVAL_TOP_PATH =
  "src/repo/repositoryKnowledgeSnapshotConsistencySmoke.ts";
const CURRENT_REPO_RETRIEVAL_TOP_REASONS = Object.freeze([
  'path matches "repository"',
  'filename matches "repository"',
  'path matches "snapshot"',
]);
const CURRENT_REPO_GRAPH_RETRIEVAL_QUERY = "cli";
const CURRENT_REPO_GRAPH_RETRIEVAL_TOP_PATH =
  "src/runtime/cliConsoleUi.ts";
const CURRENT_REPO_GRAPH_RETRIEVAL_REASON =
  'is a direct local dependency of focus path "src/index.ts"';
const CURRENT_REPO_SYMBOL_NAME = "executeContextCommand";
const CURRENT_REPO_SYMBOL_KIND = "function";
const CURRENT_REPO_SYMBOL_USAGE_KIND = "import";
const CURRENT_REPO_SYMBOL_DEFINITION_PATH =
  "src/runtime/contextCommandExecutor.ts";
const CURRENT_REPO_SYMBOL_DEFINITION_LINE = 44;
const CURRENT_REPO_SYMBOL_REFERENCE_LINE = 17;
const CURRENT_REPO_SYMBOL_REFERENCE_COLUMN = 10;
const CURRENT_REPO_OVERVIEW_QUERY = "repository snapshot";

const FIXTURE_WORKSPACE_ID = "multilang-knowledge";
const FIXTURE_BUDGET_FILE = "src/budget.ts";
const FIXTURE_CONSUMER_FILE = "src/consumer.ts";
const FIXTURE_NAMESPACE_EXPORT_FILE = "src/api.ts";
const FIXTURE_NAMESPACE_CONSUMER_FILE = "src/ns-consumer.ts";
const FIXTURE_DEFAULT_EXPORT_FILE = "src/defaultPublic.ts";
const FIXTURE_DEFAULT_CONSUMER_FILE = "src/defaultConsumer.ts";
const FIXTURE_EXPORT_FILE = "src/public.ts";
const FIXTURE_JSX_FILE = "src/view.tsx";
const FIXTURE_IMPORT_REFERENCE_LINE = 1;
const FIXTURE_NAMESPACE_EXPORT_REFERENCE_LINE = 1;
const FIXTURE_NAMESPACE_CALL_REFERENCE_LINE = 3;
const FIXTURE_READ_SYMBOL_NAME = "budgetTarget";
const FIXTURE_READ_REFERENCE_LINE = 9;
const FIXTURE_JSX_SYMBOL_NAME = "BudgetBadge";
const FIXTURE_JSX_REFERENCE_LINE = 3;
const FIXTURE_EXPORT_REFERENCE_LINE = 3;
const FIXTURE_DEFAULT_EXPORT_REFERENCE_LINE = 1;
const FIXTURE_TYPE_REFERENCE_LINE = 4;
const FIXTURE_EXTENDS_SYMBOL_NAME = "BudgetBase";
const FIXTURE_EXTENDS_REFERENCE_LINE = 7;
const FIXTURE_IMPLEMENTS_SYMBOL_NAME = "BudgetContract";
const FIXTURE_IMPLEMENTS_REFERENCE_LINE = 7;
const FIXTURE_DEFAULT_ORIGINAL_SYMBOL_NAME = "default";
const FIXTURE_NEW_SYMBOL_NAME = "BudgetRunner";
const FIXTURE_NEW_REFERENCE_LINE = 5;
const FIXTURE_DEFAULT_NEW_REFERENCE_LINE = 3;
const FIXTURE_CALL_REFERENCE_LINE = 22;
const FIXTURE_SYMBOL_NAME = "buildBudget";
const FIXTURE_WRITE_SYMBOL_NAME = "lastBudgetLimit";
const FIXTURE_WRITE_SYMBOL_ASSIGNMENT_LINE = 14;
const FIXTURE_EXTERNAL_DEPENDENCY = "zod";
const ROOTLESS_IMPORT_WORKSPACE_ID = "rootless-import-facts";
const ROOTLESS_PERSISTED_TEXT_NEW_WORKSPACE_ID =
  "rootless-persisted-text-new";
const ROOTLESS_PERSISTED_TEXT_TYPE_CLAUSE_WORKSPACE_ID =
  "rootless-persisted-text-type-clauses";
const ROOTLESS_PERSISTED_TEXT_WILDCARD_WORKSPACE_ID =
  "rootless-persisted-text-wildcard";
const ROOTLESS_IMPORT_QUERY = "budget service";
const ROOTLESS_IMPORT_FOCUS_PATH = "src/com/example/http/Main.java";
const ROOTLESS_IMPORT_EXPECTED_ROOT = "src/com/example";
const ROOTLESS_IMPORT_DEPENDENCY_FILE = "src/com/example/api/BudgetService.java";
const ROOTLESS_IMPORT_SIBLING_FILE = "src/com/example/shared/ReportUtil.java";
const ROOTLESS_IMPORT_SYMBOL_NAME = "BudgetService";
const ROOTLESS_IMPORT_SYMBOL_KIND = "class";
const JAVA_SAME_PACKAGE_STATIC_TEXT_EDGE_WORKSPACE_ID =
  "java-same-package-static-text-edge";
const JAVA_SAME_PACKAGE_STATIC_EXPECTED_ROOT = "src/com/example";
const JAVA_SAME_PACKAGE_STATIC_FOCUS_PATH =
  "src/com/example/shared/ReportUtil.java";
const JAVA_SAME_PACKAGE_STATIC_READ_SYMBOL_NAME = "read";
const JAVA_SAME_PACKAGE_STATIC_READ_SYMBOL_KIND = "function";
const JAVA_SAME_PACKAGE_STATIC_SIZE_SYMBOL_NAME = "SIZE";
const JAVA_SAME_PACKAGE_STATIC_SIZE_SYMBOL_KIND = "variable";
const POLYGLOT_PERSISTED_TEXT_EDGE_WORKSPACE_ID =
  "polyglot-persisted-text-edge";
const POLYGLOT_PERSISTED_TEXT_CALL_WORKSPACE_ID =
  "polyglot-persisted-text-call";
const BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_WORKSPACE_ID =
  "budgeted-python-module-alias-reexport-tri";
const LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_WORKSPACE_ID =
  "large-python-imported-candidate-budget";
const TOTAL_CANDIDATE_BUDGET_WORKSPACE_ID = "total-candidate-budget";
const HEAVY_PYTHON_ROOT_WORKSPACE_ID = "heavy-python-root";
const HEAVY_PYTHON_PACKAGE_NOISE_WORKSPACE_ID = "heavy-python-package-noise";
const PATH_SCOPED_PERSISTED_TEXT_WORKSPACE_ID =
  "path-scoped-persisted-text";

const FIXTURE_FILES = Object.freeze<Record<string, string>>({
  "package.json": JSON.stringify(
    {
      name: "p3-h4-knowledge-smoke",
      private: true,
      type: "module",
      dependencies: {
        zod: "^3.24.2",
      },
    },
    null,
    2,
  ),
  "src/budget.ts": [
    'import { z } from "zod";',
    "",
    "export const budgetSchema = z.object({",
    "  limit: z.number().int().nonnegative(),",
    "});",
    "",
    "export function buildBudget(limit: number) {",
    "  return budgetSchema.parse({ limit });",
    "}",
    "",
    "export let lastBudgetLimit = 0;",
    "",
    "export function recordLimit(limit: number) {",
    "  lastBudgetLimit = limit;",
    "  return lastBudgetLimit;",
    "}",
    "",
    "export class BudgetBase {}",
    "",
    "export class BudgetRunner {",
    "  run(limit: number) {",
    "    return buildBudget(limit);",
    "  }",
    "}",
    "",
    "export interface BudgetContract {",
    "  run(limit: number): unknown;",
    "}",
    "",
    "export const budgetTarget = 7;",
    "",
  ].join("\n"),
  "src/index.ts": [
    'import { buildBudget } from "./budget";',
    "",
    "export function runBudget() {",
    "  return buildBudget(3);",
    "}",
    "",
  ].join("\n"),
  "src/consumer.ts": [
    'import { buildBudget } from "./budget";',
    "",
    "export const currentBudget = buildBudget(5);",
    "",
  ].join("\n"),
  "src/api.ts": [
    'export * as budgetApi from "./budget";',
    "",
  ].join("\n"),
  "src/ns-consumer.ts": [
    'import { budgetApi } from "./api";',
    "",
    "export const namespacedBudget = budgetApi.buildBudget(9);",
    "",
  ].join("\n"),
  "src/defaultBudget.ts": [
    "export default class BudgetRunner {",
    "  run(): number {",
    "    return 11;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/defaultPublic.ts": [
    'export { default as BudgetRunner } from "./defaultBudget";',
    "",
  ].join("\n"),
  "src/defaultConsumer.ts": [
    'import { BudgetRunner } from "./defaultPublic";',
    "",
    "export const defaultBudget = new BudgetRunner().run();",
    "",
  ].join("\n"),
  "src/widgets.tsx": [
    "export function BudgetBadge(props: { limit: number }): any {",
    "  return props.limit;",
    "}",
    "",
  ].join("\n"),
  "src/view.tsx": [
    'import { BudgetBadge } from "./widgets";',
    "",
    "export const budgetView = <BudgetBadge limit={3} />;",
    "",
  ].join("\n"),
  "src/public.ts": [
    'import { buildBudget, budgetTarget, BudgetBase, BudgetRunner, type BudgetContract } from "./budget";',
    "",
    "export { buildBudget };",
    "export type BudgetBuilder = typeof buildBudget;",
    "export const budgetRunner = new BudgetRunner();",
    "",
    "export class PublicBudgetRunner extends BudgetBase implements BudgetContract {}",
    "",
    "export const mirroredBudgetTarget = budgetTarget;",
    "",
  ].join("\n"),
  "services/pyapi/pyproject.toml": [
    "[project]",
    'name = "pyapi"',
    'version = "0.1.0"',
    "",
  ].join("\n"),
  "services/pyapi/src/pyapi/__init__.py": "",
  "services/pyapi/src/pyapi/config.py": [
    "def build_limit(limit: int) -> int:",
    "    return limit",
    "",
  ].join("\n"),
  "services/pyapi/src/pyapi/routes.py": [
    "from .config import build_limit",
    "",
    "def handle(limit: int) -> int:",
    "    return build_limit(limit)",
    "",
  ].join("\n"),
});

const ROOTLESS_IMPORT_FIXTURE_FILES = Object.freeze<Record<string, string>>({
  "src/com/example/api/BudgetService.java": [
    "package com.example.api;",
    "",
    "public class BudgetService {",
    "  public int resolve() {",
    "    return 1;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/com/example/shared/ReportUtil.java": [
    "package com.example.shared;",
    "",
    "public final class ReportUtil {",
    "  private ReportUtil() {}",
    "",
    "  public static int render() {",
    "    return 2;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/com/example/http/Main.java": [
    "package com.example.http;",
    "",
    "import com.example.api.BudgetService;",
    "import com.example.shared.ReportUtil;",
    "",
    "public class Main {",
    "  private final BudgetService service = new BudgetService();",
    "",
    "  public int run() {",
    "    return service.resolve() + ReportUtil.render();",
    "  }",
    "}",
    "",
  ].join("\n"),
});

const ROOTLESS_PERSISTED_TEXT_NEW_FILES = Object.freeze<Record<string, string>>({
  "src/com/example/api/BudgetService.java": [
    "package com.example.api;",
    "",
    "public class BudgetService {",
    "  public int resolve() {",
    "    return 1;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "other/com/example/api/BudgetService.java": [
    "package com.example.api;",
    "",
    "public class BudgetService {",
    "  public int resolve() {",
    "    return 99;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/com/example/http/Main.java": [
    "package com.example.http;",
    "",
    "import com.example.api.BudgetService;",
    "",
    "public class Main {",
    "  private final BudgetService service = new BudgetService();",
    "}",
    "",
  ].join("\n"),
});

const ROOTLESS_PERSISTED_TEXT_NEW_CASES = Object.freeze<
  readonly PolyglotPersistedTextEdgeCase[]
>([
  {
    id: "java-rootless-class-import",
    family: "java",
    expectedSource: "semantic",
    name: "BudgetService",
    kind: "class",
    usageKind: "import",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/api/BudgetService.java",
    definitionLine: 3,
    referencePath: "src/com/example/http/Main.java",
    forbiddenDefinitionPaths: ["other/com/example/api/BudgetService.java"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.api.BudgetService",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-class-new",
    family: "java",
    expectedSource: "semantic",
    name: "BudgetService",
    kind: "class",
    usageKind: "new",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/api/BudgetService.java",
    definitionLine: 3,
    referencePath: "src/com/example/http/Main.java",
    referenceLine: 6,
    referenceColumn: 45,
    forbiddenDefinitionPaths: ["other/com/example/api/BudgetService.java"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.api.BudgetService",
    expectedAggregationMode: "single-definition",
  },
]);

const ROOTLESS_PERSISTED_TEXT_TYPE_CLAUSE_FILES = Object.freeze<
  Record<string, string>
>({
  "src/com/example/api/Base.java": [
    "package com.example.api;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "other/com/example/api/Base.java": [
    "package com.example.api;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "src/com/example/api/Contract.java": [
    "package com.example.api;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
  "other/com/example/api/Contract.java": [
    "package com.example.api;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
  "src/com/example/app/BaseDemo.java": [
    "package com.example.app;",
    "",
    "import com.example.api.Base;",
    "",
    "public class BaseDemo extends Base {}",
    "",
  ].join("\n"),
  "src/com/example/app/ContractDemo.java": [
    "package com.example.app;",
    "",
    "import com.example.api.Contract;",
    "",
    "public class ContractDemo implements Contract {}",
    "",
  ].join("\n"),
});

const ROOTLESS_PERSISTED_TEXT_TYPE_CLAUSE_CASES = Object.freeze<
  readonly PolyglotPersistedTextEdgeCase[]
>([
  {
    id: "java-rootless-class-import-for-extends",
    family: "java",
    expectedSource: "semantic",
    name: "Base",
    kind: "class",
    usageKind: "import",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/api/Base.java",
    definitionLine: 3,
    referencePath: "src/com/example/app/BaseDemo.java",
    forbiddenDefinitionPaths: ["other/com/example/api/Base.java"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.api.Base",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-class-extends",
    family: "java",
    expectedSource: "semantic",
    name: "Base",
    kind: "class",
    usageKind: "extends",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/api/Base.java",
    definitionLine: 3,
    referencePath: "src/com/example/app/BaseDemo.java",
    referenceLine: 5,
    referenceColumn: 31,
    forbiddenDefinitionPaths: ["other/com/example/api/Base.java"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.api.Base",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-interface-import-for-implements",
    family: "java",
    expectedSource: "semantic",
    name: "Contract",
    kind: "interface",
    usageKind: "import",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/api/Contract.java",
    definitionLine: 3,
    referencePath: "src/com/example/app/ContractDemo.java",
    forbiddenDefinitionPaths: ["other/com/example/api/Contract.java"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.api.Contract",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-interface-implements",
    family: "java",
    expectedSource: "semantic",
    name: "Contract",
    kind: "interface",
    usageKind: "implements",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/api/Contract.java",
    definitionLine: 3,
    referencePath: "src/com/example/app/ContractDemo.java",
    referenceLine: 5,
    referenceColumn: 38,
    forbiddenDefinitionPaths: ["other/com/example/api/Contract.java"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.api.Contract",
    expectedAggregationMode: "single-definition",
  },
]);

const ROOTLESS_PERSISTED_TEXT_WILDCARD_FILES = Object.freeze<
  Record<string, string>
>({
  "src/com/example/service/BudgetService.java": [
    "package com.example.service;",
    "",
    "public class BudgetService {",
    "  public int resolve() {",
    "    return 1;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "other/com/example/service/BudgetService.java": [
    "package com.example.service;",
    "",
    "public class BudgetService {",
    "  public int resolve() {",
    "    return 99;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/com/example/base/Base.java": [
    "package com.example.base;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "other/com/example/base/Base.java": [
    "package com.example.base;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "src/com/example/contract/Contract.java": [
    "package com.example.contract;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
  "other/com/example/contract/Contract.java": [
    "package com.example.contract;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
  "src/com/example/app/Main.java": [
    "package com.example.app;",
    "",
    "import com.example.service.*;",
    "",
    "public class Main {",
    "  private final BudgetService service = new BudgetService();",
    "}",
    "",
  ].join("\n"),
  "src/com/example/app/BaseDemo.java": [
    "package com.example.app;",
    "",
    "import com.example.base.*;",
    "",
    "public class BaseDemo extends Base {}",
    "",
  ].join("\n"),
  "src/com/example/app/ContractDemo.java": [
    "package com.example.app;",
    "",
    "import com.example.contract.*;",
    "",
    "public class ContractDemo implements Contract {}",
    "",
  ].join("\n"),
});

const ROOTLESS_PERSISTED_TEXT_WILDCARD_CASES = Object.freeze<
  readonly PolyglotPersistedTextEdgeCase[]
>([
  {
    id: "java-rootless-wildcard-class-import",
    family: "java",
    expectedSource: "semantic",
    name: "BudgetService",
    kind: "class",
    usageKind: "import",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/service/BudgetService.java",
    definitionLine: 3,
    referencePath: "src/com/example/app/Main.java",
    forbiddenDefinitionPaths: ["other/com/example/service/BudgetService.java"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.service.*",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-wildcard-class-new",
    family: "java",
    expectedSource: "semantic",
    name: "BudgetService",
    kind: "class",
    usageKind: "new",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/service/BudgetService.java",
    definitionLine: 3,
    referencePath: "src/com/example/app/Main.java",
    referenceLine: 6,
    referenceColumn: 45,
    forbiddenDefinitionPaths: ["other/com/example/service/BudgetService.java"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.service.*",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-wildcard-class-read",
    family: "java",
    expectedSource: "semantic",
    name: "BudgetService",
    kind: "class",
    usageKind: "read",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/service/BudgetService.java",
    definitionLine: 3,
    referencePath: "src/com/example/app/Main.java",
    referenceLine: 6,
    referenceColumn: 17,
    forbiddenDefinitionPaths: ["other/com/example/service/BudgetService.java"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.service.*",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-wildcard-class-import-for-extends",
    family: "java",
    expectedSource: "semantic",
    name: "Base",
    kind: "class",
    usageKind: "import",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/base/Base.java",
    definitionLine: 3,
    referencePath: "src/com/example/app/BaseDemo.java",
    forbiddenDefinitionPaths: ["other/com/example/base/Base.java"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.base.*",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-wildcard-class-extends",
    family: "java",
    expectedSource: "semantic",
    name: "Base",
    kind: "class",
    usageKind: "extends",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/base/Base.java",
    definitionLine: 3,
    referencePath: "src/com/example/app/BaseDemo.java",
    referenceLine: 5,
    referenceColumn: 31,
    forbiddenDefinitionPaths: ["other/com/example/base/Base.java"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.base.*",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-wildcard-interface-import-for-implements",
    family: "java",
    expectedSource: "semantic",
    name: "Contract",
    kind: "interface",
    usageKind: "import",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/contract/Contract.java",
    definitionLine: 3,
    referencePath: "src/com/example/app/ContractDemo.java",
    forbiddenDefinitionPaths: ["other/com/example/contract/Contract.java"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.contract.*",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-rootless-wildcard-interface-implements",
    family: "java",
    expectedSource: "semantic",
    name: "Contract",
    kind: "interface",
    usageKind: "implements",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/contract/Contract.java",
    definitionLine: 3,
    referencePath: "src/com/example/app/ContractDemo.java",
    referenceLine: 5,
    referenceColumn: 38,
    forbiddenDefinitionPaths: ["other/com/example/contract/Contract.java"],
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: "com.example.contract.*",
    expectedAggregationMode: "single-definition",
  },
]);

const JAVA_SAME_PACKAGE_STATIC_TEXT_EDGE_FILES = Object.freeze<
  Record<string, string>
>({
  "src/com/example/shared/FormatterUtil.java": [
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
  "src/com/example/shared/AltFormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class AltFormatterUtil {",
    "  public static int read() {",
    "    return 2;",
    "  }",
    "",
    "  public static int SIZE = 2;",
    "}",
    "",
  ].join("\n"),
  "src/com/example/shared/ReportUtil.java": [
    "package com.example.shared;",
    "",
    "public final class ReportUtil {",
    "  public int value() {",
    "    return FormatterUtil.read() + FormatterUtil.SIZE;",
    "  }",
    "}",
    "",
  ].join("\n"),
});

const POLYGLOT_PERSISTED_TEXT_EDGE_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/__init__.py": "",
  "python/a/src/pkg/config.py": "VALUE = 1\n",
  "python/a/src/pkg/main.py": "from .config import VALUE\n\ncurrent = VALUE\n",
  "python/b/src/pkg/__init__.py": "",
  "python/b/src/pkg/config.py": "VALUE = 99\n",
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
  ].join("\n"),
  "python-reexport-tri/b/src/pkg/__init__.py": "",
  "python-reexport-tri/b/src/pkg/shared.py": "def load():\n    return 99\n",
  "python-reexport-tri/b/src/pkg/http.py": "def load():\n    return 109\n",
  "python-reexport-tri/b/src/pkg/metrics.py": "def load():\n    return 209\n",
  "go/a/src/app/state.go": "package app\n\nvar Limit = 1\n",
  "go/a/src/app/reader.go": [
    "package app",
    "",
    "func read() int {",
    "\treturn Limit",
    "}",
    "",
  ].join("\n"),
  "go/a/src/app/writer.go": [
    "package app",
    "",
    "func write() {",
    "\tLimit = 2",
    "}",
    "",
  ].join("\n"),
  "go/b/src/app/state.go": "package app\n\nvar Limit = 99\n",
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
  "rust/a/src/helper.rs": "pub const LIMIT: usize = 1;\n",
  "rust/a/src/main.rs": [
    "mod helper;",
    "",
    "pub fn read() -> usize {",
    "    helper::LIMIT",
    "}",
    "",
  ].join("\n"),
  "rust/b/src/helper.rs": "pub const LIMIT: usize = 99;\n",
  "go-import/a/src/config/limit.go": "package config\n\nvar Limit = 1\n",
  "go-import/a/src/app/runner.go": [
    "package app",
    "",
    'import cfg "config"',
    "",
    "func read() int {",
    "\treturn cfg.Limit",
    "}",
    "",
    "func write() {",
    "\tcfg.Limit = 2",
    "}",
    "",
  ].join("\n"),
  "go-import/b/src/config/limit.go": "package config\n\nvar Limit = 99\n",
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
  "rust-import/a/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    10",
    "}",
    "",
    "pub static mut LIMIT: usize = 1;",
    "",
  ].join("\n"),
  "rust-import/a/src/main.rs": [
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
  "rust-import/b/src/config.rs": [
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
  "java/a/src/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int SIZE = 1;",
    "}",
    "",
  ].join("\n"),
  "java/a/src/com/example/shared/AltFormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class AltFormatterUtil {",
    "  public static int SIZE = 2;",
    "}",
    "",
  ].join("\n"),
  "java/a/src/com/example/shared/ReportUtil.java": [
    "package com.example.shared;",
    "",
    "public final class ReportUtil {",
    "  public int read() {",
    "    return FormatterUtil.SIZE;",
    "  }",
    "",
    "  public void write() {",
    "    FormatterUtil.SIZE = 2;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java/b/src/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int SIZE = 99;",
    "}",
    "",
  ].join("\n"),
});

type PolyglotPersistedTextEdgeCase = {
  id: string;
  family: "python" | "go" | "rust" | "java";
  expectedSource?: "text" | "semantic";
  name: string;
  kind: "class" | "function" | "variable" | "const" | "interface";
  usageKind:
    | "import"
    | "call"
    | "read"
    | "write"
    | "new"
    | "extends"
    | "implements";
  expectedRoot: string;
  definitionPath: string;
  definitionLine: number;
  referencePath: string;
  referenceLine?: number;
  referenceColumn?: number;
  forbiddenDefinitionPaths?: readonly string[];
  forbiddenRetrievalPaths?: readonly string[];
  expectedResolutionKind?: RepositorySymbolReferenceResolutionKind;
  expectedResolutionDetailIncludes?: string;
  requireResolutionOccurrenceIsolation?: boolean;
  expectedAggregationMode?:
    | "single-definition"
    | "multi-definition"
    | "same-root-multi-definition";
};

function resolveExpectedAggregationMode(
  symbolCase: PolyglotPersistedTextEdgeCase,
):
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
  symbolCase: PolyglotPersistedTextEdgeCase,
): boolean {
  return (
    symbolCase.requireResolutionOccurrenceIsolation === true &&
    symbolCase.referenceLine !== undefined &&
    symbolCase.referenceColumn !== undefined
  );
}

function assertPromotedNonJsTsSnapshotCoverage(): void {
  const knownCaseIds = new Set(
    [
      ...ROOTLESS_PERSISTED_TEXT_WILDCARD_CASES,
      ...POLYGLOT_PERSISTED_TEXT_EDGE_CASES,
      ...POLYGLOT_PERSISTED_TEXT_CALL_CASES,
      ...BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_CASES,
      ...LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_CASES,
      ...TOTAL_CANDIDATE_BUDGET_CASES,
      ...HEAVY_PYTHON_ROOT_CASES,
      ...HEAVY_PYTHON_PACKAGE_NOISE_CASES,
      ...PATH_SCOPED_PERSISTED_TEXT_CASES,
    ].map((symbolCase) => symbolCase.id),
  );

  for (const cluster of PROMOTED_NON_JS_TS_COVERAGE_CLUSTERS) {
    for (const caseId of cluster.knowledgeSnapshotCaseIds) {
      assert(
        knownCaseIds.has(caseId),
        `knowledge snapshot coverage audit: missing promoted case ${caseId} for ${cluster.ownerRootWorkspaceId}`,
      );
    }
  }
}

const POLYGLOT_PERSISTED_TEXT_EDGE_CASES = Object.freeze<
  readonly PolyglotPersistedTextEdgeCase[]
>([
  {
    id: "python-local-variable-import",
    family: "python",
    expectedSource: "semantic",
    name: "VALUE",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    forbiddenDefinitionPaths: ["python/b/src/pkg/config.py"],
  },
  {
    id: "python-local-variable-read",
    family: "python",
    expectedSource: "semantic",
    name: "VALUE",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    forbiddenDefinitionPaths: ["python/b/src/pkg/config.py"],
  },
  {
    id: "go-same-package-variable-read",
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/app/state.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/reader.go",
    referenceLine: 4,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["go/b/src/app/state.go"],
    expectedResolutionKind: "same-package",
    expectedResolutionDetailIncludes: "app",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-imported-variable-import",
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "go-import/a/src",
    definitionPath: "go-import/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go-import/a/src/app/runner.go",
    referenceLine: 3,
    referenceColumn: 8,
    forbiddenDefinitionPaths: ["go-import/b/src/config/limit.go"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "cfg:config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-imported-variable-read",
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "go-import/a/src",
    definitionPath: "go-import/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go-import/a/src/app/runner.go",
    referenceLine: 6,
    referenceColumn: 13,
    forbiddenDefinitionPaths: ["go-import/b/src/config/limit.go"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-imported-variable-write",
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "go-import/a/src",
    definitionPath: "go-import/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go-import/a/src/app/runner.go",
    referenceLine: 10,
    referenceColumn: 6,
    forbiddenDefinitionPaths: ["go-import/b/src/config/limit.go"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-dot-import-variable-import",
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "go-dot/a/src",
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
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "go-dot/a/src",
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
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "go-dot/a/src",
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
    id: "go-blank-import-function-import",
    family: "go",
    expectedSource: "semantic",
    name: "Load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "go-dot/a/src",
    definitionPath: "go-dot/a/src/config/load.go",
    definitionLine: 3,
    referencePath: "go-dot/a/src/app/blank.go",
    referenceLine: 3,
    referenceColumn: 11,
    forbiddenDefinitionPaths: ["go-dot/b/src/config/load.go"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "_:config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-same-package-variable-write",
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/app/state.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/writer.go",
    referenceLine: 4,
    referenceColumn: 2,
    forbiddenDefinitionPaths: ["go/b/src/app/state.go"],
    expectedResolutionKind: "same-package",
    expectedResolutionDetailIncludes: "app",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-module-alias-reexport-tri-left-read",
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "read",
    expectedRoot: "python-reexport-tri/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "read",
    expectedRoot: "python-reexport-tri/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "read",
    expectedRoot: "python-reexport-tri/a/src",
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
    id: "rust-local-const-read",
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "const",
    usageKind: "read",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/helper.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 4,
    referenceColumn: 5,
    forbiddenDefinitionPaths: ["rust/b/src/helper.rs"],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "helper::LIMIT",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-imported-function-import",
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "import",
    expectedRoot: "rust-import/a",
    definitionPath: "rust-import/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-import/a/src/main.rs",
    referenceLine: 3,
    referenceColumn: 21,
    forbiddenDefinitionPaths: ["rust-import/b/src/config.rs"],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "normalize_limit",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-imported-function-read",
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "read",
    expectedRoot: "rust-import/a",
    definitionPath: "rust-import/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-import/a/src/main.rs",
    referenceLine: 6,
    referenceColumn: 19,
    forbiddenDefinitionPaths: ["rust-import/b/src/config.rs"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "normalize_limit:crate::config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-imported-function-call",
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-import/a",
    definitionPath: "rust-import/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-import/a/src/main.rs",
    referenceLine: 10,
    referenceColumn: 37,
    forbiddenDefinitionPaths: ["rust-import/b/src/config.rs"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "normalize_limit:crate::config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-imported-variable-import",
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "rust-import/a",
    definitionPath: "rust-import/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-import/a/src/main.rs",
    referenceLine: 3,
    referenceColumn: 38,
    forbiddenDefinitionPaths: ["rust-import/b/src/config.rs"],
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "LIMIT",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-qualified-reexport-shared-import",
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "rust-qualified-reexport/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "rust-qualified-reexport/a",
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
    id: "rust-imported-namespace-reexport-shared-import",
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "rust-imported-namespace-reexport/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "rust-imported-namespace-reexport/a",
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
    id: "rust-wildcard-reexport-shared-import",
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "rust-wildcard-reexport/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "rust-wildcard-reexport/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "read",
    expectedRoot: "rust-wildcard-reexport/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "read",
    expectedRoot: "rust-wildcard-reexport/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-wildcard-reexport/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-wildcard-reexport/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "rust-wildcard-reexport-var/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "rust-wildcard-reexport-var/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "rust-wildcard-reexport-var/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "rust-wildcard-reexport-var/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "rust-wildcard-reexport-var/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "rust-wildcard-reexport-var/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "import",
    expectedRoot: "rust-direct-wildcard/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "read",
    expectedRoot: "rust-direct-wildcard/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-direct-wildcard/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "rust-direct-wildcard/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "rust-direct-wildcard/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "rust-direct-wildcard/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "import",
    expectedRoot: "rust-direct-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "read",
    expectedRoot: "rust-direct-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-direct-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "rust-direct-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "rust-direct-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "rust-direct-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "import",
    expectedRoot: "rust-reexport-namespace/a",
    definitionPath: "rust-reexport-namespace/a/src/config.rs",
    definitionLine: 1,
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
    id: "rust-reexport-namespace-function-read",
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "read",
    expectedRoot: "rust-reexport-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-reexport-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "rust-reexport-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "rust-reexport-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "rust-reexport-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "import",
    expectedRoot: "rust-brace-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "read",
    expectedRoot: "rust-brace-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-brace-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "rust-brace-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "rust-brace-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "rust-brace-namespace/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "read",
    expectedRoot: "rust-brace-direct-reexport/a",
    definitionPath: "rust-brace-direct-reexport/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-brace-direct-reexport/a/src/main.rs",
    referenceLine: 7,
    referenceColumn: 19,
    forbiddenDefinitionPaths: [
      "rust-brace-direct-reexport/b/src/config.rs",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "normalize_limit:crate::api",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-brace-direct-reexport-function-call",
    family: "rust",
    expectedSource: "semantic",
    name: "normalize_limit",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-brace-direct-reexport/a",
    definitionPath: "rust-brace-direct-reexport/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust-brace-direct-reexport/a/src/main.rs",
    referenceLine: 11,
    referenceColumn: 9,
    forbiddenDefinitionPaths: [
      "rust-brace-direct-reexport/b/src/config.rs",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "normalize_limit:crate::api",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-brace-direct-reexport-variable-read",
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "rust-brace-direct-reexport/a",
    definitionPath: "rust-brace-direct-reexport/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-brace-direct-reexport/a/src/main.rs",
    referenceLine: 9,
    referenceColumn: 29,
    forbiddenDefinitionPaths: [
      "rust-brace-direct-reexport/b/src/config.rs",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "LIMIT:crate::api",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-brace-direct-reexport-variable-write",
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "rust-brace-direct-reexport/a",
    definitionPath: "rust-brace-direct-reexport/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-brace-direct-reexport/a/src/main.rs",
    referenceLine: 10,
    referenceColumn: 9,
    forbiddenDefinitionPaths: [
      "rust-brace-direct-reexport/b/src/config.rs",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "LIMIT:crate::api",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-alias-shared-import",
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "rust-alias/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "rust-alias/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-alias/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-alias/a",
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
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "go/a/src",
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
    family: "go",
    expectedSource: "text",
    name: "Load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "services/go-api",
    definitionPath: "services/go-api/internal/config/load.go",
    definitionLine: 3,
    referencePath: "services/go-api/cmd/server/main.go",
    referenceLine: 4,
    referenceColumn: 3,
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-module-path-root-score-import",
    family: "go",
    expectedSource: "text",
    name: "Load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "go-root-score/services/go-api",
    definitionPath: "go-root-score/services/go-api/internal/config/load.go",
    definitionLine: 3,
    referencePath: "go-root-score/services/go-api/cmd/server/main.go",
    referenceLine: 4,
    referenceColumn: 3,
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: ["go-root-score/internal/config/load.go"],
  },
  {
    id: "go-module-path-root-score-call",
    family: "go",
    expectedSource: "text",
    name: "Load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "go-root-score/services/go-api",
    definitionPath: "go-root-score/services/go-api/internal/config/load.go",
    definitionLine: 3,
    referencePath: "go-root-score/services/go-api/cmd/server/main.go",
    referenceLine: 9,
    referenceColumn: 13,
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "config",
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: ["go-root-score/internal/config/load.go"],
  },
  {
    id: "go-root-ambiguity-import",
    family: "go",
    expectedSource: "semantic",
    name: "Load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "go-root-ambiguity/a/src",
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
    family: "go",
    expectedSource: "semantic",
    name: "Load",
    kind: "function",
    usageKind: "read",
    expectedRoot: "go-root-ambiguity/a/src",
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
    family: "go",
    expectedSource: "semantic",
    name: "Load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "go-root-ambiguity/a/src",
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
    family: "go",
    expectedSource: "semantic",
    name: "Load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "go-root-ambiguity-over-limit/a/src",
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
    family: "go",
    expectedSource: "semantic",
    name: "Load",
    kind: "function",
    usageKind: "read",
    expectedRoot: "go-root-ambiguity-over-limit/a/src",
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
    family: "go",
    expectedSource: "semantic",
    name: "Load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "go-root-ambiguity-over-limit/a/src",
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
    family: "java",
    expectedSource: "semantic",
    name: "Money",
    kind: "class",
    usageKind: "import",
    expectedRoot: "java-maven/services/billing",
    definitionPath: "java-maven/services/billing/src/main/java/com/acme/shared/Money.java",
    definitionLine: 3,
    referencePath: "java-maven/services/billing/src/main/java/com/acme/billing/BillingService.java",
    referenceLine: 3,
    referenceColumn: 24,
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "java-maven/libs/shared/src/main/java/com/acme/shared/Money.java",
    ],
  },
  {
    id: "java-maven-multi-module-money-new",
    family: "java",
    expectedSource: "semantic",
    name: "Money",
    kind: "class",
    usageKind: "new",
    expectedRoot: "java-maven/services/billing",
    definitionPath: "java-maven/services/billing/src/main/java/com/acme/shared/Money.java",
    definitionLine: 3,
    referencePath: "java-maven/services/billing/src/main/java/com/acme/billing/BillingService.java",
    referenceLine: 6,
    referenceColumn: 35,
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "java-maven/libs/shared/src/main/java/com/acme/shared/Money.java",
    ],
  },
  {
    id: "java-gradle-multi-module-clockutil-import",
    family: "java",
    expectedSource: "semantic",
    name: "ClockUtil",
    kind: "class",
    usageKind: "import",
    expectedRoot: "java-gradle/services/orders",
    definitionPath:
      "java-gradle/services/orders/src/main/java/com/acme/common/ClockUtil.java",
    definitionLine: 3,
    referencePath:
      "java-gradle/services/orders/src/main/java/com/acme/orders/OrderService.java",
    referenceLine: 3,
    referenceColumn: 24,
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.acme.common.ClockUtil",
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "java-gradle/libs/common/src/main/java/com/acme/common/ClockUtil.java",
    ],
  },
  {
    id: "java-gradle-multi-module-read-call",
    family: "java",
    expectedSource: "text",
    name: "read",
    kind: "function",
    usageKind: "call",
    expectedRoot: "java-gradle/services/orders",
    definitionPath:
      "java-gradle/services/orders/src/main/java/com/acme/common/ClockUtil.java",
    definitionLine: 5,
    referencePath:
      "java-gradle/services/orders/src/main/java/com/acme/orders/OrderService.java",
    referenceLine: 7,
    referenceColumn: 22,
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "ClockUtil.read",
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "java-gradle/libs/common/src/main/java/com/acme/common/ClockUtil.java",
    ],
  },
  {
    id: "java-gradle-multi-module-size-read",
    family: "java",
    expectedSource: "text",
    name: "SIZE",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "java-gradle/services/orders",
    definitionPath:
      "java-gradle/services/orders/src/main/java/com/acme/common/ClockUtil.java",
    definitionLine: 4,
    referencePath:
      "java-gradle/services/orders/src/main/java/com/acme/orders/OrderService.java",
    referenceLine: 7,
    referenceColumn: 41,
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "ClockUtil.SIZE",
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "java-gradle/libs/common/src/main/java/com/acme/common/ClockUtil.java",
    ],
  },
  {
    id: "java-gradle-multi-module-size-write",
    family: "java",
    expectedSource: "text",
    name: "SIZE",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "java-gradle/services/orders",
    definitionPath:
      "java-gradle/services/orders/src/main/java/com/acme/common/ClockUtil.java",
    definitionLine: 4,
    referencePath:
      "java-gradle/services/orders/src/main/java/com/acme/orders/OrderService.java",
    referenceLine: 11,
    referenceColumn: 15,
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "ClockUtil.SIZE",
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "java-gradle/libs/common/src/main/java/com/acme/common/ClockUtil.java",
    ],
  },
  {
    id: "go-alias-config-read",
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "go/a/src",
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
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "go/a/src",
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
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "go/a/src",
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
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "go/a/src",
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
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "go/a/src",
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
    id: "rust-imported-variable-read",
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "rust-import/a",
    definitionPath: "rust-import/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-import/a/src/main.rs",
    referenceLine: 8,
    referenceColumn: 29,
    forbiddenDefinitionPaths: ["rust-import/b/src/config.rs"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "LIMIT:crate::config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-imported-variable-write",
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "rust-import/a",
    definitionPath: "rust-import/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust-import/a/src/main.rs",
    referenceLine: 9,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["rust-import/b/src/config.rs"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "LIMIT:crate::config",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-same-package-static-field-read",
    family: "java",
    expectedSource: "semantic",
    name: "SIZE",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    referenceLine: 5,
    referenceColumn: 26,
    forbiddenDefinitionPaths: [
      "java/a/src/com/example/shared/AltFormatterUtil.java",
      "java/b/src/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "FormatterUtil.SIZE",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-same-package-static-field-write",
    family: "java",
    expectedSource: "semantic",
    name: "SIZE",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    referenceLine: 8,
    referenceColumn: 19,
    forbiddenDefinitionPaths: [
      "java/a/src/com/example/shared/AltFormatterUtil.java",
      "java/b/src/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "FormatterUtil.SIZE",
    expectedAggregationMode: "single-definition",
  },
]);

const PYTHON_EDITABLE_SRC_PADDING_FILES = Object.freeze(
  Object.fromEntries(
    Array.from({ length: 210 }, (_, index) => {
      const name = String(index).padStart(3, "0");
      return [
        `python-editable/services/api/src/noise/${name}.py`,
        `def unused_${name}():\n    return 0\n`,
      ] as const;
    }),
  ),
) as Readonly<Record<string, string>>;

const POLYGLOT_PERSISTED_TEXT_CALL_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/__init__.py": "",
  "python/a/src/pkg/helper.py": "def load():\n    return 1\n",
  "python/a/src/pkg/main.py": "from .helper import load\n\nvalue = load()\n",
  "python/b/src/pkg/__init__.py": "",
  "python/b/src/pkg/helper.py": "def load():\n    return 99\n",
  "python-reexport/a/src/pkg/__init__.py": "",
  "python-reexport/a/src/pkg/shared.py": "def load():\n    return 10\n",
  "python-reexport/a/src/pkg/http.py": "def load():\n    return 20\n",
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
    "def run() -> int:",
    "    return api.left_edge() + api.right_edge()",
    "",
  ].join("\n"),
  "python-reexport/b/src/pkg/__init__.py": "",
  "python-reexport/b/src/pkg/shared.py": "def load():\n    return 110\n",
  "python-reexport/b/src/pkg/http.py": "def load():\n    return 120\n",
  "python-reexport-tri/a/src/pkg/__init__.py": "",
  "python-reexport-tri/a/src/pkg/shared.py": "def load():\n    return 10\n",
  "python-reexport-tri/a/src/pkg/http.py": "def load():\n    return 20\n",
  "python-reexport-tri/a/src/pkg/metrics.py": "def load():\n    return 30\n",
  "python-reexport-tri/a/src/pkg/bridge.py": [
    "from .shared import load as left_edge",
    "from .http import load as right_edge",
    "from .metrics import load as metrics_edge",
    "",
  ].join("\n"),
  "python-reexport-tri/a/src/pkg/bridge_main.py": [
    "from pkg import bridge as api",
    "",
    "def run() -> int:",
    "    return api.left_edge() + api.right_edge() + api.metrics_edge()",
    "",
  ].join("\n"),
  "python-reexport-tri/b/src/pkg/__init__.py": "",
  "python-reexport-tri/b/src/pkg/shared.py": "def load():\n    return 110\n",
  "python-reexport-tri/b/src/pkg/http.py": "def load():\n    return 120\n",
  "python-reexport-tri/b/src/pkg/metrics.py": "def load():\n    return 130\n",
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
  ...PYTHON_EDITABLE_SRC_PADDING_FILES,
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
    "def run() -> int:",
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
  "go/a/src/app/helper.go": [
    "package app",
    "",
    "func load() int {",
    "\treturn 1",
    "}",
    "",
  ].join("\n"),
  "go/a/src/app/runner.go": [
    "package app",
    "",
    "func run() int {",
    "\treturn load()",
    "}",
    "",
  ].join("\n"),
  "go/a/src/other/helper.go": [
    "package other",
    "",
    "func load() int {",
    "\treturn 2",
    "}",
    "",
  ].join("\n"),
  "go/b/src/app/helper.go": [
    "package app",
    "",
    "func load() int {",
    "\treturn 99",
    "}",
    "",
  ].join("\n"),
  "rust/a/src/helper.rs": "pub fn load() -> usize {\n    1\n}\n",
  "rust/a/src/alt.rs": "pub fn load() -> usize {\n    2\n}\n",
  "rust/a/src/main.rs": [
    "mod helper;",
    "mod alt;",
    "",
    "pub fn run() -> usize {",
    "    helper::load()",
    "}",
    "",
  ].join("\n"),
  "rust/b/src/helper.rs": "pub fn load() -> usize {\n    99\n}\n",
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
  "java/a/src/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 1;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java/a/src/com/example/shared/AltFormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class AltFormatterUtil {",
    "  public static int read() {",
    "    return 2;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java/a/src/com/example/shared/ReportUtil.java": [
    "package com.example.shared;",
    "",
    "public final class ReportUtil {",
    "  public int value() {",
    "    return FormatterUtil.read();",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java/b/src/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 99;",
    "  }",
    "}",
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
  "src/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 7;",
    "  }",
    "",
    "  public static int SIZE = 7;",
    "}",
    "",
  ].join("\n"),
  "other/com/example/shared/FormatterUtil.java": [
    "package com.example.shared;",
    "",
    "public final class FormatterUtil {",
    "  public static int read() {",
    "    return 77;",
    "  }",
    "",
    "  public static int SIZE = 77;",
    "}",
    "",
  ].join("\n"),
  "src/com/example/http/Main.java": [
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
});

const BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_FILES = Object.freeze<
  Record<string, string>
>({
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

const LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_FILES = (() => {
  const files: Record<string, string> = {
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
  };
  Object.assign(
    files,
    Object.fromEntries(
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
  );
  return Object.freeze(files);
})();

const TOTAL_CANDIDATE_BUDGET_FILES = (() => {
  const files: Record<string, string> = {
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

const HEAVY_PYTHON_ROOT_FILES = Object.freeze<Record<string, string>>({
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

const HEAVY_PYTHON_PACKAGE_NOISE_FILES = Object.freeze<Record<string, string>>({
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

const POLYGLOT_PERSISTED_TEXT_CALL_CASES = Object.freeze<
  readonly PolyglotPersistedTextEdgeCase[]
>([
  {
    id: "python-local-function-import",
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/helper.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 1,
    referenceColumn: 21,
    forbiddenDefinitionPaths: ["python/b/src/pkg/helper.py"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "load:python/a/src/pkg/helper.py",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-local-function-call",
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/helper.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 3,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["python/b/src/pkg/helper.py"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "load:python/a/src/pkg/helper.py",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-editable-order-import",
    family: "python",
    expectedSource: "semantic",
    name: "Order",
    kind: "class",
    usageKind: "import",
    expectedRoot: "python-editable/services/api",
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
    family: "python",
    expectedSource: "semantic",
    name: "Money",
    kind: "class",
    usageKind: "import",
    expectedRoot: "python-editable/services/api",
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
    family: "python",
    expectedSource: "semantic",
    name: "Order",
    kind: "class",
    usageKind: "call",
    expectedRoot: "python-editable/services/api",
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
    family: "python",
    expectedSource: "semantic",
    name: "Money",
    kind: "class",
    usageKind: "call",
    expectedRoot: "python-editable/services/api",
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
    id: "python-module-alias-reexport-left-import",
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "python-reexport/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "python-reexport/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "python-reexport/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "python-reexport/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "python-reexport-tri/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "python-reexport-tri/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "python-reexport-tri/a/src",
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
    id: "python-module-alias-reexport-tri-left-call",
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "python-reexport-tri/a/src",
    definitionPath: "python-reexport-tri/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python-reexport-tri/a/src/pkg/bridge_main.py",
    referenceLine: 4,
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "python-reexport-tri/a/src",
    definitionPath: "python-reexport-tri/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python-reexport-tri/a/src/pkg/bridge_main.py",
    referenceLine: 4,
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "python-reexport-tri/a/src",
    definitionPath: "python-reexport-tri/a/src/pkg/metrics.py",
    definitionLine: 1,
    referencePath: "python-reexport-tri/a/src/pkg/bridge_main.py",
    referenceLine: 4,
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "python-module-alias/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "python-module-alias/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "read",
    expectedRoot: "python-module-alias/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "value",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "python-module-alias/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "value",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "python-module-alias/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "value",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "python-module-alias/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "python-wildcard-reexport/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "python-wildcard-reexport/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "read",
    expectedRoot: "python-wildcard-reexport/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "read",
    expectedRoot: "python-wildcard-reexport/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "python-wildcard-reexport/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "python-wildcard-reexport/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "value",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "python-wildcard-reexport-variable/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "value",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "python-wildcard-reexport-variable/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "value",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "python-wildcard-reexport-variable/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "value",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "python-wildcard-reexport-variable/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "value",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "python-wildcard-reexport-variable/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "value",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "python-wildcard-reexport-variable/a/src",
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
    id: "go-same-package-function-call",
    family: "go",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/app/helper.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 4,
    referenceColumn: 9,
    forbiddenDefinitionPaths: [
      "go/a/src/other/helper.go",
      "go/b/src/app/helper.go",
    ],
    expectedResolutionKind: "same-package",
    expectedResolutionDetailIncludes: "app",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "go-module-path-import-fact-call",
    family: "go",
    expectedSource: "text",
    name: "Load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "services/go-api",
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
    id: "rust-local-function-call",
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/helper.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 5,
    referenceColumn: 5,
    forbiddenDefinitionPaths: [
      "rust/a/src/alt.rs",
      "rust/b/src/helper.rs",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "helper::load",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "rust-qualified-reexport-shared-call",
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-qualified-reexport/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-qualified-reexport/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-imported-reexport/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-imported-reexport/a",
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
    id: "rust-imported-namespace-reexport-shared-call",
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-imported-namespace-reexport/a",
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
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust-imported-namespace-reexport/a",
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
    id: "java-same-package-static-method-call",
    family: "java",
    expectedSource: "semantic",
    name: "read",
    kind: "function",
    usageKind: "call",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    referenceLine: 7,
    referenceColumn: 26,
    forbiddenDefinitionPaths: [
      "java/a/src/com/example/shared/AltFormatterUtil.java",
      "java/b/src/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "FormatterUtil.read",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-qualified-static-shared-call",
    family: "java",
    name: "read",
    kind: "function",
    usageKind: "call",
    expectedRoot: "java-qualified-static/a/src/com/example",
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
    id: "java-qualified-static-http-call",
    family: "java",
    name: "read",
    kind: "function",
    usageKind: "call",
    expectedRoot: "java-qualified-static/a/src/com/example",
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
    id: "java-qualified-static-shared-read",
    family: "java",
    name: "SIZE",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "java-qualified-static/a/src/com/example",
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
    id: "java-qualified-static-http-read",
    family: "java",
    name: "SIZE",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "java-qualified-static/a/src/com/example",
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
    id: "java-qualified-static-shared-write",
    family: "java",
    name: "SIZE",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "java-qualified-static/a/src/com/example",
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
    id: "java-qualified-static-http-write",
    family: "java",
    name: "SIZE",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "java-qualified-static/a/src/com/example",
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
    id: "java-same-file-overload-call-0",
    family: "java",
    name: "read",
    kind: "function",
    usageKind: "call",
    expectedRoot: "java-overload/a/src/com/example",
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
    family: "java",
    name: "read",
    kind: "function",
    usageKind: "call",
    expectedRoot: "java-overload/a/src/com/example",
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
    family: "java",
    name: "read",
    kind: "function",
    usageKind: "call",
    expectedRoot: "java-overload/a/src/com/example",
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
    id: "java-static-import-method-import",
    family: "java",
    expectedSource: "semantic",
    name: "read",
    kind: "function",
    usageKind: "import",
    expectedRoot: "java-static-import/src/com/example",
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
    id: "java-static-import-method-call",
    family: "java",
    expectedSource: "semantic",
    name: "read",
    kind: "function",
    usageKind: "call",
    expectedRoot: "java-static-import/src/com/example",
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
    id: "java-static-import-variable-import",
    family: "java",
    expectedSource: "semantic",
    name: "SIZE",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "java-static-import/src/com/example",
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
    id: "java-static-import-variable-read",
    family: "java",
    expectedSource: "semantic",
    name: "SIZE",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "java-static-import/src/com/example",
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
    id: "java-static-wildcard-method-import",
    family: "java",
    expectedSource: "semantic",
    name: "read",
    kind: "function",
    usageKind: "import",
    expectedRoot: "java-static-wildcard/src/com/example",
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
    id: "java-static-wildcard-method-call",
    family: "java",
    expectedSource: "semantic",
    name: "read",
    kind: "function",
    usageKind: "call",
    expectedRoot: "java-static-wildcard/src/com/example",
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
    family: "java",
    expectedSource: "semantic",
    name: "SIZE",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "java-static-wildcard/src/com/example",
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
    family: "java",
    expectedSource: "semantic",
    name: "SIZE",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "java-static-wildcard/src/com/example",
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
    id: "java-root-src-static-import-method-import",
    family: "java",
    expectedSource: "semantic",
    name: "read",
    kind: "function",
    usageKind: "import",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "src/com/example/http/Main.java",
    referenceLine: 3,
    referenceColumn: 48,
    forbiddenDefinitionPaths: [
      "other/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.shared.FormatterUtil.read",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-root-src-static-import-method-call",
    family: "java",
    expectedSource: "semantic",
    name: "read",
    kind: "function",
    usageKind: "call",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "src/com/example/http/Main.java",
    referenceLine: 8,
    referenceColumn: 12,
    forbiddenDefinitionPaths: [
      "other/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.shared.FormatterUtil.read",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-root-src-static-import-variable-import",
    family: "java",
    expectedSource: "semantic",
    name: "SIZE",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/shared/FormatterUtil.java",
    definitionLine: 8,
    referencePath: "src/com/example/http/Main.java",
    referenceLine: 4,
    referenceColumn: 48,
    forbiddenDefinitionPaths: [
      "other/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.shared.FormatterUtil.SIZE",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "java-root-src-static-import-variable-read",
    family: "java",
    expectedSource: "semantic",
    name: "SIZE",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "src/com/example",
    definitionPath: "src/com/example/shared/FormatterUtil.java",
    definitionLine: 8,
    referencePath: "src/com/example/http/Main.java",
    referenceLine: 8,
    referenceColumn: 21,
    forbiddenDefinitionPaths: [
      "other/com/example/shared/FormatterUtil.java",
    ],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "com.example.shared.FormatterUtil.SIZE",
    expectedAggregationMode: "single-definition",
  },
]);

const PATH_SCOPED_PERSISTED_TEXT_FILES = Object.freeze<
  Record<string, string>
>({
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
  "go/a/src/config/limit.go": "package config\n\nvar Limit = 1\n",
  "go/a/src/alt/limit.go": "package alt\n\nvar Limit = 2\n",
  "go/a/src/app/runner.go": [
    "package app",
    "",
    'import cfg "config"',
    "",
    "func get() int {",
    "\treturn cfg.Limit",
    "}",
    "",
    "func set() {",
    "\tcfg.Limit = 2",
    "}",
    "",
  ].join("\n"),
  "go/b/src/config/limit.go": "package config\n\nvar Limit = 99\n",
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
});

const PATH_SCOPED_PERSISTED_TEXT_CASES = Object.freeze<
  readonly PolyglotPersistedTextEdgeCase[]
>([
  {
    id: "java-path-scoped-class-read",
    family: "java",
    expectedSource: "semantic",
    name: "Formatter",
    kind: "class",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    referenceLine: 4,
    referenceColumn: 17,
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "java/a/src/com/example/http/Formatter.java",
      "java/b/src/com/example/shared/Formatter.java",
    ],
  },
  {
    id: "java-path-scoped-base-extends",
    family: "java",
    expectedSource: "semantic",
    name: "Base",
    kind: "class",
    usageKind: "extends",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Base.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/TypeConsumer.java",
    referenceLine: 3,
    referenceColumn: 41,
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: ["java/b/src/com/example/shared/Base.java"],
  },
  {
    id: "java-path-scoped-contract-implements",
    family: "java",
    expectedSource: "semantic",
    name: "Contract",
    kind: "interface",
    usageKind: "implements",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Contract.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/TypeConsumer.java",
    referenceLine: 3,
    referenceColumn: 57,
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: ["java/b/src/com/example/shared/Contract.java"],
  },
  {
    id: "java-path-scoped-class-new",
    family: "java",
    expectedSource: "semantic",
    name: "Formatter",
    kind: "class",
    usageKind: "new",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/TypeConsumer.java",
    referenceLine: 4,
    referenceColumn: 43,
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "java/a/src/com/example/http/Formatter.java",
      "java/b/src/com/example/shared/Formatter.java",
    ],
  },
  {
    id: "java-qualified-class-read",
    family: "java",
    expectedSource: "text",
    name: "Formatter",
    kind: "class",
    usageKind: "read",
    expectedRoot: "java-qualified/a/src/com/example",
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
    family: "java",
    expectedSource: "text",
    name: "Formatter",
    kind: "class",
    usageKind: "new",
    expectedRoot: "java-qualified/a/src/com/example",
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
    family: "java",
    expectedSource: "text",
    name: "BudgetService",
    kind: "class",
    usageKind: "read",
    expectedRoot: "java-fully-qualified/a/src/com/example",
    definitionPath: "java-fully-qualified/a/src/com/example/api/BudgetService.java",
    definitionLine: 3,
    referencePath: "java-fully-qualified/a/src/com/example/app/Main.java",
    referenceLine: 4,
    referenceColumn: 33,
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "java-fully-qualified/b/src/com/example/api/BudgetService.java",
    ],
  },
  {
    id: "java-fully-qualified-class-new",
    family: "java",
    expectedSource: "text",
    name: "BudgetService",
    kind: "class",
    usageKind: "new",
    expectedRoot: "java-fully-qualified/a/src/com/example",
    definitionPath: "java-fully-qualified/a/src/com/example/api/BudgetService.java",
    definitionLine: 3,
    referencePath: "java-fully-qualified/a/src/com/example/app/Main.java",
    referenceLine: 11,
    referenceColumn: 32,
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "java-fully-qualified/b/src/com/example/api/BudgetService.java",
    ],
  },
  {
    id: "java-fully-qualified-base-extends",
    family: "java",
    expectedSource: "text",
    name: "Base",
    kind: "class",
    usageKind: "extends",
    expectedRoot: "java-fully-qualified/a/src/com/example",
    definitionPath: "java-fully-qualified/a/src/com/example/api/Base.java",
    definitionLine: 3,
    referencePath: "java-fully-qualified/a/src/com/example/app/Demo.java",
    referenceLine: 3,
    referenceColumn: 43,
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "java-fully-qualified/b/src/com/example/api/Base.java",
    ],
  },
  {
    id: "java-fully-qualified-contract-implements",
    family: "java",
    expectedSource: "text",
    name: "Contract",
    kind: "interface",
    usageKind: "implements",
    expectedRoot: "java-fully-qualified/a/src/com/example",
    definitionPath: "java-fully-qualified/a/src/com/example/api/Contract.java",
    definitionLine: 3,
    referencePath: "java-fully-qualified/a/src/com/example/app/Worker.java",
    referenceLine: 3,
    referenceColumn: 48,
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "java-fully-qualified/b/src/com/example/api/Contract.java",
    ],
  },
  {
    id: "go-path-scoped-variable-read",
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg",
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "go/a/src/alt/limit.go",
      "go/b/src/config/limit.go",
    ],
  },
  {
    id: "go-path-scoped-variable-import",
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes: "cfg:config",
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "go/a/src/alt/limit.go",
      "go/b/src/config/limit.go",
    ],
  },
  {
    id: "go-path-scoped-variable-write",
    family: "go",
    expectedSource: "semantic",
    name: "Limit",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "cfg",
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "go/a/src/alt/limit.go",
      "go/b/src/config/limit.go",
    ],
  },
  {
    id: "rust-path-scoped-function-call",
    family: "rust",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "rust/workspace/a",
    definitionPath: "rust/workspace/a/src/helper.rs",
    definitionLine: 1,
    referencePath: "rust/workspace/a/src/main.rs",
    referenceLine: 5,
    referenceColumn: 5,
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "helper::load",
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "rust/workspace/a/src/alt.rs",
      "rust/workspace/src/helper.rs",
    ],
  },
  {
    id: "rust-path-scoped-const-read",
    family: "rust",
    expectedSource: "semantic",
    name: "LIMIT",
    kind: "const",
    usageKind: "read",
    expectedRoot: "rust/workspace/a",
    definitionPath: "rust/workspace/a/src/helper.rs",
    definitionLine: 5,
    referencePath: "rust/workspace/a/src/main.rs",
    referenceLine: 9,
    referenceColumn: 5,
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "helper::LIMIT",
    expectedAggregationMode: "single-definition",
    forbiddenDefinitionPaths: [
      "rust/workspace/a/src/alt.rs",
      "rust/workspace/src/helper.rs",
    ],
  },
  {
    id: "java-path-scoped-static-method-call",
    family: "java",
    expectedSource: "semantic",
    name: "read",
    kind: "function",
    usageKind: "call",
    expectedRoot: "java/a/src/com/example",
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
    id: "java-path-scoped-static-field-read",
    family: "java",
    expectedSource: "semantic",
    name: "SIZE",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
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
    id: "java-path-scoped-static-field-write",
    family: "java",
    expectedSource: "semantic",
    name: "SIZE",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "java/a/src/com/example",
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
]);

type SummaryConsistencySample = {
  summaryHash: string;
  snapshotHash: string;
  totalFiles: number;
  projectRoots: readonly string[];
  symbolDefinitionCount: number;
  symbolReferenceEdgeCount: number;
  dependencyEdgeCount: number;
  externalDependencyCount: number;
};

type CurrentRepositoryKnowledgeSample = SummaryConsistencySample & {
  primaryProjectRoot: string | null;
  primaryProjectSource: string | null;
  primaryProjectFactSources: readonly string[];
  projectFileCountSum: number | null;
  primaryProjectFileCount: number | null;
  primaryProjectCodeFileCount: number | null;
  summaryExternalDependencyPaths: readonly string[];
  externalDependencyPaths: readonly string[];
  externalDependencyProjectRoots: readonly string[];
  symbolDefinitionEntries: readonly string[];
  symbolReferenceFiles: readonly string[];
  symbolGraphEdges: readonly string[];
  retrievalPaths: readonly string[];
  retrievalTopReasons: readonly string[];
  graphAwareRetrievalPaths: readonly string[];
  graphAwareRetrievalTopReasons: readonly string[];
  graphAwareOverviewRetrievalLines: readonly string[];
  graphAwareContextCommandOverviewRetrievalLines: readonly string[];
  graphAwareContextCommandTaskRetrievalLines: readonly string[];
  graphAwareTaskContextRetrievalLines: readonly string[];
  graphAwareToolOverviewRetrievalLines: readonly string[];
  dependencyNeighborIncomingPaths: readonly string[];
  dependencyNeighborOutgoingPaths: readonly string[];
  dependencyPathSteps: readonly string[];
  impactPaths: readonly string[];
  impactProjectRoots: readonly string[];
  overviewProjectSignalLines: readonly string[];
  overviewFocusLines: readonly string[];
  overviewFocusProjectLines: readonly string[];
  contextCommandOverviewProjectSignalLines: readonly string[];
  contextCommandOverviewFocusLines: readonly string[];
  contextCommandTaskProjectSignalLines: readonly string[];
  contextCommandTaskFocusLines: readonly string[];
  taskContextProjectSignalLines: readonly string[];
  taskContextFocusLines: readonly string[];
  toolProjectLines: readonly string[];
  toolExternalDependencyLines: readonly string[];
  toolSymbolDefinitionLines: readonly string[];
  toolSymbolReferenceLines: readonly string[];
  toolSymbolGraphLines: readonly string[];
  toolNeighborLines: readonly string[];
  toolDependencyPathLines: readonly string[];
  toolImpactLines: readonly string[];
  toolOverviewProjectSignalLines: readonly string[];
  toolOverviewFocusLines: readonly string[];
  toolOverviewFocusProjectLines: readonly string[];
};

type FixtureKnowledgeSample = SummaryConsistencySample & {
  primaryProjectRoot: string | null;
  primaryProjectSource: string | null;
  summaryExternalDependencyPaths: readonly string[];
  externalDependencyPaths: readonly string[];
  dependencyIncomingPaths: readonly string[];
  dependencyPathSteps: readonly string[];
  impactPaths: readonly string[];
  impactProjectRoots: readonly string[];
  importSymbolReferenceDefinitionRoots: readonly string[];
  importSymbolReferenceFiles: readonly string[];
  importSymbolGraphDefinitionRoots: readonly string[];
  importSymbolGraphEdges: readonly string[];
  readSymbolReferenceDefinitionRoots: readonly string[];
  readSymbolReferenceFiles: readonly string[];
  readSymbolGraphDefinitionRoots: readonly string[];
  readSymbolGraphEdges: readonly string[];
  symbolReferenceDefinitionRoots: readonly string[];
  symbolReferenceFiles: readonly string[];
  symbolGraphDefinitionRoots: readonly string[];
  symbolGraphEdges: readonly string[];
  exportSymbolReferenceDefinitionRoots: readonly string[];
  exportSymbolReferenceFiles: readonly string[];
  exportSymbolGraphDefinitionRoots: readonly string[];
  exportSymbolGraphEdges: readonly string[];
  defaultExportSymbolReferenceDefinitionRoots: readonly string[];
  defaultExportSymbolReferenceFiles: readonly string[];
  defaultExportSymbolGraphDefinitionRoots: readonly string[];
  defaultExportSymbolGraphEdges: readonly string[];
  typeSymbolReferenceDefinitionRoots: readonly string[];
  typeSymbolReferenceFiles: readonly string[];
  typeSymbolGraphDefinitionRoots: readonly string[];
  typeSymbolGraphEdges: readonly string[];
  extendsSymbolReferenceDefinitionRoots: readonly string[];
  extendsSymbolReferenceFiles: readonly string[];
  extendsSymbolGraphDefinitionRoots: readonly string[];
  extendsSymbolGraphEdges: readonly string[];
  implementsSymbolReferenceDefinitionRoots: readonly string[];
  implementsSymbolReferenceFiles: readonly string[];
  implementsSymbolGraphDefinitionRoots: readonly string[];
  implementsSymbolGraphEdges: readonly string[];
  jsxSymbolReferenceDefinitionRoots: readonly string[];
  jsxSymbolReferenceFiles: readonly string[];
  jsxSymbolGraphDefinitionRoots: readonly string[];
  jsxSymbolGraphEdges: readonly string[];
  newSymbolReferenceDefinitionRoots: readonly string[];
  newSymbolReferenceFiles: readonly string[];
  newSymbolGraphDefinitionRoots: readonly string[];
  newSymbolGraphEdges: readonly string[];
  writeSymbolReferenceDefinitionRoots: readonly string[];
  writeSymbolReferenceFiles: readonly string[];
  writeSymbolGraphDefinitionRoots: readonly string[];
  writeSymbolGraphEdges: readonly string[];
  retrievalPaths: readonly string[];
  retrievalTopReasons: readonly string[];
  overviewProjectSignalLines: readonly string[];
  overviewFocusLines: readonly string[];
  contextCommandOverviewProjectSignalLines: readonly string[];
  contextCommandOverviewFocusLines: readonly string[];
  taskContextProjectSignalLines: readonly string[];
  taskContextFocusLines: readonly string[];
  contextCommandTaskProjectSignalLines: readonly string[];
  contextCommandTaskFocusLines: readonly string[];
  toolProjectLines: readonly string[];
  toolNeighborLines: readonly string[];
  toolDependencyPathLines: readonly string[];
  toolImpactLines: readonly string[];
  toolExternalDependencyLines: readonly string[];
  toolSymbolDefinitionLines: readonly string[];
  toolImportSymbolReferenceLines: readonly string[];
  toolImportSymbolGraphLines: readonly string[];
  toolReadSymbolReferenceLines: readonly string[];
  toolReadSymbolGraphLines: readonly string[];
  toolSymbolReferenceLines: readonly string[];
  toolSymbolGraphLines: readonly string[];
  toolExportSymbolReferenceLines: readonly string[];
  toolExportSymbolGraphLines: readonly string[];
  toolDefaultExportSymbolReferenceLines: readonly string[];
  toolDefaultExportSymbolGraphLines: readonly string[];
  toolTypeSymbolReferenceLines: readonly string[];
  toolTypeSymbolGraphLines: readonly string[];
  toolExtendsSymbolReferenceLines: readonly string[];
  toolExtendsSymbolGraphLines: readonly string[];
  toolImplementsSymbolReferenceLines: readonly string[];
  toolImplementsSymbolGraphLines: readonly string[];
  toolJsxSymbolReferenceLines: readonly string[];
  toolJsxSymbolGraphLines: readonly string[];
  toolNewSymbolReferenceLines: readonly string[];
  toolNewSymbolGraphLines: readonly string[];
  toolWriteSymbolReferenceLines: readonly string[];
  toolWriteSymbolGraphLines: readonly string[];
  toolOverviewProjectSignalLines: readonly string[];
  toolOverviewFocusLines: readonly string[];
};

type RootlessImportFactSample = SummaryConsistencySample & {
  primaryProjectRoot: string | null;
  primaryProjectSource: string | null;
  siblingProjectRoot: string | null;
  siblingProjectSource: string | null;
  dependencyIncomingPaths: readonly string[];
  dependencyPathSteps: readonly string[];
  impactPaths: readonly string[];
  impactProjectRoots: readonly string[];
  retrievalPaths: readonly string[];
  siblingFocusRetrievalPaths: readonly string[];
  siblingFocusRetrievalTopReasons: readonly string[];
  overviewProjectSignalLines: readonly string[];
  overviewFocusLines: readonly string[];
  siblingFocusOverviewLines: readonly string[];
  taskContextProjectSignalLines: readonly string[];
  taskContextFocusLines: readonly string[];
  siblingFocusTaskContextLines: readonly string[];
  contextCommandOverviewProjectSignalLines: readonly string[];
  contextCommandOverviewFocusLines: readonly string[];
  siblingFocusContextCommandOverviewLines: readonly string[];
  contextCommandTaskProjectSignalLines: readonly string[];
  contextCommandTaskFocusLines: readonly string[];
  siblingFocusContextCommandTaskLines: readonly string[];
  toolProjectLines: readonly string[];
  toolSiblingProjectLines: readonly string[];
  toolNeighborLines: readonly string[];
  toolDependencyPathLines: readonly string[];
  toolImpactLines: readonly string[];
  toolSymbolDefinitionLines: readonly string[];
  toolSymbolReferenceLines: readonly string[];
  toolSymbolGraphLines: readonly string[];
  toolOverviewProjectSignalLines: readonly string[];
  toolOverviewFocusLines: readonly string[];
  siblingFocusToolOverviewLines: readonly string[];
};

type JavaSamePackageStaticTextEdgeSample = SummaryConsistencySample & {
  readReferenceFiles: readonly string[];
  readGraphEdges: readonly string[];
  sizeReferenceFiles: readonly string[];
  sizeGraphEdges: readonly string[];
  toolReadReferenceLines: readonly string[];
  toolReadGraphLines: readonly string[];
  toolSizeReferenceLines: readonly string[];
  toolSizeGraphLines: readonly string[];
};

type PolyglotPersistedTextEdgeSample = SummaryConsistencySample & {
  referenceEvidence: readonly string[];
  graphEvidence: readonly string[];
  toolReferenceEvidence: readonly string[];
  toolGraphEvidence: readonly string[];
  consumerFocusEvidence: readonly string[];
};

const BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_CASES = Object.freeze<
  readonly PolyglotPersistedTextEdgeCase[]
>([
  {
    id: "python-module-alias-reexport-tri-budgeted-left-import",
    family: "python",
    expectedSource: "semantic",
    name: "load_alpha",
    kind: "function",
    usageKind: "import",
    expectedRoot: "python-reexport-tri-budgeted/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load_alpha",
    kind: "function",
    usageKind: "import",
    expectedRoot: "python-reexport-tri-budgeted/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load_alpha",
    kind: "function",
    usageKind: "import",
    expectedRoot: "python-reexport-tri-budgeted/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load_alpha",
    kind: "function",
    usageKind: "read",
    expectedRoot: "python-reexport-tri-budgeted/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load_alpha",
    kind: "function",
    usageKind: "read",
    expectedRoot: "python-reexport-tri-budgeted/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load_alpha",
    kind: "function",
    usageKind: "read",
    expectedRoot: "python-reexport-tri-budgeted/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load_alpha",
    kind: "function",
    usageKind: "call",
    expectedRoot: "python-reexport-tri-budgeted/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load_alpha",
    kind: "function",
    usageKind: "call",
    expectedRoot: "python-reexport-tri-budgeted/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "load_alpha",
    kind: "function",
    usageKind: "call",
    expectedRoot: "python-reexport-tri-budgeted/a/src",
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

const LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_CASES = Object.freeze<
  readonly PolyglotPersistedTextEdgeCase[]
>([
  {
    id: "python-imported-candidate-budget-import",
    family: "python",
    expectedSource: "semantic",
    name: "value",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "python-imported-budget/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "value",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "python-imported-budget/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "value",
    kind: "variable",
    usageKind: "write",
    expectedRoot: "python-imported-budget/a/src",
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

const TOTAL_CANDIDATE_BUDGET_CASES = Object.freeze<
  readonly PolyglotPersistedTextEdgeCase[]
>([
  {
    id: "python-total-candidate-budget-import",
    family: "python",
    expectedSource: "semantic",
    name: "VALUE_039",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "python-total-budget/a/src",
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
    family: "python",
    expectedSource: "semantic",
    name: "VALUE_039",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "python-total-budget/a/src",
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

const HEAVY_PYTHON_ROOT_CASES = Object.freeze<
  readonly PolyglotPersistedTextEdgeCase[]
>([
  {
    id: "python-heavy-root-import",
    family: "python",
    expectedSource: "semantic",
    name: "VALUE",
    kind: "variable",
    usageKind: "import",
    expectedRoot: "python-heavy-root/a/src",
    definitionPath: "python-heavy-root/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python-heavy-root/a/src/pkg/main.py",
    forbiddenDefinitionPaths: ["python-heavy-root/b/src/pkg/config.py"],
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-heavy-root-read",
    family: "python",
    expectedSource: "semantic",
    name: "VALUE",
    kind: "variable",
    usageKind: "read",
    expectedRoot: "python-heavy-root/a/src",
    definitionPath: "python-heavy-root/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python-heavy-root/a/src/pkg/main.py",
    forbiddenDefinitionPaths: ["python-heavy-root/b/src/pkg/config.py"],
    expectedAggregationMode: "single-definition",
  },
]);

const HEAVY_PYTHON_PACKAGE_NOISE_CASES = Object.freeze<
  readonly PolyglotPersistedTextEdgeCase[]
>([
  {
    id: "python-heavy-package-noise-import",
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "import",
    expectedRoot: "python-heavy-package-noise/a/src",
    definitionPath: "python-heavy-package-noise/a/src/pkg/helper.py",
    definitionLine: 1,
    referencePath: "python-heavy-package-noise/a/src/pkg/main.py",
    referenceLine: 1,
    referenceColumn: 21,
    forbiddenDefinitionPaths: ["python-heavy-package-noise/b/src/pkg/helper.py"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes:
      "load:python-heavy-package-noise/a/src/pkg/helper.py",
    expectedAggregationMode: "single-definition",
  },
  {
    id: "python-heavy-package-noise-call",
    family: "python",
    expectedSource: "semantic",
    name: "load",
    kind: "function",
    usageKind: "call",
    expectedRoot: "python-heavy-package-noise/a/src",
    definitionPath: "python-heavy-package-noise/a/src/pkg/helper.py",
    definitionLine: 1,
    referencePath: "python-heavy-package-noise/a/src/pkg/main.py",
    referenceLine: 3,
    referenceColumn: 9,
    forbiddenDefinitionPaths: ["python-heavy-package-noise/b/src/pkg/helper.py"],
    expectedResolutionKind: "import-path",
    expectedResolutionDetailIncludes:
      "load:python-heavy-package-noise/a/src/pkg/helper.py",
    expectedAggregationMode: "single-definition",
  },
]);
const isolatedSnapshotHashCache = new Map<string, Promise<readonly string[]>>();

async function main(): Promise<void> {
  await verifyCurrentRepositorySnapshotStability();

  const smokeRoot = resolve(process.cwd(), SMOKE_ROOT);
  const fixtureWorkspaceRoot = resolve(smokeRoot, FIXTURE_WORKSPACE_ID);
  const rootlessImportWorkspaceRoot = resolve(
    smokeRoot,
    ROOTLESS_IMPORT_WORKSPACE_ID,
  );
  const rootlessPersistedTextNewWorkspaceRoot = resolve(
    smokeRoot,
    ROOTLESS_PERSISTED_TEXT_NEW_WORKSPACE_ID,
  );
  const rootlessPersistedTextTypeClauseWorkspaceRoot = resolve(
    smokeRoot,
    ROOTLESS_PERSISTED_TEXT_TYPE_CLAUSE_WORKSPACE_ID,
  );
  const rootlessPersistedTextWildcardWorkspaceRoot = resolve(
    smokeRoot,
    ROOTLESS_PERSISTED_TEXT_WILDCARD_WORKSPACE_ID,
  );
  const javaSamePackageStaticTextEdgeWorkspaceRoot = resolve(
    smokeRoot,
    JAVA_SAME_PACKAGE_STATIC_TEXT_EDGE_WORKSPACE_ID,
  );
  const polyglotPersistedTextEdgeWorkspaceRoot = resolve(
    smokeRoot,
    POLYGLOT_PERSISTED_TEXT_EDGE_WORKSPACE_ID,
  );
  const polyglotPersistedTextCallWorkspaceRoot = resolve(
    smokeRoot,
    POLYGLOT_PERSISTED_TEXT_CALL_WORKSPACE_ID,
  );
  const budgetedPythonModuleAliasReexportTriWorkspaceRoot = resolve(
    smokeRoot,
    BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_WORKSPACE_ID,
  );
  const largePythonImportedCandidateBudgetWorkspaceRoot = resolve(
    smokeRoot,
    LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_WORKSPACE_ID,
  );
  const totalCandidateBudgetWorkspaceRoot = resolve(
    smokeRoot,
    TOTAL_CANDIDATE_BUDGET_WORKSPACE_ID,
  );
  const heavyPythonRootWorkspaceRoot = resolve(
    smokeRoot,
    HEAVY_PYTHON_ROOT_WORKSPACE_ID,
  );
  const heavyPythonPackageNoiseWorkspaceRoot = resolve(
    smokeRoot,
    HEAVY_PYTHON_PACKAGE_NOISE_WORKSPACE_ID,
  );
  const pathScopedPersistedTextWorkspaceRoot = resolve(
    smokeRoot,
    PATH_SCOPED_PERSISTED_TEXT_WORKSPACE_ID,
  );
  await recreateDirectory(smokeRoot);

  try {
    await writeWorkspaceFiles(fixtureWorkspaceRoot, FIXTURE_FILES);
    await verifyFixtureKnowledgeConsistency(fixtureWorkspaceRoot);
    await writeWorkspaceFiles(
      rootlessImportWorkspaceRoot,
      ROOTLESS_IMPORT_FIXTURE_FILES,
    );
    await verifyRootlessImportFactKnowledgeConsistency(
      rootlessImportWorkspaceRoot,
    );
    await writeWorkspaceFiles(
      rootlessPersistedTextNewWorkspaceRoot,
      ROOTLESS_PERSISTED_TEXT_NEW_FILES,
    );
    await verifyRootlessPersistedTextNewKnowledgeConsistency(
      rootlessPersistedTextNewWorkspaceRoot,
    );
    await writeWorkspaceFiles(
      rootlessPersistedTextTypeClauseWorkspaceRoot,
      ROOTLESS_PERSISTED_TEXT_TYPE_CLAUSE_FILES,
    );
    await verifyRootlessPersistedTextTypeClauseKnowledgeConsistency(
      rootlessPersistedTextTypeClauseWorkspaceRoot,
    );
    await writeWorkspaceFiles(
      rootlessPersistedTextWildcardWorkspaceRoot,
      ROOTLESS_PERSISTED_TEXT_WILDCARD_FILES,
    );
    await verifyRootlessPersistedTextWildcardKnowledgeConsistency(
      rootlessPersistedTextWildcardWorkspaceRoot,
    );
    await writeWorkspaceFiles(
      javaSamePackageStaticTextEdgeWorkspaceRoot,
      JAVA_SAME_PACKAGE_STATIC_TEXT_EDGE_FILES,
    );
    await verifyJavaSamePackageStaticTextEdgeKnowledgeConsistency(
      javaSamePackageStaticTextEdgeWorkspaceRoot,
    );
    assertPromotedNonJsTsSnapshotCoverage();
    await writeWorkspaceFiles(
      polyglotPersistedTextEdgeWorkspaceRoot,
      POLYGLOT_PERSISTED_TEXT_EDGE_FILES,
    );
    await verifyPolyglotPersistedTextEdgeKnowledgeConsistency(
      polyglotPersistedTextEdgeWorkspaceRoot,
    );
    await writeWorkspaceFiles(
      polyglotPersistedTextCallWorkspaceRoot,
      POLYGLOT_PERSISTED_TEXT_CALL_FILES,
    );
    await verifyPolyglotPersistedTextCallKnowledgeConsistency(
      polyglotPersistedTextCallWorkspaceRoot,
    );
    await writeWorkspaceFiles(
      budgetedPythonModuleAliasReexportTriWorkspaceRoot,
      BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_FILES,
    );
    await verifyBudgetedPythonModuleAliasReexportTriKnowledgeConsistency(
      budgetedPythonModuleAliasReexportTriWorkspaceRoot,
    );
    await writeWorkspaceFiles(
      largePythonImportedCandidateBudgetWorkspaceRoot,
      LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_FILES,
    );
    await verifyLargePythonImportedCandidateBudgetKnowledgeConsistency(
      largePythonImportedCandidateBudgetWorkspaceRoot,
    );
    await writeWorkspaceFiles(
      totalCandidateBudgetWorkspaceRoot,
      TOTAL_CANDIDATE_BUDGET_FILES,
    );
    await verifyTotalCandidateBudgetKnowledgeConsistency(
      totalCandidateBudgetWorkspaceRoot,
    );
    await writeWorkspaceFiles(
      heavyPythonRootWorkspaceRoot,
      HEAVY_PYTHON_ROOT_FILES,
    );
    await verifyHeavyPythonRootKnowledgeConsistency(
      heavyPythonRootWorkspaceRoot,
    );
    await writeWorkspaceFiles(
      heavyPythonPackageNoiseWorkspaceRoot,
      HEAVY_PYTHON_PACKAGE_NOISE_FILES,
    );
    await verifyHeavyPythonPackageNoiseKnowledgeConsistency(
      heavyPythonPackageNoiseWorkspaceRoot,
    );
    await verifyLegacySemanticSnapshotRefresh(
      polyglotPersistedTextEdgeWorkspaceRoot,
      "polyglot persisted text-edge fixture",
      {
        AUTOCODE_TEXT_EDGE_CONTENT_SCAN_FILES_PER_TARGET: "50",
        AUTOCODE_TEXT_EDGE_FILE_TARGET_PRODUCT: "60000",
      },
    );
    await writeWorkspaceFiles(
      pathScopedPersistedTextWorkspaceRoot,
      PATH_SCOPED_PERSISTED_TEXT_FILES,
    );
    await verifyPathScopedPersistedTextKnowledgeConsistency(
      pathScopedPersistedTextWorkspaceRoot,
    );
  } finally {
    await rm(smokeRoot, {
      recursive: true,
      force: true,
      maxRetries: DIRECTORY_RM_MAX_RETRIES,
      retryDelay: DIRECTORY_RM_RETRY_DELAY_MS,
    });
  }

  console.log(
    "P3-H4 knowledge snapshot smoke passed for current repo and 14 generated fixture workspaces.",
  );
}

async function verifyCurrentRepositorySnapshotStability(): Promise<void> {
  const workspaceRoot = process.cwd();
  const baseline = await collectCurrentRepositoryKnowledgeSample(workspaceRoot);

  for (let round = 2; round <= HEAVY_SNAPSHOT_REFRESH_ROUNDS; round += 1) {
    const sample = await collectCurrentRepositoryKnowledgeSample(workspaceRoot);
    assertDeepEqual(
      sample,
      baseline,
      `current-repo: normalized summary/snapshot drifted after refresh #${round}`,
    );
  }

  console.log(
    [
      "current-repo: ok",
      `totalFiles=${baseline.totalFiles}`,
      `primaryRoot=${baseline.primaryProjectRoot ?? "(none)"}`,
      `projectRoots=${baseline.projectRoots.length}`,
      `snapshotHash=${baseline.snapshotHash}`,
    ].join(" | "),
  );
}

async function verifyFixtureKnowledgeConsistency(
  workspaceRoot: string,
): Promise<void> {
  const baseline = await collectFixtureKnowledgeSample(workspaceRoot);

  for (let round = 2; round <= HEAVY_SNAPSHOT_REFRESH_ROUNDS; round += 1) {
    const sample = await collectFixtureKnowledgeSample(workspaceRoot);
    assertDeepEqual(
      sample,
      baseline,
      `fixture workspace: knowledge view drifted after refresh #${round}`,
    );
  }

  console.log(
    [
      "fixture-workspace: ok",
      `primaryRoot=${baseline.primaryProjectRoot ?? "(none)"}`,
      `retrievalTop=${baseline.retrievalPaths[0] ?? "(none)"}`,
      `snapshotHash=${baseline.snapshotHash}`,
    ].join(" | "),
  );
}

async function verifyRootlessImportFactKnowledgeConsistency(
  workspaceRoot: string,
): Promise<void> {
  const baseline = await collectRootlessImportFactSample(workspaceRoot);

  for (let round = 2; round <= SNAPSHOT_REFRESH_ROUNDS; round += 1) {
    const sample = await collectRootlessImportFactSample(workspaceRoot);
    assertDeepEqual(
      sample,
      baseline,
      `rootless import fixture: knowledge view drifted after refresh #${round}`,
    );
  }

  console.log(
    [
      "rootless-import-fixture: ok",
      `primaryRoot=${baseline.primaryProjectRoot ?? "(none)"}`,
      `snapshotHash=${baseline.snapshotHash}`,
    ].join(" | "),
  );
}

async function verifyJavaSamePackageStaticTextEdgeKnowledgeConsistency(
  workspaceRoot: string,
): Promise<void> {
  const baseline = await collectJavaSamePackageStaticTextEdgeSample(workspaceRoot);

  for (let round = 2; round <= SNAPSHOT_REFRESH_ROUNDS; round += 1) {
    const sample = await collectJavaSamePackageStaticTextEdgeSample(workspaceRoot);
    assertDeepEqual(
      sample,
      baseline,
      `java same-package static semantic-edge fixture: knowledge view drifted after refresh #${round}`,
    );
  }

  console.log(
    [
      "java-same-package-static-semantic-edge-fixture: ok",
      `edges=${baseline.symbolReferenceEdgeCount}`,
      `snapshotHash=${baseline.snapshotHash}`,
    ].join(" | "),
  );
}

async function verifyRootlessPersistedTextNewKnowledgeConsistency(
  workspaceRoot: string,
): Promise<void> {
  const baseline = await collectPolyglotPersistedTextEdgeSample({
    workspaceRoot,
    label: "rootless persisted text new fixture",
    cases: ROOTLESS_PERSISTED_TEXT_NEW_CASES,
    consumerFocusCaseIds: [
      "java-rootless-class-import",
      "java-rootless-class-new",
    ],
  });

  for (let round = 2; round <= SNAPSHOT_REFRESH_ROUNDS; round += 1) {
    const sample = await collectPolyglotPersistedTextEdgeSample({
      workspaceRoot,
      label: "rootless persisted text new fixture",
      cases: ROOTLESS_PERSISTED_TEXT_NEW_CASES,
      consumerFocusCaseIds: [
        "java-rootless-class-import",
        "java-rootless-class-new",
      ],
    });
    assertDeepEqual(
      sample,
      baseline,
      `rootless persisted text new fixture: knowledge view drifted after refresh #${round}`,
    );
  }

  console.log(
    [
      "rootless-persisted-text-new-fixture: ok",
      `edges=${baseline.symbolReferenceEdgeCount}`,
      `snapshotHash=${baseline.snapshotHash}`,
    ].join(" | "),
  );
}

async function verifyRootlessPersistedTextTypeClauseKnowledgeConsistency(
  workspaceRoot: string,
): Promise<void> {
  const baseline = await collectPolyglotPersistedTextEdgeSample({
    workspaceRoot,
    label: "rootless persisted text type-clause fixture",
    cases: ROOTLESS_PERSISTED_TEXT_TYPE_CLAUSE_CASES,
    consumerFocusCaseIds: [
      "java-rootless-class-import-for-extends",
      "java-rootless-class-extends",
      "java-rootless-interface-import-for-implements",
      "java-rootless-interface-implements",
    ],
  });

  for (let round = 2; round <= SNAPSHOT_REFRESH_ROUNDS; round += 1) {
    const sample = await collectPolyglotPersistedTextEdgeSample({
      workspaceRoot,
      label: "rootless persisted text type-clause fixture",
      cases: ROOTLESS_PERSISTED_TEXT_TYPE_CLAUSE_CASES,
      consumerFocusCaseIds: [
        "java-rootless-class-import-for-extends",
        "java-rootless-class-extends",
        "java-rootless-interface-import-for-implements",
        "java-rootless-interface-implements",
      ],
    });
    assertDeepEqual(
      sample,
      baseline,
      `rootless persisted text type-clause fixture: knowledge view drifted after refresh #${round}`,
    );
  }

  console.log(
    [
      "rootless-persisted-text-type-clause-fixture: ok",
      `edges=${baseline.symbolReferenceEdgeCount}`,
      `snapshotHash=${baseline.snapshotHash}`,
    ].join(" | "),
  );
}

async function verifyRootlessPersistedTextWildcardKnowledgeConsistency(
  workspaceRoot: string,
): Promise<void> {
  const baseline = await collectPolyglotPersistedTextEdgeSample({
    workspaceRoot,
    label: "rootless persisted text wildcard fixture",
    cases: ROOTLESS_PERSISTED_TEXT_WILDCARD_CASES,
    consumerFocusCaseIds: [
      "java-rootless-wildcard-class-import",
      "java-rootless-wildcard-class-new",
      "java-rootless-wildcard-class-read",
      "java-rootless-wildcard-class-import-for-extends",
      "java-rootless-wildcard-class-extends",
      "java-rootless-wildcard-interface-import-for-implements",
      "java-rootless-wildcard-interface-implements",
    ],
  });

  for (let round = 2; round <= SNAPSHOT_REFRESH_ROUNDS; round += 1) {
    const sample = await collectPolyglotPersistedTextEdgeSample({
      workspaceRoot,
      label: "rootless persisted text wildcard fixture",
      cases: ROOTLESS_PERSISTED_TEXT_WILDCARD_CASES,
      consumerFocusCaseIds: [
        "java-rootless-wildcard-class-import",
        "java-rootless-wildcard-class-new",
        "java-rootless-wildcard-class-read",
        "java-rootless-wildcard-class-import-for-extends",
        "java-rootless-wildcard-class-extends",
        "java-rootless-wildcard-interface-import-for-implements",
        "java-rootless-wildcard-interface-implements",
      ],
    });
    assertDeepEqual(
      sample,
      baseline,
      `rootless persisted text wildcard fixture: knowledge view drifted after refresh #${round}`,
    );
  }

  console.log(
    [
      "rootless-persisted-text-wildcard-fixture: ok",
      `edges=${baseline.symbolReferenceEdgeCount}`,
      `snapshotHash=${baseline.snapshotHash}`,
    ].join(" | "),
  );
}

async function verifyPolyglotPersistedTextEdgeKnowledgeConsistency(
  workspaceRoot: string,
): Promise<void> {
  const baseline = await collectPolyglotPersistedTextEdgeSample({
    workspaceRoot,
    label: "polyglot persisted text-edge fixture",
    cases: POLYGLOT_PERSISTED_TEXT_EDGE_CASES,
    environment: {
      AUTOCODE_TEXT_EDGE_CONTENT_SCAN_FILES_PER_TARGET: "50",
      AUTOCODE_TEXT_EDGE_FILE_TARGET_PRODUCT: "60000",
    },
    consumerFocusCaseIds: [
      "python-local-variable-import",
      "python-local-variable-read",
      "go-alias-config-import",
      "go-alias-alt-read",
      "go-imported-variable-import",
      "go-dot-import-variable-read",
      "go-blank-import-function-import",
      "go-module-path-import-fact-import",
      "go-module-path-root-score-import",
      "go-root-ambiguity-import",
      "go-root-ambiguity-over-limit-import",
      "java-maven-multi-module-money-import",
      "java-gradle-multi-module-size-read",
      "go-same-package-variable-read",
      "go-same-package-variable-write",
      "python-module-alias-reexport-tri-left-import",
      "python-module-alias-reexport-tri-metrics-read",
      "rust-reexport-namespace-function-import",
      "rust-reexport-namespace-function-call",
      "rust-brace-direct-reexport-variable-read",
      "rust-brace-direct-reexport-function-call",
      "rust-alias-shared-import",
      "rust-alias-http-call",
      "rust-imported-reexport-shared-call",
      "rust-imported-reexport-http-call",
      "rust-imported-variable-read",
      "rust-local-const-read",
      "java-same-package-static-field-read",
      "java-same-package-static-field-write",
    ],
  });

  for (let round = 2; round <= SNAPSHOT_REFRESH_ROUNDS; round += 1) {
    const sample = await collectPolyglotPersistedTextEdgeSample({
      workspaceRoot,
      label: "polyglot persisted text-edge fixture",
      cases: POLYGLOT_PERSISTED_TEXT_EDGE_CASES,
      environment: {
        AUTOCODE_TEXT_EDGE_CONTENT_SCAN_FILES_PER_TARGET: "50",
        AUTOCODE_TEXT_EDGE_FILE_TARGET_PRODUCT: "60000",
      },
      consumerFocusCaseIds: [
        "python-local-variable-import",
        "python-local-variable-read",
        "go-alias-config-import",
        "go-alias-alt-read",
        "go-imported-variable-import",
        "go-dot-import-variable-read",
        "go-blank-import-function-import",
        "go-module-path-import-fact-import",
        "go-module-path-root-score-import",
        "go-root-ambiguity-import",
        "go-root-ambiguity-over-limit-import",
        "java-maven-multi-module-money-import",
        "java-gradle-multi-module-size-read",
        "go-same-package-variable-read",
        "go-same-package-variable-write",
        "python-module-alias-reexport-tri-left-import",
        "python-module-alias-reexport-tri-metrics-read",
        "rust-reexport-namespace-function-import",
        "rust-reexport-namespace-function-call",
        "rust-brace-direct-reexport-variable-read",
        "rust-brace-direct-reexport-function-call",
        "rust-alias-shared-import",
        "rust-alias-http-call",
        "rust-imported-reexport-shared-call",
        "rust-imported-reexport-http-call",
        "rust-imported-variable-read",
        "rust-local-const-read",
        "java-same-package-static-field-read",
        "java-same-package-static-field-write",
      ],
    });
    assertDeepEqual(
      sample,
      baseline,
      `polyglot persisted text-edge fixture: knowledge view drifted after refresh #${round}`,
    );
  }

  console.log(
    [
      "polyglot-persisted-text-edge-fixture: ok",
      `edges=${baseline.symbolReferenceEdgeCount}`,
      `snapshotHash=${baseline.snapshotHash}`,
    ].join(" | "),
  );
}

async function verifyPolyglotPersistedTextCallKnowledgeConsistency(
  workspaceRoot: string,
): Promise<void> {
  const baseline = await collectPolyglotPersistedTextEdgeSample({
    workspaceRoot,
    label: "polyglot persisted text-call fixture",
    cases: POLYGLOT_PERSISTED_TEXT_CALL_CASES,
    environment: {
      AUTOCODE_TEXT_EDGE_FILE_TARGET_PRODUCT: "150000",
      AUTOCODE_TEXT_EDGE_TARGET_COUNT: "400",
    },
    consumerFocusCaseIds: [
      "python-local-function-import",
      "python-local-function-call",
      "python-editable-money-import",
      "python-editable-order-call",
      "python-module-alias-reexport-left-import",
      "python-module-alias-reexport-right-call",
      "python-module-alias-reexport-tri-left-import",
      "python-module-alias-reexport-tri-metrics-call",
      "go-module-path-import-fact-call",
      "go-same-package-function-call",
      "rust-local-function-call",
      "java-qualified-static-shared-write",
      "java-same-package-static-method-call",
      "java-same-file-overload-call-2",
      "java-static-wildcard-method-call",
      "java-root-src-static-import-method-call",
    ],
  });

  for (let round = 2; round <= SNAPSHOT_REFRESH_ROUNDS; round += 1) {
    const sample = await collectPolyglotPersistedTextEdgeSample({
      workspaceRoot,
      label: "polyglot persisted text-call fixture",
      cases: POLYGLOT_PERSISTED_TEXT_CALL_CASES,
      environment: {
        AUTOCODE_TEXT_EDGE_FILE_TARGET_PRODUCT: "150000",
        AUTOCODE_TEXT_EDGE_TARGET_COUNT: "400",
      },
      consumerFocusCaseIds: [
        "python-local-function-import",
        "python-local-function-call",
        "python-editable-money-import",
        "python-editable-order-call",
        "python-module-alias-reexport-left-import",
        "python-module-alias-reexport-right-call",
        "python-module-alias-reexport-tri-left-import",
        "python-module-alias-reexport-tri-metrics-call",
        "go-module-path-import-fact-call",
        "go-same-package-function-call",
        "rust-local-function-call",
        "java-qualified-static-shared-write",
        "java-same-package-static-method-call",
        "java-same-file-overload-call-2",
        "java-static-wildcard-method-call",
        "java-root-src-static-import-method-call",
      ],
    });
    assertDeepEqual(
      sample,
      baseline,
      `polyglot persisted text-call fixture: knowledge view drifted after refresh #${round}`,
    );
  }

  console.log(
    [
      "polyglot-persisted-text-call-fixture: ok",
      `edges=${baseline.symbolReferenceEdgeCount}`,
      `snapshotHash=${baseline.snapshotHash}`,
    ].join(" | "),
  );
}

async function verifyBudgetedPythonModuleAliasReexportTriKnowledgeConsistency(
  workspaceRoot: string,
): Promise<void> {
  const baseline = await collectPolyglotPersistedTextEdgeSample({
    workspaceRoot,
    label: "budgeted python module-alias reexport tri fixture",
    cases: BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_CASES,
    environment: {
      AUTOCODE_TEXT_EDGE_TOTAL_CANDIDATE_FILES: "7",
    },
    consumerFocusCaseIds: [
      "python-module-alias-reexport-tri-budgeted-left-import",
      "python-module-alias-reexport-tri-budgeted-metrics-read",
      "python-module-alias-reexport-tri-budgeted-right-call",
    ],
  });

  for (let round = 2; round <= SNAPSHOT_REFRESH_ROUNDS; round += 1) {
    const sample = await collectPolyglotPersistedTextEdgeSample({
      workspaceRoot,
      label: "budgeted python module-alias reexport tri fixture",
      cases: BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_CASES,
      environment: {
        AUTOCODE_TEXT_EDGE_TOTAL_CANDIDATE_FILES: "7",
      },
      consumerFocusCaseIds: [
        "python-module-alias-reexport-tri-budgeted-left-import",
        "python-module-alias-reexport-tri-budgeted-metrics-read",
        "python-module-alias-reexport-tri-budgeted-right-call",
      ],
    });
    assertDeepEqual(
      sample,
      baseline,
      `budgeted python module-alias reexport tri fixture: knowledge view drifted after refresh #${round}`,
    );
  }

  console.log(
    [
      "budgeted-python-module-alias-reexport-tri-fixture: ok",
      `edges=${baseline.symbolReferenceEdgeCount}`,
      `snapshotHash=${baseline.snapshotHash}`,
    ].join(" | "),
  );
}

async function verifyLargePythonImportedCandidateBudgetKnowledgeConsistency(
  workspaceRoot: string,
): Promise<void> {
  const baseline = await collectPolyglotPersistedTextEdgeSample({
    workspaceRoot,
    label: "large python imported candidate-budget fixture",
    cases: LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_CASES,
    environment: {
      AUTOCODE_TEXT_EDGE_FILES_PER_TARGET: "40",
    },
    consumerFocusCaseIds: [
      "python-imported-candidate-budget-import",
      "python-imported-candidate-budget-read",
      "python-imported-candidate-budget-write",
    ],
  });

  for (let round = 2; round <= SNAPSHOT_REFRESH_ROUNDS; round += 1) {
    const sample = await collectPolyglotPersistedTextEdgeSample({
      workspaceRoot,
      label: "large python imported candidate-budget fixture",
      cases: LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_CASES,
      environment: {
        AUTOCODE_TEXT_EDGE_FILES_PER_TARGET: "40",
      },
      consumerFocusCaseIds: [
        "python-imported-candidate-budget-import",
        "python-imported-candidate-budget-read",
        "python-imported-candidate-budget-write",
      ],
    });
    assertDeepEqual(
      sample,
      baseline,
      `large python imported candidate-budget fixture: knowledge view drifted after refresh #${round}`,
    );
  }

  console.log(
    [
      "large-python-imported-candidate-budget-fixture: ok",
      `edges=${baseline.symbolReferenceEdgeCount}`,
      `snapshotHash=${baseline.snapshotHash}`,
    ].join(" | "),
  );
}

async function verifyTotalCandidateBudgetKnowledgeConsistency(
  workspaceRoot: string,
): Promise<void> {
  const baseline = await collectPolyglotPersistedTextEdgeSample({
    workspaceRoot,
    label: "total candidate-budget fixture",
    cases: TOTAL_CANDIDATE_BUDGET_CASES,
    environment: {
      AUTOCODE_TEXT_EDGE_TOTAL_CANDIDATE_FILES: "7",
    },
    consumerFocusCaseIds: [
      "python-total-candidate-budget-import",
      "python-total-candidate-budget-read",
    ],
  });

  for (let round = 2; round <= SNAPSHOT_REFRESH_ROUNDS; round += 1) {
    const sample = await collectPolyglotPersistedTextEdgeSample({
      workspaceRoot,
      label: "total candidate-budget fixture",
      cases: TOTAL_CANDIDATE_BUDGET_CASES,
      environment: {
        AUTOCODE_TEXT_EDGE_TOTAL_CANDIDATE_FILES: "7",
      },
      consumerFocusCaseIds: [
        "python-total-candidate-budget-import",
        "python-total-candidate-budget-read",
      ],
    });
    assertDeepEqual(
      sample,
      baseline,
      `total candidate-budget fixture: knowledge view drifted after refresh #${round}`,
    );
  }

  console.log(
    [
      "total-candidate-budget-fixture: ok",
      `edges=${baseline.symbolReferenceEdgeCount}`,
      `snapshotHash=${baseline.snapshotHash}`,
    ].join(" | "),
  );
}

async function verifyHeavyPythonRootKnowledgeConsistency(
  workspaceRoot: string,
): Promise<void> {
  const baseline = await collectPolyglotPersistedTextEdgeSample({
    workspaceRoot,
    label: "heavy python root fixture",
    cases: HEAVY_PYTHON_ROOT_CASES,
    consumerFocusCaseIds: [
      "python-heavy-root-import",
      "python-heavy-root-read",
    ],
  });

  for (let round = 2; round <= SNAPSHOT_REFRESH_ROUNDS; round += 1) {
    const sample = await collectPolyglotPersistedTextEdgeSample({
      workspaceRoot,
      label: "heavy python root fixture",
      cases: HEAVY_PYTHON_ROOT_CASES,
      consumerFocusCaseIds: [
        "python-heavy-root-import",
        "python-heavy-root-read",
      ],
    });
    assertDeepEqual(
      sample,
      baseline,
      `heavy python root fixture: knowledge view drifted after refresh #${round}`,
    );
  }

  console.log(
    [
      "heavy-python-root-fixture: ok",
      `edges=${baseline.symbolReferenceEdgeCount}`,
      `snapshotHash=${baseline.snapshotHash}`,
    ].join(" | "),
  );
}

async function verifyHeavyPythonPackageNoiseKnowledgeConsistency(
  workspaceRoot: string,
): Promise<void> {
  const baseline = await collectPolyglotPersistedTextEdgeSample({
    workspaceRoot,
    label: "heavy python package-noise fixture",
    cases: HEAVY_PYTHON_PACKAGE_NOISE_CASES,
    consumerFocusCaseIds: [
      "python-heavy-package-noise-import",
      "python-heavy-package-noise-call",
    ],
  });

  for (let round = 2; round <= SNAPSHOT_REFRESH_ROUNDS; round += 1) {
    const sample = await collectPolyglotPersistedTextEdgeSample({
      workspaceRoot,
      label: "heavy python package-noise fixture",
      cases: HEAVY_PYTHON_PACKAGE_NOISE_CASES,
      consumerFocusCaseIds: [
        "python-heavy-package-noise-import",
        "python-heavy-package-noise-call",
      ],
    });
    assertDeepEqual(
      sample,
      baseline,
      `heavy python package-noise fixture: knowledge view drifted after refresh #${round}`,
    );
  }

  console.log(
    [
      "heavy-python-package-noise-fixture: ok",
      `edges=${baseline.symbolReferenceEdgeCount}`,
      `snapshotHash=${baseline.snapshotHash}`,
    ].join(" | "),
  );
}

async function verifyLegacySemanticSnapshotRefresh(
  workspaceRoot: string,
  label: string,
  environment?: Readonly<Record<string, string>>,
): Promise<void> {
  await withEnvironmentOverrides(environment, async () => {
    const baselineSnapshot = await readRepositorySummarySnapshot(workspaceRoot);
    assertEqual(
      baselineSnapshot.semanticSchemaVersion,
      CURRENT_REPOSITORY_SEMANTIC_SCHEMA_VERSION,
      `${label}: baseline snapshot semantic schema version`,
    );
    assert(
      baselineSnapshot.summary.semanticDocuments.length > 0,
      `${label}: baseline snapshot missed semantic documents`,
    );

    const {
      semanticSchemaVersion: _legacySemanticSchemaVersion,
      semanticDocuments: _legacySemanticDocuments,
      ...legacySummary
    } = baselineSnapshot.summary;

    await writeFile(
      getRepositorySummaryKnowledgePath(workspaceRoot),
      JSON.stringify(
        {
          savedAt: baselineSnapshot.savedAt,
          summaryFingerprint: createRepositorySummaryFingerprint(
            baselineSnapshot.summary.files,
          ),
          summary: legacySummary,
        },
        null,
        2,
      ),
      "utf8",
    );

    const rebuiltContext = createWorkspaceRepositoryContext({
      workspaceRoot,
    });
    const rebuiltSummary = await rebuiltContext.getSummary();
    const rebuiltSnapshot = await readRepositorySummarySnapshot(workspaceRoot);

    assertEqual(
      rebuiltSummary.semanticSchemaVersion,
      CURRENT_REPOSITORY_SEMANTIC_SCHEMA_VERSION,
      `${label}: rebuilt summary semantic schema version`,
    );
    assert(
      rebuiltSummary.semanticDocuments.length > 0,
      `${label}: rebuilt summary missed semantic documents`,
    );
    assertEqual(
      rebuiltSnapshot.semanticSchemaVersion,
      CURRENT_REPOSITORY_SEMANTIC_SCHEMA_VERSION,
      `${label}: rebuilt snapshot semantic schema version`,
    );
    assert(
      rebuiltSnapshot.summary.semanticDocuments.length > 0,
      `${label}: rebuilt snapshot missed semantic documents`,
    );
    assertEqual(
      hashStableValue(normalizeSummaryForHash(rebuiltSummary)),
      hashStableValue(normalizeSummaryForHash(baselineSnapshot.summary)),
      `${label}: rebuilt summary hash diverged after legacy snapshot refresh`,
    );
  });
}

async function verifyPathScopedPersistedTextKnowledgeConsistency(
  workspaceRoot: string,
): Promise<void> {
  const baseline = await collectPolyglotPersistedTextEdgeSample({
    workspaceRoot,
    label: "path-scoped persisted text-edge fixture",
    cases: PATH_SCOPED_PERSISTED_TEXT_CASES,
    consumerFocusCaseIds: [
      "go-path-scoped-variable-read",
      "go-path-scoped-variable-import",
      "go-path-scoped-variable-write",
      "java-path-scoped-class-read",
      "java-path-scoped-base-extends",
      "java-path-scoped-contract-implements",
      "java-path-scoped-class-new",
      "java-qualified-class-read",
      "java-qualified-class-new",
      "java-fully-qualified-class-read",
      "java-fully-qualified-class-new",
      "java-fully-qualified-base-extends",
      "java-fully-qualified-contract-implements",
      "java-path-scoped-static-method-call",
      "java-path-scoped-static-field-read",
      "java-path-scoped-static-field-write",
      "rust-path-scoped-function-call",
      "rust-path-scoped-const-read",
    ],
  });

  for (let round = 2; round <= SNAPSHOT_REFRESH_ROUNDS; round += 1) {
    const sample = await collectPolyglotPersistedTextEdgeSample({
      workspaceRoot,
      label: "path-scoped persisted text-edge fixture",
      cases: PATH_SCOPED_PERSISTED_TEXT_CASES,
      consumerFocusCaseIds: [
        "go-path-scoped-variable-read",
        "go-path-scoped-variable-import",
        "go-path-scoped-variable-write",
        "java-path-scoped-class-read",
        "java-path-scoped-base-extends",
        "java-path-scoped-contract-implements",
        "java-path-scoped-class-new",
        "java-qualified-class-read",
        "java-qualified-class-new",
        "java-fully-qualified-class-read",
        "java-fully-qualified-class-new",
        "java-fully-qualified-base-extends",
        "java-fully-qualified-contract-implements",
        "java-path-scoped-static-method-call",
        "java-path-scoped-static-field-read",
        "java-path-scoped-static-field-write",
        "rust-path-scoped-function-call",
        "rust-path-scoped-const-read",
      ],
    });
    assertDeepEqual(
      sample,
      baseline,
      `path-scoped persisted text-edge fixture: knowledge view drifted after refresh #${round}`,
    );
  }

  console.log(
    [
      "path-scoped-persisted-text-edge-fixture: ok",
      `edges=${baseline.symbolReferenceEdgeCount}`,
      `snapshotHash=${baseline.snapshotHash}`,
    ].join(" | "),
  );
}

async function collectSummaryConsistencySample(
  workspaceRoot: string,
): Promise<SummaryConsistencySample> {
  const { summary, summaryHash, snapshotHash } =
    await rebuildAndLoadCachedSummary(workspaceRoot);

  return {
    summaryHash,
    snapshotHash,
    totalFiles: summary.totalFiles,
    projectRoots: Object.freeze(
      summary.projects.map(
        (project) => `${project.root}:${project.family}:${project.rootSource}`,
      ),
    ),
    symbolDefinitionCount: summary.symbolDefinitions.length,
    symbolReferenceEdgeCount: summary.symbolReferenceEdges.length,
    dependencyEdgeCount: summary.edges.length,
    externalDependencyCount: summary.externalDependencyReferences.length,
  };
}

async function collectPolyglotPersistedTextEdgeSample(params: {
  workspaceRoot: string;
  label: string;
  cases: readonly PolyglotPersistedTextEdgeCase[];
  consumerFocusCaseIds?: readonly string[];
  environment?: Readonly<Record<string, string>>;
}): Promise<PolyglotPersistedTextEdgeSample> {
  return withEnvironmentOverrides(params.environment, async () => {
  const { context, summary, summaryHash, snapshotHash } =
    await rebuildAndLoadCachedSummary(params.workspaceRoot);

  for (const symbolCase of params.cases) {
    const expectedSource = symbolCase.expectedSource ?? "text";
    assert(
      summary.symbolReferenceEdges.some(
        (edge) =>
          edge.source === expectedSource &&
          edge.definitionName === symbolCase.name &&
          edge.definitionKind === symbolCase.kind &&
          edge.definitionPath === symbolCase.definitionPath &&
          edge.referencePath === symbolCase.referencePath &&
          edge.usageKind === symbolCase.usageKind &&
          (symbolCase.expectedResolutionKind === undefined ||
            edge.resolutionKind === symbolCase.expectedResolutionKind) &&
          (symbolCase.expectedResolutionDetailIncludes === undefined ||
            edge.resolutionDetail?.includes(
              symbolCase.expectedResolutionDetailIncludes,
            ) === true),
      ),
      `${params.label}: summary missed ${symbolCase.id}`,
    );
    for (const forbiddenDefinitionPath of symbolCase.forbiddenDefinitionPaths ?? []) {
      assert(
        !summary.symbolReferenceEdges.some(
          (edge) =>
            edge.source === expectedSource &&
            edge.definitionName === symbolCase.name &&
            edge.definitionKind === symbolCase.kind &&
            edge.definitionPath === forbiddenDefinitionPath &&
            edge.referencePath === symbolCase.referencePath &&
            edge.usageKind === symbolCase.usageKind,
        ),
        `${params.label}: summary leaked ${symbolCase.id} to ${forbiddenDefinitionPath}`,
      );
    }
  }

  const { repositoryContext: toolRepositoryContext } =
    createWorkspaceRepositoryServices({
      workspaceRoot: params.workspaceRoot,
    });
  const toolContext = createSmokeToolContext(
    params.workspaceRoot,
    toolRepositoryContext,
  );
  const referenceEvidence: string[] = [];
  const graphEvidence: string[] = [];
  const toolReferenceEvidence: string[] = [];
  const toolGraphEvidence: string[] = [];
  const consumerFocusEvidence: string[] = [];
  const consumerFocusCaseIds = new Set(params.consumerFocusCaseIds ?? []);

  for (const symbolCase of params.cases) {
    const expectedSource = symbolCase.expectedSource ?? "text";
    const references = await context.getSymbolReferences({
      name: symbolCase.name,
      kind: symbolCase.kind,
      family: symbolCase.family,
      root: symbolCase.expectedRoot,
      usageKind: symbolCase.usageKind,
      limit: 10,
      projectLimit: 10,
    });
    assert(
      references.found &&
        references.projects.every(
          (project) => project.root === symbolCase.expectedRoot,
        ) &&
        references.definitions.some(
          (definition) =>
            definition.path === symbolCase.definitionPath &&
            definition.line === symbolCase.definitionLine,
        ) &&
        references.files.some(
          (file) =>
            file.path === symbolCase.referencePath &&
            file.usageKinds.includes(symbolCase.usageKind),
        ),
      `${params.label}: cached symbol references missed ${symbolCase.id}`,
    );
    assert(
      references.definitions.every(
        (definition) =>
          !(
            symbolCase.forbiddenDefinitionPaths?.includes(definition.path) ?? false
          ),
      ),
      `${params.label}: cached symbol references leaked ${symbolCase.id}`,
    );

    const graph = await context.getSymbolGraph({
      name: symbolCase.name,
      kind: symbolCase.kind,
      family: symbolCase.family,
      root: symbolCase.expectedRoot,
      usageKind: symbolCase.usageKind,
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
    });
    assert(
      graph.found &&
        graph.projects.every((project) => project.root === symbolCase.expectedRoot) &&
        graph.definitions.some(
          (definition) =>
            definition.path === symbolCase.definitionPath &&
            definition.line === symbolCase.definitionLine,
        ) &&
        graph.edges.some(
          (edge) =>
            edge.definitionPath === symbolCase.definitionPath &&
            edge.definitionLine === symbolCase.definitionLine &&
            edge.referencePath === symbolCase.referencePath &&
            edge.usageKind === symbolCase.usageKind &&
            edge.source === expectedSource &&
            (symbolCase.expectedResolutionKind === undefined ||
              edge.resolutionKind === symbolCase.expectedResolutionKind) &&
            (symbolCase.expectedResolutionDetailIncludes === undefined ||
              edge.resolutionDetail?.includes(
                symbolCase.expectedResolutionDetailIncludes,
              ) === true),
        ),
      `${params.label}: cached symbol graph missed ${symbolCase.id}`,
    );
    assert(
      graph.edges.every(
        (edge) =>
          !(
            symbolCase.forbiddenDefinitionPaths?.includes(edge.definitionPath) ?? false
          ),
      ),
      `${params.label}: cached symbol graph leaked ${symbolCase.id}`,
    );
    if (resolveExpectedAggregationMode(symbolCase) === "same-root-multi-definition") {
      assertEqual(
        references.aggregationMode,
        "same-root-multi-definition",
        `${params.label}: cached symbol references aggregation mode for ${symbolCase.id}`,
      );
      assert(
        references.narrowingFilters.includes("definitionPath/definitionLine") &&
          references.narrowingFilters.includes("resolutionKind/resolutionDetail"),
        `${params.label}: cached symbol references missed narrowing filters for ${symbolCase.id}`,
      );
      if (symbolCase.usageKind !== "import") {
        assert(
          references.narrowingFilters.includes("referenceLine/referenceColumn"),
          `${params.label}: cached symbol references missed occurrence narrowing filter for ${symbolCase.id}`,
        );
      }
      assertEqual(
        graph.aggregationMode,
        "same-root-multi-definition",
        `${params.label}: cached symbol graph aggregation mode for ${symbolCase.id}`,
      );
      assert(
        graph.narrowingFilters.includes("definitionPath/definitionLine") &&
          graph.narrowingFilters.includes("resolutionKind/resolutionDetail"),
        `${params.label}: cached symbol graph missed narrowing filters for ${symbolCase.id}`,
      );
      if (symbolCase.usageKind !== "import") {
        assert(
          graph.narrowingFilters.includes("referenceLine/referenceColumn"),
          `${params.label}: cached symbol graph missed occurrence narrowing filter for ${symbolCase.id}`,
        );
      }
    }
    if (
      symbolCase.expectedResolutionKind !== undefined ||
      symbolCase.expectedResolutionDetailIncludes !== undefined
    ) {
      const requiresResolutionOccurrenceIsolation =
        shouldRequireResolutionOccurrenceIsolation(symbolCase);
      const definitionScopedReferences = await context.getSymbolReferences({
        name: symbolCase.name,
        kind: symbolCase.kind,
        family: symbolCase.family,
        root: symbolCase.expectedRoot,
        definitionPath: symbolCase.definitionPath,
        definitionLine: symbolCase.definitionLine,
        usageKind: symbolCase.usageKind,
        limit: 10,
        projectLimit: 10,
      });
      assert(
        definitionScopedReferences.found &&
          definitionScopedReferences.matchedDefinitionCount === 1 &&
          definitionScopedReferences.definitions.length === 1 &&
          definitionScopedReferences.definitions[0]?.path ===
            symbolCase.definitionPath &&
          definitionScopedReferences.definitions[0]?.line ===
            symbolCase.definitionLine,
        `${params.label}: definition-scoped symbol references missed ${symbolCase.id}`,
      );

      const definitionScopedGraph = await context.getSymbolGraph({
        name: symbolCase.name,
        kind: symbolCase.kind,
        family: symbolCase.family,
        root: symbolCase.expectedRoot,
        definitionPath: symbolCase.definitionPath,
        definitionLine: symbolCase.definitionLine,
        usageKind: symbolCase.usageKind,
        limit: 10,
        projectLimit: 10,
        edgeLimit: 10,
      });
      assert(
        definitionScopedGraph.found &&
          definitionScopedGraph.matchedDefinitionCount === 1 &&
          definitionScopedGraph.definitions.length === 1 &&
          definitionScopedGraph.definitions[0]?.path === symbolCase.definitionPath &&
          definitionScopedGraph.matchedEdgeCount >= 1,
        `${params.label}: definition-scoped symbol graph missed ${symbolCase.id}`,
      );

      const resolvedReferences = await context.getSymbolReferences({
        name: symbolCase.name,
        kind: symbolCase.kind,
        family: symbolCase.family,
        root: symbolCase.expectedRoot,
        usageKind: symbolCase.usageKind,
        resolutionKind: symbolCase.expectedResolutionKind,
        resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
        limit: 10,
        projectLimit: 10,
      });
      assert(
        resolvedReferences.found &&
          resolvedReferences.matchedDefinitionCount === 1 &&
          resolvedReferences.definitions.length === 1 &&
          resolvedReferences.definitions[0]?.path === symbolCase.definitionPath &&
          resolvedReferences.definitions[0]?.line === symbolCase.definitionLine,
        `${params.label}: resolved symbol references missed ${symbolCase.id}`,
      );

      const resolvedGraph = await context.getSymbolGraph({
        name: symbolCase.name,
        kind: symbolCase.kind,
        family: symbolCase.family,
        root: symbolCase.expectedRoot,
        usageKind: symbolCase.usageKind,
        resolutionKind: symbolCase.expectedResolutionKind,
        resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
        limit: 10,
        projectLimit: 10,
        edgeLimit: 10,
      });
      assert(
        resolvedGraph.found &&
          resolvedGraph.matchedDefinitionCount === 1 &&
          resolvedGraph.definitions.length === 1 &&
          resolvedGraph.definitions[0]?.path === symbolCase.definitionPath &&
          resolvedGraph.matchedEdgeCount === 1 &&
          resolvedGraph.edges.length === 1 &&
          resolvedGraph.edges[0]?.definitionPath === symbolCase.definitionPath,
        `${params.label}: resolved symbol graph missed ${symbolCase.id}`,
      );
      if (requiresResolutionOccurrenceIsolation) {
        const resolvedOccurrenceReferences = await context.getSymbolReferences({
          name: symbolCase.name,
          kind: symbolCase.kind,
          family: symbolCase.family,
          root: symbolCase.expectedRoot,
          usageKind: symbolCase.usageKind,
          resolutionKind: symbolCase.expectedResolutionKind,
          resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
          referenceLine: symbolCase.referenceLine,
          referenceColumn: symbolCase.referenceColumn,
          limit: 10,
          projectLimit: 10,
        });
        assert(
          resolvedOccurrenceReferences.found &&
            resolvedOccurrenceReferences.matchedDefinitionCount === 1 &&
            resolvedOccurrenceReferences.definitions.length === 1 &&
            resolvedOccurrenceReferences.definitions[0]?.path ===
              symbolCase.definitionPath &&
            resolvedOccurrenceReferences.definitions[0]?.line ===
              symbolCase.definitionLine &&
            resolvedOccurrenceReferences.matchedFileCount === 1 &&
            resolvedOccurrenceReferences.totalReferenceCount === 1 &&
            resolvedOccurrenceReferences.files.length === 1 &&
            resolvedOccurrenceReferences.files[0]?.path ===
              symbolCase.referencePath,
          `${params.label}: resolution + occurrence symbol references missed ${symbolCase.id}`,
        );

        const resolvedOccurrenceGraph = await context.getSymbolGraph({
          name: symbolCase.name,
          kind: symbolCase.kind,
          family: symbolCase.family,
          root: symbolCase.expectedRoot,
          usageKind: symbolCase.usageKind,
          resolutionKind: symbolCase.expectedResolutionKind,
          resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
          referenceLine: symbolCase.referenceLine,
          referenceColumn: symbolCase.referenceColumn,
          limit: 10,
          projectLimit: 10,
          edgeLimit: 10,
        });
        assert(
          resolvedOccurrenceGraph.found &&
            resolvedOccurrenceGraph.matchedDefinitionCount === 1 &&
            resolvedOccurrenceGraph.definitions.length === 1 &&
            resolvedOccurrenceGraph.definitions[0]?.path ===
              symbolCase.definitionPath &&
            resolvedOccurrenceGraph.matchedEdgeCount === 1 &&
            resolvedOccurrenceGraph.edges.length === 1 &&
            resolvedOccurrenceGraph.edges[0]?.definitionPath ===
              symbolCase.definitionPath &&
            resolvedOccurrenceGraph.edges[0]?.definitionLine ===
              symbolCase.definitionLine &&
            resolvedOccurrenceGraph.edges[0]?.referencePath ===
              symbolCase.referencePath &&
            resolvedOccurrenceGraph.edges[0]?.referenceLine ===
              symbolCase.referenceLine &&
            resolvedOccurrenceGraph.edges[0]?.referenceColumn ===
              symbolCase.referenceColumn,
          `${params.label}: resolution + occurrence symbol graph missed ${symbolCase.id}`,
        );
      }
      if (
        symbolCase.usageKind !== "import" &&
        symbolCase.referenceLine !== undefined &&
        symbolCase.referenceColumn !== undefined &&
        resolveExpectedAggregationMode(symbolCase) ===
          "same-root-multi-definition"
      ) {
        const occurrenceScopedReferences = await context.getSymbolReferences({
          name: symbolCase.name,
          kind: symbolCase.kind,
          family: symbolCase.family,
          root: symbolCase.expectedRoot,
          usageKind: symbolCase.usageKind,
          referenceLine: symbolCase.referenceLine,
          referenceColumn: symbolCase.referenceColumn,
          limit: 10,
          projectLimit: 10,
        });
        assert(
          occurrenceScopedReferences.found &&
            occurrenceScopedReferences.matchedDefinitionCount === 1 &&
            occurrenceScopedReferences.definitions.length === 1 &&
            occurrenceScopedReferences.definitions[0]?.path ===
              symbolCase.definitionPath,
          `${params.label}: occurrence-scoped symbol references missed ${symbolCase.id}`,
        );

        const occurrenceScopedGraph = await context.getSymbolGraph({
          name: symbolCase.name,
          kind: symbolCase.kind,
          family: symbolCase.family,
          root: symbolCase.expectedRoot,
          usageKind: symbolCase.usageKind,
          referenceLine: symbolCase.referenceLine,
          referenceColumn: symbolCase.referenceColumn,
          limit: 10,
          projectLimit: 10,
          edgeLimit: 10,
        });
        assert(
          occurrenceScopedGraph.found &&
            occurrenceScopedGraph.matchedDefinitionCount === 1 &&
            occurrenceScopedGraph.definitions.length === 1 &&
            occurrenceScopedGraph.definitions[0]?.path ===
              symbolCase.definitionPath &&
            occurrenceScopedGraph.matchedEdgeCount === 1,
          `${params.label}: occurrence-scoped symbol graph missed ${symbolCase.id}`,
        );
      }
    }

    referenceEvidence.push(
      `${symbolCase.id}:${references.definitions
        .map(
          (definition) =>
            `${definition.path}:${definition.line}:${definition.kind}:${definition.name}`,
        )
        .join("|")}::${references.files
        .map(
          (file) =>
            `${file.path}:${file.usageKinds.join(",")}:${file.lines.join(",")}`,
        )
        .join("|")}`,
    );
    graphEvidence.push(
      `${symbolCase.id}:${graph.definitions
        .map(
          (definition) =>
            `${definition.path}:${definition.line}:${definition.kind}:${definition.name}`,
        )
        .join("|")}::${graph.edges
        .map(
          (edge) =>
            `${edge.definitionPath}:${edge.definitionLine}->${edge.referencePath}:${edge.referenceLine}:${edge.referenceColumn}:${edge.usageKind}:${edge.source}:${edge.resolutionKind ?? ""}:${edge.resolutionDetail ?? ""}`,
        )
        .join("|")}`,
    );

    const toolReferenceText = await runSmokeTool({
      label: params.label,
      tool: repoSymbolReferencesTool,
      rawArgs: {
        name: symbolCase.name,
        kind: symbolCase.kind,
        family: symbolCase.family,
        root: symbolCase.expectedRoot,
        path: null,
        usageKind: symbolCase.usageKind,
        limit: 10,
        projectLimit: 10,
        refreshContext: null,
      },
      context: toolContext,
    });
    const toolGraphText = await runSmokeTool({
      label: params.label,
      tool: repoSymbolGraphTool,
      rawArgs: {
        name: symbolCase.name,
        kind: symbolCase.kind,
        family: symbolCase.family,
        root: symbolCase.expectedRoot,
        path: null,
        usageKind: symbolCase.usageKind,
        limit: 10,
        projectLimit: 10,
        edgeLimit: 10,
        refreshContext: null,
      },
      context: toolContext,
    });
    const toolReferenceLines = collectLinesContainingAny(toolReferenceText, [
      "Requested symbol:",
      "Matched definitions:",
      "Matched files:",
      symbolCase.referencePath,
      symbolCase.definitionPath,
      `usage=${symbolCase.usageKind}`,
    ]);
    const toolGraphLines = collectLinesContainingAny(toolGraphText, [
      "Requested symbol:",
      "Matched edges:",
      "Edge sources (matched):",
      symbolCase.referencePath,
      symbolCase.definitionPath,
      `usage=${symbolCase.usageKind}`,
      `source=${expectedSource}`,
    ]);

    assert(
      toolReferenceText.includes(`Requested symbol: ${symbolCase.name}`) &&
        toolReferenceText.includes(
          `${symbolCase.definitionPath}:${symbolCase.definitionLine}`,
        ) &&
        toolReferenceLines.some((line) =>
          line.includes(`- ${symbolCase.referencePath} | count=`),
        ) &&
        toolReferenceLines.some((line) =>
          line.includes(`usage=${symbolCase.usageKind}`),
        ),
      `${params.label}: repo_symbol_references tool missed ${symbolCase.id}`,
    );
    const matchingToolGraphLine = toolGraphLines.find(
      (line) =>
        line.includes(
          `${symbolCase.definitionPath}:${symbolCase.definitionLine}:${symbolCase.kind}:${symbolCase.name} -> ${symbolCase.referencePath}:`,
        ) &&
        line.includes(`| usage=${symbolCase.usageKind} | source=${expectedSource}`),
    );
    assert(
      toolGraphLines.some((line) => line.includes("Matched edges:")) &&
        toolGraphLines.some((line) =>
          line.includes("Edge sources (matched):"),
        ) &&
        matchingToolGraphLine,
      `${params.label}: repo_symbol_graph tool missed ${symbolCase.id}`,
    );
    if (resolveExpectedAggregationMode(symbolCase) === "same-root-multi-definition") {
      assert(
        toolReferenceText.includes(
          "Aggregation mode: same-root-multi-definition",
        ) &&
          toolReferenceText.includes(
            "Narrowing filters: definitionPath/definitionLine",
          ) &&
          toolReferenceText.includes("resolutionKind/resolutionDetail"),
        `${params.label}: repo_symbol_references tool missed aggregation guidance for ${symbolCase.id}`,
      );
      assert(
        toolGraphText.includes("Aggregation mode: same-root-multi-definition") &&
          toolGraphText.includes(
            "Narrowing filters: definitionPath/definitionLine",
          ) &&
          toolGraphText.includes("resolutionKind/resolutionDetail"),
        `${params.label}: repo_symbol_graph tool missed aggregation guidance for ${symbolCase.id}`,
      );
      if (symbolCase.usageKind !== "import") {
        assert(
          toolReferenceText.includes("referenceLine/referenceColumn"),
          `${params.label}: repo_symbol_references tool missed occurrence narrowing guidance for ${symbolCase.id}`,
        );
        assert(
          toolGraphText.includes("referenceLine/referenceColumn"),
          `${params.label}: repo_symbol_graph tool missed occurrence narrowing guidance for ${symbolCase.id}`,
        );
      }
    }
    if (symbolCase.expectedResolutionKind !== undefined) {
      assert(
        matchingToolGraphLine.includes(
          `resolution=${symbolCase.expectedResolutionKind}`,
        ),
        `${params.label}: repo_symbol_graph tool missed resolution kind for ${symbolCase.id}`,
      );
    }
    if (symbolCase.expectedResolutionDetailIncludes !== undefined) {
      assert(
        matchingToolGraphLine.includes(
          symbolCase.expectedResolutionDetailIncludes,
        ),
        `${params.label}: repo_symbol_graph tool missed resolution detail for ${symbolCase.id}`,
      );
    }
    if (
      symbolCase.expectedResolutionKind !== undefined ||
      symbolCase.expectedResolutionDetailIncludes !== undefined
    ) {
      const requiresResolutionOccurrenceIsolation =
        shouldRequireResolutionOccurrenceIsolation(symbolCase);
      const resolvedToolReferenceText = await runSmokeTool({
        label: params.label,
        tool: repoSymbolReferencesTool,
        rawArgs: {
          name: symbolCase.name,
          kind: symbolCase.kind,
          family: symbolCase.family,
          root: symbolCase.expectedRoot,
          path: null,
          usageKind: symbolCase.usageKind,
          resolutionKind: symbolCase.expectedResolutionKind,
          resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
          limit: 10,
          projectLimit: 10,
          refreshContext: null,
        },
        context: toolContext,
      });
      const definitionScopedToolReferenceText = await runSmokeTool({
        label: params.label,
        tool: repoSymbolReferencesTool,
        rawArgs: {
          name: symbolCase.name,
          kind: symbolCase.kind,
          family: symbolCase.family,
          root: symbolCase.expectedRoot,
          definitionPath: symbolCase.definitionPath,
          definitionLine: symbolCase.definitionLine,
          path: null,
          usageKind: symbolCase.usageKind,
          limit: 10,
          projectLimit: 10,
          refreshContext: null,
        },
        context: toolContext,
      });
      const resolvedToolGraphText = await runSmokeTool({
        label: params.label,
        tool: repoSymbolGraphTool,
        rawArgs: {
          name: symbolCase.name,
          kind: symbolCase.kind,
          family: symbolCase.family,
          root: symbolCase.expectedRoot,
          path: null,
          usageKind: symbolCase.usageKind,
          resolutionKind: symbolCase.expectedResolutionKind,
          resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
          limit: 10,
          projectLimit: 10,
          edgeLimit: 10,
          refreshContext: null,
        },
        context: toolContext,
      });
      const definitionScopedToolGraphText = await runSmokeTool({
        label: params.label,
        tool: repoSymbolGraphTool,
        rawArgs: {
          name: symbolCase.name,
          kind: symbolCase.kind,
          family: symbolCase.family,
          root: symbolCase.expectedRoot,
          definitionPath: symbolCase.definitionPath,
          definitionLine: symbolCase.definitionLine,
          path: null,
          usageKind: symbolCase.usageKind,
          limit: 10,
          projectLimit: 10,
          edgeLimit: 10,
          refreshContext: null,
        },
        context: toolContext,
      });
      assert(
        definitionScopedToolReferenceText.includes("Matched definitions: 1") &&
          definitionScopedToolReferenceText.includes(
            `Definition path filter: ${symbolCase.definitionPath}`,
          ) &&
          definitionScopedToolReferenceText.includes(
            `Definition line filter: ${symbolCase.definitionLine}`,
          ),
        `${params.label}: repo_symbol_references tool missed definition filter for ${symbolCase.id}`,
      );
      assert(
        definitionScopedToolGraphText.includes("Matched definitions: 1") &&
          definitionScopedToolGraphText.includes(
            `Definition path filter: ${symbolCase.definitionPath}`,
          ) &&
          definitionScopedToolGraphText.includes(
            `Definition line filter: ${symbolCase.definitionLine}`,
          ),
        `${params.label}: repo_symbol_graph tool missed definition filter for ${symbolCase.id}`,
      );
      assert(
        resolvedToolReferenceText.includes("Matched definitions: 1") &&
          resolvedToolReferenceText.includes(
            `Resolution kind filter: ${symbolCase.expectedResolutionKind ?? "(none)"}`,
          ) &&
          resolvedToolReferenceText.includes(
            `Resolution detail filter: ${symbolCase.expectedResolutionDetailIncludes ?? "(none)"}`,
          ),
        `${params.label}: repo_symbol_references tool missed resolved filter for ${symbolCase.id}`,
      );
      assert(
        resolvedToolGraphText.includes("Matched definitions: 1") &&
          resolvedToolGraphText.includes("Matched edges: 1") &&
          resolvedToolGraphText.includes(
            `Resolution kind filter: ${symbolCase.expectedResolutionKind ?? "(none)"}`,
          ) &&
          resolvedToolGraphText.includes(
            `Resolution detail filter: ${symbolCase.expectedResolutionDetailIncludes ?? "(none)"}`,
          ),
        `${params.label}: repo_symbol_graph tool missed resolved filter for ${symbolCase.id}`,
      );
      if (requiresResolutionOccurrenceIsolation) {
        const resolvedOccurrenceToolReferenceText = await runSmokeTool({
          label: params.label,
          tool: repoSymbolReferencesTool,
          rawArgs: {
            name: symbolCase.name,
            kind: symbolCase.kind,
            family: symbolCase.family,
            root: symbolCase.expectedRoot,
            path: null,
            usageKind: symbolCase.usageKind,
            resolutionKind: symbolCase.expectedResolutionKind,
            resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
            referenceLine: symbolCase.referenceLine,
            referenceColumn: symbolCase.referenceColumn,
            limit: 10,
            projectLimit: 10,
            refreshContext: null,
          },
          context: toolContext,
        });
        const resolvedOccurrenceToolGraphText = await runSmokeTool({
          label: params.label,
          tool: repoSymbolGraphTool,
          rawArgs: {
            name: symbolCase.name,
            kind: symbolCase.kind,
            family: symbolCase.family,
            root: symbolCase.expectedRoot,
            path: null,
            usageKind: symbolCase.usageKind,
            resolutionKind: symbolCase.expectedResolutionKind,
            resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
            referenceLine: symbolCase.referenceLine,
            referenceColumn: symbolCase.referenceColumn,
            limit: 10,
            projectLimit: 10,
            edgeLimit: 10,
            refreshContext: null,
          },
          context: toolContext,
        });
        assert(
          resolvedOccurrenceToolReferenceText.includes("Matched definitions: 1") &&
            resolvedOccurrenceToolReferenceText.includes(
              `Resolution kind filter: ${symbolCase.expectedResolutionKind ?? "(none)"}`,
            ) &&
            resolvedOccurrenceToolReferenceText.includes(
              `Resolution detail filter: ${symbolCase.expectedResolutionDetailIncludes ?? "(none)"}`,
            ) &&
            resolvedOccurrenceToolReferenceText.includes(
              `Reference line filter: ${symbolCase.referenceLine}`,
            ) &&
            resolvedOccurrenceToolReferenceText.includes(
              `Reference column filter: ${symbolCase.referenceColumn}`,
            ),
          `${params.label}: repo_symbol_references tool missed resolution + occurrence filter for ${symbolCase.id}`,
        );
        assert(
          resolvedOccurrenceToolGraphText.includes("Matched definitions: 1") &&
            resolvedOccurrenceToolGraphText.includes("Matched edges: 1") &&
            resolvedOccurrenceToolGraphText.includes(
              `Resolution kind filter: ${symbolCase.expectedResolutionKind ?? "(none)"}`,
            ) &&
            resolvedOccurrenceToolGraphText.includes(
              `Resolution detail filter: ${symbolCase.expectedResolutionDetailIncludes ?? "(none)"}`,
            ) &&
            resolvedOccurrenceToolGraphText.includes(
              `Reference line filter: ${symbolCase.referenceLine}`,
            ) &&
            resolvedOccurrenceToolGraphText.includes(
              `Reference column filter: ${symbolCase.referenceColumn}`,
            ),
          `${params.label}: repo_symbol_graph tool missed resolution + occurrence filter for ${symbolCase.id}`,
        );
      }
      if (
        symbolCase.usageKind !== "import" &&
        symbolCase.referenceLine !== undefined &&
        symbolCase.referenceColumn !== undefined &&
        resolveExpectedAggregationMode(symbolCase) ===
          "same-root-multi-definition"
      ) {
        const occurrenceScopedToolReferenceText = await runSmokeTool({
          label: params.label,
          tool: repoSymbolReferencesTool,
          rawArgs: {
            name: symbolCase.name,
            kind: symbolCase.kind,
            family: symbolCase.family,
            root: symbolCase.expectedRoot,
            path: null,
            usageKind: symbolCase.usageKind,
            referenceLine: symbolCase.referenceLine,
            referenceColumn: symbolCase.referenceColumn,
            limit: 10,
            projectLimit: 10,
            refreshContext: null,
          },
          context: toolContext,
        });
        const occurrenceScopedToolGraphText = await runSmokeTool({
          label: params.label,
          tool: repoSymbolGraphTool,
          rawArgs: {
            name: symbolCase.name,
            kind: symbolCase.kind,
            family: symbolCase.family,
            root: symbolCase.expectedRoot,
            path: null,
            usageKind: symbolCase.usageKind,
            referenceLine: symbolCase.referenceLine,
            referenceColumn: symbolCase.referenceColumn,
            limit: 10,
            projectLimit: 10,
            edgeLimit: 10,
            refreshContext: null,
          },
          context: toolContext,
        });
        assert(
          occurrenceScopedToolReferenceText.includes("Matched definitions: 1") &&
            occurrenceScopedToolReferenceText.includes(
              `Reference line filter: ${symbolCase.referenceLine}`,
            ) &&
            occurrenceScopedToolReferenceText.includes(
              `Reference column filter: ${symbolCase.referenceColumn}`,
            ),
          `${params.label}: repo_symbol_references tool missed occurrence filter for ${symbolCase.id}`,
        );
        assert(
          occurrenceScopedToolGraphText.includes("Matched definitions: 1") &&
            occurrenceScopedToolGraphText.includes("Matched edges: 1") &&
            occurrenceScopedToolGraphText.includes(
              `Reference line filter: ${symbolCase.referenceLine}`,
            ) &&
            occurrenceScopedToolGraphText.includes(
              `Reference column filter: ${symbolCase.referenceColumn}`,
            ),
          `${params.label}: repo_symbol_graph tool missed occurrence filter for ${symbolCase.id}`,
        );
      }
    }

    toolReferenceEvidence.push(
      `${symbolCase.id}:${toolReferenceLines.join("||")}`,
    );
    toolGraphEvidence.push(
      `${symbolCase.id}:${toolGraphLines.join("||")}`,
    );

    if (consumerFocusCaseIds.has(symbolCase.id)) {
      const query = createPersistedTextConsumerQuery(symbolCase);
      const projectSignals = await context.getProjectSignals({
        path: symbolCase.referencePath,
        primaryOnly: true,
      });
      const retrieval = await context.retrieve({
        query,
        focusPath: symbolCase.referencePath,
        limit: 5,
      });
      assert(
        projectSignals.primaryProject !== null,
        `${params.label}: cached repo_projects consumer returned no primary project for ${symbolCase.id}`,
      );
      assertEqual(
        projectSignals.primaryProject.root,
        symbolCase.expectedRoot,
        `${params.label}: cached primary owner root mismatch for ${symbolCase.id}`,
      );
      assertEqual(
        projectSignals.primaryProject.family,
        symbolCase.family,
        `${params.label}: cached primary owner family mismatch for ${symbolCase.id}`,
      );
      assert(
        retrieval.matches.some(
          (match) =>
            match.path === symbolCase.referencePath ||
            match.path === symbolCase.definitionPath,
        ),
        `${params.label}: cached retrieval missed ${symbolCase.id}`,
      );
      assertForbiddenPathsNotInSnapshotRetrievalMatches({
        label: `${params.label}: cached retrieval`,
        matches: retrieval.matches,
        forbiddenPaths: getForbiddenSnapshotRetrievalPaths(symbolCase),
      });
      assertPersistedTextRetrievalFocusEvidence({
        label: `${params.label}: cached retrieval`,
        retrieval,
        symbolCase,
      });

      const definitions = await context.getSymbolDefinitions({
        name: symbolCase.name,
        kind: symbolCase.kind,
        family: symbolCase.family,
        root: symbolCase.expectedRoot,
        path: symbolCase.definitionPath,
        limit: 10,
      });
      assert(
        definitions.definitions.some(
          (definition) =>
            definition.path === symbolCase.definitionPath &&
            definition.line === symbolCase.definitionLine &&
            definition.root === symbolCase.expectedRoot,
        ),
        `${params.label}: cached symbol definitions missed ${symbolCase.id}`,
      );
      assert(
        definitions.definitions.every(
          (definition) =>
            !(
              symbolCase.forbiddenDefinitionPaths?.includes(definition.path) ?? false
            ),
        ),
        `${params.label}: cached symbol definitions leaked ${symbolCase.id}`,
      );

      const overviewText = await renderRepositoryOverviewText({
        repositoryContext: context,
        query,
        focusPath: symbolCase.referencePath,
        limit: 5,
      });
      const taskContext = await createBasicContextManager({
        repositoryContext: context,
      }).buildTaskContext({
        task: query,
        focusPath: symbolCase.referencePath,
      });
      const contextCommandOverviewText = await executeContextCommand({
        workspaceRoot: params.workspaceRoot,
        query,
        focusPath: symbolCase.referencePath,
      });
      const contextCommandTaskPrompt = await executeContextCommand({
        workspaceRoot: params.workspaceRoot,
        query,
        focusPath: symbolCase.referencePath,
        taskContextPrompt: true,
      });
      assertPersistedTextPromptFocusEvidence({
        label: `${params.label}: overview`,
        text: overviewText,
        symbolCase,
      });
      assertForbiddenPathsNotInSnapshotPromptRetrievalLines({
        label: `${params.label}: overview`,
        text: overviewText,
        forbiddenPaths: getForbiddenSnapshotRetrievalPaths(symbolCase),
      });
      assertPersistedTextPromptRetrievalEvidence({
        label: `${params.label}: overview`,
        text: overviewText,
        symbolCase,
      });
      assertPersistedTextPromptFocusEvidence({
        label: `${params.label}: task context`,
        text: taskContext.prompt,
        symbolCase,
      });
      assertForbiddenPathsNotInSnapshotPromptRetrievalLines({
        label: `${params.label}: task context`,
        text: taskContext.prompt,
        forbiddenPaths: getForbiddenSnapshotRetrievalPaths(symbolCase),
      });
      assertPersistedTextPromptRetrievalEvidence({
        label: `${params.label}: task context`,
        text: taskContext.prompt,
        symbolCase,
      });
      assertPersistedTextPromptFocusEvidence({
        label: `${params.label}: context command overview`,
        text: contextCommandOverviewText,
        symbolCase,
      });
      assertForbiddenPathsNotInSnapshotPromptRetrievalLines({
        label: `${params.label}: context command overview`,
        text: contextCommandOverviewText,
        forbiddenPaths: getForbiddenSnapshotRetrievalPaths(symbolCase),
      });
      assertPersistedTextPromptRetrievalEvidence({
        label: `${params.label}: context command overview`,
        text: contextCommandOverviewText,
        symbolCase,
      });
      assertPersistedTextPromptFocusEvidence({
        label: `${params.label}: context command task prompt`,
        text: contextCommandTaskPrompt,
        symbolCase,
      });
      assertForbiddenPathsNotInSnapshotPromptRetrievalLines({
        label: `${params.label}: context command task prompt`,
        text: contextCommandTaskPrompt,
        forbiddenPaths: getForbiddenSnapshotRetrievalPaths(symbolCase),
      });
      assertPersistedTextPromptRetrievalEvidence({
        label: `${params.label}: context command task prompt`,
        text: contextCommandTaskPrompt,
        symbolCase,
      });

      const toolProjectText = await runSmokeTool({
        label: params.label,
        tool: repoProjectsTool,
        rawArgs: {
          path: symbolCase.referencePath,
          primaryOnly: true,
          refreshContext: null,
        },
        context: toolContext,
      });
      const toolSymbolsText = await runSmokeTool({
        label: params.label,
        tool: repoSymbolsTool,
        rawArgs: {
          name: symbolCase.name,
          kind: symbolCase.kind,
          family: symbolCase.family,
          root: symbolCase.expectedRoot,
          path: symbolCase.definitionPath,
          limit: 10,
          refreshContext: null,
        },
        context: toolContext,
      });
      const toolOverviewText = await runSmokeTool({
        label: params.label,
        tool: repoOverviewTool,
        rawArgs: {
          query,
          focusPath: symbolCase.referencePath,
          limit: 5,
        },
        context: toolContext,
      });
      assert(
        toolProjectText.includes("Primary owner:") &&
          toolProjectText.includes(`${symbolCase.expectedRoot} [`),
        `${params.label}: repo_projects tool missed ${symbolCase.id}`,
      );
      assert(
        toolSymbolsText.includes(`Requested symbol: ${symbolCase.name}`) &&
          toolSymbolsText.includes(
            `${symbolCase.definitionPath}:${symbolCase.definitionLine}`,
          ),
        `${params.label}: repo_symbols tool missed ${symbolCase.id}`,
      );
      assert(
        !(
          symbolCase.forbiddenDefinitionPaths?.some((path) =>
            toolSymbolsText.includes(path),
          ) ?? false
        ),
        `${params.label}: repo_symbols tool leaked ${symbolCase.id}`,
      );
      assertPersistedTextPromptFocusEvidence({
        label: `${params.label}: repo_overview tool`,
        text: toolOverviewText,
        symbolCase,
      });
      assertForbiddenPathsNotInSnapshotPromptRetrievalLines({
        label: `${params.label}: repo_overview tool`,
        text: toolOverviewText,
        forbiddenPaths: symbolCase.forbiddenDefinitionPaths,
      });
      assertPersistedTextPromptRetrievalEvidence({
        label: `${params.label}: repo_overview tool`,
        text: toolOverviewText,
        symbolCase,
      });

      const overviewFocusLines = collectFocusLines(overviewText);
      const taskContextFocusLines = collectFocusLines(taskContext.prompt);
      const contextCommandOverviewFocusLines = collectFocusLines(
        contextCommandOverviewText,
      );
      const contextCommandTaskFocusLines = collectFocusLines(
        contextCommandTaskPrompt,
      );
      const toolOverviewFocusLines = collectFocusLines(toolOverviewText);
      const toolProjectLines = collectLinesContainingAny(toolProjectText, [
        "Primary owner:",
        symbolCase.expectedRoot,
      ]);
      const toolDefinitionLines = collectLinesContainingAny(toolSymbolsText, [
        "Requested symbol:",
        symbolCase.definitionPath,
        symbolCase.referencePath,
      ]);
      consumerFocusEvidence.push(
        [
          symbolCase.id,
          `project=${projectSignals.primaryProject.root}:${projectSignals.primaryProject.family}:${projectSignals.primaryProject.rootSource}`,
          `definitions=${definitions.definitions
            .map(
              (definition) =>
                `${definition.root}:${definition.path}:${definition.line}:${definition.kind}:${definition.name}`,
            )
            .join("|")}`,
          `overview=${overviewFocusLines.join("||")}`,
          `task=${taskContextFocusLines.join("||")}`,
          `contextOverview=${contextCommandOverviewFocusLines.join("||")}`,
          `contextTask=${contextCommandTaskFocusLines.join("||")}`,
          `toolProjects=${toolProjectLines.join("||")}`,
          `toolDefinitions=${toolDefinitionLines.join("||")}`,
          `toolOverview=${toolOverviewFocusLines.join("||")}`,
        ].join("::"),
      );
    }
  }

  return {
    summaryHash,
    snapshotHash,
    totalFiles: summary.totalFiles,
    projectRoots: Object.freeze(
      summary.projects.map(
        (project) => `${project.root}:${project.family}:${project.rootSource}`,
      ),
    ),
    symbolDefinitionCount: summary.symbolDefinitions.length,
    symbolReferenceEdgeCount: summary.symbolReferenceEdges.length,
    dependencyEdgeCount: summary.edges.length,
    externalDependencyCount: summary.externalDependencyReferences.length,
    referenceEvidence: Object.freeze(referenceEvidence),
    graphEvidence: Object.freeze(graphEvidence),
    toolReferenceEvidence: Object.freeze(toolReferenceEvidence),
    toolGraphEvidence: Object.freeze(toolGraphEvidence),
    consumerFocusEvidence: Object.freeze(consumerFocusEvidence),
  };
  });
}

async function collectJavaSamePackageStaticTextEdgeSample(
  workspaceRoot: string,
): Promise<JavaSamePackageStaticTextEdgeSample> {
  const { context, summary, summaryHash, snapshotHash } =
    await rebuildAndLoadCachedSummary(workspaceRoot);

  assert(
    summary.symbolReferenceEdges.some(
      (edge) =>
        edge.source === "semantic" &&
        edge.definitionName === JAVA_SAME_PACKAGE_STATIC_READ_SYMBOL_NAME &&
        edge.definitionKind === JAVA_SAME_PACKAGE_STATIC_READ_SYMBOL_KIND &&
        edge.definitionPath ===
          "src/com/example/shared/FormatterUtil.java" &&
        edge.referencePath === JAVA_SAME_PACKAGE_STATIC_FOCUS_PATH &&
        edge.usageKind === "call" &&
        edge.resolutionKind === "qualified" &&
        edge.resolutionDetail === "FormatterUtil.read",
    ),
    "java same-package static semantic-edge fixture: summary missed FormatterUtil.read() semantic edge",
  );
  assert(
    summary.symbolReferenceEdges.some(
      (edge) =>
        edge.source === "semantic" &&
        edge.definitionName === JAVA_SAME_PACKAGE_STATIC_SIZE_SYMBOL_NAME &&
        edge.definitionKind === JAVA_SAME_PACKAGE_STATIC_SIZE_SYMBOL_KIND &&
        edge.definitionPath ===
          "src/com/example/shared/FormatterUtil.java" &&
        edge.referencePath === JAVA_SAME_PACKAGE_STATIC_FOCUS_PATH &&
        edge.usageKind === "read" &&
        edge.resolutionKind === "qualified" &&
        edge.resolutionDetail === "FormatterUtil.SIZE",
    ),
    "java same-package static semantic-edge fixture: summary missed FormatterUtil.SIZE semantic edge",
  );
  assert(
    !summary.symbolReferenceEdges.some(
      (edge) =>
        edge.source === "semantic" &&
        edge.definitionPath ===
          "src/com/example/shared/AltFormatterUtil.java" &&
        edge.referencePath === JAVA_SAME_PACKAGE_STATIC_FOCUS_PATH,
    ),
    "java same-package static semantic-edge fixture: summary leaked AltFormatterUtil semantic edge",
  );

  const readReferences = await context.getSymbolReferences({
    name: JAVA_SAME_PACKAGE_STATIC_READ_SYMBOL_NAME,
    kind: JAVA_SAME_PACKAGE_STATIC_READ_SYMBOL_KIND,
    family: "java",
    usageKind: "call",
    limit: 10,
    projectLimit: 10,
  });
  const readGraph = await context.getSymbolGraph({
    name: JAVA_SAME_PACKAGE_STATIC_READ_SYMBOL_NAME,
    kind: JAVA_SAME_PACKAGE_STATIC_READ_SYMBOL_KIND,
    family: "java",
    usageKind: "call",
    limit: 10,
    projectLimit: 10,
    edgeLimit: 10,
  });
  const sizeReferences = await context.getSymbolReferences({
    name: JAVA_SAME_PACKAGE_STATIC_SIZE_SYMBOL_NAME,
    kind: JAVA_SAME_PACKAGE_STATIC_SIZE_SYMBOL_KIND,
    family: "java",
    usageKind: "read",
    limit: 10,
    projectLimit: 10,
  });
  const sizeGraph = await context.getSymbolGraph({
    name: JAVA_SAME_PACKAGE_STATIC_SIZE_SYMBOL_NAME,
    kind: JAVA_SAME_PACKAGE_STATIC_SIZE_SYMBOL_KIND,
    family: "java",
    usageKind: "read",
    limit: 10,
    projectLimit: 10,
    edgeLimit: 10,
  });

  assert(
    readReferences.found &&
      readReferences.projects.every(
        (project) => project.root === JAVA_SAME_PACKAGE_STATIC_EXPECTED_ROOT,
      ) &&
      readReferences.definitions.length === 1 &&
      readReferences.definitions[0]?.path ===
        "src/com/example/shared/FormatterUtil.java" &&
      readReferences.files.some(
        (file) =>
          file.path === JAVA_SAME_PACKAGE_STATIC_FOCUS_PATH &&
          file.usageKinds.includes("call"),
      ),
    "java same-package static semantic-edge fixture: cached symbol references missed FormatterUtil.read()",
  );
  assert(
    readGraph.found &&
      readGraph.projects.every(
        (project) => project.root === JAVA_SAME_PACKAGE_STATIC_EXPECTED_ROOT,
      ) &&
      readGraph.definitions.length === 1 &&
      readGraph.definitions[0]?.path ===
        "src/com/example/shared/FormatterUtil.java" &&
      readGraph.edges.some(
        (edge) =>
          edge.definitionPath === "src/com/example/shared/FormatterUtil.java" &&
          edge.referencePath === JAVA_SAME_PACKAGE_STATIC_FOCUS_PATH &&
          edge.usageKind === "call" &&
          edge.source === "semantic" &&
          edge.resolutionKind === "qualified" &&
          edge.resolutionDetail === "FormatterUtil.read",
      ) &&
      readGraph.edges.every(
        (edge) =>
          edge.definitionPath !== "src/com/example/shared/AltFormatterUtil.java",
      ),
    "java same-package static semantic-edge fixture: cached symbol graph missed FormatterUtil.read()",
  );
  assert(
    sizeReferences.found &&
      sizeReferences.projects.every(
        (project) => project.root === JAVA_SAME_PACKAGE_STATIC_EXPECTED_ROOT,
      ) &&
      sizeReferences.definitions.length === 1 &&
      sizeReferences.definitions[0]?.path ===
        "src/com/example/shared/FormatterUtil.java" &&
      sizeReferences.files.some(
        (file) =>
          file.path === JAVA_SAME_PACKAGE_STATIC_FOCUS_PATH &&
          file.usageKinds.includes("read"),
      ),
    "java same-package static semantic-edge fixture: cached symbol references missed FormatterUtil.SIZE",
  );
  assert(
    sizeGraph.found &&
      sizeGraph.projects.every(
        (project) => project.root === JAVA_SAME_PACKAGE_STATIC_EXPECTED_ROOT,
      ) &&
      sizeGraph.definitions.length === 1 &&
      sizeGraph.definitions[0]?.path ===
        "src/com/example/shared/FormatterUtil.java" &&
      sizeGraph.edges.some(
        (edge) =>
          edge.definitionPath === "src/com/example/shared/FormatterUtil.java" &&
          edge.referencePath === JAVA_SAME_PACKAGE_STATIC_FOCUS_PATH &&
          edge.usageKind === "read" &&
          edge.source === "semantic" &&
          edge.resolutionKind === "qualified" &&
          edge.resolutionDetail === "FormatterUtil.SIZE",
      ) &&
      sizeGraph.edges.every(
        (edge) =>
          edge.definitionPath !== "src/com/example/shared/AltFormatterUtil.java",
      ),
    "java same-package static semantic-edge fixture: cached symbol graph missed FormatterUtil.SIZE",
  );

  const { repositoryContext: toolRepositoryContext } =
    createWorkspaceRepositoryServices({
      workspaceRoot,
    });
  const toolContext = createSmokeToolContext(
    workspaceRoot,
    toolRepositoryContext,
  );
  const toolReadSymbolReferencesText = await runSmokeTool({
    label: "java same-package static semantic-edge fixture",
    tool: repoSymbolReferencesTool,
    rawArgs: {
      name: JAVA_SAME_PACKAGE_STATIC_READ_SYMBOL_NAME,
      kind: JAVA_SAME_PACKAGE_STATIC_READ_SYMBOL_KIND,
      family: "java",
      root: null,
      path: null,
      usageKind: "call",
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolReadSymbolGraphText = await runSmokeTool({
    label: "java same-package static semantic-edge fixture",
    tool: repoSymbolGraphTool,
    rawArgs: {
      name: JAVA_SAME_PACKAGE_STATIC_READ_SYMBOL_NAME,
      kind: JAVA_SAME_PACKAGE_STATIC_READ_SYMBOL_KIND,
      family: "java",
      root: null,
      path: null,
      usageKind: "call",
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolSizeSymbolReferencesText = await runSmokeTool({
    label: "java same-package static semantic-edge fixture",
    tool: repoSymbolReferencesTool,
    rawArgs: {
      name: JAVA_SAME_PACKAGE_STATIC_SIZE_SYMBOL_NAME,
      kind: JAVA_SAME_PACKAGE_STATIC_SIZE_SYMBOL_KIND,
      family: "java",
      root: null,
      path: null,
      usageKind: "read",
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolSizeSymbolGraphText = await runSmokeTool({
    label: "java same-package static semantic-edge fixture",
    tool: repoSymbolGraphTool,
    rawArgs: {
      name: JAVA_SAME_PACKAGE_STATIC_SIZE_SYMBOL_NAME,
      kind: JAVA_SAME_PACKAGE_STATIC_SIZE_SYMBOL_KIND,
      family: "java",
      root: null,
      path: null,
      usageKind: "read",
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });

  const toolReadReferenceLines = collectLinesContainingAny(
    toolReadSymbolReferencesText,
    [
      "Requested symbol:",
      "Matched definitions:",
      "Matched files:",
      "ReportUtil.java",
      "FormatterUtil.java",
      "usage=call",
    ],
  );
  const toolReadGraphLines = collectLinesContainingAny(toolReadSymbolGraphText, [
    "Requested symbol:",
    "Matched edges:",
    "Edge sources (matched):",
    "ReportUtil.java",
    "FormatterUtil.java",
    "usage=call",
    "source=text",
  ]);
  const toolSizeReferenceLines = collectLinesContainingAny(
    toolSizeSymbolReferencesText,
    [
      "Requested symbol:",
      "Matched definitions:",
      "Matched files:",
      "ReportUtil.java",
      "FormatterUtil.java",
      "usage=read",
    ],
  );
  const toolSizeGraphLines = collectLinesContainingAny(toolSizeSymbolGraphText, [
    "Requested symbol:",
    "Matched edges:",
    "Edge sources (matched):",
    "ReportUtil.java",
    "FormatterUtil.java",
    "usage=read",
    "source=text",
  ]);

  assert(
    toolReadReferenceLines.some((line) =>
      line.includes("- src/com/example/shared/ReportUtil.java | count=1"),
    ) &&
      toolReadReferenceLines.some((line) => line.includes("usage=call")),
    "java same-package static semantic-edge fixture: repo_symbol_references tool missed FormatterUtil.read()",
  );
  assert(
    toolReadGraphLines.some((line) => line.includes("Matched edges: 1")) &&
      toolReadGraphLines.some((line) =>
        line.includes("Edge sources (matched): semantic=1, text=0"),
      ) &&
      toolReadGraphLines.some((line) =>
        line.includes("FormatterUtil.java:4:function:read") &&
        line.includes("ReportUtil.java:5:") &&
        line.includes("| usage=call | source=semantic") &&
        line.includes("resolution=qualified:FormatterUtil.read"),
      ),
    "java same-package static semantic-edge fixture: repo_symbol_graph tool missed FormatterUtil.read()",
  );
  assert(
    toolSizeReferenceLines.some((line) =>
      line.includes("- src/com/example/shared/ReportUtil.java | count=1"),
    ) &&
      toolSizeReferenceLines.some((line) => line.includes("usage=read")),
    "java same-package static semantic-edge fixture: repo_symbol_references tool missed FormatterUtil.SIZE",
  );
  assert(
    toolSizeGraphLines.some((line) => line.includes("Matched edges: 1")) &&
      toolSizeGraphLines.some((line) =>
        line.includes("Edge sources (matched): semantic=1, text=0"),
      ) &&
      toolSizeGraphLines.some((line) =>
        line.includes("FormatterUtil.java:8:variable:SIZE") &&
        line.includes("ReportUtil.java:5:") &&
        line.includes("| usage=read | source=semantic") &&
        line.includes("resolution=qualified:FormatterUtil.SIZE"),
      ),
    "java same-package static semantic-edge fixture: repo_symbol_graph tool missed FormatterUtil.SIZE",
  );

  return {
    summaryHash,
    snapshotHash,
    totalFiles: summary.totalFiles,
    projectRoots: Object.freeze(
      summary.projects.map(
        (project) => `${project.root}:${project.family}:${project.rootSource}`,
      ),
    ),
    symbolDefinitionCount: summary.symbolDefinitions.length,
    symbolReferenceEdgeCount: summary.symbolReferenceEdges.length,
    dependencyEdgeCount: summary.edges.length,
    externalDependencyCount: summary.externalDependencyReferences.length,
    readReferenceFiles: Object.freeze(
      readReferences.files.map(
        (file) => `${file.path}:${file.usageKinds.join(",")}:${file.lines.join(",")}`,
      ),
    ),
    readGraphEdges: Object.freeze(
      readGraph.edges.map(
        (edge) =>
          `${edge.definitionPath}:${edge.definitionLine}->${edge.referencePath}:${edge.referenceLine}:${edge.usageKind}:${edge.source}`,
      ),
    ),
    sizeReferenceFiles: Object.freeze(
      sizeReferences.files.map(
        (file) => `${file.path}:${file.usageKinds.join(",")}:${file.lines.join(",")}`,
      ),
    ),
    sizeGraphEdges: Object.freeze(
      sizeGraph.edges.map(
        (edge) =>
          `${edge.definitionPath}:${edge.definitionLine}->${edge.referencePath}:${edge.referenceLine}:${edge.usageKind}:${edge.source}`,
      ),
    ),
    toolReadReferenceLines: Object.freeze(toolReadReferenceLines),
    toolReadGraphLines: Object.freeze(toolReadGraphLines),
    toolSizeReferenceLines: Object.freeze(toolSizeReferenceLines),
    toolSizeGraphLines: Object.freeze(toolSizeGraphLines),
  };
}

async function collectCurrentRepositoryKnowledgeSample(
  workspaceRoot: string,
): Promise<CurrentRepositoryKnowledgeSample> {
  const { context, summary, summaryHash, snapshotHash } =
    await rebuildAndLoadCachedSummary(workspaceRoot);

  const allProjectSignals = await context.getProjectSignals({
    primaryOnly: false,
  });
  const projectSignals = await context.getProjectSignals({
    path: CURRENT_REPO_PROJECT_PATH,
    primaryOnly: true,
  });
  assert(
    projectSignals.primaryProject !== null,
    "current-repo: repo_projects returned no primary project",
  );
  const primaryProject = projectSignals.primaryProject;
  assertEqual(
    primaryProject.root,
    ".",
    "current-repo: primary project root",
  );
  assertEqual(
    primaryProject.rootSource,
    "manifest",
    "current-repo: primary project rootSource",
  );
  assert(
    primaryProject.factSources.includes("manifest"),
    "current-repo: primary project factSources missed manifest",
  );
  const projectFileCountSum = allProjectSignals.projects.reduce(
    (sum, project) => sum + project.fileCount,
    0,
  );
  assertEqual(
    projectFileCountSum,
    summary.totalFiles,
    "current-repo: summed project fileCount",
  );
  const summaryExternalDependencyPaths = summary.externalDependencyReferences
    .filter((reference) => reference.name === CURRENT_REPO_EXTERNAL_DEPENDENCY)
    .map((reference) => `${reference.path}:${reference.count}`)
    .sort();
  assert(
    summaryExternalDependencyPaths.includes(`${CURRENT_REPO_PROJECT_PATH}:1`),
    "current-repo: summary external dependency references missed commander import",
  );
  const externalDependencies = await context.getExternalDependencyReferences({
    name: CURRENT_REPO_EXTERNAL_DEPENDENCY,
    family: primaryProject.family,
    root: primaryProject.root,
    path: CURRENT_REPO_PROJECT_PATH,
    limit: 10,
    projectLimit: 10,
  });
  assertEqual(
    externalDependencies.found,
    true,
    "current-repo: repo_external_dependency should find commander for src/index.ts",
  );
  assertEqual(
    externalDependencies.normalizedName,
    CURRENT_REPO_EXTERNAL_DEPENDENCY,
    "current-repo: repo_external_dependency normalized commander incorrectly",
  );
  assert(
    externalDependencies.files.some(
      (file) => file.path === CURRENT_REPO_PROJECT_PATH && file.count === 1,
    ),
    "current-repo: repo_external_dependency missed src/index.ts",
  );
  assert(
    externalDependencies.projects.some(
      (project) => project.root === "." && project.families.includes("js-ts"),
    ),
    "current-repo: repo_external_dependency missed root project aggregation",
  );
  const retrieval = await context.retrieve({
    query: CURRENT_REPO_OVERVIEW_QUERY,
    focusPath: CURRENT_REPO_PROJECT_PATH,
    limit: 5,
  });
  assert(
    retrieval.matches.length > 0,
    "current-repo: retrieval returned no matches",
  );
  assertEqual(
    retrieval.matches[0]?.path ?? null,
    CURRENT_REPO_RETRIEVAL_TOP_PATH,
    "current-repo: retrieval top match path",
  );
  assertDeepEqual(
    retrieval.matches[0]?.reasons ?? [],
    CURRENT_REPO_RETRIEVAL_TOP_REASONS,
    "current-repo: retrieval top reasons",
  );
  const graphAwareRetrieval = await context.retrieve({
    query: CURRENT_REPO_GRAPH_RETRIEVAL_QUERY,
    focusPath: CURRENT_REPO_PROJECT_PATH,
    limit: 5,
  });
  assert(
    graphAwareRetrieval.matches.length > 0,
    "current-repo: graph-aware retrieval returned no matches",
  );
  assertEqual(
    graphAwareRetrieval.matches[0]?.path ?? null,
    CURRENT_REPO_GRAPH_RETRIEVAL_TOP_PATH,
    "current-repo: graph-aware retrieval top match path",
  );
  assert(
    (graphAwareRetrieval.matches[0]?.reasons ?? []).includes(
      CURRENT_REPO_GRAPH_RETRIEVAL_REASON,
    ),
    "current-repo: graph-aware retrieval top reasons missed focus-path dependency evidence",
  );
  const symbolDefinitions = await context.getSymbolDefinitions({
    name: CURRENT_REPO_SYMBOL_NAME,
    kind: CURRENT_REPO_SYMBOL_KIND,
    family: primaryProject.family,
    limit: 10,
  });
  assertEqual(
    symbolDefinitions.found,
    true,
    "current-repo: repo_symbols should find executeContextCommand definition",
  );
  assert(
    symbolDefinitions.definitions.some(
      (definition) =>
        definition.name === CURRENT_REPO_SYMBOL_NAME &&
        definition.kind === CURRENT_REPO_SYMBOL_KIND &&
        definition.path === CURRENT_REPO_SYMBOL_DEFINITION_PATH &&
        definition.line === CURRENT_REPO_SYMBOL_DEFINITION_LINE &&
        definition.root === ".",
    ),
    "current-repo: repo_symbols missed executeContextCommand definition",
  );
  const symbolReferences = await context.getSymbolReferences({
    name: CURRENT_REPO_SYMBOL_NAME,
    kind: CURRENT_REPO_SYMBOL_KIND,
    family: primaryProject.family,
    usageKind: CURRENT_REPO_SYMBOL_USAGE_KIND,
    limit: 10,
    projectLimit: 10,
  });
  assertEqual(
    symbolReferences.found,
    true,
    "current-repo: repo_symbol_references should find executeContextCommand imports",
  );
  assert(
    symbolReferences.files.some(
      (file) =>
        file.path === CURRENT_REPO_PROJECT_PATH &&
        file.count === 1 &&
        file.lines.includes(CURRENT_REPO_SYMBOL_REFERENCE_LINE) &&
        file.usageKinds.includes(CURRENT_REPO_SYMBOL_USAGE_KIND),
    ),
    "current-repo: repo_symbol_references missed src/index.ts import usage",
  );
  assert(
    symbolReferences.projects.some(
      (project) => project.root === "." && project.families.includes("js-ts"),
    ),
    "current-repo: repo_symbol_references missed root project aggregation",
  );
  const symbolGraph = await context.getSymbolGraph({
    name: CURRENT_REPO_SYMBOL_NAME,
    kind: CURRENT_REPO_SYMBOL_KIND,
    family: primaryProject.family,
    usageKind: CURRENT_REPO_SYMBOL_USAGE_KIND,
    limit: 10,
    projectLimit: 10,
    edgeLimit: 10,
  });
  assertEqual(
    symbolGraph.found,
    true,
    "current-repo: repo_symbol_graph should find executeContextCommand imports",
  );
  assert(
    symbolGraph.edges.some(
      (edge) =>
        edge.definitionPath === CURRENT_REPO_SYMBOL_DEFINITION_PATH &&
        edge.definitionLine === CURRENT_REPO_SYMBOL_DEFINITION_LINE &&
        edge.referencePath === CURRENT_REPO_PROJECT_PATH &&
        edge.referenceLine === CURRENT_REPO_SYMBOL_REFERENCE_LINE &&
        edge.referenceColumn === CURRENT_REPO_SYMBOL_REFERENCE_COLUMN &&
        edge.usageKind === CURRENT_REPO_SYMBOL_USAGE_KIND &&
        edge.source === "semantic",
    ),
    "current-repo: repo_symbol_graph missed src/index.ts semantic import edge",
  );
  assert(
    symbolGraph.projects.some(
      (project) => project.root === "." && project.families.includes("js-ts"),
    ),
    "current-repo: repo_symbol_graph missed root project aggregation",
  );
  const dependencyNeighborhood = await context.getDependencyNeighborhood({
    path: CURRENT_REPO_CONTEXT_COMMAND_PATH,
    direction: "both",
    depth: 1,
    limit: 10,
  });
  assert(
    dependencyNeighborhood.incoming.some(
      (item) => item.path === CURRENT_REPO_PROJECT_PATH && item.depth === 1,
    ),
    "current-repo: repo_neighbors missed index.ts incoming dependency",
  );
  assert(
    dependencyNeighborhood.outgoing.some(
      (item) =>
        item.path === CURRENT_REPO_CONTEXT_REQUEST_PATH && item.depth === 1,
    ),
    "current-repo: repo_neighbors missed contextCommandRequest.ts outgoing dependency",
  );
  const dependencyPath = await context.getDependencyPath({
    fromPath: CURRENT_REPO_PROJECT_PATH,
    toPath: CURRENT_REPO_CONTEXT_COMMAND_PATH,
    direction: "outgoing",
    maxDepth: 5,
  });
  assertEqual(
    dependencyPath.found,
    true,
    "current-repo: repo_dependency_path should find index -> contextCommandExecutor path",
  );
  assertDeepEqual(
    dependencyPath.path,
    [CURRENT_REPO_PROJECT_PATH, CURRENT_REPO_CONTEXT_COMMAND_PATH],
    "current-repo: repo_dependency_path path",
  );
  const impactReport = await context.getImpactReport({
    path: CURRENT_REPO_CONTEXT_COMMAND_PATH,
    maxDepth: 1,
    limit: 10,
    projectLimit: 10,
  });
  assertEqual(
    impactReport.found,
    true,
    "current-repo: repo_impact should find impacted files for contextCommandExecutor",
  );
  assert(
    impactReport.files.some(
      (file) => file.path === CURRENT_REPO_PROJECT_PATH && file.depth === 1,
    ),
    "current-repo: repo_impact missed index.ts impacted file",
  );
  assert(
    impactReport.projects.some(
      (project) => project.root === "." && project.families.includes("js-ts"),
    ),
    "current-repo: repo_impact missed root project aggregation",
  );
  const overviewText = await renderRepositoryOverviewText({
    repositoryContext: context,
    query: CURRENT_REPO_OVERVIEW_QUERY,
    focusPath: CURRENT_REPO_PROJECT_PATH,
  });
  const graphAwareOverviewText = await renderRepositoryOverviewText({
    repositoryContext: context,
    query: CURRENT_REPO_GRAPH_RETRIEVAL_QUERY,
    focusPath: CURRENT_REPO_PROJECT_PATH,
    limit: 5,
  });
  const overviewProjectSignalLines = collectLinesContaining(
    overviewText,
    "Project signals:",
  );
  const overviewFocusLines = collectFocusLines(overviewText);
  const overviewFocusProjectLines = collectLinesContaining(
    overviewText,
    "Focus path projects:",
  );
  assert(
    overviewProjectSignalLines.some(
      (line) =>
        line.includes("root_source=manifest") &&
        line.includes("fact_sources=manifest, config, lockfile") &&
        line.includes(`files=${primaryProject.fileCount}`) &&
        line.includes(`code=${primaryProject.codeFileCount}`),
    ),
    "current-repo: overview summary missed durable manifest project facts",
  );
  assert(
    overviewFocusProjectLines.some(
      (line) =>
        line.includes(`${CURRENT_REPO_PROJECT_PATH} -> primary: . [js/ts`) &&
        line.includes("root_source=manifest") &&
        line.includes("fact_sources=manifest, config, lockfile"),
    ),
    "current-repo: overview summary missed focus path project facts",
  );
  assertCurrentRepoPromptRetrievalEvidence({
    label: "current-repo: overview summary",
    text: overviewText,
  });
  const graphAwareOverviewRetrievalLines = collectLinesContaining(
    graphAwareOverviewText,
    CURRENT_REPO_GRAPH_RETRIEVAL_TOP_PATH,
  );
  assertCurrentRepoGraphAwarePromptRetrievalEvidence({
    label: "current-repo: graph-aware overview summary",
    text: graphAwareOverviewText,
  });
  assertCurrentRepoFocusIntegrationLines({
    label: "current-repo: overview summary",
    lines: overviewFocusLines,
  });
  const contextCommandOverviewText = await executeContextCommand({
    workspaceRoot,
    query: CURRENT_REPO_OVERVIEW_QUERY,
    focusPath: CURRENT_REPO_PROJECT_PATH,
  });
  const graphAwareContextCommandOverviewText = await executeContextCommand({
    workspaceRoot,
    query: CURRENT_REPO_GRAPH_RETRIEVAL_QUERY,
    focusPath: CURRENT_REPO_PROJECT_PATH,
  });
  const contextCommandOverviewProjectSignalLines = collectLinesContaining(
    contextCommandOverviewText,
    "Project signals:",
  );
  const contextCommandOverviewFocusLines = collectFocusLines(
    contextCommandOverviewText,
  );
  assert(
    contextCommandOverviewProjectSignalLines.some(
      (line) =>
        line.includes("root_source=manifest") &&
        line.includes("fact_sources=manifest, config, lockfile") &&
        line.includes(`files=${primaryProject.fileCount}`) &&
        line.includes(`code=${primaryProject.codeFileCount}`),
    ),
    "current-repo: context command overview missed durable manifest project facts",
  );
  assert(
    contextCommandOverviewFocusLines.some(
      (line) =>
        line.includes(`${CURRENT_REPO_PROJECT_PATH} -> primary: . [js/ts`) &&
        line.includes("root_source=manifest") &&
        line.includes("fact_sources=manifest, config, lockfile"),
    ),
    "current-repo: context command overview missed focus path project facts",
  );
  assertCurrentRepoPromptRetrievalEvidence({
    label: "current-repo: context command overview",
    text: contextCommandOverviewText,
  });
  const graphAwareContextCommandOverviewRetrievalLines = collectLinesContaining(
    graphAwareContextCommandOverviewText,
    CURRENT_REPO_GRAPH_RETRIEVAL_TOP_PATH,
  );
  assertCurrentRepoGraphAwarePromptRetrievalEvidence({
    label: "current-repo: graph-aware context command overview",
    text: graphAwareContextCommandOverviewText,
  });
  assertCurrentRepoFocusIntegrationLines({
    label: "current-repo: context command overview",
    lines: contextCommandOverviewFocusLines,
  });
  const contextCommandTaskPrompt = await executeContextCommand({
    workspaceRoot,
    query: CURRENT_REPO_OVERVIEW_QUERY,
    focusPath: CURRENT_REPO_PROJECT_PATH,
    taskContextPrompt: true,
  });
  const graphAwareContextCommandTaskPrompt = await executeContextCommand({
    workspaceRoot,
    query: CURRENT_REPO_GRAPH_RETRIEVAL_QUERY,
    focusPath: CURRENT_REPO_PROJECT_PATH,
    taskContextPrompt: true,
  });
  const contextCommandTaskProjectSignalLines = collectLinesContaining(
    contextCommandTaskPrompt,
    "Project signals:",
  );
  const contextCommandTaskFocusLines = collectFocusLines(contextCommandTaskPrompt);
  assert(
    contextCommandTaskPrompt.includes("Workspace summary"),
    "current-repo: context command task prompt missed workspace summary heading",
  );
  assert(
    contextCommandTaskPrompt.includes("Relevant files for the current task:"),
    "current-repo: context command task prompt missed retrieval heading",
  );
  assert(
    contextCommandTaskProjectSignalLines.some(
      (line) =>
        line.includes("root_source=manifest") &&
        line.includes("fact_sources=manifest, config, lockfile") &&
        line.includes(`files=${primaryProject.fileCount}`) &&
        line.includes(`code=${primaryProject.codeFileCount}`),
    ),
    "current-repo: context command task prompt missed durable manifest project facts",
  );
  assert(
    contextCommandTaskFocusLines.some(
      (line) =>
        line.includes(`${CURRENT_REPO_PROJECT_PATH} -> primary: . [js/ts`) &&
        line.includes("root_source=manifest") &&
        line.includes("fact_sources=manifest, config, lockfile"),
    ),
    "current-repo: context command task prompt missed focus path project facts",
  );
  assertCurrentRepoPromptRetrievalEvidence({
    label: "current-repo: context command task prompt",
    text: contextCommandTaskPrompt,
  });
  const graphAwareContextCommandTaskRetrievalLines = collectLinesContaining(
    graphAwareContextCommandTaskPrompt,
    CURRENT_REPO_GRAPH_RETRIEVAL_TOP_PATH,
  );
  assertCurrentRepoGraphAwarePromptRetrievalEvidence({
    label: "current-repo: graph-aware context command task prompt",
    text: graphAwareContextCommandTaskPrompt,
  });
  assertCurrentRepoFocusIntegrationLines({
    label: "current-repo: context command task prompt",
    lines: contextCommandTaskFocusLines,
  });
  const contextManager = createBasicContextManager({
    repositoryContext: context,
  });
  const taskContext = await contextManager.buildTaskContext({
    task: CURRENT_REPO_OVERVIEW_QUERY,
    focusPath: CURRENT_REPO_PROJECT_PATH,
  });
  const graphAwareTaskContext = await contextManager.buildTaskContext({
    task: CURRENT_REPO_GRAPH_RETRIEVAL_QUERY,
    focusPath: CURRENT_REPO_PROJECT_PATH,
  });
  const taskContextProjectSignalLines = collectLinesContaining(
    taskContext.prompt,
    "Project signals:",
  );
  const taskContextFocusLines = collectFocusLines(taskContext.prompt);
  assert(
    taskContext.prompt.includes("Workspace summary"),
    "current-repo: task context prompt missed workspace summary heading",
  );
  assert(
    taskContext.prompt.includes("Relevant files for the current task:"),
    "current-repo: task context prompt missed retrieval heading",
  );
  assert(
    taskContextProjectSignalLines.some(
      (line) =>
        line.includes("root_source=manifest") &&
        line.includes("fact_sources=manifest, config, lockfile") &&
        line.includes(`files=${primaryProject.fileCount}`) &&
        line.includes(`code=${primaryProject.codeFileCount}`),
    ),
    "current-repo: task context prompt missed durable manifest project facts",
  );
  assert(
    taskContextFocusLines.some(
      (line) =>
        line.includes(`${CURRENT_REPO_PROJECT_PATH} -> primary: . [js/ts`) &&
        line.includes("root_source=manifest") &&
        line.includes("fact_sources=manifest, config, lockfile"),
    ),
    "current-repo: task context prompt missed focus path project facts",
  );
  assertCurrentRepoPromptRetrievalEvidence({
    label: "current-repo: task context prompt",
    text: taskContext.prompt,
  });
  const graphAwareTaskContextRetrievalLines = collectLinesContaining(
    graphAwareTaskContext.prompt,
    CURRENT_REPO_GRAPH_RETRIEVAL_TOP_PATH,
  );
  assertCurrentRepoGraphAwarePromptRetrievalEvidence({
    label: "current-repo: graph-aware task context prompt",
    text: graphAwareTaskContext.prompt,
  });
  assertCurrentRepoFocusIntegrationLines({
    label: "current-repo: task context prompt",
    lines: taskContextFocusLines,
  });

  const { repositoryContext: toolRepositoryContext } =
    createWorkspaceRepositoryServices({
      workspaceRoot,
    });
  const toolContext = createSmokeToolContext(
    workspaceRoot,
    toolRepositoryContext,
  );
  const toolProjectsText = await runSmokeTool({
    label: "current-repo",
    tool: repoProjectsTool,
    rawArgs: {
      path: CURRENT_REPO_PROJECT_PATH,
      primaryOnly: true,
      family: null,
      root: null,
      limit: null,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolProjectLines = collectLinesContainingAny(toolProjectsText, [
    "Primary owner:",
    "- . | family=js/ts",
  ]);
  assert(
    toolProjectLines.some(
      (line) =>
        line.includes("Primary owner: . [js/ts") &&
        line.includes("root_source=manifest") &&
        line.includes("fact_sources="),
    ),
    "current-repo: repo_projects tool missed manifest-backed primary owner facts",
  );
  assert(
    toolProjectLines.some(
      (line) =>
        line.includes("- . | family=js/ts") &&
        line.includes("root_source=manifest") &&
        line.includes("files=") &&
        line.includes("code_files="),
    ),
    "current-repo: repo_projects tool missed durable manifest project facts",
  );
  const toolExternalDependencyText = await runSmokeTool({
    label: "current-repo",
    tool: repoExternalDependencyTool,
    rawArgs: {
      name: CURRENT_REPO_EXTERNAL_DEPENDENCY,
      family: primaryProject.family,
      root: primaryProject.root,
      path: CURRENT_REPO_PROJECT_PATH,
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolExternalDependencyLines = collectLinesContainingAny(
    toolExternalDependencyText,
    [
      `Requested dependency: ${CURRENT_REPO_EXTERNAL_DEPENDENCY}`,
      `Normalized dependency: ${CURRENT_REPO_EXTERNAL_DEPENDENCY}`,
      `Path filter: ${CURRENT_REPO_PROJECT_PATH}`,
      "- . | families=js/ts | files=1 | references=1",
      `- ${CURRENT_REPO_PROJECT_PATH} | count=1`,
    ],
  );
  assert(
    toolExternalDependencyLines.some((line) =>
      line.includes(`Requested dependency: ${CURRENT_REPO_EXTERNAL_DEPENDENCY}`),
    ),
    "current-repo: repo_external_dependency tool missed commander request",
  );
  assert(
    toolExternalDependencyLines.some((line) =>
      line.includes(`Normalized dependency: ${CURRENT_REPO_EXTERNAL_DEPENDENCY}`),
    ),
    "current-repo: repo_external_dependency tool missed commander normalization",
  );
  assert(
    toolExternalDependencyLines.some((line) =>
      line.includes(`Path filter: ${CURRENT_REPO_PROJECT_PATH}`),
    ),
    "current-repo: repo_external_dependency tool missed src/index.ts path filter",
  );
  assert(
    toolExternalDependencyLines.some((line) =>
      line.includes("- . | families=js/ts | files=1 | references=1"),
    ),
    "current-repo: repo_external_dependency tool missed root project aggregation",
  );
  assert(
    toolExternalDependencyLines.some((line) =>
      line.includes(`- ${CURRENT_REPO_PROJECT_PATH} | count=1`),
    ),
    "current-repo: repo_external_dependency tool missed src/index.ts",
  );
  const toolSymbolDefinitionsText = await runSmokeTool({
    label: "current-repo",
    tool: repoSymbolsTool,
    rawArgs: {
      name: CURRENT_REPO_SYMBOL_NAME,
      kind: CURRENT_REPO_SYMBOL_KIND,
      family: primaryProject.family,
      root: null,
      path: CURRENT_REPO_SYMBOL_DEFINITION_PATH,
      limit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolSymbolDefinitionLines = collectLinesContainingAny(
    toolSymbolDefinitionsText,
    [
      "Matched definitions: 1",
      `- ${CURRENT_REPO_SYMBOL_NAME} | kind=${CURRENT_REPO_SYMBOL_KIND} | path=${CURRENT_REPO_SYMBOL_DEFINITION_PATH}:${CURRENT_REPO_SYMBOL_DEFINITION_LINE}`,
    ],
  );
  assert(
    toolSymbolDefinitionLines.some((line) => line.includes("Matched definitions: 1")),
    "current-repo: repo_symbols tool missed matched definition count",
  );
  assert(
    toolSymbolDefinitionLines.some((line) =>
      line.includes(
        `- ${CURRENT_REPO_SYMBOL_NAME} | kind=${CURRENT_REPO_SYMBOL_KIND} | path=${CURRENT_REPO_SYMBOL_DEFINITION_PATH}:${CURRENT_REPO_SYMBOL_DEFINITION_LINE}`,
      ),
    ),
    "current-repo: repo_symbols tool missed executeContextCommand definition",
  );
  const toolSymbolReferencesText = await runSmokeTool({
    label: "current-repo",
    tool: repoSymbolReferencesTool,
    rawArgs: {
      name: CURRENT_REPO_SYMBOL_NAME,
      kind: CURRENT_REPO_SYMBOL_KIND,
      family: primaryProject.family,
      root: null,
      path: null,
      usageKind: CURRENT_REPO_SYMBOL_USAGE_KIND,
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolSymbolReferenceLines = collectLinesContainingAny(
    toolSymbolReferencesText,
    [
      "Matched files: 3",
      "- . | families=js/ts | files=3 | references=3",
      `- ${CURRENT_REPO_PROJECT_PATH} | count=1 | lines=${CURRENT_REPO_SYMBOL_REFERENCE_LINE} | usage=${CURRENT_REPO_SYMBOL_USAGE_KIND}`,
    ],
  );
  assert(
    toolSymbolReferenceLines.some((line) => line.includes("Matched files: 3")),
    "current-repo: repo_symbol_references tool missed matched file count",
  );
  assert(
    toolSymbolReferenceLines.some((line) =>
      line.includes("- . | families=js/ts | files=3 | references=3"),
    ),
    "current-repo: repo_symbol_references tool missed root project aggregation",
  );
  assert(
    toolSymbolReferenceLines.some((line) =>
      line.includes(
        `- ${CURRENT_REPO_PROJECT_PATH} | count=1 | lines=${CURRENT_REPO_SYMBOL_REFERENCE_LINE} | usage=${CURRENT_REPO_SYMBOL_USAGE_KIND}`,
      ),
    ),
    "current-repo: repo_symbol_references tool missed src/index.ts import usage",
  );
  const toolSymbolGraphText = await runSmokeTool({
    label: "current-repo",
    tool: repoSymbolGraphTool,
    rawArgs: {
      name: CURRENT_REPO_SYMBOL_NAME,
      kind: CURRENT_REPO_SYMBOL_KIND,
      family: primaryProject.family,
      root: null,
      path: null,
      usageKind: CURRENT_REPO_SYMBOL_USAGE_KIND,
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolSymbolGraphLines = collectLinesContainingAny(toolSymbolGraphText, [
    "Matched edges: 3",
    "Edge sources (matched): semantic=3, text=0",
    `- ${CURRENT_REPO_PROJECT_PATH} | count=1 | lines=${CURRENT_REPO_SYMBOL_REFERENCE_LINE} | usage=${CURRENT_REPO_SYMBOL_USAGE_KIND}`,
    `- ${CURRENT_REPO_SYMBOL_DEFINITION_PATH}:${CURRENT_REPO_SYMBOL_DEFINITION_LINE}:${CURRENT_REPO_SYMBOL_KIND}:${CURRENT_REPO_SYMBOL_NAME} -> ${CURRENT_REPO_PROJECT_PATH}:${CURRENT_REPO_SYMBOL_REFERENCE_LINE}:${CURRENT_REPO_SYMBOL_REFERENCE_COLUMN} | usage=${CURRENT_REPO_SYMBOL_USAGE_KIND} | source=semantic`,
  ]);
  assert(
    toolSymbolGraphLines.some((line) => line.includes("Matched edges: 3")),
    "current-repo: repo_symbol_graph tool missed matched edge count",
  );
  assert(
    toolSymbolGraphLines.some((line) =>
      line.includes("Edge sources (matched): semantic=3, text=0"),
    ),
    "current-repo: repo_symbol_graph tool missed semantic edge source summary",
  );
  assert(
    toolSymbolGraphLines.some((line) =>
      line.includes(
        `- ${CURRENT_REPO_PROJECT_PATH} | count=1 | lines=${CURRENT_REPO_SYMBOL_REFERENCE_LINE} | usage=${CURRENT_REPO_SYMBOL_USAGE_KIND}`,
      ),
    ),
    "current-repo: repo_symbol_graph tool missed src/index.ts import file",
  );
  assert(
    toolSymbolGraphLines.some((line) =>
      line.includes(
        `- ${CURRENT_REPO_SYMBOL_DEFINITION_PATH}:${CURRENT_REPO_SYMBOL_DEFINITION_LINE}:${CURRENT_REPO_SYMBOL_KIND}:${CURRENT_REPO_SYMBOL_NAME} -> ${CURRENT_REPO_PROJECT_PATH}:${CURRENT_REPO_SYMBOL_REFERENCE_LINE}:${CURRENT_REPO_SYMBOL_REFERENCE_COLUMN} | usage=${CURRENT_REPO_SYMBOL_USAGE_KIND} | source=semantic`,
      ),
    ),
    "current-repo: repo_symbol_graph tool missed src/index.ts semantic import edge",
  );
  const toolDependencyPathText = await runSmokeTool({
    label: "current-repo",
    tool: repoDependencyPathTool,
    rawArgs: {
      fromPath: CURRENT_REPO_PROJECT_PATH,
      toPath: CURRENT_REPO_CONTEXT_COMMAND_PATH,
      direction: "outgoing",
      maxDepth: 5,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolDependencyPathLines = collectLinesContainingAny(
    toolDependencyPathText,
    [
      "Found: yes",
      `${CURRENT_REPO_PROJECT_PATH} -> ${CURRENT_REPO_CONTEXT_COMMAND_PATH} (depends on)`,
    ],
  );
  assert(
    toolDependencyPathLines.some((line) => line.includes("Found: yes")),
    "current-repo: repo_dependency_path tool did not report a path",
  );
  assert(
    toolDependencyPathLines.some((line) =>
      line.includes(
        `${CURRENT_REPO_PROJECT_PATH} -> ${CURRENT_REPO_CONTEXT_COMMAND_PATH} (depends on)`,
      ),
    ),
    "current-repo: repo_dependency_path tool missed index -> contextCommandExecutor hop",
  );
  const toolNeighborsText = await runSmokeTool({
    label: "current-repo",
    tool: repoNeighborsTool,
    rawArgs: {
      path: CURRENT_REPO_CONTEXT_COMMAND_PATH,
      direction: "both",
      depth: 1,
      limit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolNeighborLines = collectLinesContainingAny(toolNeighborsText, [
    `Dependency neighborhood for: ${CURRENT_REPO_CONTEXT_COMMAND_PATH}`,
    `${CURRENT_REPO_PROJECT_PATH} (depth 1)`,
    `${CURRENT_REPO_CONTEXT_REQUEST_PATH} (depth 1)`,
  ]);
  assert(
    toolNeighborLines.some((line) =>
      line.includes(
        `Dependency neighborhood for: ${CURRENT_REPO_CONTEXT_COMMAND_PATH}`,
      ),
    ),
    "current-repo: repo_neighbors tool missed selected dependency path",
  );
  assert(
    toolNeighborLines.some((line) =>
      line.includes(`${CURRENT_REPO_PROJECT_PATH} (depth 1)`),
    ),
    "current-repo: repo_neighbors tool missed index.ts incoming dependency",
  );
  assert(
    toolNeighborLines.some((line) =>
      line.includes(`${CURRENT_REPO_CONTEXT_REQUEST_PATH} (depth 1)`),
    ),
    "current-repo: repo_neighbors tool missed contextCommandRequest.ts outgoing dependency",
  );
  const toolImpactText = await runSmokeTool({
    label: "current-repo",
    tool: repoImpactTool,
    rawArgs: {
      path: CURRENT_REPO_CONTEXT_COMMAND_PATH,
      maxDepth: 1,
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolImpactLines = collectLinesContainingAny(toolImpactText, [
    `Path: ${CURRENT_REPO_CONTEXT_COMMAND_PATH}`,
    "- . | families=js/ts",
    `- ${CURRENT_REPO_PROJECT_PATH} | depth=1`,
  ]);
  assert(
    toolImpactLines.some((line) =>
      line.includes(`Path: ${CURRENT_REPO_CONTEXT_COMMAND_PATH}`),
    ),
    "current-repo: repo_impact tool missed selected dependency path",
  );
  assert(
    toolImpactLines.some((line) => line.includes("- . | families=js/ts")),
    "current-repo: repo_impact tool missed root project aggregation",
  );
  assert(
    toolImpactLines.some((line) =>
      line.includes(`- ${CURRENT_REPO_PROJECT_PATH} | depth=1`),
    ),
    "current-repo: repo_impact tool missed index.ts impacted file",
  );
  const toolOverviewText = await runSmokeTool({
    label: "current-repo",
    tool: repoOverviewTool,
    rawArgs: {
      query: CURRENT_REPO_OVERVIEW_QUERY,
      focusPath: CURRENT_REPO_PROJECT_PATH,
      limit: null,
      refreshContext: null,
    },
    context: toolContext,
  });
  const graphAwareToolOverviewText = await runSmokeTool({
    label: "current-repo",
    tool: repoOverviewTool,
    rawArgs: {
      query: CURRENT_REPO_GRAPH_RETRIEVAL_QUERY,
      focusPath: CURRENT_REPO_PROJECT_PATH,
      limit: 5,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolOverviewProjectSignalLines = collectLinesContaining(
    toolOverviewText,
    "Project signals:",
  );
  const toolOverviewFocusLines = collectFocusLines(toolOverviewText);
  const toolOverviewFocusProjectLines = collectLinesContaining(
    toolOverviewText,
    "Focus path projects:",
  );
  assert(
    toolOverviewProjectSignalLines.some(
      (line) =>
        line.includes("root_source=manifest") &&
        line.includes("fact_sources=manifest, config, lockfile") &&
        line.includes(`files=${primaryProject.fileCount}`) &&
        line.includes(`code=${primaryProject.codeFileCount}`),
    ),
    "current-repo: repo_overview tool missed durable manifest project facts",
  );
  assert(
    toolOverviewFocusProjectLines.some(
      (line) =>
        line.includes(`${CURRENT_REPO_PROJECT_PATH} -> primary: . [js/ts`) &&
        line.includes("root_source=manifest") &&
        line.includes("fact_sources=manifest, config, lockfile"),
    ),
    "current-repo: repo_overview tool missed focus path project facts",
  );
  assertCurrentRepoPromptRetrievalEvidence({
    label: "current-repo: repo_overview tool",
    text: toolOverviewText,
  });
  const graphAwareToolOverviewRetrievalLines = collectLinesContaining(
    graphAwareToolOverviewText,
    CURRENT_REPO_GRAPH_RETRIEVAL_TOP_PATH,
  );
  assertCurrentRepoGraphAwarePromptRetrievalEvidence({
    label: "current-repo: graph-aware repo_overview tool",
    text: graphAwareToolOverviewText,
  });
  assertCurrentRepoFocusIntegrationLines({
    label: "current-repo: repo_overview tool",
    lines: toolOverviewFocusLines,
  });

  return {
    summaryHash,
    snapshotHash,
    totalFiles: summary.totalFiles,
    projectRoots: Object.freeze(
      summary.projects.map(
        (project) => `${project.root}:${project.family}:${project.rootSource}`,
      ),
    ),
    symbolDefinitionCount: summary.symbolDefinitions.length,
    symbolReferenceEdgeCount: summary.symbolReferenceEdges.length,
    dependencyEdgeCount: summary.edges.length,
    externalDependencyCount: summary.externalDependencyReferences.length,
    primaryProjectRoot: primaryProject.root,
    primaryProjectSource: primaryProject.rootSource,
    primaryProjectFactSources: Object.freeze([...primaryProject.factSources]),
    projectFileCountSum,
    primaryProjectFileCount: primaryProject.fileCount,
    primaryProjectCodeFileCount: primaryProject.codeFileCount,
    summaryExternalDependencyPaths: Object.freeze(summaryExternalDependencyPaths),
    externalDependencyPaths: Object.freeze(
      externalDependencies.files.map((file) => `${file.path}:${file.count}`),
    ),
    externalDependencyProjectRoots: Object.freeze(
      externalDependencies.projects.map(
        (project) =>
          `${project.root}:${project.families.join(",")}:${project.totalReferenceCount}`,
      ),
    ),
    retrievalPaths: Object.freeze(retrieval.matches.map((match) => match.path)),
    retrievalTopReasons: Object.freeze(retrieval.matches[0]?.reasons ?? []),
    graphAwareRetrievalPaths: Object.freeze(
      graphAwareRetrieval.matches.map((match) => match.path),
    ),
    graphAwareRetrievalTopReasons: Object.freeze(
      graphAwareRetrieval.matches[0]?.reasons ?? [],
    ),
    graphAwareOverviewRetrievalLines: Object.freeze(
      graphAwareOverviewRetrievalLines,
    ),
    graphAwareContextCommandOverviewRetrievalLines: Object.freeze(
      graphAwareContextCommandOverviewRetrievalLines,
    ),
    graphAwareContextCommandTaskRetrievalLines: Object.freeze(
      graphAwareContextCommandTaskRetrievalLines,
    ),
    graphAwareTaskContextRetrievalLines: Object.freeze(
      graphAwareTaskContextRetrievalLines,
    ),
    graphAwareToolOverviewRetrievalLines: Object.freeze(
      graphAwareToolOverviewRetrievalLines,
    ),
    symbolDefinitionEntries: Object.freeze(
      symbolDefinitions.definitions.map(
        (definition) =>
          `${definition.name}:${definition.path}:${definition.line}:${definition.root ?? "(none)"}`,
      ),
    ),
    symbolReferenceFiles: Object.freeze(
      symbolReferences.files.map(
        (file) =>
          `${file.path}:${file.count}:${file.lines.join(",")}:${file.usageKinds.join(",")}`,
      ),
    ),
    symbolGraphEdges: Object.freeze(
      symbolGraph.edges.map(
        (edge) =>
          `${edge.definitionPath}:${edge.definitionLine}->${edge.referencePath}:${edge.referenceLine}:${edge.referenceColumn}:${edge.usageKind}:${edge.source}`,
      ),
    ),
    dependencyNeighborIncomingPaths: Object.freeze(
      dependencyNeighborhood.incoming.map((item) => `${item.path}:${item.depth}`),
    ),
    dependencyNeighborOutgoingPaths: Object.freeze(
      dependencyNeighborhood.outgoing.map((item) => `${item.path}:${item.depth}`),
    ),
    dependencyPathSteps: Object.freeze(
      dependencyPath.steps.map(
        (step) => `${step.fromPath}->${step.toPath}:${step.direction}`,
      ),
    ),
    impactPaths: Object.freeze(
      impactReport.files.map((file) => `${file.path}:${file.depth}`),
    ),
    impactProjectRoots: Object.freeze(
      impactReport.projects.map(
        (project) =>
          `${project.root}:${project.families.join(",")}:${project.nearestDepth}`,
      ),
    ),
    overviewProjectSignalLines: Object.freeze(overviewProjectSignalLines),
    overviewFocusLines: Object.freeze(overviewFocusLines),
    overviewFocusProjectLines: Object.freeze(overviewFocusProjectLines),
    contextCommandOverviewProjectSignalLines: Object.freeze(
      contextCommandOverviewProjectSignalLines,
    ),
    contextCommandOverviewFocusLines: Object.freeze(
      contextCommandOverviewFocusLines,
    ),
    contextCommandTaskProjectSignalLines: Object.freeze(
      contextCommandTaskProjectSignalLines,
    ),
    contextCommandTaskFocusLines: Object.freeze(contextCommandTaskFocusLines),
    taskContextProjectSignalLines: Object.freeze(taskContextProjectSignalLines),
    taskContextFocusLines: Object.freeze(taskContextFocusLines),
    toolProjectLines: Object.freeze(toolProjectLines),
    toolExternalDependencyLines: Object.freeze(toolExternalDependencyLines),
    toolSymbolDefinitionLines: Object.freeze(toolSymbolDefinitionLines),
    toolSymbolReferenceLines: Object.freeze(toolSymbolReferenceLines),
    toolSymbolGraphLines: Object.freeze(toolSymbolGraphLines),
    toolNeighborLines: Object.freeze(toolNeighborLines),
    toolDependencyPathLines: Object.freeze(toolDependencyPathLines),
    toolImpactLines: Object.freeze(toolImpactLines),
    toolOverviewProjectSignalLines: Object.freeze(toolOverviewProjectSignalLines),
    toolOverviewFocusLines: Object.freeze(toolOverviewFocusLines),
    toolOverviewFocusProjectLines: Object.freeze(toolOverviewFocusProjectLines),
  };
}

async function collectFixtureKnowledgeSample(
  workspaceRoot: string,
): Promise<FixtureKnowledgeSample> {
  const { context, summary, summaryHash, snapshotHash } =
    await rebuildAndLoadCachedSummary(workspaceRoot);

  const projectSignals = await context.getProjectSignals({
    path: FIXTURE_CONSUMER_FILE,
    primaryOnly: true,
  });
  const externalDependencies = await context.getExternalDependencyReferences({
    name: FIXTURE_EXTERNAL_DEPENDENCY,
    limit: 10,
    projectLimit: 10,
  });
  const dependencyNeighborhood = await context.getDependencyNeighborhood({
    path: FIXTURE_BUDGET_FILE,
    direction: "both",
    depth: 1,
    limit: 10,
  });
  const dependencyPath = await context.getDependencyPath({
    fromPath: "src/index.ts",
    toPath: FIXTURE_BUDGET_FILE,
    direction: "outgoing",
    maxDepth: 5,
  });
  const impactReport = await context.getImpactReport({
    path: FIXTURE_BUDGET_FILE,
    maxDepth: 2,
    limit: 10,
    projectLimit: 10,
  });
  const importSymbolReferences = await context.getSymbolReferences({
    name: FIXTURE_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "import",
    limit: 10,
    projectLimit: 10,
  });
  const importSymbolGraph = await context.getSymbolGraph({
    name: FIXTURE_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "import",
    limit: 10,
    projectLimit: 10,
    edgeLimit: 10,
  });
  const readSymbolReferences = await context.getSymbolReferences({
    name: FIXTURE_READ_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "read",
    limit: 10,
    projectLimit: 10,
  });
  const readSymbolGraph = await context.getSymbolGraph({
    name: FIXTURE_READ_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "read",
    limit: 10,
    projectLimit: 10,
    edgeLimit: 10,
  });
  const symbolReferences = await context.getSymbolReferences({
    name: FIXTURE_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "call",
    limit: 10,
    projectLimit: 10,
  });
  const symbolGraph = await context.getSymbolGraph({
    name: FIXTURE_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "call",
    limit: 10,
    projectLimit: 10,
    edgeLimit: 10,
  });
  const exportSymbolReferences = await context.getSymbolReferences({
    name: FIXTURE_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "export",
    limit: 10,
    projectLimit: 10,
  });
  const exportSymbolGraph = await context.getSymbolGraph({
    name: FIXTURE_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "export",
    limit: 10,
    projectLimit: 10,
    edgeLimit: 10,
  });
  const defaultExportSymbolReferences = await context.getSymbolReferences({
    name: FIXTURE_DEFAULT_ORIGINAL_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "export",
    limit: 10,
    projectLimit: 10,
  });
  const defaultExportSymbolGraph = await context.getSymbolGraph({
    name: FIXTURE_DEFAULT_ORIGINAL_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "export",
    limit: 10,
    projectLimit: 10,
    edgeLimit: 10,
  });
  const typeSymbolReferences = await context.getSymbolReferences({
    name: FIXTURE_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "type",
    limit: 10,
    projectLimit: 10,
  });
  const typeSymbolGraph = await context.getSymbolGraph({
    name: FIXTURE_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "type",
    limit: 10,
    projectLimit: 10,
    edgeLimit: 10,
  });
  const extendsSymbolReferences = await context.getSymbolReferences({
    name: FIXTURE_EXTENDS_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "extends",
    limit: 10,
    projectLimit: 10,
  });
  const extendsSymbolGraph = await context.getSymbolGraph({
    name: FIXTURE_EXTENDS_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "extends",
    limit: 10,
    projectLimit: 10,
    edgeLimit: 10,
  });
  const implementsSymbolReferences = await context.getSymbolReferences({
    name: FIXTURE_IMPLEMENTS_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "implements",
    limit: 10,
    projectLimit: 10,
  });
  const implementsSymbolGraph = await context.getSymbolGraph({
    name: FIXTURE_IMPLEMENTS_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "implements",
    limit: 10,
    projectLimit: 10,
    edgeLimit: 10,
  });
  const jsxSymbolReferences = await context.getSymbolReferences({
    name: FIXTURE_JSX_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "jsx",
    limit: 10,
    projectLimit: 10,
  });
  const jsxSymbolGraph = await context.getSymbolGraph({
    name: FIXTURE_JSX_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "jsx",
    limit: 10,
    projectLimit: 10,
    edgeLimit: 10,
  });
  const newSymbolReferences = await context.getSymbolReferences({
    name: FIXTURE_NEW_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "new",
    limit: 10,
    projectLimit: 10,
  });
  const newSymbolGraph = await context.getSymbolGraph({
    name: FIXTURE_NEW_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "new",
    limit: 10,
    projectLimit: 10,
    edgeLimit: 10,
  });
  const writeSymbolReferences = await context.getSymbolReferences({
    name: FIXTURE_WRITE_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "write",
    limit: 10,
    projectLimit: 10,
  });
  const writeSymbolGraph = await context.getSymbolGraph({
    name: FIXTURE_WRITE_SYMBOL_NAME,
    family: "js-ts",
    usageKind: "write",
    limit: 10,
    projectLimit: 10,
    edgeLimit: 10,
  });
  const retrieval = await context.retrieve({
    query: "budget schema",
    focusPath: FIXTURE_CONSUMER_FILE,
    limit: 3,
  });
  const overviewText = await renderRepositoryOverviewText({
    repositoryContext: context,
    query: "budget schema",
    focusPath: FIXTURE_CONSUMER_FILE,
  });
  const contextCommandOverviewText = await executeContextCommand({
    workspaceRoot,
    query: "budget schema",
    focusPath: FIXTURE_CONSUMER_FILE,
  });
  const contextCommandTaskPrompt = await executeContextCommand({
    workspaceRoot,
    query: "budget schema",
    focusPath: FIXTURE_CONSUMER_FILE,
    taskContextPrompt: true,
  });
  const contextManager = createBasicContextManager({
    repositoryContext: context,
  });
  const taskContext = await contextManager.buildTaskContext({
    task: "budget schema",
    focusPath: FIXTURE_CONSUMER_FILE,
  });
  const { repositoryContext: toolRepositoryContext } =
    createWorkspaceRepositoryServices({
      workspaceRoot,
    });
  const toolContext = createSmokeToolContext(
    workspaceRoot,
    toolRepositoryContext,
  );
  const toolProjectsText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoProjectsTool,
    rawArgs: {
      path: FIXTURE_CONSUMER_FILE,
      primaryOnly: true,
      family: null,
      root: null,
      limit: null,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolNeighborsText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoNeighborsTool,
    rawArgs: {
      path: FIXTURE_BUDGET_FILE,
      direction: "both",
      depth: 1,
      limit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolDependencyPathText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoDependencyPathTool,
    rawArgs: {
      fromPath: "src/index.ts",
      toPath: FIXTURE_BUDGET_FILE,
      direction: "outgoing",
      maxDepth: 5,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolImpactText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoImpactTool,
    rawArgs: {
      path: FIXTURE_BUDGET_FILE,
      maxDepth: 2,
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolExternalDependencyText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoExternalDependencyTool,
    rawArgs: {
      name: FIXTURE_EXTERNAL_DEPENDENCY,
      family: null,
      root: null,
      path: null,
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolSymbolDefinitionsText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolsTool,
    rawArgs: {
      name: FIXTURE_SYMBOL_NAME,
      kind: "function",
      family: "js-ts",
      root: null,
      path: null,
      limit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolImportSymbolReferencesText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolReferencesTool,
    rawArgs: {
      name: FIXTURE_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "import",
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolImportSymbolGraphText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolGraphTool,
    rawArgs: {
      name: FIXTURE_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "import",
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolReadSymbolReferencesText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolReferencesTool,
    rawArgs: {
      name: FIXTURE_READ_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "read",
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolReadSymbolGraphText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolGraphTool,
    rawArgs: {
      name: FIXTURE_READ_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "read",
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolSymbolReferencesText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolReferencesTool,
    rawArgs: {
      name: FIXTURE_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "call",
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolSymbolGraphText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolGraphTool,
    rawArgs: {
      name: FIXTURE_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "call",
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolExportSymbolReferencesText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolReferencesTool,
    rawArgs: {
      name: FIXTURE_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "export",
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolExportSymbolGraphText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolGraphTool,
    rawArgs: {
      name: FIXTURE_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "export",
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolDefaultExportSymbolReferencesText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolReferencesTool,
    rawArgs: {
      name: FIXTURE_DEFAULT_ORIGINAL_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "export",
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolDefaultExportSymbolGraphText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolGraphTool,
    rawArgs: {
      name: FIXTURE_DEFAULT_ORIGINAL_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "export",
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolTypeSymbolReferencesText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolReferencesTool,
    rawArgs: {
      name: FIXTURE_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "type",
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolTypeSymbolGraphText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolGraphTool,
    rawArgs: {
      name: FIXTURE_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "type",
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolExtendsSymbolReferencesText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolReferencesTool,
    rawArgs: {
      name: FIXTURE_EXTENDS_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "extends",
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolExtendsSymbolGraphText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolGraphTool,
    rawArgs: {
      name: FIXTURE_EXTENDS_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "extends",
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolImplementsSymbolReferencesText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolReferencesTool,
    rawArgs: {
      name: FIXTURE_IMPLEMENTS_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "implements",
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolImplementsSymbolGraphText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolGraphTool,
    rawArgs: {
      name: FIXTURE_IMPLEMENTS_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "implements",
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolJsxSymbolReferencesText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolReferencesTool,
    rawArgs: {
      name: FIXTURE_JSX_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "jsx",
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolJsxSymbolGraphText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolGraphTool,
    rawArgs: {
      name: FIXTURE_JSX_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "jsx",
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolNewSymbolReferencesText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolReferencesTool,
    rawArgs: {
      name: FIXTURE_NEW_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "new",
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolNewSymbolGraphText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolGraphTool,
    rawArgs: {
      name: FIXTURE_NEW_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "new",
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolWriteSymbolReferencesText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolReferencesTool,
    rawArgs: {
      name: FIXTURE_WRITE_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "write",
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolWriteSymbolGraphText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoSymbolGraphTool,
    rawArgs: {
      name: FIXTURE_WRITE_SYMBOL_NAME,
      kind: null,
      family: "js-ts",
      root: null,
      path: null,
      usageKind: "write",
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolOverviewText = await runSmokeTool({
    label: "fixture workspace",
    tool: repoOverviewTool,
    rawArgs: {
      query: "budget schema",
      focusPath: FIXTURE_CONSUMER_FILE,
      limit: null,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolProjectLines = collectLinesContainingAny(toolProjectsText, [
    "Primary owner:",
    "- . | family=js/ts",
  ]);
  const toolNeighborLines = collectLinesContainingAny(toolNeighborsText, [
    "src/index.ts (depth 1)",
    `${FIXTURE_CONSUMER_FILE} (depth 1)`,
  ]);
  const toolDependencyPathLines = collectLinesContainingAny(
    toolDependencyPathText,
    ["Found: yes", "src/index.ts -> src/budget.ts (depends on)"],
  );
  const toolImpactLines = collectLinesContainingAny(toolImpactText, [
    "- . | families=js/ts | files=5 | nearest_depth=1",
    `- ${FIXTURE_NAMESPACE_EXPORT_FILE} | depth=1`,
    "- src/index.ts | depth=1",
    `- ${FIXTURE_CONSUMER_FILE} | depth=1`,
    `- ${FIXTURE_EXPORT_FILE} | depth=1`,
    `- ${FIXTURE_NAMESPACE_CONSUMER_FILE} | depth=2`,
  ]);
  const toolExternalDependencyLines = collectLinesContainingAny(
    toolExternalDependencyText,
    [
      "Normalized dependency: zod",
      "- . | families=js/ts | files=1 | references=1",
      `- ${FIXTURE_BUDGET_FILE} | count=1`,
    ],
  );
  const toolSymbolDefinitionLines = collectLinesContainingAny(
    toolSymbolDefinitionsText,
    [
      "Matched definitions: 1",
      "- buildBudget | kind=function | path=src/budget.ts:7",
    ],
  );
  const toolImportSymbolReferenceLines = collectLinesContainingAny(
    toolImportSymbolReferencesText,
    [
      "Matched files: 4",
      "- . | families=js/ts | files=4 | references=4",
      "- src/index.ts | count=1",
      `- ${FIXTURE_CONSUMER_FILE} | count=1`,
      `- ${FIXTURE_NAMESPACE_CONSUMER_FILE} | count=1`,
      `- ${FIXTURE_EXPORT_FILE} | count=1`,
    ],
  );
  const toolImportSymbolGraphLines = collectLinesContainingAny(
    toolImportSymbolGraphText,
    [
      "Matched edges: 4",
      "Edge sources (matched): semantic=4, text=0",
      `-> src/index.ts:${FIXTURE_IMPORT_REFERENCE_LINE}:`,
      `-> ${FIXTURE_CONSUMER_FILE}:${FIXTURE_IMPORT_REFERENCE_LINE}:`,
      `-> ${FIXTURE_NAMESPACE_CONSUMER_FILE}:${FIXTURE_IMPORT_REFERENCE_LINE}:`,
      `-> ${FIXTURE_EXPORT_FILE}:${FIXTURE_IMPORT_REFERENCE_LINE}:`,
    ],
  );
  const toolReadSymbolReferenceLines = collectLinesContainingAny(
    toolReadSymbolReferencesText,
    [
      "Matched files: 1",
      "- . | families=js/ts | files=1 | references=1",
      `- ${FIXTURE_EXPORT_FILE} | count=1`,
    ],
  );
  const toolReadSymbolGraphLines = collectLinesContainingAny(
    toolReadSymbolGraphText,
    [
      "Matched edges: 1",
      "Edge sources (matched): semantic=1, text=0",
      `-> ${FIXTURE_EXPORT_FILE}:${FIXTURE_READ_REFERENCE_LINE}:`,
    ],
  );
  const toolSymbolReferenceLines = collectLinesContainingAny(
    toolSymbolReferencesText,
    [
      "Matched files: 4",
      "- . | families=js/ts | files=4 | references=4",
      `- ${FIXTURE_BUDGET_FILE} | count=1`,
      "- src/index.ts | count=1",
      `- ${FIXTURE_CONSUMER_FILE} | count=1`,
      `- ${FIXTURE_NAMESPACE_CONSUMER_FILE} | count=1`,
    ],
  );
  const toolSymbolGraphLines = collectLinesContainingAny(toolSymbolGraphText, [
    "Matched edges: 4",
    "Edge sources (matched): semantic=4, text=0",
    `-> ${FIXTURE_BUDGET_FILE}:${FIXTURE_CALL_REFERENCE_LINE}:`,
    "-> src/index.ts:4:",
    `-> ${FIXTURE_CONSUMER_FILE}:3:`,
    `-> ${FIXTURE_NAMESPACE_CONSUMER_FILE}:${FIXTURE_NAMESPACE_CALL_REFERENCE_LINE}:`,
  ]);
  const toolExportSymbolReferenceLines = collectLinesContainingAny(
    toolExportSymbolReferencesText,
    [
      "Matched files: 2",
      "- . | families=js/ts | files=2 | references=2",
      `- ${FIXTURE_NAMESPACE_EXPORT_FILE} | count=1`,
      `- ${FIXTURE_EXPORT_FILE} | count=1`,
    ],
  );
  const toolExportSymbolGraphLines = collectLinesContainingAny(
    toolExportSymbolGraphText,
    [
      "Matched edges: 2",
      "Edge sources (matched): semantic=2, text=0",
      `-> ${FIXTURE_NAMESPACE_EXPORT_FILE}:${FIXTURE_NAMESPACE_EXPORT_REFERENCE_LINE}:`,
      `-> ${FIXTURE_EXPORT_FILE}:${FIXTURE_EXPORT_REFERENCE_LINE}:`,
    ],
  );
  const toolDefaultExportSymbolReferenceLines = collectLinesContainingAny(
    toolDefaultExportSymbolReferencesText,
    [
      "Matched files: 1",
      "- . | families=js/ts | files=1 | references=1",
      `- ${FIXTURE_DEFAULT_EXPORT_FILE} | count=1`,
    ],
  );
  const toolDefaultExportSymbolGraphLines = collectLinesContainingAny(
    toolDefaultExportSymbolGraphText,
    [
      "Matched edges: 1",
      "Edge sources (matched): semantic=1, text=0",
      `-> ${FIXTURE_DEFAULT_EXPORT_FILE}:${FIXTURE_DEFAULT_EXPORT_REFERENCE_LINE}:`,
    ],
  );
  const toolTypeSymbolReferenceLines = collectLinesContainingAny(
    toolTypeSymbolReferencesText,
    [
      "Matched files: 1",
      "- . | families=js/ts | files=1 | references=1",
      `- ${FIXTURE_EXPORT_FILE} | count=1`,
    ],
  );
  const toolTypeSymbolGraphLines = collectLinesContainingAny(
    toolTypeSymbolGraphText,
    [
      "Matched edges: 1",
      "Edge sources (matched): semantic=1, text=0",
      `-> ${FIXTURE_EXPORT_FILE}:${FIXTURE_TYPE_REFERENCE_LINE}:`,
    ],
  );
  const toolExtendsSymbolReferenceLines = collectLinesContainingAny(
    toolExtendsSymbolReferencesText,
    [
      "Matched files: 1",
      "- . | families=js/ts | files=1 | references=1",
      `- ${FIXTURE_EXPORT_FILE} | count=1`,
    ],
  );
  const toolExtendsSymbolGraphLines = collectLinesContainingAny(
    toolExtendsSymbolGraphText,
    [
      "Matched edges: 1",
      "Edge sources (matched): semantic=1, text=0",
      `-> ${FIXTURE_EXPORT_FILE}:${FIXTURE_EXTENDS_REFERENCE_LINE}:`,
    ],
  );
  const toolImplementsSymbolReferenceLines = collectLinesContainingAny(
    toolImplementsSymbolReferencesText,
    [
      "Matched files: 1",
      "- . | families=js/ts | files=1 | references=1",
      `- ${FIXTURE_EXPORT_FILE} | count=1`,
    ],
  );
  const toolImplementsSymbolGraphLines = collectLinesContainingAny(
    toolImplementsSymbolGraphText,
    [
      "Matched edges: 1",
      "Edge sources (matched): semantic=1, text=0",
      `-> ${FIXTURE_EXPORT_FILE}:${FIXTURE_IMPLEMENTS_REFERENCE_LINE}:`,
    ],
  );
  const toolJsxSymbolReferenceLines = collectLinesContainingAny(
    toolJsxSymbolReferencesText,
    [
      "Matched files: 1",
      "- . | families=js/ts | files=1 | references=1",
      `- ${FIXTURE_JSX_FILE} | count=1`,
    ],
  );
  const toolJsxSymbolGraphLines = collectLinesContainingAny(
    toolJsxSymbolGraphText,
    [
      "Matched edges: 1",
      "Edge sources (matched): semantic=1, text=0",
      `-> ${FIXTURE_JSX_FILE}:${FIXTURE_JSX_REFERENCE_LINE}:`,
    ],
  );
  const toolNewSymbolReferenceLines = collectLinesContainingAny(
    toolNewSymbolReferencesText,
    [
      "Matched files: 2",
      "- . | families=js/ts | files=2 | references=2",
      `- ${FIXTURE_DEFAULT_CONSUMER_FILE} | count=1`,
      `- ${FIXTURE_EXPORT_FILE} | count=1`,
    ],
  );
  const toolNewSymbolGraphLines = collectLinesContainingAny(
    toolNewSymbolGraphText,
    [
      "Matched edges: 2",
      "Edge sources (matched): semantic=2, text=0",
      `-> ${FIXTURE_DEFAULT_CONSUMER_FILE}:${FIXTURE_DEFAULT_NEW_REFERENCE_LINE}:`,
      `-> ${FIXTURE_EXPORT_FILE}:${FIXTURE_NEW_REFERENCE_LINE}:`,
    ],
  );
  const toolWriteSymbolReferenceLines = collectLinesContainingAny(
    toolWriteSymbolReferencesText,
    [
      "Matched files: 1",
      "- . | families=js/ts | files=1 | references=1",
      `- ${FIXTURE_BUDGET_FILE} | count=1`,
    ],
  );
  const toolWriteSymbolGraphLines = collectLinesContainingAny(
    toolWriteSymbolGraphText,
    [
      "Matched edges: 1",
      "Edge sources (matched): semantic=1, text=0",
      `-> ${FIXTURE_BUDGET_FILE}:${FIXTURE_WRITE_SYMBOL_ASSIGNMENT_LINE}:`,
    ],
  );

  assert(
    projectSignals.primaryProject !== null,
    "fixture workspace: repo_projects returned no primary project",
  );
  assertEqual(
    projectSignals.primaryProject.root,
    ".",
    "fixture workspace: primary project root",
  );
  assertEqual(
    projectSignals.primaryProject.rootSource,
    "manifest",
    "fixture workspace: primary project rootSource",
  );
  assert(
    summary.projects.some(
      (project) =>
        project.root === "." &&
        project.family === "js-ts" &&
        project.rootSource === "manifest",
    ),
    "fixture workspace: summary missing manifest-backed js-ts project root",
  );
  assert(
    summary.projects.some(
      (project) =>
        project.root === "services/pyapi" &&
        project.family === "python" &&
        project.rootSource === "manifest",
    ),
    "fixture workspace: summary missing manifest-backed python project root",
  );
  const summaryExternalDependencyPaths = summary.externalDependencyReferences
    .filter((reference) => reference.name === FIXTURE_EXTERNAL_DEPENDENCY)
    .map((reference) => `${reference.path}:${reference.count}`)
    .sort();
  assert(
    summaryExternalDependencyPaths.includes(`${FIXTURE_BUDGET_FILE}:1`),
    "fixture workspace: summary external dependency references missed zod import",
  );
  assert(
    externalDependencies.files.some((file) => file.path === FIXTURE_BUDGET_FILE),
    "fixture workspace: repo_external_dependency missed budget.ts",
  );
  assert(
    dependencyNeighborhood.incoming.some(
      (neighbor) => neighbor.path === "src/index.ts" && neighbor.depth === 1,
    ),
    "fixture workspace: repo_neighbors missed src/index.ts incoming dependency",
  );
  assert(
    dependencyNeighborhood.incoming.some(
      (neighbor) => neighbor.path === FIXTURE_CONSUMER_FILE && neighbor.depth === 1,
    ),
    "fixture workspace: repo_neighbors missed consumer.ts incoming dependency",
  );
  assertEqual(
    dependencyPath.found,
    true,
    "fixture workspace: repo_dependency_path should find index -> budget path",
  );
  assertDeepEqual(
    dependencyPath.path,
    ["src/index.ts", FIXTURE_BUDGET_FILE],
    "fixture workspace: repo_dependency_path path",
  );
  assert(
    impactReport.files.some(
      (file) => file.path === "src/index.ts" && file.depth === 1,
    ),
    "fixture workspace: repo_impact missed src/index.ts",
  );
  assert(
    impactReport.files.some(
      (file) => file.path === FIXTURE_CONSUMER_FILE && file.depth === 1,
    ),
    "fixture workspace: repo_impact missed consumer.ts",
  );
  assert(
    impactReport.files.some(
      (file) => file.path === FIXTURE_EXPORT_FILE && file.depth === 1,
    ),
    "fixture workspace: repo_impact missed public.ts",
  );
  assert(
    impactReport.projects.some((project) => project.root === "."),
    "fixture workspace: repo_impact missed root project aggregation",
  );
  assert(
    importSymbolReferences.found,
    "fixture workspace: import symbol references not found",
  );
  assert(
    importSymbolReferences.definitions.every((definition) => definition.root === "."),
    "fixture workspace: import symbol references definition roots diverged",
  );
  assert(
    importSymbolReferences.files.some(
      (file) =>
        file.path === "src/index.ts" && file.usageKinds.includes("import"),
    ),
    "fixture workspace: import symbol references missed src/index.ts import usage",
  );
  assert(
    importSymbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_CONSUMER_FILE &&
        file.usageKinds.includes("import"),
    ),
    "fixture workspace: import symbol references missed consumer.ts import usage",
  );
  assert(
    importSymbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_NAMESPACE_CONSUMER_FILE &&
        file.usageKinds.includes("import"),
    ),
    "fixture workspace: import symbol references missed ns-consumer.ts import usage",
  );
  assert(
    importSymbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_EXPORT_FILE && file.usageKinds.includes("import"),
    ),
    "fixture workspace: import symbol references missed public.ts import usage",
  );
  assert(importSymbolGraph.found, "fixture workspace: import symbol graph not found");
  assert(
    importSymbolGraph.definitions.every((definition) => definition.root === "."),
    "fixture workspace: import symbol graph definition roots diverged",
  );
  assert(
    importSymbolGraph.edges.some(
      (edge) =>
        edge.referencePath === "src/index.ts" &&
        edge.referenceLine === FIXTURE_IMPORT_REFERENCE_LINE &&
        edge.usageKind === "import" &&
        edge.source === "semantic",
    ),
    "fixture workspace: import symbol graph missed src/index.ts semantic import edge",
  );
  assert(
    importSymbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_CONSUMER_FILE &&
        edge.referenceLine === FIXTURE_IMPORT_REFERENCE_LINE &&
        edge.usageKind === "import" &&
        edge.source === "semantic",
    ),
    "fixture workspace: import symbol graph missed consumer.ts semantic import edge",
  );
  assert(
    importSymbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_NAMESPACE_CONSUMER_FILE &&
        edge.referenceLine === FIXTURE_IMPORT_REFERENCE_LINE &&
        edge.usageKind === "import" &&
        edge.source === "semantic",
    ),
    "fixture workspace: import symbol graph missed ns-consumer.ts semantic import edge",
  );
  assert(
    importSymbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_EXPORT_FILE &&
        edge.referenceLine === FIXTURE_IMPORT_REFERENCE_LINE &&
        edge.usageKind === "import" &&
        edge.source === "semantic",
    ),
    "fixture workspace: import symbol graph missed public.ts semantic import edge",
  );
  assert(
    readSymbolReferences.found,
    "fixture workspace: read symbol references not found",
  );
  assert(
    readSymbolReferences.definitions.every((definition) => definition.root === "."),
    "fixture workspace: read symbol references definition roots diverged",
  );
  assert(
    readSymbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_EXPORT_FILE && file.usageKinds.includes("read"),
    ),
    "fixture workspace: read symbol references missed public.ts read usage",
  );
  assert(readSymbolGraph.found, "fixture workspace: read symbol graph not found");
  assert(
    readSymbolGraph.definitions.every((definition) => definition.root === "."),
    "fixture workspace: read symbol graph definition roots diverged",
  );
  assert(
    readSymbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_EXPORT_FILE &&
        edge.referenceLine === FIXTURE_READ_REFERENCE_LINE &&
        edge.usageKind === "read" &&
        edge.source === "semantic",
    ),
    "fixture workspace: read symbol graph missed public.ts semantic read edge",
  );
  assert(symbolReferences.found, "fixture workspace: symbol references not found");
  assert(
    symbolReferences.definitions.every((definition) => definition.root === "."),
    "fixture workspace: symbol references definition roots diverged",
  );
  assert(
    symbolReferences.files.some(
      (file) =>
        file.path === "src/index.ts" && file.usageKinds.includes("call"),
    ),
    "fixture workspace: symbol references missed src/index.ts call usage",
  );
  assert(
    symbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_CONSUMER_FILE && file.usageKinds.includes("call"),
    ),
    "fixture workspace: symbol references missed consumer.ts call usage",
  );
  assert(
    symbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_NAMESPACE_CONSUMER_FILE &&
        file.usageKinds.includes("call"),
    ),
    "fixture workspace: symbol references missed ns-consumer.ts call usage",
  );
  assert(symbolGraph.found, "fixture workspace: symbol graph not found");
  assert(
    symbolGraph.definitions.every((definition) => definition.root === "."),
    "fixture workspace: symbol graph definition roots diverged",
  );
  assert(
    symbolGraph.edges.some(
      (edge) =>
        edge.referencePath === "src/index.ts" && edge.usageKind === "call",
    ),
    "fixture workspace: symbol graph missed src/index.ts call edge",
  );
  assert(
    symbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_CONSUMER_FILE &&
        edge.usageKind === "call",
    ),
    "fixture workspace: symbol graph missed consumer.ts call edge",
  );
  assert(
    symbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_NAMESPACE_CONSUMER_FILE &&
        edge.referenceLine === FIXTURE_NAMESPACE_CALL_REFERENCE_LINE &&
        edge.usageKind === "call" &&
        edge.source === "semantic",
    ),
    "fixture workspace: symbol graph missed ns-consumer.ts call edge",
  );
  assert(
    exportSymbolReferences.found,
    "fixture workspace: export symbol references not found",
  );
  assert(
    exportSymbolReferences.definitions.every(
      (definition) => definition.root === ".",
    ),
    "fixture workspace: export symbol references definition roots diverged",
  );
  assert(
    exportSymbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_NAMESPACE_EXPORT_FILE &&
        file.usageKinds.includes("export"),
    ),
    "fixture workspace: export symbol references missed api.ts export usage",
  );
  assert(
    exportSymbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_EXPORT_FILE && file.usageKinds.includes("export"),
    ),
    "fixture workspace: export symbol references missed public.ts export usage",
  );
  assert(exportSymbolGraph.found, "fixture workspace: export symbol graph not found");
  assert(
    exportSymbolGraph.definitions.every((definition) => definition.root === "."),
    "fixture workspace: export symbol graph definition roots diverged",
  );
  assert(
    exportSymbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_NAMESPACE_EXPORT_FILE &&
        edge.referenceLine === FIXTURE_NAMESPACE_EXPORT_REFERENCE_LINE &&
        edge.usageKind === "export" &&
        edge.source === "semantic",
    ),
    "fixture workspace: export symbol graph missed api.ts semantic export edge",
  );
  assert(
    exportSymbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_EXPORT_FILE &&
        edge.referenceLine === FIXTURE_EXPORT_REFERENCE_LINE &&
        edge.usageKind === "export" &&
        edge.source === "semantic",
    ),
    "fixture workspace: export symbol graph missed semantic export edge",
  );
  assert(
    defaultExportSymbolReferences.found,
    "fixture workspace: default export symbol references not found",
  );
  assert(
    defaultExportSymbolReferences.definitions.every(
      (definition) => definition.root === ".",
    ),
    "fixture workspace: default export symbol references definition roots diverged",
  );
  assert(
    defaultExportSymbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_DEFAULT_EXPORT_FILE &&
        file.usageKinds.includes("export"),
    ),
    "fixture workspace: default export symbol references missed defaultPublic.ts export usage",
  );
  assert(
    defaultExportSymbolGraph.found,
    "fixture workspace: default export symbol graph not found",
  );
  assert(
    defaultExportSymbolGraph.definitions.every(
      (definition) => definition.root === ".",
    ),
    "fixture workspace: default export symbol graph definition roots diverged",
  );
  assert(
    defaultExportSymbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_DEFAULT_EXPORT_FILE &&
        edge.referenceLine === FIXTURE_DEFAULT_EXPORT_REFERENCE_LINE &&
        edge.usageKind === "export" &&
        edge.source === "semantic",
    ),
    "fixture workspace: default export symbol graph missed defaultPublic.ts semantic export edge",
  );
  assert(
    typeSymbolReferences.found,
    "fixture workspace: type symbol references not found",
  );
  assert(
    typeSymbolReferences.definitions.every((definition) => definition.root === "."),
    "fixture workspace: type symbol references definition roots diverged",
  );
  assert(
    typeSymbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_EXPORT_FILE && file.usageKinds.includes("type"),
    ),
    "fixture workspace: type symbol references missed public.ts type usage",
  );
  assert(typeSymbolGraph.found, "fixture workspace: type symbol graph not found");
  assert(
    typeSymbolGraph.definitions.every((definition) => definition.root === "."),
    "fixture workspace: type symbol graph definition roots diverged",
  );
  assert(
    typeSymbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_EXPORT_FILE &&
        edge.referenceLine === FIXTURE_TYPE_REFERENCE_LINE &&
        edge.usageKind === "type" &&
        edge.source === "semantic",
    ),
    "fixture workspace: type symbol graph missed semantic type edge",
  );
  assert(
    extendsSymbolReferences.found,
    "fixture workspace: extends symbol references not found",
  );
  assert(
    extendsSymbolReferences.definitions.every(
      (definition) => definition.root === ".",
    ),
    "fixture workspace: extends symbol references definition roots diverged",
  );
  assert(
    extendsSymbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_EXPORT_FILE && file.usageKinds.includes("extends"),
    ),
    "fixture workspace: extends symbol references missed public.ts extends usage",
  );
  assert(
    extendsSymbolGraph.found,
    "fixture workspace: extends symbol graph not found",
  );
  assert(
    extendsSymbolGraph.definitions.every((definition) => definition.root === "."),
    "fixture workspace: extends symbol graph definition roots diverged",
  );
  assert(
    extendsSymbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_EXPORT_FILE &&
        edge.referenceLine === FIXTURE_EXTENDS_REFERENCE_LINE &&
        edge.usageKind === "extends" &&
        edge.source === "semantic",
    ),
    "fixture workspace: extends symbol graph missed semantic extends edge",
  );
  assert(
    implementsSymbolReferences.found,
    "fixture workspace: implements symbol references not found",
  );
  assert(
    implementsSymbolReferences.definitions.every(
      (definition) => definition.root === ".",
    ),
    "fixture workspace: implements symbol references definition roots diverged",
  );
  assert(
    implementsSymbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_EXPORT_FILE &&
        file.usageKinds.includes("implements"),
    ),
    "fixture workspace: implements symbol references missed public.ts implements usage",
  );
  assert(
    implementsSymbolGraph.found,
    "fixture workspace: implements symbol graph not found",
  );
  assert(
    implementsSymbolGraph.definitions.every(
      (definition) => definition.root === ".",
    ),
    "fixture workspace: implements symbol graph definition roots diverged",
  );
  assert(
    implementsSymbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_EXPORT_FILE &&
        edge.referenceLine === FIXTURE_IMPLEMENTS_REFERENCE_LINE &&
        edge.usageKind === "implements" &&
        edge.source === "semantic",
    ),
    "fixture workspace: implements symbol graph missed semantic implements edge",
  );
  assert(
    jsxSymbolReferences.found,
    "fixture workspace: jsx symbol references not found",
  );
  assert(
    jsxSymbolReferences.definitions.every((definition) => definition.root === "."),
    "fixture workspace: jsx symbol references definition roots diverged",
  );
  assert(
    jsxSymbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_JSX_FILE && file.usageKinds.includes("jsx"),
    ),
    "fixture workspace: jsx symbol references missed view.tsx jsx usage",
  );
  assert(jsxSymbolGraph.found, "fixture workspace: jsx symbol graph not found");
  assert(
    jsxSymbolGraph.definitions.every((definition) => definition.root === "."),
    "fixture workspace: jsx symbol graph definition roots diverged",
  );
  assert(
    jsxSymbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_JSX_FILE &&
        edge.referenceLine === FIXTURE_JSX_REFERENCE_LINE &&
        edge.usageKind === "jsx" &&
        edge.source === "semantic",
    ),
    "fixture workspace: jsx symbol graph missed semantic jsx edge",
  );
  assert(
    newSymbolReferences.found,
    "fixture workspace: new symbol references not found",
  );
  assert(
    newSymbolReferences.definitions.every((definition) => definition.root === "."),
    "fixture workspace: new symbol references definition roots diverged",
  );
  assert(
    newSymbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_EXPORT_FILE && file.usageKinds.includes("new"),
    ),
    "fixture workspace: new symbol references missed public.ts new usage",
  );
  assert(
    newSymbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_DEFAULT_CONSUMER_FILE &&
        file.usageKinds.includes("new"),
    ),
    "fixture workspace: new symbol references missed defaultConsumer.ts new usage",
  );
  assert(newSymbolGraph.found, "fixture workspace: new symbol graph not found");
  assert(
    newSymbolGraph.definitions.every((definition) => definition.root === "."),
    "fixture workspace: new symbol graph definition roots diverged",
  );
  assert(
    newSymbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_EXPORT_FILE &&
        edge.referenceLine === FIXTURE_NEW_REFERENCE_LINE &&
        edge.usageKind === "new" &&
        edge.source === "semantic",
    ),
    "fixture workspace: new symbol graph missed semantic new edge",
  );
  assert(
    newSymbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_DEFAULT_CONSUMER_FILE &&
        edge.referenceLine === FIXTURE_DEFAULT_NEW_REFERENCE_LINE &&
        edge.usageKind === "new" &&
        edge.source === "semantic",
    ),
    "fixture workspace: new symbol graph missed defaultConsumer.ts semantic new edge",
  );
  assert(
    writeSymbolReferences.found,
    "fixture workspace: write symbol references not found",
  );
  assert(
    writeSymbolReferences.definitions.every(
      (definition) => definition.root === ".",
    ),
    "fixture workspace: write symbol references definition roots diverged",
  );
  assert(
    writeSymbolReferences.files.some(
      (file) =>
        file.path === FIXTURE_BUDGET_FILE && file.usageKinds.includes("write"),
    ),
    "fixture workspace: write symbol references missed budget.ts write usage",
  );
  assert(writeSymbolGraph.found, "fixture workspace: write symbol graph not found");
  assert(
    writeSymbolGraph.definitions.every((definition) => definition.root === "."),
    "fixture workspace: write symbol graph definition roots diverged",
  );
  assert(
    writeSymbolGraph.edges.some(
      (edge) =>
        edge.referencePath === FIXTURE_BUDGET_FILE &&
        edge.referenceLine === FIXTURE_WRITE_SYMBOL_ASSIGNMENT_LINE &&
        edge.usageKind === "write" &&
        edge.source === "semantic",
    ),
    "fixture workspace: write symbol graph missed semantic write edge",
  );
  assert(
    retrieval.matches.length > 0,
    "fixture workspace: retrieval returned no matches",
  );
  assertEqual(
    retrieval.matches[0]?.path ?? null,
    FIXTURE_BUDGET_FILE,
    "fixture workspace: retrieval top match path",
  );
  const overviewFocusLines = collectFocusLines(overviewText);
  const overviewProjectSignalLines = collectLinesContaining(
    overviewText,
    "Project signals:",
  );
  assert(
    overviewProjectSignalLines.some((line) => line.includes("root_source=manifest")),
    "fixture workspace: overview summary missed durable root_source fact",
  );
  assert(
    overviewProjectSignalLines.some((line) => line.includes("fact_sources=manifest")),
    "fixture workspace: overview summary missed durable fact_sources fact",
  );
  assert(
    overviewProjectSignalLines.some((line) => line.includes("files=")),
    "fixture workspace: overview summary missed durable fileCount fact",
  );
  assert(
    overviewProjectSignalLines.some((line) => line.includes("code=")),
    "fixture workspace: overview summary missed durable codeFileCount fact",
  );
  assert(
    overviewFocusLines.some((line) => line.includes("Focus path projects:")),
    "fixture workspace: overview text missed focus path projects",
  );
  assert(
    overviewFocusLines.some((line) => line.includes("root_source=manifest")),
    "fixture workspace: overview text missed durable root_source fact",
  );
  assert(
    overviewFocusLines.some((line) => line.includes("fact_sources=manifest")),
    "fixture workspace: overview text missed durable fact_sources fact",
  );
  assert(
    overviewFocusLines.some((line) => line.includes("Focus path neighbors:")),
    "fixture workspace: overview text missed focus path neighbors",
  );
  assert(
    overviewFocusLines.some((line) => line.includes("Focus path top match path:")),
    "fixture workspace: overview text missed focus dependency path",
  );
  assert(
    overviewFocusLines.some((line) => line.includes("Focus path impact:")),
    "fixture workspace: overview text missed focus impact",
  );
  assert(
    overviewFocusLines.some((line) => line.includes(FIXTURE_BUDGET_FILE)),
    "fixture workspace: overview text missed budget.ts focus evidence",
  );
  const contextCommandOverviewProjectSignalLines = collectLinesContaining(
    contextCommandOverviewText,
    "Project signals:",
  );
  assert(
    contextCommandOverviewProjectSignalLines.some((line) =>
      line.includes("root_source=manifest"),
    ),
    "fixture workspace: context command overview missed durable root_source fact",
  );
  assert(
    contextCommandOverviewProjectSignalLines.some((line) =>
      line.includes("files="),
    ),
    "fixture workspace: context command overview missed durable fileCount fact",
  );
  const contextCommandOverviewFocusLines = collectFocusLines(
    contextCommandOverviewText,
  );
  assert(
    contextCommandOverviewFocusLines.some((line) =>
      line.includes("Focus path projects:"),
    ),
    "fixture workspace: context command overview missed focus path projects",
  );
  assert(
    contextCommandOverviewFocusLines.some((line) =>
      line.includes("root_source=manifest"),
    ),
    "fixture workspace: context command overview missed focus root_source fact",
  );
  const taskContextFocusLines = collectFocusLines(taskContext.prompt);
  const taskContextProjectSignalLines = collectLinesContaining(
    taskContext.prompt,
    "Project signals:",
  );
  assert(
    taskContextProjectSignalLines.some((line) =>
      line.includes("root_source=manifest"),
    ),
    "fixture workspace: task context summary missed durable root_source fact",
  );
  assert(
    taskContextProjectSignalLines.some((line) =>
      line.includes("fact_sources=manifest"),
    ),
    "fixture workspace: task context summary missed durable fact_sources fact",
  );
  assert(
    taskContextProjectSignalLines.some((line) => line.includes("files=")),
    "fixture workspace: task context summary missed durable fileCount fact",
  );
  assert(
    taskContextProjectSignalLines.some((line) => line.includes("code=")),
    "fixture workspace: task context summary missed durable codeFileCount fact",
  );
  assert(
    taskContext.prompt.includes("Workspace summary"),
    "fixture workspace: task context prompt missed workspace summary heading",
  );
  assert(
    taskContext.prompt.includes("Relevant files for the current task:"),
    "fixture workspace: task context prompt missed retrieval heading",
  );
  assert(
    taskContextFocusLines.some((line) => line.includes("Focus path projects:")),
    "fixture workspace: task context prompt missed focus path projects",
  );
  assert(
    taskContextFocusLines.some((line) => line.includes("root_source=manifest")),
    "fixture workspace: task context prompt missed durable root_source fact",
  );
  assert(
    taskContextFocusLines.some((line) => line.includes("fact_sources=manifest")),
    "fixture workspace: task context prompt missed durable fact_sources fact",
  );
  assert(
    taskContextFocusLines.some((line) => line.includes("Focus path neighbors:")),
    "fixture workspace: task context prompt missed focus path neighbors",
  );
  assert(
    taskContextFocusLines.some((line) => line.includes("Focus path top match path:")),
    "fixture workspace: task context prompt missed focus dependency path",
  );
  assert(
    taskContextFocusLines.some((line) => line.includes("Focus path impact:")),
    "fixture workspace: task context prompt missed focus impact",
  );
  assert(
    taskContext.prompt.includes(FIXTURE_BUDGET_FILE),
    "fixture workspace: task context prompt missed budget.ts retrieval evidence",
  );
  const contextCommandTaskProjectSignalLines = collectLinesContaining(
    contextCommandTaskPrompt,
    "Project signals:",
  );
  assert(
    contextCommandTaskProjectSignalLines.some((line) =>
      line.includes("root_source=manifest"),
    ),
    "fixture workspace: context command task prompt missed durable root_source fact",
  );
  assert(
    contextCommandTaskProjectSignalLines.some((line) => line.includes("files=")),
    "fixture workspace: context command task prompt missed durable fileCount fact",
  );
  const contextCommandTaskFocusLines = collectFocusLines(
    contextCommandTaskPrompt,
  );
  assert(
    contextCommandTaskFocusLines.some((line) =>
      line.includes("Focus path projects:"),
    ),
    "fixture workspace: context command task prompt missed focus path projects",
  );
  assert(
    contextCommandTaskFocusLines.some((line) =>
      line.includes("root_source=manifest"),
    ),
    "fixture workspace: context command task prompt missed focus root_source fact",
  );
  assert(
    toolProjectLines.some(
      (line) =>
        line.includes("Primary owner: . [js/ts") &&
        line.includes("root_source=manifest") &&
        line.includes("fact_sources=manifest"),
    ),
    "fixture workspace: repo_projects tool missed manifest-backed primary owner facts",
  );
  assert(
    toolProjectLines.some(
      (line) =>
        line.includes("- . | family=js/ts") &&
        line.includes("root_source=manifest") &&
        line.includes("fact_sources=manifest"),
    ),
    "fixture workspace: repo_projects tool missed durable manifest project facts",
  );
  assert(
    toolNeighborLines.some((line) => line.includes("src/index.ts (depth 1)")),
    "fixture workspace: repo_neighbors tool missed src/index.ts incoming dependency",
  );
  assert(
    toolNeighborLines.some((line) => line.includes(`${FIXTURE_CONSUMER_FILE} (depth 1)`)),
    "fixture workspace: repo_neighbors tool missed consumer.ts incoming dependency",
  );
  assert(
    toolDependencyPathLines.some((line) => line.includes("Found: yes")),
    "fixture workspace: repo_dependency_path tool did not report a path",
  );
  assert(
    toolDependencyPathLines.some((line) =>
      line.includes("src/index.ts -> src/budget.ts (depends on)"),
    ),
    "fixture workspace: repo_dependency_path tool missed index -> budget hop",
  );
  assert(
    toolImpactLines.some((line) => line.includes("- . | families=js/ts")),
    "fixture workspace: repo_impact tool missed root project aggregation",
  );
  assert(
    toolImpactLines.some((line) =>
      line.includes(`- ${FIXTURE_NAMESPACE_EXPORT_FILE} | depth=1`),
    ),
    "fixture workspace: repo_impact tool missed api.ts",
  );
  assert(
    toolImpactLines.some((line) => line.includes("- src/index.ts | depth=1")),
    "fixture workspace: repo_impact tool missed src/index.ts",
  );
  assert(
    toolImpactLines.some((line) =>
      line.includes(`- ${FIXTURE_CONSUMER_FILE} | depth=1`),
    ),
    "fixture workspace: repo_impact tool missed consumer.ts",
  );
  assert(
    toolImpactLines.some((line) =>
      line.includes(`- ${FIXTURE_EXPORT_FILE} | depth=1`),
    ),
    "fixture workspace: repo_impact tool missed public.ts",
  );
  assert(
    toolImpactLines.some((line) =>
      line.includes(`- ${FIXTURE_NAMESPACE_CONSUMER_FILE} | depth=2`),
    ),
    "fixture workspace: repo_impact tool missed ns-consumer.ts",
  );
  assert(
    toolExternalDependencyLines.some((line) =>
      line.includes("Normalized dependency: zod"),
    ),
    "fixture workspace: repo_external_dependency tool missed normalized dependency",
  );
  assert(
    toolExternalDependencyLines.some((line) =>
      line.includes(`- ${FIXTURE_BUDGET_FILE} | count=1`),
    ),
    "fixture workspace: repo_external_dependency tool missed budget.ts",
  );
  assert(
    toolSymbolDefinitionLines.some((line) =>
      line.includes("- buildBudget | kind=function | path=src/budget.ts:7"),
    ),
    "fixture workspace: repo_symbols tool missed buildBudget definition",
  );
  assert(
    toolImportSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_EXPORT_FILE} | count=1`) &&
      line.includes("usage=import"),
    ),
    "fixture workspace: repo_symbol_references tool missed public.ts import usage",
  );
  assert(
    toolImportSymbolReferenceLines.some((line) =>
      line.includes("- src/index.ts | count=1") && line.includes("usage=import"),
    ),
    "fixture workspace: repo_symbol_references tool missed src/index.ts import usage",
  );
  assert(
    toolImportSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_CONSUMER_FILE} | count=1`) &&
      line.includes("usage=import"),
    ),
    "fixture workspace: repo_symbol_references tool missed consumer.ts import usage",
  );
  assert(
    toolImportSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_NAMESPACE_CONSUMER_FILE} | count=1`) &&
      line.includes("usage=import"),
    ),
    "fixture workspace: repo_symbol_references tool missed ns-consumer.ts import usage",
  );
  assert(
    toolImportSymbolGraphLines.some((line) => line.includes("Matched edges: 4")),
    "fixture workspace: repo_symbol_graph tool missed import matched edge count",
  );
  assert(
    toolImportSymbolGraphLines.some((line) =>
      line.includes("Edge sources (matched): semantic=4, text=0"),
    ),
    "fixture workspace: repo_symbol_graph tool missed import semantic edge source summary",
  );
  assert(
    toolImportSymbolGraphLines.some((line) =>
      line.includes(`-> ${FIXTURE_EXPORT_FILE}:${FIXTURE_IMPORT_REFERENCE_LINE}:`) &&
      line.includes("usage=import") &&
      line.includes("source=semantic"),
    ),
    "fixture workspace: repo_symbol_graph tool missed public.ts import edge",
  );
  assert(
    toolImportSymbolGraphLines.some((line) =>
      line.includes(`-> src/index.ts:${FIXTURE_IMPORT_REFERENCE_LINE}:`) &&
      line.includes("usage=import") &&
      line.includes("source=semantic"),
    ),
    "fixture workspace: repo_symbol_graph tool missed src/index.ts import edge",
  );
  assert(
    toolImportSymbolGraphLines.some((line) =>
      line.includes(
        `-> ${FIXTURE_CONSUMER_FILE}:${FIXTURE_IMPORT_REFERENCE_LINE}:`,
      ) &&
      line.includes("usage=import") &&
      line.includes("source=semantic"),
    ),
    "fixture workspace: repo_symbol_graph tool missed consumer.ts import edge",
  );
  assert(
    toolImportSymbolGraphLines.some((line) =>
      line.includes(
        `-> ${FIXTURE_NAMESPACE_CONSUMER_FILE}:${FIXTURE_IMPORT_REFERENCE_LINE}:`,
      ) &&
      line.includes("usage=import") &&
      line.includes("source=semantic"),
    ),
    "fixture workspace: repo_symbol_graph tool missed ns-consumer.ts import edge",
  );
  assert(
    toolReadSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_EXPORT_FILE} | count=1`) &&
      line.includes("usage=read"),
    ),
    "fixture workspace: repo_symbol_references tool missed public.ts read usage",
  );
  assert(
    toolReadSymbolGraphLines.some((line) => line.includes("Matched edges: 1")),
    "fixture workspace: repo_symbol_graph tool missed read matched edge count",
  );
  assert(
    toolReadSymbolGraphLines.some((line) =>
      line.includes("Edge sources (matched): semantic=1, text=0"),
    ),
    "fixture workspace: repo_symbol_graph tool missed read semantic edge source summary",
  );
  assert(
    toolReadSymbolGraphLines.some((line) =>
      line.includes(`-> ${FIXTURE_EXPORT_FILE}:${FIXTURE_READ_REFERENCE_LINE}:`) &&
      line.includes("usage=read") &&
      line.includes("source=semantic"),
    ),
    "fixture workspace: repo_symbol_graph tool missed public.ts read edge",
  );
  assert(
    toolSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_BUDGET_FILE} | count=1`) &&
      line.includes("usage=call"),
    ),
    "fixture workspace: repo_symbol_references tool missed budget.ts call usage",
  );
  assert(
    toolSymbolReferenceLines.some((line) =>
      line.includes("- src/index.ts | count=1") && line.includes("usage=call"),
    ),
    "fixture workspace: repo_symbol_references tool missed src/index.ts call usage",
  );
  assert(
    toolSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_CONSUMER_FILE} | count=1`) &&
      line.includes("usage=call"),
    ),
    "fixture workspace: repo_symbol_references tool missed consumer.ts call usage",
  );
  assert(
    toolSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_NAMESPACE_CONSUMER_FILE} | count=1`) &&
      line.includes("usage=call"),
    ),
    "fixture workspace: repo_symbol_references tool missed ns-consumer.ts call usage",
  );
  assert(
    toolSymbolGraphLines.some((line) => line.includes("Matched edges: 4")),
    "fixture workspace: repo_symbol_graph tool missed matched edge count",
  );
  assert(
    toolSymbolGraphLines.some((line) =>
      line.includes("Edge sources (matched): semantic=4, text=0"),
    ),
    "fixture workspace: repo_symbol_graph tool missed semantic edge source summary",
  );
  assert(
    toolSymbolGraphLines.some((line) =>
      line.includes(`-> ${FIXTURE_BUDGET_FILE}:${FIXTURE_CALL_REFERENCE_LINE}:`),
    ),
    "fixture workspace: repo_symbol_graph tool missed budget.ts call edge",
  );
  assert(
    toolSymbolGraphLines.some((line) => line.includes("-> src/index.ts:4:")),
    "fixture workspace: repo_symbol_graph tool missed src/index.ts call edge",
  );
  assert(
    toolSymbolGraphLines.some((line) =>
      line.includes(`-> ${FIXTURE_CONSUMER_FILE}:3:`),
    ),
    "fixture workspace: repo_symbol_graph tool missed consumer.ts call edge",
  );
  assert(
    toolSymbolGraphLines.some((line) =>
      line.includes(
        `-> ${FIXTURE_NAMESPACE_CONSUMER_FILE}:${FIXTURE_NAMESPACE_CALL_REFERENCE_LINE}:`,
      ),
    ),
    "fixture workspace: repo_symbol_graph tool missed ns-consumer.ts call edge",
  );
  assert(
    toolExportSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_NAMESPACE_EXPORT_FILE} | count=1`) &&
      line.includes("usage=export"),
    ),
    "fixture workspace: repo_symbol_references tool missed api.ts export usage",
  );
  assert(
    toolExportSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_EXPORT_FILE} | count=1`) &&
      line.includes("usage=export"),
    ),
    "fixture workspace: repo_symbol_references tool missed public.ts export usage",
  );
  assert(
    toolExportSymbolGraphLines.some((line) => line.includes("Matched edges: 2")),
    "fixture workspace: repo_symbol_graph tool missed export matched edge count",
  );
  assert(
    toolExportSymbolGraphLines.some((line) =>
      line.includes("Edge sources (matched): semantic=2, text=0"),
    ),
    "fixture workspace: repo_symbol_graph tool missed export semantic edge source summary",
  );
  assert(
    toolExportSymbolGraphLines.some((line) =>
      line.includes(
        `-> ${FIXTURE_NAMESPACE_EXPORT_FILE}:${FIXTURE_NAMESPACE_EXPORT_REFERENCE_LINE}:`,
      ) &&
      line.includes("usage=export") &&
      line.includes("source=semantic"),
    ),
    "fixture workspace: repo_symbol_graph tool missed api.ts export edge",
  );
  assert(
    toolExportSymbolGraphLines.some((line) =>
      line.includes(`-> ${FIXTURE_EXPORT_FILE}:${FIXTURE_EXPORT_REFERENCE_LINE}:`) &&
      line.includes("usage=export") &&
      line.includes("source=semantic"),
    ),
    "fixture workspace: repo_symbol_graph tool missed public.ts export edge",
  );
  assert(
    toolDefaultExportSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_DEFAULT_EXPORT_FILE} | count=1`) &&
      line.includes("usage=export"),
    ),
    "fixture workspace: repo_symbol_references tool missed defaultPublic.ts export usage for original default symbol",
  );
  assert(
    toolDefaultExportSymbolGraphLines.some((line) =>
      line.includes("Matched edges: 1"),
    ),
    "fixture workspace: repo_symbol_graph tool missed default export matched edge count",
  );
  assert(
    toolDefaultExportSymbolGraphLines.some((line) =>
      line.includes("Edge sources (matched): semantic=1, text=0"),
    ),
    "fixture workspace: repo_symbol_graph tool missed default export semantic edge source summary",
  );
  assert(
    toolDefaultExportSymbolGraphLines.some((line) =>
      line.includes(
        `-> ${FIXTURE_DEFAULT_EXPORT_FILE}:${FIXTURE_DEFAULT_EXPORT_REFERENCE_LINE}:`,
      ) &&
      line.includes("usage=export") &&
      line.includes("source=semantic"),
    ),
    "fixture workspace: repo_symbol_graph tool missed defaultPublic.ts export edge for original default symbol",
  );
  assert(
    toolTypeSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_EXPORT_FILE} | count=1`) &&
      line.includes("usage=type"),
    ),
    "fixture workspace: repo_symbol_references tool missed public.ts type usage",
  );
  assert(
    toolTypeSymbolGraphLines.some((line) => line.includes("Matched edges: 1")),
    "fixture workspace: repo_symbol_graph tool missed type matched edge count",
  );
  assert(
    toolTypeSymbolGraphLines.some((line) =>
      line.includes("Edge sources (matched): semantic=1, text=0"),
    ),
    "fixture workspace: repo_symbol_graph tool missed type semantic edge source summary",
  );
  assert(
    toolTypeSymbolGraphLines.some((line) =>
      line.includes(`-> ${FIXTURE_EXPORT_FILE}:${FIXTURE_TYPE_REFERENCE_LINE}:`) &&
      line.includes("usage=type") &&
      line.includes("source=semantic"),
    ),
    "fixture workspace: repo_symbol_graph tool missed public.ts type edge",
  );
  assert(
    toolExtendsSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_EXPORT_FILE} | count=1`) &&
      line.includes("usage=extends"),
    ),
    "fixture workspace: repo_symbol_references tool missed public.ts extends usage",
  );
  assert(
    toolExtendsSymbolGraphLines.some((line) => line.includes("Matched edges: 1")),
    "fixture workspace: repo_symbol_graph tool missed extends matched edge count",
  );
  assert(
    toolExtendsSymbolGraphLines.some((line) =>
      line.includes("Edge sources (matched): semantic=1, text=0"),
    ),
    "fixture workspace: repo_symbol_graph tool missed extends semantic edge source summary",
  );
  assert(
    toolExtendsSymbolGraphLines.some((line) =>
      line.includes(`-> ${FIXTURE_EXPORT_FILE}:${FIXTURE_EXTENDS_REFERENCE_LINE}:`) &&
      line.includes("usage=extends") &&
      line.includes("source=semantic"),
    ),
    "fixture workspace: repo_symbol_graph tool missed public.ts extends edge",
  );
  assert(
    toolImplementsSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_EXPORT_FILE} | count=1`) &&
      line.includes("usage=implements"),
    ),
    "fixture workspace: repo_symbol_references tool missed public.ts implements usage",
  );
  assert(
    toolImplementsSymbolGraphLines.some((line) =>
      line.includes("Matched edges: 1"),
    ),
    "fixture workspace: repo_symbol_graph tool missed implements matched edge count",
  );
  assert(
    toolImplementsSymbolGraphLines.some((line) =>
      line.includes("Edge sources (matched): semantic=1, text=0"),
    ),
    "fixture workspace: repo_symbol_graph tool missed implements semantic edge source summary",
  );
  assert(
    toolImplementsSymbolGraphLines.some((line) =>
      line.includes(
        `-> ${FIXTURE_EXPORT_FILE}:${FIXTURE_IMPLEMENTS_REFERENCE_LINE}:`,
      ) &&
      line.includes("usage=implements") &&
      line.includes("source=semantic"),
    ),
    "fixture workspace: repo_symbol_graph tool missed public.ts implements edge",
  );
  assert(
    toolJsxSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_JSX_FILE} | count=1`) &&
      line.includes("usage=jsx"),
    ),
    "fixture workspace: repo_symbol_references tool missed view.tsx jsx usage",
  );
  assert(
    toolJsxSymbolGraphLines.some((line) => line.includes("Matched edges: 1")),
    "fixture workspace: repo_symbol_graph tool missed jsx matched edge count",
  );
  assert(
    toolJsxSymbolGraphLines.some((line) =>
      line.includes("Edge sources (matched): semantic=1, text=0"),
    ),
    "fixture workspace: repo_symbol_graph tool missed jsx semantic edge source summary",
  );
  assert(
    toolJsxSymbolGraphLines.some((line) =>
      line.includes(`-> ${FIXTURE_JSX_FILE}:${FIXTURE_JSX_REFERENCE_LINE}:`) &&
      line.includes("usage=jsx") &&
      line.includes("source=semantic"),
    ),
    "fixture workspace: repo_symbol_graph tool missed view.tsx jsx edge",
  );
  assert(
    toolNewSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_EXPORT_FILE} | count=1`) &&
      line.includes("usage=new"),
    ),
    "fixture workspace: repo_symbol_references tool missed public.ts new usage",
  );
  assert(
    toolNewSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_DEFAULT_CONSUMER_FILE} | count=1`) &&
      line.includes("usage=new"),
    ),
    "fixture workspace: repo_symbol_references tool missed defaultConsumer.ts new usage",
  );
  assert(
    toolNewSymbolGraphLines.some((line) => line.includes("Matched edges: 2")),
    "fixture workspace: repo_symbol_graph tool missed new matched edge count",
  );
  assert(
    toolNewSymbolGraphLines.some((line) =>
      line.includes("Edge sources (matched): semantic=2, text=0"),
    ),
    "fixture workspace: repo_symbol_graph tool missed new semantic edge source summary",
  );
  assert(
    toolNewSymbolGraphLines.some((line) =>
      line.includes(`-> ${FIXTURE_EXPORT_FILE}:${FIXTURE_NEW_REFERENCE_LINE}:`) &&
      line.includes("usage=new") &&
      line.includes("source=semantic"),
    ),
    "fixture workspace: repo_symbol_graph tool missed public.ts new edge",
  );
  assert(
    toolNewSymbolGraphLines.some((line) =>
      line.includes(
        `-> ${FIXTURE_DEFAULT_CONSUMER_FILE}:${FIXTURE_DEFAULT_NEW_REFERENCE_LINE}:`,
      ) &&
      line.includes("usage=new") &&
      line.includes("source=semantic"),
    ),
    "fixture workspace: repo_symbol_graph tool missed defaultConsumer.ts new edge",
  );
  assert(
    toolWriteSymbolReferenceLines.some((line) =>
      line.includes(`- ${FIXTURE_BUDGET_FILE} | count=1`) &&
      line.includes("usage=write"),
    ),
    "fixture workspace: repo_symbol_references tool missed budget.ts write usage",
  );
  assert(
    toolWriteSymbolGraphLines.some((line) => line.includes("Matched edges: 1")),
    "fixture workspace: repo_symbol_graph tool missed write matched edge count",
  );
  assert(
    toolWriteSymbolGraphLines.some((line) =>
      line.includes("Edge sources (matched): semantic=1, text=0"),
    ),
    "fixture workspace: repo_symbol_graph tool missed write semantic edge source summary",
  );
  assert(
    toolWriteSymbolGraphLines.some((line) =>
      line.includes(
        `-> ${FIXTURE_BUDGET_FILE}:${FIXTURE_WRITE_SYMBOL_ASSIGNMENT_LINE}:`,
      ) &&
      line.includes("usage=write") &&
      line.includes("source=semantic"),
    ),
    "fixture workspace: repo_symbol_graph tool missed budget.ts write edge",
  );
  const toolOverviewProjectSignalLines = collectLinesContaining(
    toolOverviewText,
    "Project signals:",
  );
  assert(
    toolOverviewProjectSignalLines.some((line) =>
      line.includes("root_source=manifest"),
    ),
    "fixture workspace: repo_overview tool missed durable root_source fact",
  );
  assert(
    toolOverviewProjectSignalLines.some((line) => line.includes("files=")),
    "fixture workspace: repo_overview tool missed durable fileCount fact",
  );
  const toolOverviewFocusLines = collectFocusLines(toolOverviewText);
  assert(
    toolOverviewFocusLines.some((line) => line.includes("Focus path projects:")),
    "fixture workspace: repo_overview tool missed focus path projects",
  );
  assert(
    toolOverviewFocusLines.some((line) =>
      line.includes("root_source=manifest"),
    ),
    "fixture workspace: repo_overview tool missed focus root_source fact",
  );

  return {
    summaryHash,
    snapshotHash,
    totalFiles: summary.totalFiles,
    projectRoots: Object.freeze(
      summary.projects.map(
        (project) => `${project.root}:${project.family}:${project.rootSource}`,
      ),
    ),
    symbolDefinitionCount: summary.symbolDefinitions.length,
    symbolReferenceEdgeCount: summary.symbolReferenceEdges.length,
    dependencyEdgeCount: summary.edges.length,
    externalDependencyCount: summary.externalDependencyReferences.length,
    primaryProjectRoot: projectSignals.primaryProject.root,
    primaryProjectSource: projectSignals.primaryProject.rootSource,
    summaryExternalDependencyPaths: Object.freeze(summaryExternalDependencyPaths),
    externalDependencyPaths: Object.freeze(
      externalDependencies.files.map((file) => `${file.path}:${file.count}`),
    ),
    dependencyIncomingPaths: Object.freeze(
      dependencyNeighborhood.incoming.map(
        (neighbor) => `${neighbor.path}:${neighbor.depth}`,
      ),
    ),
    dependencyPathSteps: Object.freeze(
      dependencyPath.steps.map(
        (step) => `${step.fromPath}->${step.toPath}:${step.direction}`,
      ),
    ),
    impactPaths: Object.freeze(
      impactReport.files.map((file) => `${file.path}:${file.depth}`),
    ),
    impactProjectRoots: Object.freeze(
      impactReport.projects.map(
        (project) => `${project.root}:${project.nearestDepth}:${project.impactedFileCount}`,
      ),
    ),
    importSymbolReferenceDefinitionRoots: Object.freeze(
      importSymbolReferences.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    importSymbolReferenceFiles: Object.freeze(
      importSymbolReferences.files.map(
        (file) => `${file.path}:${[...file.usageKinds].sort().join(",")}`,
      ),
    ),
    importSymbolGraphDefinitionRoots: Object.freeze(
      importSymbolGraph.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    importSymbolGraphEdges: Object.freeze(
      importSymbolGraph.edges.map(
        (edge) =>
          `${edge.referencePath}:${edge.referenceLine}:${edge.usageKind}:${edge.source}`,
      ),
    ),
    readSymbolReferenceDefinitionRoots: Object.freeze(
      readSymbolReferences.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    readSymbolReferenceFiles: Object.freeze(
      readSymbolReferences.files.map(
        (file) => `${file.path}:${[...file.usageKinds].sort().join(",")}`,
      ),
    ),
    readSymbolGraphDefinitionRoots: Object.freeze(
      readSymbolGraph.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    readSymbolGraphEdges: Object.freeze(
      readSymbolGraph.edges.map(
        (edge) =>
          `${edge.referencePath}:${edge.referenceLine}:${edge.usageKind}:${edge.source}`,
      ),
    ),
    symbolReferenceDefinitionRoots: Object.freeze(
      symbolReferences.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    symbolReferenceFiles: Object.freeze(
      symbolReferences.files.map(
        (file) => `${file.path}:${[...file.usageKinds].sort().join(",")}`,
      ),
    ),
    symbolGraphDefinitionRoots: Object.freeze(
      symbolGraph.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    symbolGraphEdges: Object.freeze(
      symbolGraph.edges.map(
        (edge) =>
          `${edge.referencePath}:${edge.referenceLine}:${edge.usageKind}:${edge.source}`,
      ),
    ),
    exportSymbolReferenceDefinitionRoots: Object.freeze(
      exportSymbolReferences.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    exportSymbolReferenceFiles: Object.freeze(
      exportSymbolReferences.files.map(
        (file) => `${file.path}:${[...file.usageKinds].sort().join(",")}`,
      ),
    ),
    exportSymbolGraphDefinitionRoots: Object.freeze(
      exportSymbolGraph.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    exportSymbolGraphEdges: Object.freeze(
      exportSymbolGraph.edges.map(
        (edge) =>
          `${edge.referencePath}:${edge.referenceLine}:${edge.usageKind}:${edge.source}`,
      ),
    ),
    defaultExportSymbolReferenceDefinitionRoots: Object.freeze(
      defaultExportSymbolReferences.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    defaultExportSymbolReferenceFiles: Object.freeze(
      defaultExportSymbolReferences.files.map(
        (file) => `${file.path}:${[...file.usageKinds].sort().join(",")}`,
      ),
    ),
    defaultExportSymbolGraphDefinitionRoots: Object.freeze(
      defaultExportSymbolGraph.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    defaultExportSymbolGraphEdges: Object.freeze(
      defaultExportSymbolGraph.edges.map(
        (edge) =>
          `${edge.referencePath}:${edge.referenceLine}:${edge.usageKind}:${edge.source}`,
      ),
    ),
    typeSymbolReferenceDefinitionRoots: Object.freeze(
      typeSymbolReferences.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    typeSymbolReferenceFiles: Object.freeze(
      typeSymbolReferences.files.map(
        (file) => `${file.path}:${[...file.usageKinds].sort().join(",")}`,
      ),
    ),
    typeSymbolGraphDefinitionRoots: Object.freeze(
      typeSymbolGraph.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    typeSymbolGraphEdges: Object.freeze(
      typeSymbolGraph.edges.map(
        (edge) =>
          `${edge.referencePath}:${edge.referenceLine}:${edge.usageKind}:${edge.source}`,
      ),
    ),
    extendsSymbolReferenceDefinitionRoots: Object.freeze(
      extendsSymbolReferences.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    extendsSymbolReferenceFiles: Object.freeze(
      extendsSymbolReferences.files.map(
        (file) => `${file.path}:${[...file.usageKinds].sort().join(",")}`,
      ),
    ),
    extendsSymbolGraphDefinitionRoots: Object.freeze(
      extendsSymbolGraph.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    extendsSymbolGraphEdges: Object.freeze(
      extendsSymbolGraph.edges.map(
        (edge) =>
          `${edge.referencePath}:${edge.referenceLine}:${edge.usageKind}:${edge.source}`,
      ),
    ),
    implementsSymbolReferenceDefinitionRoots: Object.freeze(
      implementsSymbolReferences.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    implementsSymbolReferenceFiles: Object.freeze(
      implementsSymbolReferences.files.map(
        (file) => `${file.path}:${[...file.usageKinds].sort().join(",")}`,
      ),
    ),
    implementsSymbolGraphDefinitionRoots: Object.freeze(
      implementsSymbolGraph.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    implementsSymbolGraphEdges: Object.freeze(
      implementsSymbolGraph.edges.map(
        (edge) =>
          `${edge.referencePath}:${edge.referenceLine}:${edge.usageKind}:${edge.source}`,
      ),
    ),
    jsxSymbolReferenceDefinitionRoots: Object.freeze(
      jsxSymbolReferences.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    jsxSymbolReferenceFiles: Object.freeze(
      jsxSymbolReferences.files.map(
        (file) => `${file.path}:${[...file.usageKinds].sort().join(",")}`,
      ),
    ),
    jsxSymbolGraphDefinitionRoots: Object.freeze(
      jsxSymbolGraph.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    jsxSymbolGraphEdges: Object.freeze(
      jsxSymbolGraph.edges.map(
        (edge) =>
          `${edge.referencePath}:${edge.referenceLine}:${edge.usageKind}:${edge.source}`,
      ),
    ),
    newSymbolReferenceDefinitionRoots: Object.freeze(
      newSymbolReferences.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    newSymbolReferenceFiles: Object.freeze(
      newSymbolReferences.files.map(
        (file) => `${file.path}:${[...file.usageKinds].sort().join(",")}`,
      ),
    ),
    newSymbolGraphDefinitionRoots: Object.freeze(
      newSymbolGraph.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    newSymbolGraphEdges: Object.freeze(
      newSymbolGraph.edges.map(
        (edge) =>
          `${edge.referencePath}:${edge.referenceLine}:${edge.usageKind}:${edge.source}`,
      ),
    ),
    writeSymbolReferenceDefinitionRoots: Object.freeze(
      writeSymbolReferences.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    writeSymbolReferenceFiles: Object.freeze(
      writeSymbolReferences.files.map(
        (file) => `${file.path}:${[...file.usageKinds].sort().join(",")}`,
      ),
    ),
    writeSymbolGraphDefinitionRoots: Object.freeze(
      writeSymbolGraph.definitions.map(
        (definition) => `${definition.path}:${definition.root ?? "(none)"}`,
      ),
    ),
    writeSymbolGraphEdges: Object.freeze(
      writeSymbolGraph.edges.map(
        (edge) =>
          `${edge.referencePath}:${edge.referenceLine}:${edge.usageKind}:${edge.source}`,
      ),
    ),
    retrievalPaths: Object.freeze(retrieval.matches.map((match) => match.path)),
    retrievalTopReasons: Object.freeze(retrieval.matches[0]?.reasons ?? []),
    overviewProjectSignalLines: Object.freeze(overviewProjectSignalLines),
    overviewFocusLines: Object.freeze(overviewFocusLines),
    contextCommandOverviewProjectSignalLines: Object.freeze(
      contextCommandOverviewProjectSignalLines,
    ),
    contextCommandOverviewFocusLines: Object.freeze(
      contextCommandOverviewFocusLines,
    ),
    taskContextProjectSignalLines: Object.freeze(taskContextProjectSignalLines),
    taskContextFocusLines: Object.freeze(taskContextFocusLines),
    contextCommandTaskProjectSignalLines: Object.freeze(
      contextCommandTaskProjectSignalLines,
    ),
    contextCommandTaskFocusLines: Object.freeze(contextCommandTaskFocusLines),
    toolProjectLines: Object.freeze(toolProjectLines),
    toolNeighborLines: Object.freeze(toolNeighborLines),
    toolDependencyPathLines: Object.freeze(toolDependencyPathLines),
    toolImpactLines: Object.freeze(toolImpactLines),
    toolExternalDependencyLines: Object.freeze(toolExternalDependencyLines),
    toolSymbolDefinitionLines: Object.freeze(toolSymbolDefinitionLines),
    toolImportSymbolReferenceLines: Object.freeze(toolImportSymbolReferenceLines),
    toolImportSymbolGraphLines: Object.freeze(toolImportSymbolGraphLines),
    toolReadSymbolReferenceLines: Object.freeze(toolReadSymbolReferenceLines),
    toolReadSymbolGraphLines: Object.freeze(toolReadSymbolGraphLines),
    toolSymbolReferenceLines: Object.freeze(toolSymbolReferenceLines),
    toolSymbolGraphLines: Object.freeze(toolSymbolGraphLines),
    toolExportSymbolReferenceLines: Object.freeze(toolExportSymbolReferenceLines),
    toolExportSymbolGraphLines: Object.freeze(toolExportSymbolGraphLines),
    toolDefaultExportSymbolReferenceLines: Object.freeze(
      toolDefaultExportSymbolReferenceLines,
    ),
    toolDefaultExportSymbolGraphLines: Object.freeze(
      toolDefaultExportSymbolGraphLines,
    ),
    toolTypeSymbolReferenceLines: Object.freeze(toolTypeSymbolReferenceLines),
    toolTypeSymbolGraphLines: Object.freeze(toolTypeSymbolGraphLines),
    toolExtendsSymbolReferenceLines: Object.freeze(toolExtendsSymbolReferenceLines),
    toolExtendsSymbolGraphLines: Object.freeze(toolExtendsSymbolGraphLines),
    toolImplementsSymbolReferenceLines: Object.freeze(
      toolImplementsSymbolReferenceLines,
    ),
    toolImplementsSymbolGraphLines: Object.freeze(toolImplementsSymbolGraphLines),
    toolJsxSymbolReferenceLines: Object.freeze(toolJsxSymbolReferenceLines),
    toolJsxSymbolGraphLines: Object.freeze(toolJsxSymbolGraphLines),
    toolNewSymbolReferenceLines: Object.freeze(toolNewSymbolReferenceLines),
    toolNewSymbolGraphLines: Object.freeze(toolNewSymbolGraphLines),
    toolWriteSymbolReferenceLines: Object.freeze(toolWriteSymbolReferenceLines),
    toolWriteSymbolGraphLines: Object.freeze(toolWriteSymbolGraphLines),
    toolOverviewProjectSignalLines: Object.freeze(toolOverviewProjectSignalLines),
    toolOverviewFocusLines: Object.freeze(toolOverviewFocusLines),
  };
}

async function collectRootlessImportFactSample(
  workspaceRoot: string,
): Promise<RootlessImportFactSample> {
  const { context, summary, summaryHash, snapshotHash } =
    await rebuildAndLoadCachedSummary(workspaceRoot);

  const projectSignals = await context.getProjectSignals({
    path: ROOTLESS_IMPORT_FOCUS_PATH,
    primaryOnly: true,
  });
  const siblingProjectSignals = await context.getProjectSignals({
    path: ROOTLESS_IMPORT_SIBLING_FILE,
    primaryOnly: true,
  });
  const dependencyNeighborhood = await context.getDependencyNeighborhood({
    path: ROOTLESS_IMPORT_DEPENDENCY_FILE,
    direction: "both",
    depth: 1,
    limit: 10,
  });
  const dependencyPath = await context.getDependencyPath({
    fromPath: ROOTLESS_IMPORT_FOCUS_PATH,
    toPath: ROOTLESS_IMPORT_DEPENDENCY_FILE,
    direction: "outgoing",
    maxDepth: 5,
  });
  const impactReport = await context.getImpactReport({
    path: ROOTLESS_IMPORT_DEPENDENCY_FILE,
    maxDepth: 2,
    limit: 10,
    projectLimit: 10,
  });
  const retrieval = await context.retrieve({
    query: ROOTLESS_IMPORT_QUERY,
    focusPath: ROOTLESS_IMPORT_FOCUS_PATH,
    limit: 3,
  });
  const siblingFocusRetrieval = await context.retrieve({
    query: ROOTLESS_IMPORT_QUERY,
    focusPath: ROOTLESS_IMPORT_SIBLING_FILE,
    limit: 3,
  });
  const overviewText = await renderRepositoryOverviewText({
    repositoryContext: context,
    query: ROOTLESS_IMPORT_QUERY,
    focusPath: ROOTLESS_IMPORT_FOCUS_PATH,
  });
  const siblingFocusOverviewText = await renderRepositoryOverviewText({
    repositoryContext: context,
    query: ROOTLESS_IMPORT_QUERY,
    focusPath: ROOTLESS_IMPORT_SIBLING_FILE,
  });
  const contextCommandOverviewText = await executeContextCommand({
    workspaceRoot,
    query: ROOTLESS_IMPORT_QUERY,
    focusPath: ROOTLESS_IMPORT_FOCUS_PATH,
  });
  const siblingFocusContextCommandOverviewText = await executeContextCommand({
    workspaceRoot,
    query: ROOTLESS_IMPORT_QUERY,
    focusPath: ROOTLESS_IMPORT_SIBLING_FILE,
  });
  const contextCommandTaskPrompt = await executeContextCommand({
    workspaceRoot,
    query: ROOTLESS_IMPORT_QUERY,
    focusPath: ROOTLESS_IMPORT_FOCUS_PATH,
    taskContextPrompt: true,
  });
  const siblingFocusContextCommandTaskPrompt = await executeContextCommand({
    workspaceRoot,
    query: ROOTLESS_IMPORT_QUERY,
    focusPath: ROOTLESS_IMPORT_SIBLING_FILE,
    taskContextPrompt: true,
  });
  const contextManager = createBasicContextManager({
    repositoryContext: context,
  });
  const taskContext = await contextManager.buildTaskContext({
    task: ROOTLESS_IMPORT_QUERY,
    focusPath: ROOTLESS_IMPORT_FOCUS_PATH,
  });
  const siblingFocusTaskContext = await contextManager.buildTaskContext({
    task: ROOTLESS_IMPORT_QUERY,
    focusPath: ROOTLESS_IMPORT_SIBLING_FILE,
  });
  const { repositoryContext: toolRepositoryContext } =
    createWorkspaceRepositoryServices({
      workspaceRoot,
    });
  const toolContext = createSmokeToolContext(
    workspaceRoot,
    toolRepositoryContext,
  );
  const toolProjectsText = await runSmokeTool({
    label: "rootless import fixture",
    tool: repoProjectsTool,
    rawArgs: {
      path: ROOTLESS_IMPORT_FOCUS_PATH,
      primaryOnly: true,
      family: null,
      root: null,
      limit: null,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolSiblingProjectsText = await runSmokeTool({
    label: "rootless import fixture",
    tool: repoProjectsTool,
    rawArgs: {
      path: ROOTLESS_IMPORT_SIBLING_FILE,
      primaryOnly: true,
      family: null,
      root: null,
      limit: null,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolNeighborsText = await runSmokeTool({
    label: "rootless import fixture",
    tool: repoNeighborsTool,
    rawArgs: {
      path: ROOTLESS_IMPORT_DEPENDENCY_FILE,
      direction: "both",
      depth: 1,
      limit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolDependencyPathText = await runSmokeTool({
    label: "rootless import fixture",
    tool: repoDependencyPathTool,
    rawArgs: {
      fromPath: ROOTLESS_IMPORT_FOCUS_PATH,
      toPath: ROOTLESS_IMPORT_DEPENDENCY_FILE,
      direction: "outgoing",
      maxDepth: 5,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolImpactText = await runSmokeTool({
    label: "rootless import fixture",
    tool: repoImpactTool,
    rawArgs: {
      path: ROOTLESS_IMPORT_DEPENDENCY_FILE,
      maxDepth: 2,
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolSymbolDefinitionsText = await runSmokeTool({
    label: "rootless import fixture",
    tool: repoSymbolsTool,
    rawArgs: {
      name: ROOTLESS_IMPORT_SYMBOL_NAME,
      kind: ROOTLESS_IMPORT_SYMBOL_KIND,
      family: "java",
      root: null,
      path: null,
      limit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolSymbolReferencesText = await runSmokeTool({
    label: "rootless import fixture",
    tool: repoSymbolReferencesTool,
    rawArgs: {
      name: ROOTLESS_IMPORT_SYMBOL_NAME,
      kind: ROOTLESS_IMPORT_SYMBOL_KIND,
      family: "java",
      root: null,
      path: null,
      usageKind: "import",
      limit: 10,
      projectLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolSymbolGraphText = await runSmokeTool({
    label: "rootless import fixture",
    tool: repoSymbolGraphTool,
    rawArgs: {
      name: ROOTLESS_IMPORT_SYMBOL_NAME,
      kind: ROOTLESS_IMPORT_SYMBOL_KIND,
      family: "java",
      root: null,
      path: null,
      usageKind: "import",
      limit: 10,
      projectLimit: 10,
      edgeLimit: 10,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolOverviewText = await runSmokeTool({
    label: "rootless import fixture",
    tool: repoOverviewTool,
    rawArgs: {
      query: ROOTLESS_IMPORT_QUERY,
      focusPath: ROOTLESS_IMPORT_FOCUS_PATH,
      limit: null,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolSiblingOverviewText = await runSmokeTool({
    label: "rootless import fixture",
    tool: repoOverviewTool,
    rawArgs: {
      query: ROOTLESS_IMPORT_QUERY,
      focusPath: ROOTLESS_IMPORT_SIBLING_FILE,
      limit: null,
      refreshContext: null,
    },
    context: toolContext,
  });
  const toolProjectLines = collectLinesContainingAny(toolProjectsText, [
    "Primary owner:",
    `- ${ROOTLESS_IMPORT_EXPECTED_ROOT} | family=java`,
  ]);
  const toolSiblingProjectLines = collectLinesContainingAny(
    toolSiblingProjectsText,
    [
      "Primary owner:",
      `- ${ROOTLESS_IMPORT_EXPECTED_ROOT} | family=java`,
    ],
  );
  const toolNeighborLines = collectLinesContainingAny(toolNeighborsText, [
    `${ROOTLESS_IMPORT_FOCUS_PATH} (depth 1)`,
  ]);
  const toolDependencyPathLines = collectLinesContainingAny(
    toolDependencyPathText,
    [
      "Found: yes",
      `${ROOTLESS_IMPORT_FOCUS_PATH} -> ${ROOTLESS_IMPORT_DEPENDENCY_FILE} (depends on)`,
    ],
  );
  const toolImpactLines = collectLinesContainingAny(toolImpactText, [
    `- ${ROOTLESS_IMPORT_EXPECTED_ROOT} | families=java | files=1 | nearest_depth=1`,
    `- ${ROOTLESS_IMPORT_FOCUS_PATH} | depth=1`,
  ]);
  const toolSymbolDefinitionLines = collectLinesContainingAny(
    toolSymbolDefinitionsText,
    [
      "Matched definitions: 1",
      "- BudgetService | kind=class | path=src/com/example/api/BudgetService.java:3",
    ],
  );
  const toolSymbolReferenceLines = collectLinesContainingAny(
    toolSymbolReferencesText,
    [
      "Matched files: 1",
      "- src/com/example | families=java | files=1 | references=1",
      "- src/com/example/http/Main.java | count=1",
    ],
  );
  const toolSymbolGraphLines = collectLinesContainingAny(toolSymbolGraphText, [
    "Matched edges: 1",
    "Edge sources (matched): semantic=1, text=0",
    "-> src/com/example/http/Main.java:3:",
  ]);
  const siblingFocusOverviewLines = collectFocusLines(siblingFocusOverviewText);
  const siblingFocusContextCommandOverviewLines = collectFocusLines(
    siblingFocusContextCommandOverviewText,
  );
  const siblingFocusTaskContextLines = collectFocusLines(
    siblingFocusTaskContext.prompt,
  );
  const siblingFocusContextCommandTaskLines = collectFocusLines(
    siblingFocusContextCommandTaskPrompt,
  );
  const siblingFocusToolOverviewLines = collectFocusLines(toolSiblingOverviewText);

  assert(
    projectSignals.primaryProject !== null,
    "rootless import fixture: repo_projects returned no primary project",
  );
  assertEqual(
    projectSignals.primaryProject.root,
    ROOTLESS_IMPORT_EXPECTED_ROOT,
    "rootless import fixture: primary project root",
  );
  assertEqual(
    projectSignals.primaryProject.rootSource,
    "import",
    "rootless import fixture: primary project rootSource",
  );
  assert(
    siblingProjectSignals.primaryProject !== null,
    "rootless import fixture: sibling repo_projects returned no primary project",
  );
  assertEqual(
    siblingProjectSignals.primaryProject.root,
    ROOTLESS_IMPORT_EXPECTED_ROOT,
    "rootless import fixture: sibling primary project root",
  );
  assertEqual(
    siblingProjectSignals.primaryProject.rootSource,
    "import",
    "rootless import fixture: sibling primary project rootSource",
  );
  assert(
    summary.projects.some(
      (project) =>
        project.root === ROOTLESS_IMPORT_EXPECTED_ROOT &&
        project.family === "java" &&
        project.rootSource === "import",
    ),
    "rootless import fixture: summary missing import-backed java project root",
  );
  assert(
    dependencyNeighborhood.incoming.some(
      (neighbor) => neighbor.path === ROOTLESS_IMPORT_FOCUS_PATH && neighbor.depth === 1,
    ),
    "rootless import fixture: repo_neighbors missed Main.java incoming dependency",
  );
  assertEqual(
    dependencyPath.found,
    true,
    "rootless import fixture: repo_dependency_path should find Main -> BudgetService path",
  );
  assertDeepEqual(
    dependencyPath.path,
    [ROOTLESS_IMPORT_FOCUS_PATH, ROOTLESS_IMPORT_DEPENDENCY_FILE],
    "rootless import fixture: repo_dependency_path path",
  );
  assert(
    impactReport.files.some(
      (file) => file.path === ROOTLESS_IMPORT_FOCUS_PATH && file.depth === 1,
    ),
    "rootless import fixture: repo_impact missed Main.java",
  );
  assert(
    impactReport.projects.some((project) => project.root === ROOTLESS_IMPORT_EXPECTED_ROOT),
    "rootless import fixture: repo_impact missed root project aggregation",
  );
  assert(
    retrieval.matches.length > 0,
    "rootless import fixture: retrieval returned no matches",
  );
  assert(
    siblingFocusRetrieval.matches.length > 0,
    "rootless import fixture: sibling focus retrieval returned no matches",
  );
  assert(
    siblingFocusRetrieval.matches.some(
      (match) => match.path === ROOTLESS_IMPORT_FOCUS_PATH,
    ),
    "rootless import fixture: sibling focus retrieval missed Main.java",
  );
  assert(
    siblingFocusRetrieval.matches.some(
      (match) => match.path === ROOTLESS_IMPORT_SIBLING_FILE,
    ),
    "rootless import fixture: sibling focus retrieval missed ReportUtil.java",
  );
  assert(
    siblingFocusRetrieval.matches.some(
      (match) =>
        match.path === ROOTLESS_IMPORT_FOCUS_PATH &&
        match.reasons.some((reason) =>
          reason.includes("focus path") || reason.includes("project root"),
        ),
    ),
    "rootless import fixture: sibling focus retrieval missed graph-aware reason for Main.java",
  );
  const overviewProjectSignalLines = collectLinesContaining(
    overviewText,
    "Project signals:",
  );
  assert(
    overviewProjectSignalLines.some((line) => line.includes("root_source=import")),
    "rootless import fixture: overview summary missed import root_source fact",
  );
  assert(
    overviewProjectSignalLines.some((line) => line.includes("fact_sources=")),
    "rootless import fixture: overview summary missed fact_sources label",
  );
  assert(
    overviewProjectSignalLines.some((line) => line.includes("import")),
    "rootless import fixture: overview summary missed import fact source",
  );
  assert(
    overviewProjectSignalLines.some((line) => line.includes("files=3")),
    "rootless import fixture: overview summary missed durable fileCount fact",
  );
  assert(
    overviewProjectSignalLines.some((line) => line.includes("code=3")),
    "rootless import fixture: overview summary missed durable codeFileCount fact",
  );
  const overviewFocusLines = collectFocusLines(overviewText);
  assert(
    overviewFocusLines.some((line) => line.includes("Focus path projects:")),
    "rootless import fixture: overview text missed focus path projects",
  );
  assert(
    overviewFocusLines.some((line) => line.includes("root_source=import")),
    "rootless import fixture: overview focus missed import root_source fact",
  );
  assert(
    overviewFocusLines.some((line) => line.includes("fact_sources=")),
    "rootless import fixture: overview focus missed fact_sources label",
  );
  assert(
    overviewFocusLines.some((line) => line.includes("Focus path neighbors:")),
    "rootless import fixture: overview text missed focus path neighbors",
  );
  assert(
    overviewFocusLines.some((line) =>
      line.includes("Focus path top match path:"),
    ),
    "rootless import fixture: overview text missed focus dependency path",
  );
  assert(
    overviewFocusLines.some((line) => line.includes("Focus path impact:")),
    "rootless import fixture: overview text missed focus impact",
  );
  assert(
    overviewFocusLines.some((line) =>
      line.includes(ROOTLESS_IMPORT_DEPENDENCY_FILE),
    ),
    "rootless import fixture: overview text missed BudgetService dependency evidence",
  );
  assert(
    siblingFocusOverviewLines.some((line) => line.includes("Focus path projects:")),
    "rootless import fixture: sibling focus overview missed focus path projects",
  );
  assert(
    siblingFocusOverviewLines.some((line) => line.includes("root_source=import")),
    "rootless import fixture: sibling focus overview missed import root_source fact",
  );
  assert(
    siblingFocusOverviewLines.some((line) => line.includes("Focus path neighbors:")),
    "rootless import fixture: sibling focus overview missed focus path neighbors",
  );
  assert(
    siblingFocusOverviewLines.some((line) =>
      line.includes("Focus path top match path:"),
    ),
    "rootless import fixture: sibling focus overview missed focus dependency path",
  );
  assert(
    siblingFocusOverviewLines.some((line) => line.includes("Focus path impact:")),
    "rootless import fixture: sibling focus overview missed focus impact",
  );
  assert(
    siblingFocusOverviewText.includes(ROOTLESS_IMPORT_FOCUS_PATH),
    "rootless import fixture: sibling focus overview missed Main.java evidence",
  );
  const contextCommandOverviewProjectSignalLines = collectLinesContaining(
    contextCommandOverviewText,
    "Project signals:",
  );
  assert(
    contextCommandOverviewProjectSignalLines.some((line) =>
      line.includes("root_source=import"),
    ),
    "rootless import fixture: context command overview missed import root_source fact",
  );
  assert(
    contextCommandOverviewProjectSignalLines.some((line) =>
      line.includes("files=3"),
    ),
    "rootless import fixture: context command overview missed durable fileCount fact",
  );
  const contextCommandOverviewFocusLines = collectFocusLines(
    contextCommandOverviewText,
  );
  assert(
    contextCommandOverviewFocusLines.some((line) =>
      line.includes("Focus path projects:"),
    ),
    "rootless import fixture: context command overview missed focus path projects",
  );
  assert(
    contextCommandOverviewFocusLines.some((line) =>
      line.includes("root_source=import"),
    ),
    "rootless import fixture: context command overview missed focus root_source fact",
  );
  assert(
    contextCommandOverviewFocusLines.some((line) =>
      line.includes("Focus path neighbors:"),
    ),
    "rootless import fixture: context command overview missed focus path neighbors",
  );
  assert(
    contextCommandOverviewFocusLines.some((line) =>
      line.includes("Focus path top match path:"),
    ),
    "rootless import fixture: context command overview missed focus dependency path",
  );
  assert(
    contextCommandOverviewFocusLines.some((line) =>
      line.includes("Focus path impact:"),
    ),
    "rootless import fixture: context command overview missed focus impact",
  );
  assert(
    siblingFocusContextCommandOverviewLines.some((line) =>
      line.includes("Focus path projects:"),
    ),
    "rootless import fixture: sibling focus context command overview missed focus path projects",
  );
  assert(
    siblingFocusContextCommandOverviewLines.some((line) =>
      line.includes("root_source=import"),
    ),
    "rootless import fixture: sibling focus context command overview missed focus root_source fact",
  );
  assert(
    siblingFocusContextCommandOverviewLines.some((line) =>
      line.includes("Focus path neighbors:"),
    ),
    "rootless import fixture: sibling focus context command overview missed focus path neighbors",
  );
  assert(
    siblingFocusContextCommandOverviewLines.some((line) =>
      line.includes("Focus path top match path:"),
    ),
    "rootless import fixture: sibling focus context command overview missed focus dependency path",
  );
  assert(
    siblingFocusContextCommandOverviewLines.some((line) =>
      line.includes("Focus path impact:"),
    ),
    "rootless import fixture: sibling focus context command overview missed focus impact",
  );
  assert(
    siblingFocusContextCommandOverviewText.includes(ROOTLESS_IMPORT_FOCUS_PATH),
    "rootless import fixture: sibling focus context command overview missed Main.java evidence",
  );
  const taskContextProjectSignalLines = collectLinesContaining(
    taskContext.prompt,
    "Project signals:",
  );
  assert(
    taskContextProjectSignalLines.some((line) =>
      line.includes("root_source=import"),
    ),
    "rootless import fixture: task context summary missed import root_source fact",
  );
  assert(
    taskContextProjectSignalLines.some((line) => line.includes("fact_sources=")),
    "rootless import fixture: task context summary missed fact_sources label",
  );
  assert(
    taskContextProjectSignalLines.some((line) => line.includes("files=3")),
    "rootless import fixture: task context summary missed durable fileCount fact",
  );
  assert(
    taskContextProjectSignalLines.some((line) => line.includes("code=3")),
    "rootless import fixture: task context summary missed durable codeFileCount fact",
  );
  assert(
    taskContext.prompt.includes("Relevant files for the current task:"),
    "rootless import fixture: task context prompt missed retrieval heading",
  );
  const taskContextFocusLines = collectFocusLines(taskContext.prompt);
  assert(
    taskContextFocusLines.some((line) => line.includes("Focus path projects:")),
    "rootless import fixture: task context prompt missed focus path projects",
  );
  assert(
    taskContextFocusLines.some((line) => line.includes("root_source=import")),
    "rootless import fixture: task context focus missed import root_source fact",
  );
  assert(
    taskContextFocusLines.some((line) => line.includes("fact_sources=")),
    "rootless import fixture: task context focus missed fact_sources label",
  );
  assert(
    taskContextFocusLines.some((line) => line.includes("Focus path neighbors:")),
    "rootless import fixture: task context prompt missed focus path neighbors",
  );
  assert(
    taskContextFocusLines.some((line) =>
      line.includes("Focus path top match path:"),
    ),
    "rootless import fixture: task context prompt missed focus dependency path",
  );
  assert(
    taskContextFocusLines.some((line) => line.includes("Focus path impact:")),
    "rootless import fixture: task context prompt missed focus impact",
  );
  assert(
    taskContext.prompt.includes(ROOTLESS_IMPORT_DEPENDENCY_FILE),
    "rootless import fixture: task context prompt missed BudgetService dependency evidence",
  );
  assert(
    siblingFocusTaskContextLines.some((line) =>
      line.includes("Focus path projects:"),
    ),
    "rootless import fixture: sibling focus task context missed focus path projects",
  );
  assert(
    siblingFocusTaskContextLines.some((line) =>
      line.includes("root_source=import"),
    ),
    "rootless import fixture: sibling focus task context missed focus root_source fact",
  );
  assert(
    siblingFocusTaskContextLines.some((line) =>
      line.includes("Focus path neighbors:"),
    ),
    "rootless import fixture: sibling focus task context missed focus path neighbors",
  );
  assert(
    siblingFocusTaskContextLines.some((line) =>
      line.includes("Focus path top match path:"),
    ),
    "rootless import fixture: sibling focus task context missed focus dependency path",
  );
  assert(
    siblingFocusTaskContextLines.some((line) =>
      line.includes("Focus path impact:"),
    ),
    "rootless import fixture: sibling focus task context missed focus impact",
  );
  assert(
    siblingFocusTaskContext.prompt.includes(ROOTLESS_IMPORT_FOCUS_PATH),
    "rootless import fixture: sibling focus task context missed Main.java evidence",
  );
  const contextCommandTaskProjectSignalLines = collectLinesContaining(
    contextCommandTaskPrompt,
    "Project signals:",
  );
  assert(
    contextCommandTaskProjectSignalLines.some((line) =>
      line.includes("root_source=import"),
    ),
    "rootless import fixture: context command task prompt missed import root_source fact",
  );
  assert(
    contextCommandTaskProjectSignalLines.some((line) =>
      line.includes("files=3"),
    ),
    "rootless import fixture: context command task prompt missed durable fileCount fact",
  );
  const contextCommandTaskFocusLines = collectFocusLines(
    contextCommandTaskPrompt,
  );
  assert(
    contextCommandTaskFocusLines.some((line) =>
      line.includes("Focus path projects:"),
    ),
    "rootless import fixture: context command task prompt missed focus path projects",
  );
  assert(
    contextCommandTaskFocusLines.some((line) =>
      line.includes("root_source=import"),
    ),
    "rootless import fixture: context command task prompt missed focus root_source fact",
  );
  assert(
    contextCommandTaskFocusLines.some((line) =>
      line.includes("Focus path neighbors:"),
    ),
    "rootless import fixture: context command task prompt missed focus path neighbors",
  );
  assert(
    contextCommandTaskFocusLines.some((line) =>
      line.includes("Focus path top match path:"),
    ),
    "rootless import fixture: context command task prompt missed focus dependency path",
  );
  assert(
    contextCommandTaskFocusLines.some((line) =>
      line.includes("Focus path impact:"),
    ),
    "rootless import fixture: context command task prompt missed focus impact",
  );
  assert(
    siblingFocusContextCommandTaskLines.some((line) =>
      line.includes("Focus path projects:"),
    ),
    "rootless import fixture: sibling focus context command task prompt missed focus path projects",
  );
  assert(
    siblingFocusContextCommandTaskLines.some((line) =>
      line.includes("root_source=import"),
    ),
    "rootless import fixture: sibling focus context command task prompt missed focus root_source fact",
  );
  assert(
    siblingFocusContextCommandTaskLines.some((line) =>
      line.includes("Focus path neighbors:"),
    ),
    "rootless import fixture: sibling focus context command task prompt missed focus path neighbors",
  );
  assert(
    siblingFocusContextCommandTaskLines.some((line) =>
      line.includes("Focus path top match path:"),
    ),
    "rootless import fixture: sibling focus context command task prompt missed focus dependency path",
  );
  assert(
    siblingFocusContextCommandTaskLines.some((line) =>
      line.includes("Focus path impact:"),
    ),
    "rootless import fixture: sibling focus context command task prompt missed focus impact",
  );
  assert(
    siblingFocusContextCommandTaskPrompt.includes(ROOTLESS_IMPORT_FOCUS_PATH),
    "rootless import fixture: sibling focus context command task prompt missed Main.java evidence",
  );
  assert(
    toolProjectLines.some(
      (line) =>
        line.includes(`Primary owner: ${ROOTLESS_IMPORT_EXPECTED_ROOT} [java`) &&
        line.includes("root_source=import") &&
        line.includes("fact_sources=") &&
        line.includes("import"),
    ),
    "rootless import fixture: repo_projects tool missed import-backed primary owner facts",
  );
  assert(
    toolProjectLines.some(
      (line) =>
        line.includes(`- ${ROOTLESS_IMPORT_EXPECTED_ROOT} | family=java`) &&
        line.includes("root_source=import") &&
        line.includes("fact_sources=") &&
        line.includes("import"),
    ),
    "rootless import fixture: repo_projects tool missed durable import project facts",
  );
  assert(
    toolSiblingProjectLines.some(
      (line) =>
        line.includes(`Primary owner: ${ROOTLESS_IMPORT_EXPECTED_ROOT} [java`) &&
        line.includes("root_source=import") &&
        line.includes("fact_sources=") &&
        line.includes("import"),
    ),
    "rootless import fixture: sibling repo_projects tool missed import-backed primary owner facts",
  );
  assert(
    toolSiblingProjectLines.some(
      (line) =>
        line.includes(`- ${ROOTLESS_IMPORT_EXPECTED_ROOT} | family=java`) &&
        line.includes("root_source=import") &&
        line.includes("fact_sources=") &&
        line.includes("import"),
    ),
    "rootless import fixture: sibling repo_projects tool missed durable import project facts",
  );
  assert(
    toolNeighborLines.some((line) => line.includes(`${ROOTLESS_IMPORT_FOCUS_PATH} (depth 1)`)),
    "rootless import fixture: repo_neighbors tool missed Main.java incoming dependency",
  );
  assert(
    toolDependencyPathLines.some((line) => line.includes("Found: yes")),
    "rootless import fixture: repo_dependency_path tool did not report a path",
  );
  assert(
    toolDependencyPathLines.some((line) =>
      line.includes(
        `${ROOTLESS_IMPORT_FOCUS_PATH} -> ${ROOTLESS_IMPORT_DEPENDENCY_FILE} (depends on)`,
      ),
    ),
    "rootless import fixture: repo_dependency_path tool missed Main -> BudgetService hop",
  );
  assert(
    toolImpactLines.some((line) =>
      line.includes(`- ${ROOTLESS_IMPORT_EXPECTED_ROOT} | families=java | files=1 | nearest_depth=1`),
    ),
    "rootless import fixture: repo_impact tool missed root project aggregation",
  );
  assert(
    toolImpactLines.some((line) =>
      line.includes(`- ${ROOTLESS_IMPORT_FOCUS_PATH} | depth=1`),
    ),
    "rootless import fixture: repo_impact tool missed Main.java",
  );
  assert(
    toolSymbolDefinitionLines.some((line) =>
      line.includes(
        "- BudgetService | kind=class | path=src/com/example/api/BudgetService.java:3",
      ),
    ),
    "rootless import fixture: repo_symbols tool missed BudgetService definition",
  );
  assert(
    toolSymbolReferenceLines.some((line) =>
      line.includes("- src/com/example | families=java | files=1 | references=1"),
    ),
    "rootless import fixture: repo_symbol_references tool missed project aggregation",
  );
  assert(
    toolSymbolReferenceLines.some((line) =>
      line.includes("- src/com/example/http/Main.java | count=1") &&
      line.includes("usage=import"),
    ),
    "rootless import fixture: repo_symbol_references tool missed Main.java import usage",
  );
  assert(
    toolSymbolGraphLines.some((line) => line.includes("Matched edges: 1")),
    "rootless import fixture: repo_symbol_graph tool missed matched edge count",
  );
  assert(
    toolSymbolGraphLines.some((line) =>
      line.includes("Edge sources (matched): semantic=1, text=0"),
    ),
    "rootless import fixture: repo_symbol_graph tool missed semantic edge source summary",
  );
  assert(
    toolSymbolGraphLines.some((line) =>
      line.includes("-> src/com/example/http/Main.java:3:") &&
      line.includes("| usage=import | source=semantic"),
    ),
    "rootless import fixture: repo_symbol_graph tool missed Main.java import edge",
  );
  const toolOverviewProjectSignalLines = collectLinesContaining(
    toolOverviewText,
    "Project signals:",
  );
  assert(
    toolOverviewProjectSignalLines.some((line) =>
      line.includes("root_source=import"),
    ),
    "rootless import fixture: repo_overview tool missed import root_source fact",
  );
  assert(
    toolOverviewProjectSignalLines.some((line) => line.includes("files=3")),
    "rootless import fixture: repo_overview tool missed durable fileCount fact",
  );
  const toolOverviewFocusLines = collectFocusLines(toolOverviewText);
  assert(
    toolOverviewFocusLines.some((line) => line.includes("Focus path projects:")),
    "rootless import fixture: repo_overview tool missed focus path projects",
  );
  assert(
    toolOverviewFocusLines.some((line) => line.includes("root_source=import")),
    "rootless import fixture: repo_overview tool missed focus root_source fact",
  );
  assert(
    toolOverviewFocusLines.some((line) => line.includes("Focus path neighbors:")),
    "rootless import fixture: repo_overview tool missed focus path neighbors",
  );
  assert(
    toolOverviewFocusLines.some((line) =>
      line.includes("Focus path top match path:"),
    ),
    "rootless import fixture: repo_overview tool missed focus dependency path",
  );
  assert(
    toolOverviewFocusLines.some((line) => line.includes("Focus path impact:")),
    "rootless import fixture: repo_overview tool missed focus impact",
  );
  assert(
    siblingFocusToolOverviewLines.some((line) =>
      line.includes("Focus path projects:"),
    ),
    "rootless import fixture: sibling focus repo_overview tool missed focus path projects",
  );
  assert(
    siblingFocusToolOverviewLines.some((line) =>
      line.includes("root_source=import"),
    ),
    "rootless import fixture: sibling focus repo_overview tool missed focus root_source fact",
  );
  assert(
    siblingFocusToolOverviewLines.some((line) =>
      line.includes("Focus path neighbors:"),
    ),
    "rootless import fixture: sibling focus repo_overview tool missed focus path neighbors",
  );
  assert(
    siblingFocusToolOverviewLines.some((line) =>
      line.includes("Focus path top match path:"),
    ),
    "rootless import fixture: sibling focus repo_overview tool missed focus dependency path",
  );
  assert(
    siblingFocusToolOverviewLines.some((line) =>
      line.includes("Focus path impact:"),
    ),
    "rootless import fixture: sibling focus repo_overview tool missed focus impact",
  );
  assert(
    toolSiblingOverviewText.includes(ROOTLESS_IMPORT_FOCUS_PATH),
    "rootless import fixture: sibling focus repo_overview tool missed Main.java evidence",
  );

  return {
    summaryHash,
    snapshotHash,
    totalFiles: summary.totalFiles,
    projectRoots: Object.freeze(
      summary.projects.map(
        (project) => `${project.root}:${project.family}:${project.rootSource}`,
      ),
    ),
    symbolDefinitionCount: summary.symbolDefinitions.length,
    symbolReferenceEdgeCount: summary.symbolReferenceEdges.length,
    dependencyEdgeCount: summary.edges.length,
    externalDependencyCount: summary.externalDependencyReferences.length,
    primaryProjectRoot: projectSignals.primaryProject.root,
    primaryProjectSource: projectSignals.primaryProject.rootSource,
    siblingProjectRoot: siblingProjectSignals.primaryProject.root,
    siblingProjectSource: siblingProjectSignals.primaryProject.rootSource,
    dependencyIncomingPaths: Object.freeze(
      dependencyNeighborhood.incoming.map(
        (neighbor) => `${neighbor.path}:${neighbor.depth}`,
      ),
    ),
    dependencyPathSteps: Object.freeze(
      dependencyPath.steps.map(
        (step) => `${step.fromPath}->${step.toPath}:${step.direction}`,
      ),
    ),
    impactPaths: Object.freeze(
      impactReport.files.map((file) => `${file.path}:${file.depth}`),
    ),
    impactProjectRoots: Object.freeze(
      impactReport.projects.map(
        (project) => `${project.root}:${project.nearestDepth}:${project.impactedFileCount}`,
      ),
    ),
    retrievalPaths: Object.freeze(retrieval.matches.map((match) => match.path)),
    siblingFocusRetrievalPaths: Object.freeze(
      siblingFocusRetrieval.matches.map((match) => match.path),
    ),
    siblingFocusRetrievalTopReasons: Object.freeze(
      siblingFocusRetrieval.matches.flatMap((match) =>
        match.path === ROOTLESS_IMPORT_FOCUS_PATH
          ? match.reasons.slice(0, 3)
          : [],
      ),
    ),
    overviewProjectSignalLines: Object.freeze(overviewProjectSignalLines),
    overviewFocusLines: Object.freeze(overviewFocusLines),
    siblingFocusOverviewLines: Object.freeze(siblingFocusOverviewLines),
    contextCommandOverviewProjectSignalLines: Object.freeze(
      contextCommandOverviewProjectSignalLines,
    ),
    contextCommandOverviewFocusLines: Object.freeze(
      contextCommandOverviewFocusLines,
    ),
    siblingFocusContextCommandOverviewLines: Object.freeze(
      siblingFocusContextCommandOverviewLines,
    ),
    taskContextProjectSignalLines: Object.freeze(taskContextProjectSignalLines),
    taskContextFocusLines: Object.freeze(taskContextFocusLines),
    siblingFocusTaskContextLines: Object.freeze(siblingFocusTaskContextLines),
    contextCommandTaskProjectSignalLines: Object.freeze(
      contextCommandTaskProjectSignalLines,
    ),
    contextCommandTaskFocusLines: Object.freeze(contextCommandTaskFocusLines),
    siblingFocusContextCommandTaskLines: Object.freeze(
      siblingFocusContextCommandTaskLines,
    ),
    toolProjectLines: Object.freeze(toolProjectLines),
    toolSiblingProjectLines: Object.freeze(toolSiblingProjectLines),
    toolNeighborLines: Object.freeze(toolNeighborLines),
    toolDependencyPathLines: Object.freeze(toolDependencyPathLines),
    toolImpactLines: Object.freeze(toolImpactLines),
    toolSymbolDefinitionLines: Object.freeze(toolSymbolDefinitionLines),
    toolSymbolReferenceLines: Object.freeze(toolSymbolReferenceLines),
    toolSymbolGraphLines: Object.freeze(toolSymbolGraphLines),
    toolOverviewProjectSignalLines: Object.freeze(toolOverviewProjectSignalLines),
    toolOverviewFocusLines: Object.freeze(toolOverviewFocusLines),
    siblingFocusToolOverviewLines: Object.freeze(siblingFocusToolOverviewLines),
  };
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

async function rebuildAndLoadCachedSummary(workspaceRoot: string): Promise<{
  context: ReturnType<typeof createWorkspaceRepositoryContext>;
  summary: RepoSummary;
  summaryHash: string;
  snapshotHash: string;
}> {
  const refreshContext = createWorkspaceRepositoryContext({
    workspaceRoot,
  });
  const refreshedSummary = await refreshContext.getSummary({
    forceRefresh: true,
  });
  const snapshot = await readRepositorySummarySnapshot(workspaceRoot);
  const cachedContext = createWorkspaceRepositoryContext({
    workspaceRoot,
  });
  const cachedSummary = await cachedContext.getSummary();
  const refreshedSummaryHash = hashStableValue(
    normalizeSummaryForHash(refreshedSummary),
  );
  const cachedSummaryHash = hashStableValue(
    normalizeSummaryForHash(cachedSummary),
  );
  const snapshotSummaryHash = hashStableValue(
    normalizeSummaryForHash(snapshot.summary),
  );

  assertEqual(
    cachedSummaryHash,
    refreshedSummaryHash,
    `${workspaceRoot}: cached summary hash diverged from forceRefresh result`,
  );
  assertEqual(
    snapshotSummaryHash,
    refreshedSummaryHash,
    `${workspaceRoot}: persisted snapshot summary hash diverged from forceRefresh result`,
  );
  const normalizedSnapshotHash = hashStableValue(normalizeSnapshotForHash(snapshot));
  const isolatedSnapshotHashes =
    await collectIsolatedSnapshotHashesForWorkspace(workspaceRoot);
  for (const [index, isolatedSnapshotHash] of isolatedSnapshotHashes.entries()) {
    assertEqual(
      isolatedSnapshotHash,
      normalizedSnapshotHash,
      `${workspaceRoot}: isolated snapshot hash #${index + 1} diverged from in-process rebuild`,
    );
  }

  return {
    context: cachedContext,
    summary: cachedSummary,
    summaryHash: cachedSummaryHash,
    snapshotHash: normalizedSnapshotHash,
  };
}

async function collectIsolatedSnapshotHashesForWorkspace(
  workspaceRoot: string,
): Promise<readonly string[]> {
  const cacheKey = createIsolatedSnapshotHashCacheKey(workspaceRoot);
  const cached = isolatedSnapshotHashCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const pending = (async () => {
    const firstHash = await collectIsolatedSnapshotHash(workspaceRoot);
    const secondHash = await collectIsolatedSnapshotHash(workspaceRoot);
    return Object.freeze([firstHash, secondHash]);
  })();
  isolatedSnapshotHashCache.set(cacheKey, pending);
  try {
    return await pending;
  } catch (error) {
    isolatedSnapshotHashCache.delete(cacheKey);
    throw error;
  }
}

async function collectIsolatedSnapshotHash(workspaceRoot: string): Promise<string> {
  const scriptPath = fileURLToPath(import.meta.url);
  const { stdout } = await execFile(process.execPath, [
    ...process.execArgv,
    scriptPath,
    SNAPSHOT_HASH_HELPER_FLAG,
    workspaceRoot,
  ]);
  const snapshotHash = stdout.trim();
  assert(
    snapshotHash.length > 0,
    `${workspaceRoot}: isolated snapshot hash helper returned empty output`,
  );
  return snapshotHash;
}

function createIsolatedSnapshotHashCacheKey(workspaceRoot: string): string {
  const envEntries = Object.entries(process.env)
    .filter(
      ([key, value]) =>
        key.startsWith("AUTOCODE_") && typeof value === "string" && value.length > 0,
    )
    .sort(([left], [right]) => left.localeCompare(right));
  return stableStringify({
    workspaceRoot,
    envEntries,
  });
}

async function emitSnapshotHashForWorkspace(workspaceRoot: string): Promise<void> {
  const refreshContext = createWorkspaceRepositoryContext({
    workspaceRoot,
  });
  await refreshContext.getSummary({
    forceRefresh: true,
  });
  const snapshot = await readRepositorySummarySnapshot(workspaceRoot);
  process.stdout.write(`${hashStableValue(normalizeSnapshotForHash(snapshot))}\n`);
}

async function readRepositorySummarySnapshot(
  workspaceRoot: string,
): Promise<{
  savedAt?: string;
  semanticSchemaVersion?: number;
  summary: RepoSummary;
}> {
  const path = getRepositorySummaryKnowledgePath(workspaceRoot);
  const raw = await readFile(path, "utf8");
  const snapshot = JSON.parse(raw) as {
    savedAt?: string;
    semanticSchemaVersion?: number;
    summary?: RepoSummary;
  };
  assert(
    snapshot &&
      typeof snapshot === "object" &&
      snapshot.summary &&
      typeof snapshot.summary === "object",
    `${workspaceRoot}: repository summary snapshot missing or malformed`,
  );
  return snapshot as {
    savedAt?: string;
    semanticSchemaVersion?: number;
    summary: RepoSummary;
  };
}

function normalizeSnapshotForHash(snapshot: {
  savedAt?: string;
  semanticSchemaVersion?: number;
  summary: RepoSummary;
}): {
  semanticSchemaVersion?: number;
  summary: ReturnType<typeof normalizeSummaryForHash>;
} {
  return {
    semanticSchemaVersion: snapshot.semanticSchemaVersion,
    summary: normalizeSummaryForHash(snapshot.summary),
  };
}

function normalizeSummaryForHash(summary: RepoSummary): Omit<RepoSummary, "scannedAt"> {
  const { scannedAt: _scannedAt, ...rest } = summary;
  return rest;
}

function hashStableValue(value: unknown): string {
  return createHash("sha256")
    .update(stableStringify(value))
    .digest("hex");
}

function stableStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function collectFocusLines(text: string): readonly string[] {
  return Object.freeze(
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.includes("Focus path ")),
  );
}

function collectLinesContaining(
  text: string,
  token: string,
): readonly string[] {
  return Object.freeze(
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.includes(token)),
  );
}

function collectLinesContainingAny(
  text: string,
  tokens: readonly string[],
): readonly string[] {
  return Object.freeze(
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => tokens.some((token) => line.includes(token))),
  );
}

function createPersistedTextConsumerQuery(
  symbolCase: PolyglotPersistedTextEdgeCase,
): string {
  return [
    symbolCase.name,
    symbolCase.kind,
    symbolCase.usageKind,
    symbolCase.referencePath,
  ].join(" ");
}

function getForbiddenSnapshotRetrievalPaths(
  symbolCase: PolyglotPersistedTextEdgeCase,
): readonly string[] | undefined {
  return symbolCase.forbiddenRetrievalPaths ?? symbolCase.forbiddenDefinitionPaths;
}

function assertPersistedTextPromptFocusEvidence(params: {
  label: string;
  text: string;
  symbolCase: PolyglotPersistedTextEdgeCase;
}): void {
  assert(
    params.text.includes("Workspace summary") ||
      params.text.includes("Workspace:"),
    `${params.label}: missed repository summary`,
  );
  assert(
    params.text.includes("Project signals:"),
    `${params.label}: missed project signals`,
  );
  assert(
    params.text.includes("Focus path projects:"),
    `${params.label}: missed focus path projects`,
  );
  assert(
    params.text.includes(params.symbolCase.referencePath),
    `${params.label}: missed focus path evidence`,
  );
}

function assertPersistedTextRetrievalFocusEvidence(params: {
  label: string;
  retrieval: { matches: readonly { path: string; reasons: readonly string[] }[] };
  symbolCase: PolyglotPersistedTextEdgeCase;
}): void {
  const matched = params.retrieval.matches.find(
    (match) =>
      match.path === params.symbolCase.referencePath ||
      match.path === params.symbolCase.definitionPath,
  );
  assert(matched, `${params.label}: missed selected retrieval path`);
  assert(
    matched.reasons.some(
      (reason) =>
        reason.includes("focus path") ||
        reason.includes("project root") ||
        reason.includes("graph distance"),
    ),
    `${params.label}: missed graph-aware retrieval reason`,
  );
}

function assertPersistedTextPromptRetrievalEvidence(params: {
  label: string;
  text: string;
  symbolCase: PolyglotPersistedTextEdgeCase;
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
  assert(matchedLine, `${params.label}: missed retrieval line for selected symbol paths`);
  assert(
    matchedLine.includes("focus path") ||
      matchedLine.includes("project root") ||
      matchedLine.includes("graph distance"),
    `${params.label}: missed graph-aware retrieval reason in prompt text`,
  );
}

function assertForbiddenPathsNotInSnapshotRetrievalMatches(params: {
  label: string;
  matches: readonly { path: string }[];
  forbiddenPaths?: readonly string[];
}): void {
  const forbiddenPath = params.forbiddenPaths?.find((path) =>
    params.matches.some((match) => match.path === path),
  );
  assert(
    !forbiddenPath,
    `${params.label}: leaked forbidden retrieval path ${forbiddenPath}`,
  );
}

function assertForbiddenPathsNotInSnapshotPromptRetrievalLines(params: {
  label: string;
  text: string;
  forbiddenPaths?: readonly string[];
}): void {
  const retrievalLines = collectLinesContaining(params.text, "score=");
  const forbiddenPath = params.forbiddenPaths?.find((path) =>
    retrievalLines.some((line) => line.includes(path)),
  );
  assert(
    !forbiddenPath,
    `${params.label}: leaked forbidden retrieval path ${forbiddenPath}`,
  );
}

function assertCurrentRepoFocusIntegrationLines(params: {
  label: string;
  lines: readonly string[];
}): void {
  const { label, lines } = params;
  assert(
    lines.some(
      (line) =>
        line.includes("Focus path neighbors:") &&
        line.includes("incoming:") &&
        line.includes("outgoing:"),
    ),
    `${label} missed focus path neighbors`,
  );
  assert(
    lines.some(
      (line) =>
        line.includes("Focus path top match path:") &&
        line.includes("hops:") &&
        line.includes("(depends on)"),
    ),
    `${label} missed focus dependency path`,
  );
  assert(
    lines.some(
      (line) =>
        line.includes("Focus path impact:") &&
        (
          line.includes("no impacted local dependents") ||
          (line.includes("files=") &&
            line.includes("projects=") &&
            line.includes("roots="))
        ),
    ),
    `${label} missed focus impact`,
  );
}

function assertCurrentRepoPromptRetrievalEvidence(params: {
  label: string;
  text: string;
}): void {
  const matchedLine = params.text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(
      (line) =>
        line.includes(CURRENT_REPO_RETRIEVAL_TOP_PATH) && line.includes("score="),
    );
  assert(matchedLine, `${params.label} missed retrieval line for current-repo top path`);
  for (const reason of CURRENT_REPO_RETRIEVAL_TOP_REASONS) {
    assert(
      matchedLine.includes(reason),
      `${params.label} missed retrieval reason: ${reason}`,
    );
  }
}

function assertCurrentRepoGraphAwarePromptRetrievalEvidence(params: {
  label: string;
  text: string;
}): void {
  const matchedLine = params.text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(
      (line) =>
        line.includes(CURRENT_REPO_GRAPH_RETRIEVAL_TOP_PATH) &&
        line.includes("score="),
    );
  assert(
    matchedLine,
    `${params.label} missed retrieval line for current-repo graph-aware top path`,
  );
  assert(
    matchedLine.includes(CURRENT_REPO_GRAPH_RETRIEVAL_REASON),
    `${params.label} missed graph-aware retrieval reason`,
  );
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortValue(item));
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  const sortedEntries = Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entryValue]) => [key, sortValue(entryValue)] as const);

  return Object.fromEntries(sortedEntries);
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
  await rm(path, {
    recursive: true,
    force: true,
    maxRetries: DIRECTORY_RM_MAX_RETRIES,
    retryDelay: DIRECTORY_RM_RETRY_DELAY_MS,
  });
  await mkdir(path, { recursive: true });
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

function assertDeepEqual<T>(actual: T, expected: T, message: string): void {
  const actualSerialized = stableStringify(actual);
  const expectedSerialized = stableStringify(expected);
  if (actualSerialized !== expectedSerialized) {
    throw new Error(
      `${message}\nexpected: ${expectedSerialized}\nactual: ${actualSerialized}`,
    );
  }
}

function createSmokeToolContext(
  workspaceRoot: string,
  repositoryContext: ToolContext["repositoryContext"],
): ToolContext {
  return {
    workspaceRoot,
    approvalMode: "always",
    role: "single-agent",
    runId: "knowledge-snapshot-consistency-smoke",
    repositoryContext,
  };
}

async function runSmokeTool(params: {
  label: string;
  tool: ToolDefinition;
  rawArgs: Record<string, unknown>;
  context: ToolContext;
}): Promise<string> {
  const result = await params.tool.run(params.rawArgs, params.context);
  assert(result.ok, `${params.label}: ${params.tool.name} did not succeed`);
  return result.content;
}

const helperWorkspaceRoot =
  process.argv[2] === SNAPSHOT_HASH_HELPER_FLAG ? process.argv[3] : null;
if (helperWorkspaceRoot) {
  await emitSnapshotHashForWorkspace(resolve(helperWorkspaceRoot));
} else {
  await main();
}
