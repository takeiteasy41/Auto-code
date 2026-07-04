import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { InMemoryRepositoryKnowledgeStore } from "./inMemoryRepositoryKnowledgeStore.js";
import type {
  PersistRepositoryKnowledgeRequest,
  RepositoryKnowledgeSnapshot,
} from "./repositoryKnowledgeTypes.js";
import { createWorkspaceRepositoryContext } from "./workspaceRepositoryContext.js";
import { isPathWithinRepositoryProjectRoot } from "./repositoryProjectModel.js";
import type {
  RepositoryProjectModel,
  RepositorySymbolGraph,
  RepositorySymbolReferences,
} from "./repositoryContextTypes.js";
import type {
  RepoSummary,
  RepositoryProjectFamily,
  RepositorySymbolKind,
  RepositorySymbolReferenceEdgeEntry,
  RepositorySymbolReferenceResolutionKind,
  RepositorySymbolReferenceUsageKind,
} from "./types.js";

type RealWorkspaceOwnerRootSmokeCase = {
  id: string;
  workspaceRoot: string;
  minTotalFiles: number;
  minSymbolReferenceEdgeCount?: number;
  minTextSymbolReferenceEdgeCount?: number;
  minSemanticSymbolReferenceEdgeCount?: number;
  expectedPersistedTextEdges?: readonly PersistedTextEdgeAssertion[];
  expectedPersistedSemanticEdges?: readonly PersistedTextEdgeAssertion[];
  forbiddenPersistedTextEdges?: readonly PersistedTextEdgeAssertion[];
  forbiddenPersistedSemanticEdges?: readonly PersistedTextEdgeAssertion[];
  minSymbolCases: number;
  referencePathPrefixes: readonly string[];
  usageKinds: readonly RepositorySymbolReferenceUsageKind[];
  optionalUsageKinds?: readonly RepositorySymbolReferenceUsageKind[];
  optional?: boolean;
  environment?: Readonly<Record<string, string>>;
  generatedFiles?: Readonly<Record<string, string>>;
  explicitSymbolCases?: readonly OwnerRootSymbolCase[];
  queryAssertionMode?: OwnerRootQueryAssertionMode;
};

type OwnerRootQueryAssertionMode = "full" | "default-only";

type OwnerRootSymbolCase = {
  name: string;
  kind: RepositorySymbolKind;
  family: RepositoryProjectFamily;
  usageKind: RepositorySymbolReferenceUsageKind;
  expectedRoot: string;
  definitionPath: string;
  definitionLine: number;
  referencePath: string;
  referenceLine?: number;
  referenceColumn?: number;
  expectedResolutionKind?: RepositorySymbolReferenceResolutionKind;
  expectedResolutionDetailIncludes?: string;
  requireResolutionOccurrenceIsolation?: boolean;
};

type PersistedTextEdgeAssertion = {
  definitionPath: string;
  referencePath: string;
  usageKind: RepositorySymbolReferenceUsageKind;
  referenceLine?: number;
  source?: "text" | "semantic";
  resolutionKind?: RepositorySymbolReferenceResolutionKind;
  resolutionDetailIncludes?: string;
};

type CandidateGroup = {
  key: string;
  name: string;
  kind: RepositorySymbolKind;
  family: RepositoryProjectFamily;
  usageKind: RepositorySymbolReferenceUsageKind;
  root: string;
  edges: readonly RepositorySymbolReferenceEdgeEntry[];
  representative: RepositorySymbolReferenceEdgeEntry;
};

const MAX_GROUP_REFERENCE_EDGES = 20;
const QUERY_LIMIT = 50;
const GENERATED_SMOKE_ROOT = ".auto-code/.tmp-p3-h2-owner-root-real-workspaces";
const DIRECTORY_RM_MAX_RETRIES = 10;
const DIRECTORY_RM_RETRY_DELAY_MS = 100;

const GENERATED_ROOTLESS_MULTILANG_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/__init__.py": "",
  "python/a/src/pkg/config.py": "AImportToken = 1\n",
  "python/a/src/app/use.py":
    "from pkg.config import AImportToken\n\ncurrent = 1\n",
  "python/b/src/pkg/__init__.py": "",
  "python/b/src/pkg/config.py": "AImportToken = 99\n",
  "rust/workspace/a/src/config.rs":
    "pub fn normalize_limit() -> usize {\n    10\n}\n",
  "rust/workspace/a/src/main.rs":
    "use crate::config::normalize_limit;\n\npub fn run() -> usize {\n    normalize_limit()\n}\n",
  "rust/workspace/src/config.rs":
    "pub fn normalize_limit() -> usize {\n    99\n}\n",
  "rust-path/workspace/a/src/helper.rs":
    "pub fn load() -> usize {\n    10\n}\n",
  "rust-path/workspace/a/src/alt.rs":
    "pub fn load() -> usize {\n    20\n}\n",
  "rust-path/workspace/a/src/main.rs": [
    "mod helper;",
    "mod alt;",
    "",
    "pub fn run() -> usize {",
    "    helper::load()",
    "}",
    "",
  ].join("\n"),
  "rust-path/workspace/src/helper.rs":
    "pub fn load() -> usize {\n    99\n}\n",
  "go/a/src/config/limit.go": "package config\n\nvar Limit = 1\n",
  "go/a/src/app/runner.go":
    'package app\n\nimport cfg "config"\n\nfunc Set() {\n\tcfg.Limit = 2\n}\n',
  "go/b/src/config/limit.go": "package config\n\nvar Limit = 99\n",
  "go-path/a/src/config/limit.go": "package config\n\nvar Limit = 1\n",
  "go-path/a/src/alt/limit.go": "package alt\n\nvar Limit = 2\n",
  "go-path/a/src/app/runner.go": [
    "package app",
    "",
    'import cfg "config"',
    "",
    "func Get() int {",
    "\treturn cfg.Limit",
    "}",
    "",
  ].join("\n"),
  "go-path/a/src/app/mirror.go": [
    "package app",
    "",
    'import altcfg "alt"',
    "",
    "func Other() int {",
    "\treturn altcfg.Limit",
    "}",
    "",
  ].join("\n"),
  "go-path/b/src/config/limit.go": "package config\n\nvar Limit = 99\n",
  "go-local/a/src/app/helper.go": [
    "package app",
    "",
    "func load() int {",
    "\treturn 1",
    "}",
    "",
  ].join("\n"),
  "go-local/a/src/app/runner.go": [
    "package app",
    "",
    "func run() int {",
    "\treturn load()",
    "}",
    "",
  ].join("\n"),
  "go-local/a/src/other/helper.go": [
    "package other",
    "",
    "func load() int {",
    "\treturn 2",
    "}",
    "",
  ].join("\n"),
  "go-local/b/src/app/helper.go": [
    "package app",
    "",
    "func load() int {",
    "\treturn 99",
    "}",
    "",
  ].join("\n"),
  "java-read/a/src/com/example/shared/AFormatter.java": [
    "package com.example.shared;",
    "",
    "public final class AFormatter {",
    "  public int format(int value) {",
    "    return value;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-read/a/src/com/example/shared/ReportUtil.java": [
    "package com.example.shared;",
    "",
    "public final class ReportUtil {",
    "  private final AFormatter formatter;",
    "",
    "  public ReportUtil(AFormatter formatter) {",
    "    this.formatter = formatter;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-read/a/src/com/example/http/Main.java": [
    "package com.example.http;",
    "",
    "import com.example.shared.ReportUtil;",
    "",
    "public class Main {",
    "  public ReportUtil create(ReportUtil util) {",
    "    return util;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-read/b/src/com/example/shared/AFormatter.java": [
    "package com.example.shared;",
    "",
    "public final class AFormatter {",
    "  public int format(int value) {",
    "    return value + 100;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-path/a/src/com/example/shared/Formatter.java": [
    "package com.example.shared;",
    "",
    "public final class Formatter {",
    "  public int format(int value) {",
    "    return value;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-path/a/src/com/example/http/Formatter.java": [
    "package com.example.http;",
    "",
    "public final class Formatter {",
    "  public int format(int value) {",
    "    return value + 10;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-path/a/src/com/example/shared/ReportUtil.java": [
    "package com.example.shared;",
    "",
    "public final class ReportUtil {",
    "  private final Formatter formatter;",
    "",
    "  public ReportUtil(Formatter formatter) {",
    "    this.formatter = formatter;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-path/a/src/com/example/http/Main.java": [
    "package com.example.http;",
    "",
    "import com.example.shared.ReportUtil;",
    "",
    "public class Main {",
    "  public ReportUtil create(ReportUtil util) {",
    "    return util;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-path/b/src/com/example/shared/Formatter.java": [
    "package com.example.shared;",
    "",
    "public final class Formatter {",
    "  public int format(int value) {",
    "    return value + 100;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java-new/src/com/example/api/BudgetService.java": [
    "package com.example.api;",
    "",
    "public class BudgetService {}",
    "",
  ].join("\n"),
  "java-new/other/com/example/api/BudgetService.java": [
    "package com.example.api;",
    "",
    "public class BudgetService {}",
    "",
  ].join("\n"),
  "java-new/src/com/example/app/Main.java": [
    "package com.example.app;",
    "",
    "import com.example.api.*;",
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
});

const GENERATED_ROOTLESS_MULTILANG_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "AImportToken",
    kind: "variable",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "call",
    expectedRoot: "rust/workspace/a",
    definitionPath: "rust/workspace/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/workspace/a/src/main.rs",
  },
  {
    name: "Formatter",
    kind: "class",
    family: "java",
    usageKind: "read",
    expectedRoot: "java-path/a/src/com/example",
    definitionPath: "java-path/a/src/com/example/shared/Formatter.java",
    definitionLine: 3,
    referencePath: "java-path/a/src/com/example/shared/ReportUtil.java",
  },
  {
    name: "Limit",
    kind: "variable",
    family: "go",
    usageKind: "write",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
  },
  {
    name: "BudgetService",
    kind: "class",
    family: "java",
    usageKind: "new",
    expectedRoot: "java-new/src/com/example",
    definitionPath: "java-new/src/com/example/api/BudgetService.java",
    definitionLine: 3,
    referencePath: "java-new/src/com/example/app/Main.java",
  },
  {
    name: "Base",
    kind: "class",
    family: "java",
    usageKind: "extends",
    expectedRoot: "java-extends/src/com/example",
    definitionPath: "java-extends/src/com/example/api/Base.java",
    definitionLine: 3,
    referencePath: "java-extends/src/com/example/app/Demo.java",
  },
  {
    name: "Contract",
    kind: "interface",
    family: "java",
    usageKind: "implements",
    expectedRoot: "java-implements/src/com/example",
    definitionPath: "java-implements/src/com/example/api/Contract.java",
    definitionLine: 3,
    referencePath: "java-implements/src/com/example/app/Demo.java",
  },
]);

const GENERATED_PERSISTED_TEXT_EDGE_PRECISION_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/__init__.py": "",
  "python/a/src/pkg/helper.py": "def load():\n    return 1\n",
  "python/a/src/pkg/alt.py": "def load():\n    return 2\n",
  "python/a/src/pkg/main.py": "from .helper import load\n\nvalue = load()\n",
  "python/b/src/pkg/__init__.py": "",
  "python/b/src/pkg/helper.py": "def load():\n    return 99\n",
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
  "java/a/src/com/example/shared/AltFormatterUtil.java": [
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
  "java/a/src/com/example/shared/ReportUtil.java": [
    "package com.example.shared;",
    "",
    "public final class ReportUtil {",
    "  public int value() {",
    "    return FormatterUtil.read() + FormatterUtil.SIZE;",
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
    "",
    "  public static int SIZE = 99;",
    "}",
    "",
  ].join("\n"),
});

const GENERATED_PERSISTED_TEXT_EDGE_PRECISION_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "call",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/helper.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
  },
  {
    name: "load",
    kind: "function",
    family: "rust",
    usageKind: "call",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/helper.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
  },
  {
    name: "load",
    kind: "function",
    family: "go",
    usageKind: "call",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/app/helper.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
  },
  {
    name: "read",
    kind: "function",
    family: "java",
    usageKind: "call",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 8,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
  },
]);

const GENERATED_PERSISTED_TEXT_EDGE_POLYGLOT_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/__init__.py": "",
  "python/a/src/pkg/config.py": "VALUE = 1\n",
  "python/a/src/pkg/main.py": "from .config import VALUE\n\ncurrent = VALUE\n",
  "python/b/src/pkg/__init__.py": "",
  "python/b/src/pkg/config.py": "VALUE = 99\n",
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

const GENERATED_PERSISTED_TEXT_EDGE_POLYGLOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "VALUE",
    kind: "variable",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
  },
  {
    name: "VALUE",
    kind: "variable",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
  },
  {
    name: "Limit",
    kind: "variable",
    family: "go",
    usageKind: "read",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/app/state.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/reader.go",
  },
  {
    name: "Limit",
    kind: "variable",
    family: "go",
    usageKind: "write",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/app/state.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/writer.go",
  },
  {
    name: "LIMIT",
    kind: "const",
    family: "rust",
    usageKind: "read",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/helper.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    usageKind: "write",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
  },
]);

const GENERATED_PERSISTED_TEXT_EDGE_POLYGLOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "import",
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "read",
  },
  {
    definitionPath: "go/a/src/app/state.go",
    referencePath: "go/a/src/app/reader.go",
    usageKind: "read",
  },
  {
    definitionPath: "go/a/src/app/state.go",
    referencePath: "go/a/src/app/writer.go",
    usageKind: "write",
  },
  {
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "read",
  },
  {
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "write",
  },
]);

const GENERATED_PERSISTED_TEXT_EDGE_POLYGLOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "import",
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "read",
  },
  {
    definitionPath: "go/b/src/app/state.go",
    referencePath: "go/a/src/app/reader.go",
    usageKind: "read",
  },
  {
    definitionPath: "go/b/src/app/state.go",
    referencePath: "go/a/src/app/writer.go",
    usageKind: "write",
  },
  {
    definitionPath: "rust/b/src/helper.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
  },
  {
    definitionPath: "java/a/src/com/example/shared/AltFormatterUtil.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "read",
  },
  {
    definitionPath: "java/a/src/com/example/shared/AltFormatterUtil.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "write",
  },
  {
    definitionPath: "java/b/src/com/example/shared/FormatterUtil.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "read",
  },
  {
    definitionPath: "java/b/src/com/example/shared/FormatterUtil.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "write",
  },
]);

const GENERATED_LARGE_PERSISTED_TEXT_EDGE_POLYGLOT_FILES = Object.freeze<
  Record<string, string>
>({
  ...GENERATED_PERSISTED_TEXT_EDGE_POLYGLOT_FILES,
  ...createWorkspacePaddingFiles(210),
});

const GENERATED_HEAVY_PYTHON_ROOT_FILES = Object.freeze<Record<string, string>>({
  "python/a/src/pkg/__init__.py": "",
  "python/a/src/pkg/config.py": "VALUE = 1\n",
  "python/a/src/pkg/main.py": "from .config import VALUE\n\ncurrent = VALUE\n",
  "python/b/src/pkg/__init__.py": "",
  "python/b/src/pkg/config.py": "VALUE = 99\n",
  ...createLanguagePaddingFiles({
    count: 210,
    basePath: "python/a/src/pkg",
    extension: ".py",
    renderContent: (name) => `# python padding ${name}\n`,
  }),
});

const GENERATED_HEAVY_PYTHON_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "VALUE",
    kind: "variable",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
  },
  {
    name: "VALUE",
    kind: "variable",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
  },
]);

const GENERATED_HEAVY_PYTHON_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "import",
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "read",
  },
]);

const GENERATED_HEAVY_PYTHON_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "import",
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "read",
  },
]);

const GENERATED_HEAVY_PYTHON_PACKAGE_NOISE_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/__init__.py": "",
  "python/a/src/pkg/helper.py": "def load():\n    return 1\n",
  "python/a/src/pkg/main.py": "from .helper import load\n\nvalue = load()\n",
  "python/b/src/pkg/__init__.py": "",
  "python/b/src/pkg/helper.py": "def load():\n    return 99\n",
  ...createLanguagePaddingFiles({
    count: 210,
    basePath: "python/a/src/noise",
    extension: ".py",
    renderContent: () => "def load():\n    return 1\n",
  }),
});

const GENERATED_HEAVY_PYTHON_PACKAGE_NOISE_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/helper.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "call",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/helper.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
  },
]);

const GENERATED_HEAVY_PYTHON_PACKAGE_NOISE_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/a/src/pkg/helper.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "import",
  },
  {
    definitionPath: "python/a/src/pkg/helper.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "call",
  },
]);

const GENERATED_HEAVY_PYTHON_PACKAGE_NOISE_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/b/src/pkg/helper.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "import",
  },
  {
    definitionPath: "python/b/src/pkg/helper.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "call",
  },
  {
    definitionPath: "python/a/src/noise/noise-000.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "call",
  },
]);

const GENERATED_HEAVY_PYTHON_EDITABLE_SRC_FILES = Object.freeze<
  Record<string, string>
>({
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
  "python-editable/services/api/src/acme_common/money.py": "class Money:\n    pass\n",
  "python-editable/services/api/acme_api/models/order.py": "class Order:\n    pass\n",
  "python-editable/services/api/acme_common/__init__.py": "",
  "python-editable/services/api/acme_common/money.py": "class Money:\n    pass\n",
  ...createLanguagePaddingFiles({
    count: 210,
    basePath: "python-editable/services/api/src/noise",
    extension: ".py",
    renderContent: (name) => `def unused_${name}():\n    return 0\n`,
  }),
});

const GENERATED_HEAVY_PYTHON_EDITABLE_SRC_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "Order",
    kind: "class",
    family: "python",
    usageKind: "import",
    expectedRoot: "python-editable/services/api",
    definitionPath: "python-editable/services/api/src/acme_api/models/order.py",
    definitionLine: 1,
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    referenceLine: 1,
  },
  {
    name: "Money",
    kind: "class",
    family: "python",
    usageKind: "import",
    expectedRoot: "python-editable/services/api",
    definitionPath: "python-editable/services/api/src/acme_common/money.py",
    definitionLine: 1,
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    referenceLine: 2,
  },
  {
    name: "Order",
    kind: "class",
    family: "python",
    usageKind: "call",
    expectedRoot: "python-editable/services/api",
    definitionPath: "python-editable/services/api/src/acme_api/models/order.py",
    definitionLine: 1,
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    referenceLine: 5,
  },
  {
    name: "Money",
    kind: "class",
    family: "python",
    usageKind: "call",
    expectedRoot: "python-editable/services/api",
    definitionPath: "python-editable/services/api/src/acme_common/money.py",
    definitionLine: 1,
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    referenceLine: 5,
  },
]);

const GENERATED_HEAVY_PYTHON_EDITABLE_SRC_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python-editable/services/api/src/acme_api/models/order.py",
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python-editable/services/api/src/acme_common/money.py",
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    usageKind: "import",
    referenceLine: 2,
  },
  {
    definitionPath: "python-editable/services/api/src/acme_api/models/order.py",
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    usageKind: "call",
    referenceLine: 5,
  },
  {
    definitionPath: "python-editable/services/api/src/acme_common/money.py",
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    usageKind: "call",
    referenceLine: 5,
  },
]);

const GENERATED_HEAVY_PYTHON_EDITABLE_SRC_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python-editable/services/api/acme_api/models/order.py",
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python-editable/services/api/acme_common/money.py",
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    usageKind: "import",
    referenceLine: 2,
  },
  {
    definitionPath: "python-editable/services/api/acme_api/models/order.py",
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    usageKind: "call",
    referenceLine: 5,
  },
  {
    definitionPath: "python-editable/services/api/acme_common/money.py",
    referencePath: "python-editable/services/api/src/acme_api/handlers/orders.py",
    usageKind: "call",
    referenceLine: 5,
  },
]);

const GENERATED_HEAVY_JAVA_PATH_FILES = Object.freeze<Record<string, string>>({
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
  "java/a/src/com/example/shared/ReportUtil.java": [
    "package com.example.shared;",
    "",
    "public final class ReportUtil {",
    "  private final Formatter formatter;",
    "",
    "  public ReportUtil(Formatter formatter) {",
    "    this.formatter = formatter;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java/a/src/com/example/http/Main.java": [
    "package com.example.http;",
    "",
    "import com.example.shared.ReportUtil;",
    "",
    "public class Main {",
    "  public ReportUtil create(ReportUtil util) {",
    "    return util;",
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
  "java/b/src/com/example/shared/Helper.java": [
    "package com.example.shared;",
    "",
    "public final class Helper {}",
    "",
  ].join("\n"),
  ...createLanguagePaddingFiles({
    count: 210,
    basePath: "java/a/src/com/example/noise",
    extension: ".java",
    renderContent: (name) =>
      [
        "package com.example.noise;",
        "",
        `public final class Noise${name} {}`,
        "",
      ].join("\n"),
  }),
});

const GENERATED_HEAVY_JAVA_PATH_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "Formatter",
    kind: "class",
    family: "java",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
  },
]);

const GENERATED_HEAVY_JAVA_PATH_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "read",
  },
]);

const GENERATED_HEAVY_JAVA_PATH_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/http/Formatter.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "read",
  },
  {
    definitionPath: "java/b/src/com/example/shared/Formatter.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "read",
  },
]);

const GENERATED_HEAVY_JAVA_COMMENT_NOISE_FILES = Object.freeze<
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
  "java/a/src/com/example/shared/ReportUtil.java": [
    "package com.example.shared;",
    "",
    "public final class ReportUtil {",
    "  private final Formatter formatter;",
    "",
    "  public ReportUtil(Formatter formatter) {",
    "    this.formatter = formatter;",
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
  ...createLanguagePaddingFiles({
    count: 210,
    basePath: "java/a/src/com/example/noise",
    extension: ".java",
    renderContent: (name) =>
      [
        "package com.example.noise;",
        "",
        `// Formatter comment noise ${name}`,
        `public final class Noise${name} {}`,
        "",
      ].join("\n"),
  }),
});

const GENERATED_HEAVY_JAVA_COMMENT_NOISE_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "Formatter",
    kind: "class",
    family: "java",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
  },
]);

const GENERATED_HEAVY_JAVA_COMMENT_NOISE_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "read",
  },
]);

const GENERATED_HEAVY_JAVA_COMMENT_NOISE_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/http/Formatter.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "read",
  },
  {
    definitionPath: "java/b/src/com/example/shared/Formatter.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "read",
  },
]);

const GENERATED_HEAVY_JAVA_STRING_NOISE_FILES = Object.freeze<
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
  "java/a/src/com/example/shared/ReportUtil.java": [
    "package com.example.shared;",
    "",
    "public final class ReportUtil {",
    "  private final Formatter formatter;",
    "",
    "  public ReportUtil(Formatter formatter) {",
    "    this.formatter = formatter;",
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
  ...createLanguagePaddingFiles({
    count: 210,
    basePath: "java/a/src/com/example/noise",
    extension: ".java",
    renderContent: (name) =>
      [
        "package com.example.noise;",
        "",
        `public final class Noise${name} {`,
        '  private static final String LABEL = "Formatter";',
        "}",
        "",
      ].join("\n"),
  }),
});

const GENERATED_HEAVY_JAVA_STRING_NOISE_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "Formatter",
    kind: "class",
    family: "java",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
  },
]);

const GENERATED_HEAVY_JAVA_STRING_NOISE_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "read",
  },
]);

const GENERATED_HEAVY_JAVA_STRING_NOISE_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/http/Formatter.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "read",
  },
  {
    definitionPath: "java/b/src/com/example/shared/Formatter.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "read",
  },
]);

const GENERATED_HEAVY_JAVA_PACKAGE_NOISE_FILES = Object.freeze<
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
  "java/a/src/com/example/shared/ReportUtil.java": [
    "package com.example.shared;",
    "",
    "public final class ReportUtil {",
    "  private final Formatter formatter;",
    "",
    "  public ReportUtil(Formatter formatter) {",
    "    this.formatter = formatter;",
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
  ...createLanguagePaddingFiles({
    count: 210,
    basePath: "java/a/src/com/example/noise",
    extension: ".java",
    renderContent: (name) =>
      [
        "package com.example.noise;",
        "",
        `public final class Noise${name} {`,
        "  private Formatter formatter;",
        "",
        `  public Noise${name}(Formatter formatter) {`,
        "    this.formatter = formatter;",
        "  }",
        "}",
        "",
      ].join("\n"),
  }),
});

const GENERATED_HEAVY_JAVA_PACKAGE_NOISE_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "Formatter",
    kind: "class",
    family: "java",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
  },
]);

const GENERATED_HEAVY_JAVA_PACKAGE_NOISE_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "read",
  },
]);

const GENERATED_HEAVY_JAVA_PACKAGE_NOISE_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/http/Formatter.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "read",
  },
  {
    definitionPath: "java/b/src/com/example/shared/Formatter.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "read",
  },
]);

const GENERATED_HEAVY_JAVA_STATIC_NOISE_FILES = Object.freeze<
  Record<string, string>
>({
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
    "    return 10;",
    "  }",
    "",
    "  public static int SIZE = 10;",
    "}",
    "",
  ].join("\n"),
  "java/a/src/com/example/shared/ReportUtil.java": [
    "package com.example.shared;",
    "",
    "public final class ReportUtil {",
    "  public int value() {",
    "    return FormatterUtil.read() + FormatterUtil.SIZE;",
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
    "",
    "  public static int SIZE = 99;",
    "}",
    "",
  ].join("\n"),
  ...createLanguagePaddingFiles({
    count: 210,
    basePath: "java/a/src/com/example/noise",
    extension: ".java",
    renderContent: (name) =>
      [
        "package com.example.noise;",
        "",
        `public final class Noise${name} {`,
        "  public static int read() {",
        "    return 1;",
        "  }",
        "}",
        "",
      ].join("\n"),
  }),
});

const GENERATED_HEAVY_JAVA_STATIC_NOISE_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "read",
    kind: "function",
    family: "java",
    usageKind: "call",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
  },
]);

const GENERATED_HEAVY_JAVA_STATIC_NOISE_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "call",
  },
]);

const GENERATED_HEAVY_JAVA_STATIC_NOISE_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/http/FormatterUtil.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "call",
  },
  {
    definitionPath: "java/b/src/com/example/shared/FormatterUtil.java",
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    usageKind: "call",
  },
]);

const GENERATED_JAVA_QUALIFIED_MULTI_DEFINITION_FILES = Object.freeze<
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
  "java/a/src/com/example/app/MixedMain.java": [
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
  "java/b/src/com/example/http/Formatter.java": [
    "package com.example.http;",
    "",
    "public final class Formatter {",
    "  public int format(int value) {",
    "    return value + 110;",
    "  }",
    "}",
    "",
  ].join("\n"),
});

const GENERATED_JAVA_QUALIFIED_MULTI_DEFINITION_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "Formatter",
    kind: "class",
    family: "java",
    usageKind: "new",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/app/MixedMain.java",
  },
  {
    name: "Formatter",
    kind: "class",
    family: "java",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/http/Formatter.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/app/MixedMain.java",
  },
]);

const GENERATED_JAVA_QUALIFIED_MULTI_DEFINITION_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "new",
    resolutionKind: "qualified",
    resolutionDetailIncludes: "com.example.shared.Formatter",
  },
  {
    definitionPath: "java/a/src/com/example/http/Formatter.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "read",
    resolutionKind: "qualified",
    resolutionDetailIncludes: "com.example.http.Formatter",
  },
]);

const GENERATED_JAVA_QUALIFIED_MULTI_DEFINITION_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/http/Formatter.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "new",
  },
  {
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "read",
  },
  {
    definitionPath: "java/b/src/com/example/shared/Formatter.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "new",
  },
  {
    definitionPath: "java/b/src/com/example/http/Formatter.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "read",
  },
]);

const GENERATED_JAVA_QUALIFIED_STATIC_MULTI_DEFINITION_FILES = Object.freeze<
  Record<string, string>
>({
  "java/a/src/com/example/shared/FormatterUtil.java": [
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
  "java/a/src/com/example/http/FormatterUtil.java": [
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
  "java/a/src/com/example/app/MixedMain.java": [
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
  "java/b/src/com/example/shared/FormatterUtil.java": [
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
  "java/b/src/com/example/http/FormatterUtil.java": [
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
});

const GENERATED_JAVA_QUALIFIED_STATIC_MULTI_DEFINITION_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "read",
    kind: "function",
    family: "java",
    usageKind: "call",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    referenceLine: 5,
  },
  {
    name: "read",
    kind: "function",
    family: "java",
    usageKind: "call",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/http/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    referenceLine: 6,
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 7,
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    referenceLine: 7,
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/http/FormatterUtil.java",
    definitionLine: 7,
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    referenceLine: 8,
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    usageKind: "write",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 7,
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    referenceLine: 12,
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    usageKind: "write",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/http/FormatterUtil.java",
    definitionLine: 7,
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    referenceLine: 13,
  },
]);

const GENERATED_JAVA_QUALIFIED_STATIC_MULTI_DEFINITION_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "call",
    referenceLine: 5,
  },
  {
    definitionPath: "java/a/src/com/example/http/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "call",
    referenceLine: 6,
  },
  {
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "read",
    referenceLine: 7,
  },
  {
    definitionPath: "java/a/src/com/example/http/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "read",
    referenceLine: 8,
  },
  {
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "write",
    referenceLine: 12,
  },
  {
    definitionPath: "java/a/src/com/example/http/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "write",
    referenceLine: 13,
  },
]);

const GENERATED_JAVA_QUALIFIED_STATIC_MULTI_DEFINITION_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/http/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "call",
    referenceLine: 5,
  },
  {
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "call",
    referenceLine: 6,
  },
  {
    definitionPath: "java/a/src/com/example/http/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "read",
    referenceLine: 7,
  },
  {
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "read",
    referenceLine: 8,
  },
  {
    definitionPath: "java/a/src/com/example/http/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "write",
    referenceLine: 12,
  },
  {
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "write",
    referenceLine: 13,
  },
  {
    definitionPath: "java/b/src/com/example/shared/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "call",
    referenceLine: 5,
  },
  {
    definitionPath: "java/b/src/com/example/http/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "call",
    referenceLine: 6,
  },
  {
    definitionPath: "java/b/src/com/example/shared/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "read",
    referenceLine: 7,
  },
  {
    definitionPath: "java/b/src/com/example/http/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "read",
    referenceLine: 8,
  },
  {
    definitionPath: "java/b/src/com/example/shared/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "write",
    referenceLine: 12,
  },
  {
    definitionPath: "java/b/src/com/example/http/FormatterUtil.java",
    referencePath: "java/a/src/com/example/app/MixedMain.java",
    usageKind: "write",
    referenceLine: 13,
  },
]);

const GENERATED_JAVA_SAME_FILE_OVERLOAD_MULTI_DEFINITION_FILES = Object.freeze<
  Record<string, string>
>({
  "java/a/src/com/example/shared/FormatterUtil.java": [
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
  "java/a/src/com/example/app/Main.java": [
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
  "java/b/src/com/example/shared/FormatterUtil.java": [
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
});

const GENERATED_JAVA_SAME_FILE_OVERLOAD_MULTI_DEFINITION_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "read",
    kind: "function",
    family: "java",
    usageKind: "call",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/app/Main.java",
    referenceLine: 7,
  },
  {
    name: "read",
    kind: "function",
    family: "java",
    usageKind: "call",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 8,
    referencePath: "java/a/src/com/example/app/Main.java",
    referenceLine: 8,
  },
  {
    name: "read",
    kind: "function",
    family: "java",
    usageKind: "call",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 12,
    referencePath: "java/a/src/com/example/app/Main.java",
    referenceLine: 9,
  },
]);

const GENERATED_JAVA_SAME_FILE_OVERLOAD_MULTI_DEFINITION_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "call",
      referenceLine: 7,
      resolutionKind: "call-arity",
      resolutionDetailIncludes: "read/0",
    },
    {
      definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "call",
      referenceLine: 8,
      resolutionKind: "call-arity",
      resolutionDetailIncludes: "read/1",
    },
    {
      definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "call",
      referenceLine: 9,
      resolutionKind: "call-arity",
      resolutionDetailIncludes: "read/2",
    },
  ]);

const GENERATED_JAVA_SAME_FILE_OVERLOAD_MULTI_DEFINITION_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "call",
      referenceLine: 7,
      resolutionKind: "call-arity",
      resolutionDetailIncludes: "read/1",
    },
    {
      definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "call",
      referenceLine: 7,
      resolutionKind: "call-arity",
      resolutionDetailIncludes: "read/2",
    },
    {
      definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "call",
      referenceLine: 8,
      resolutionKind: "call-arity",
      resolutionDetailIncludes: "read/0",
    },
    {
      definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "call",
      referenceLine: 8,
      resolutionKind: "call-arity",
      resolutionDetailIncludes: "read/2",
    },
    {
      definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "call",
      referenceLine: 9,
      resolutionKind: "call-arity",
      resolutionDetailIncludes: "read/0",
    },
    {
      definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "call",
      referenceLine: 9,
      resolutionKind: "call-arity",
      resolutionDetailIncludes: "read/1",
    },
    {
      definitionPath: "java/b/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "call",
      referenceLine: 7,
    },
    {
      definitionPath: "java/b/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "call",
      referenceLine: 8,
    },
    {
      definitionPath: "java/b/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "call",
      referenceLine: 9,
    },
  ]);

const GENERATED_OVER_LIMIT_JAVA_QUALIFIED_MULTI_DEFINITION_FILES =
  Object.freeze<Record<string, string>>({
    ...GENERATED_JAVA_QUALIFIED_MULTI_DEFINITION_FILES,
    ...createLanguagePaddingFiles({
      count: 24,
      basePath: "java/a/src/com/example/shared/noise",
      extension: ".java",
      renderContent: (name) =>
        [
          "package com.example.shared.noise;",
          "",
          `public final class SharedNoise${name} {`,
          "  public int value() {",
          "    return 0;",
          "  }",
          "}",
          "",
        ].join("\n"),
    }),
    ...createLanguagePaddingFiles({
      count: 24,
      basePath: "java/a/src/com/example/http/noise",
      extension: ".java",
      renderContent: (name) =>
        [
          "package com.example.http.noise;",
          "",
          `public final class HttpNoise${name} {`,
          "  public int value() {",
          "    return 0;",
          "  }",
          "}",
          "",
        ].join("\n"),
    }),
  });

const GENERATED_JAVA_STATIC_WILDCARD_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "java/a/src/com/example/api/Limits.java": [
    "package com.example.api;",
    "",
    "public final class Limits {",
    "  public static int VALUE = 1;",
    "",
    "  public static int load() {",
    "    return 1;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java/a/src/com/example/app/Main.java": [
    "package com.example.app;",
    "",
    "import static com.example.api.Limits.*;",
    "",
    "public final class Main {",
    "  public int run() {",
    "    int current = VALUE;",
    "    VALUE = 2;",
    "    return load() + current;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java/b/src/com/example/api/Limits.java": [
    "package com.example.api;",
    "",
    "public final class Limits {",
    "  public static int VALUE = 99;",
    "",
    "  public static int load() {",
    "    return 99;",
    "  }",
    "}",
    "",
  ].join("\n"),
});

const GENERATED_JAVA_STATIC_WILDCARD_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "java",
    usageKind: "import",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/api/Limits.java",
    definitionLine: 6,
    referencePath: "java/a/src/com/example/app/Main.java",
    referenceLine: 3,
  },
  {
    name: "VALUE",
    kind: "variable",
    family: "java",
    usageKind: "import",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/api/Limits.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/app/Main.java",
    referenceLine: 3,
  },
  {
    name: "VALUE",
    kind: "variable",
    family: "java",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/api/Limits.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/app/Main.java",
    referenceLine: 7,
  },
  {
    name: "VALUE",
    kind: "variable",
    family: "java",
    usageKind: "write",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/api/Limits.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/app/Main.java",
    referenceLine: 8,
  },
  {
    name: "load",
    kind: "function",
    family: "java",
    usageKind: "call",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/api/Limits.java",
    definitionLine: 6,
    referencePath: "java/a/src/com/example/app/Main.java",
    referenceLine: 9,
  },
]);

const GENERATED_JAVA_STATIC_WILDCARD_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/api/Limits.java",
    referencePath: "java/a/src/com/example/app/Main.java",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "java/a/src/com/example/api/Limits.java",
    referencePath: "java/a/src/com/example/app/Main.java",
    usageKind: "read",
    referenceLine: 7,
  },
  {
    definitionPath: "java/a/src/com/example/api/Limits.java",
    referencePath: "java/a/src/com/example/app/Main.java",
    usageKind: "write",
    referenceLine: 8,
  },
  {
    definitionPath: "java/a/src/com/example/api/Limits.java",
    referencePath: "java/a/src/com/example/app/Main.java",
    usageKind: "call",
    referenceLine: 9,
  },
]);

const GENERATED_JAVA_STATIC_WILDCARD_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/b/src/com/example/api/Limits.java",
    referencePath: "java/a/src/com/example/app/Main.java",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "java/b/src/com/example/api/Limits.java",
    referencePath: "java/a/src/com/example/app/Main.java",
    usageKind: "read",
    referenceLine: 7,
  },
  {
    definitionPath: "java/b/src/com/example/api/Limits.java",
    referencePath: "java/a/src/com/example/app/Main.java",
    usageKind: "write",
    referenceLine: 8,
  },
  {
    definitionPath: "java/b/src/com/example/api/Limits.java",
    referencePath: "java/a/src/com/example/app/Main.java",
    usageKind: "call",
    referenceLine: 9,
  },
]);

const GENERATED_JAVA_MAVEN_MULTI_MODULE_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "pom.xml":
    "<project><modelVersion>4.0.0</modelVersion><groupId>com.acme</groupId><artifactId>acme-parent</artifactId><version>0.1.0</version><packaging>pom</packaging><modules><module>services/billing</module><module>libs/shared</module></modules></project>\n",
  "services/billing/pom.xml":
    "<project><modelVersion>4.0.0</modelVersion><parent><groupId>com.acme</groupId><artifactId>acme-parent</artifactId><version>0.1.0</version></parent><artifactId>billing</artifactId></project>\n",
  "services/billing/src/main/java/com/acme/shared/Money.java":
    "package com.acme.shared;\n\npublic class Money {}\n",
  "services/billing/src/main/java/com/acme/billing/BillingService.java": [
    "package com.acme.billing;",
    "",
    "import com.acme.shared.Money;",
    "",
    "public class BillingService {",
    "  private final Money money = new Money();",
    "}",
    "",
  ].join("\n"),
  "libs/shared/pom.xml":
    "<project><modelVersion>4.0.0</modelVersion><parent><groupId>com.acme</groupId><artifactId>acme-parent</artifactId><version>0.1.0</version></parent><artifactId>shared</artifactId></project>\n",
  "libs/shared/src/main/java/com/acme/shared/Money.java":
    "package com.acme.shared;\n\npublic class Money {}\n",
});

const GENERATED_JAVA_MAVEN_MULTI_MODULE_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "Money",
    kind: "class",
    family: "java",
    usageKind: "import",
    expectedRoot: "services/billing",
    definitionPath: "services/billing/src/main/java/com/acme/shared/Money.java",
    definitionLine: 3,
    referencePath: "services/billing/src/main/java/com/acme/billing/BillingService.java",
    referenceLine: 3,
  },
  {
    name: "Money",
    kind: "class",
    family: "java",
    usageKind: "new",
    expectedRoot: "services/billing",
    definitionPath: "services/billing/src/main/java/com/acme/shared/Money.java",
    definitionLine: 3,
    referencePath: "services/billing/src/main/java/com/acme/billing/BillingService.java",
    referenceLine: 6,
  },
]);

const GENERATED_JAVA_MAVEN_MULTI_MODULE_OWNER_ROOT_EXPECTED_SEMANTIC_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "services/billing/src/main/java/com/acme/shared/Money.java",
    referencePath: "services/billing/src/main/java/com/acme/billing/BillingService.java",
    usageKind: "import",
    referenceLine: 3,
    source: "semantic",
  },
  {
    definitionPath: "services/billing/src/main/java/com/acme/shared/Money.java",
    referencePath: "services/billing/src/main/java/com/acme/billing/BillingService.java",
    usageKind: "new",
    referenceLine: 6,
    source: "semantic",
  },
]);

const GENERATED_JAVA_MAVEN_MULTI_MODULE_OWNER_ROOT_FORBIDDEN_SEMANTIC_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "libs/shared/src/main/java/com/acme/shared/Money.java",
    referencePath: "services/billing/src/main/java/com/acme/billing/BillingService.java",
    usageKind: "import",
    referenceLine: 3,
    source: "semantic",
  },
  {
    definitionPath: "libs/shared/src/main/java/com/acme/shared/Money.java",
    referencePath: "services/billing/src/main/java/com/acme/billing/BillingService.java",
    usageKind: "new",
    referenceLine: 6,
    source: "semantic",
  },
]);

const GENERATED_JAVA_GRADLE_MULTI_MODULE_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "settings.gradle":
    "rootProject.name = 'acme-platform'\ninclude 'services:orders', 'libs:common'\n",
  "services/orders/build.gradle": "plugins { id 'java' }\n",
  "services/orders/src/main/java/com/acme/common/ClockUtil.java": [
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
  "services/orders/src/main/java/com/acme/orders/OrderService.java": [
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
  "libs/common/build.gradle": "plugins { id 'java-library' }\n",
  "libs/common/src/main/java/com/acme/common/ClockUtil.java": [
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
});

const GENERATED_JAVA_GRADLE_MULTI_MODULE_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "ClockUtil",
    kind: "class",
    family: "java",
    usageKind: "import",
    expectedRoot: "services/orders",
    definitionPath: "services/orders/src/main/java/com/acme/common/ClockUtil.java",
    definitionLine: 3,
    referencePath: "services/orders/src/main/java/com/acme/orders/OrderService.java",
    referenceLine: 3,
  },
  {
    name: "read",
    kind: "function",
    family: "java",
    usageKind: "call",
    expectedRoot: "services/orders",
    definitionPath: "services/orders/src/main/java/com/acme/common/ClockUtil.java",
    definitionLine: 5,
    referencePath: "services/orders/src/main/java/com/acme/orders/OrderService.java",
    referenceLine: 7,
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    usageKind: "read",
    expectedRoot: "services/orders",
    definitionPath: "services/orders/src/main/java/com/acme/common/ClockUtil.java",
    definitionLine: 4,
    referencePath: "services/orders/src/main/java/com/acme/orders/OrderService.java",
    referenceLine: 7,
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    usageKind: "write",
    expectedRoot: "services/orders",
    definitionPath: "services/orders/src/main/java/com/acme/common/ClockUtil.java",
    definitionLine: 4,
    referencePath: "services/orders/src/main/java/com/acme/orders/OrderService.java",
    referenceLine: 11,
  },
]);

const GENERATED_JAVA_GRADLE_MULTI_MODULE_OWNER_ROOT_EXPECTED_TEXT_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "services/orders/src/main/java/com/acme/common/ClockUtil.java",
    referencePath: "services/orders/src/main/java/com/acme/orders/OrderService.java",
    usageKind: "call",
    referenceLine: 7,
  },
  {
    definitionPath: "services/orders/src/main/java/com/acme/common/ClockUtil.java",
    referencePath: "services/orders/src/main/java/com/acme/orders/OrderService.java",
    usageKind: "read",
    referenceLine: 7,
  },
  {
    definitionPath: "services/orders/src/main/java/com/acme/common/ClockUtil.java",
    referencePath: "services/orders/src/main/java/com/acme/orders/OrderService.java",
    usageKind: "write",
    referenceLine: 11,
  },
]);

const GENERATED_JAVA_GRADLE_MULTI_MODULE_OWNER_ROOT_EXPECTED_SEMANTIC_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "services/orders/src/main/java/com/acme/common/ClockUtil.java",
    referencePath: "services/orders/src/main/java/com/acme/orders/OrderService.java",
    usageKind: "import",
    referenceLine: 3,
    source: "semantic",
  },
]);

const GENERATED_JAVA_GRADLE_MULTI_MODULE_OWNER_ROOT_FORBIDDEN_TEXT_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "libs/common/src/main/java/com/acme/common/ClockUtil.java",
    referencePath: "services/orders/src/main/java/com/acme/orders/OrderService.java",
    usageKind: "call",
    referenceLine: 7,
  },
  {
    definitionPath: "libs/common/src/main/java/com/acme/common/ClockUtil.java",
    referencePath: "services/orders/src/main/java/com/acme/orders/OrderService.java",
    usageKind: "read",
    referenceLine: 7,
  },
  {
    definitionPath: "libs/common/src/main/java/com/acme/common/ClockUtil.java",
    referencePath: "services/orders/src/main/java/com/acme/orders/OrderService.java",
    usageKind: "write",
    referenceLine: 11,
  },
]);

const GENERATED_JAVA_GRADLE_MULTI_MODULE_OWNER_ROOT_FORBIDDEN_SEMANTIC_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "libs/common/src/main/java/com/acme/common/ClockUtil.java",
    referencePath: "services/orders/src/main/java/com/acme/orders/OrderService.java",
    usageKind: "import",
    referenceLine: 3,
    source: "semantic",
  },
]);

const GENERATED_GO_MODULE_PATH_IMPORT_FACT_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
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
});

const GENERATED_GO_MODULE_PATH_IMPORT_FACT_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "Load",
    kind: "function",
    family: "go",
    usageKind: "import",
    expectedRoot: "services/go-api",
    definitionPath: "services/go-api/internal/config/load.go",
    definitionLine: 3,
    referencePath: "services/go-api/cmd/server/main.go",
    referenceLine: 4,
  },
  {
    name: "Load",
    kind: "function",
    family: "go",
    usageKind: "call",
    expectedRoot: "services/go-api",
    definitionPath: "services/go-api/internal/config/load.go",
    definitionLine: 3,
    referencePath: "services/go-api/cmd/server/main.go",
    referenceLine: 9,
  },
]);

const GENERATED_GO_MODULE_PATH_IMPORT_FACT_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "services/go-api/internal/config/load.go",
    referencePath: "services/go-api/cmd/server/main.go",
    usageKind: "import",
    referenceLine: 4,
  },
  {
    definitionPath: "services/go-api/internal/config/load.go",
    referencePath: "services/go-api/cmd/server/main.go",
    usageKind: "call",
    referenceLine: 9,
  },
]);

const GENERATED_GO_MODULE_PATH_ROOT_SCORE_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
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
  "internal/config/load.go":
    "package config\n\nfunc Load() int {\n\treturn 99\n}\n",
  "pkg/render/render.go": "package render\n\nfunc Render() int {\n\treturn 88\n}\n",
});

const GENERATED_GO_MODULE_PATH_ROOT_SCORE_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "Load",
    kind: "function",
    family: "go",
    usageKind: "import",
    expectedRoot: "services/go-api",
    definitionPath: "services/go-api/internal/config/load.go",
    definitionLine: 3,
    referencePath: "services/go-api/cmd/server/main.go",
    referenceLine: 4,
  },
  {
    name: "Load",
    kind: "function",
    family: "go",
    usageKind: "call",
    expectedRoot: "services/go-api",
    definitionPath: "services/go-api/internal/config/load.go",
    definitionLine: 3,
    referencePath: "services/go-api/cmd/server/main.go",
    referenceLine: 9,
  },
]);

const GENERATED_GO_MODULE_PATH_ROOT_SCORE_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "services/go-api/internal/config/load.go",
    referencePath: "services/go-api/cmd/server/main.go",
    usageKind: "import",
    referenceLine: 4,
  },
  {
    definitionPath: "services/go-api/internal/config/load.go",
    referencePath: "services/go-api/cmd/server/main.go",
    usageKind: "call",
    referenceLine: 9,
  },
]);

const GENERATED_GO_MODULE_PATH_ROOT_SCORE_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "internal/config/load.go",
    referencePath: "services/go-api/cmd/server/main.go",
    usageKind: "import",
    referenceLine: 4,
  },
  {
    definitionPath: "internal/config/load.go",
    referencePath: "services/go-api/cmd/server/main.go",
    usageKind: "call",
    referenceLine: 9,
  },
]);

const GENERATED_GO_ALIAS_MULTI_DEFINITION_FILES = Object.freeze<
  Record<string, string>
>({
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
});

const GENERATED_GO_ALIAS_MULTI_DEFINITION_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "Limit",
    kind: "variable",
    family: "go",
    usageKind: "import",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 4,
  },
  {
    name: "Limit",
    kind: "variable",
    family: "go",
    usageKind: "import",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/alt/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 5,
  },
  {
    name: "Limit",
    kind: "variable",
    family: "go",
    usageKind: "read",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 9,
  },
  {
    name: "Limit",
    kind: "variable",
    family: "go",
    usageKind: "read",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/alt/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 9,
  },
  {
    name: "Limit",
    kind: "variable",
    family: "go",
    usageKind: "write",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 13,
  },
  {
    name: "Limit",
    kind: "variable",
    family: "go",
    usageKind: "write",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/alt/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 14,
  },
]);

const GENERATED_GO_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "go/a/src/config/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "import",
    referenceLine: 4,
  },
  {
    definitionPath: "go/a/src/alt/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "import",
    referenceLine: 5,
  },
  {
    definitionPath: "go/a/src/config/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "read",
    referenceLine: 9,
  },
  {
    definitionPath: "go/a/src/alt/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "read",
    referenceLine: 9,
  },
  {
    definitionPath: "go/a/src/config/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "write",
    referenceLine: 13,
  },
  {
    definitionPath: "go/a/src/alt/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "write",
    referenceLine: 14,
  },
]);

const GENERATED_GO_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "go/b/src/config/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "import",
    referenceLine: 4,
  },
  {
    definitionPath: "go/b/src/alt/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "import",
    referenceLine: 5,
  },
  {
    definitionPath: "go/b/src/config/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "read",
    referenceLine: 9,
  },
  {
    definitionPath: "go/b/src/alt/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "read",
    referenceLine: 9,
  },
  {
    definitionPath: "go/b/src/config/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "write",
    referenceLine: 13,
  },
  {
    definitionPath: "go/b/src/alt/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "write",
    referenceLine: 14,
  },
]);

const GENERATED_GO_DOT_IMPORT_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "go/a/src/config/limit.go": "package config\n\nvar Limit = 1\n",
  "go/a/src/app/runner.go": [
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
  "go/b/src/config/limit.go": "package config\n\nvar Limit = 99\n",
});

const GENERATED_GO_DOT_IMPORT_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "Limit",
    kind: "variable",
    family: "go",
    usageKind: "import",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 3,
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: ".:config",
  },
  {
    name: "Limit",
    kind: "variable",
    family: "go",
    usageKind: "read",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 6,
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: ".:config",
  },
  {
    name: "Limit",
    kind: "variable",
    family: "go",
    usageKind: "write",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 7,
    expectedResolutionKind: "wildcard",
    expectedResolutionDetailIncludes: ".:config",
  },
]);

const GENERATED_GO_DOT_IMPORT_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "go/a/src/config/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "go/a/src/config/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "read",
    referenceLine: 6,
  },
  {
    definitionPath: "go/a/src/config/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "write",
    referenceLine: 7,
  },
]);

const GENERATED_GO_DOT_IMPORT_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "go/b/src/config/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "go/b/src/config/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "read",
    referenceLine: 6,
  },
  {
    definitionPath: "go/b/src/config/limit.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "write",
    referenceLine: 7,
  },
]);

const GENERATED_RUST_ALIAS_MULTI_DEFINITION_FILES = Object.freeze<
  Record<string, string>
>({
  "rust/a/src/shared.rs": "pub fn load() -> usize {\n    1\n}\n",
  "rust/a/src/http.rs": "pub fn load() -> usize {\n    10\n}\n",
  "rust/a/src/main.rs": [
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
  "rust/b/src/shared.rs": "pub fn load() -> usize {\n    99\n}\n",
  "rust/b/src/http.rs": "pub fn load() -> usize {\n    109\n}\n",
});

const GENERATED_RUST_ALIAS_MULTI_DEFINITION_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 4,
  },
  {
    name: "load",
    kind: "function",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 5,
  },
  {
    name: "load",
    kind: "function",
    family: "rust",
    usageKind: "call",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 8,
  },
  {
    name: "load",
    kind: "function",
    family: "rust",
    usageKind: "call",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 9,
  },
]);

const GENERATED_RUST_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "rust/a/src/shared.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 4,
    resolutionKind: "alias-local",
    resolutionDetailIncludes: "shared_cfg",
  },
  {
    definitionPath: "rust/a/src/http.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 5,
    resolutionKind: "alias-local",
    resolutionDetailIncludes: "http_cfg",
  },
  {
    definitionPath: "rust/a/src/shared.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
    referenceLine: 8,
    resolutionKind: "qualified",
    resolutionDetailIncludes: "shared_cfg",
  },
  {
    definitionPath: "rust/a/src/http.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
    referenceLine: 9,
    resolutionKind: "qualified",
    resolutionDetailIncludes: "http_cfg",
  },
]);

const GENERATED_RUST_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "rust/a/src/http.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 4,
  },
  {
    definitionPath: "rust/a/src/shared.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 5,
  },
  {
    definitionPath: "rust/a/src/http.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
    referenceLine: 8,
  },
  {
    definitionPath: "rust/a/src/shared.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
    referenceLine: 9,
  },
  {
    definitionPath: "rust/b/src/shared.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 4,
  },
  {
    definitionPath: "rust/b/src/http.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 5,
  },
  {
    definitionPath: "rust/b/src/shared.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
    referenceLine: 8,
  },
  {
    definitionPath: "rust/b/src/http.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
    referenceLine: 9,
  },
]);

const GENERATED_HEAVY_RUST_ALIAS_MULTI_DEFINITION_FILES = Object.freeze<
  Record<string, string>
>({
  "rust/a/src/shared.rs": "pub fn load() -> usize {\n    1\n}\n",
  "rust/a/src/http.rs": "pub fn load() -> usize {\n    10\n}\n",
  "rust/a/src/main.rs": [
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
  "rust/b/src/shared.rs": "pub fn load() -> usize {\n    99\n}\n",
  "rust/b/src/http.rs": "pub fn load() -> usize {\n    109\n}\n",
  ...createLanguagePaddingFiles({
    count: 210,
    basePath: "rust/a/src/noise",
    extension: ".rs",
    renderContent: (name) =>
      [
        `pub fn unused_${name}() -> usize {`,
        "    0",
        "}",
        "",
      ].join("\n"),
  }),
});

const GENERATED_HEAVY_RUST_REEXPORT_ALIAS_MULTI_DEFINITION_FILES = Object.freeze<
  Record<string, string>
>({
  "rust/a/src/shared.rs": "pub fn load() -> usize {\n    1\n}\n",
  "rust/a/src/http.rs": "pub fn load() -> usize {\n    10\n}\n",
  "rust/a/src/bridge.rs": [
    "pub use crate::shared::load as shared_load;",
    "pub use crate::http::load as http_load;",
    "",
  ].join("\n"),
  "rust/a/src/main.rs": [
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
  "rust/b/src/shared.rs": "pub fn load() -> usize {\n    99\n}\n",
  "rust/b/src/http.rs": "pub fn load() -> usize {\n    109\n}\n",
  ...createLanguagePaddingFiles({
    count: 210,
    basePath: "rust/a/src/noise",
    extension: ".rs",
    renderContent: (name) =>
      [
        `pub fn unused_${name}() -> usize {`,
        "    0",
        "}",
        "",
      ].join("\n"),
  }),
});

const GENERATED_HEAVY_RUST_REEXPORT_ALIAS_MULTI_DEFINITION_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 5,
  },
  {
    name: "load",
    kind: "function",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 6,
  },
  {
    name: "load",
    kind: "function",
    family: "rust",
    usageKind: "call",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 9,
  },
  {
    name: "load",
    kind: "function",
    family: "rust",
    usageKind: "call",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 10,
  },
]);

const GENERATED_HEAVY_RUST_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "import",
      referenceLine: 5,
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "import",
      referenceLine: 6,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 9,
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 10,
    },
  ]);

const GENERATED_HEAVY_RUST_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "import",
      referenceLine: 5,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "import",
      referenceLine: 6,
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 9,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 10,
    },
    {
      definitionPath: "rust/b/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "import",
      referenceLine: 5,
    },
    {
      definitionPath: "rust/b/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "import",
      referenceLine: 6,
    },
    {
      definitionPath: "rust/b/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 9,
    },
    {
      definitionPath: "rust/b/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 10,
    },
  ]);

const GENERATED_RUST_QUALIFIED_REEXPORT_ALIAS_MULTI_DEFINITION_FILES = Object.freeze<
  Record<string, string>
>({
  "rust/a/src/shared.rs": "pub fn load() -> usize {\n    1\n}\n",
  "rust/a/src/http.rs": "pub fn load() -> usize {\n    10\n}\n",
  "rust/a/src/bridge.rs": [
    "pub(crate) use crate::shared::load as shared_load;",
    "pub(crate) use crate::http::load as http_load;",
    "",
  ].join("\n"),
  "rust/a/src/main.rs": [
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
  "rust/b/src/shared.rs": "pub fn load() -> usize {\n    99\n}\n",
  "rust/b/src/http.rs": "pub fn load() -> usize {\n    109\n}\n",
});

const GENERATED_RUST_QUALIFIED_REEXPORT_ALIAS_MULTI_DEFINITION_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/bridge.rs",
    referenceLine: 1,
  },
  {
    name: "load",
    kind: "function",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/bridge.rs",
    referenceLine: 2,
  },
  {
    name: "load",
    kind: "function",
    family: "rust",
    usageKind: "call",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/shared.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 6,
  },
  {
    name: "load",
    kind: "function",
    family: "rust",
    usageKind: "call",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/http.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 7,
  },
]);

const GENERATED_RUST_QUALIFIED_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/bridge.rs",
      usageKind: "import",
      referenceLine: 1,
      resolutionKind: "alias-local",
      resolutionDetailIncludes: "shared_load",
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/bridge.rs",
      usageKind: "import",
      referenceLine: 2,
      resolutionKind: "alias-local",
      resolutionDetailIncludes: "http_load",
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 6,
      resolutionDetailIncludes: "shared_load",
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 7,
      resolutionDetailIncludes: "http_load",
    },
  ]);

const GENERATED_RUST_QUALIFIED_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/bridge.rs",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/bridge.rs",
      usageKind: "import",
      referenceLine: 2,
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 6,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 7,
    },
    {
      definitionPath: "rust/b/src/shared.rs",
      referencePath: "rust/a/src/bridge.rs",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "rust/b/src/http.rs",
      referencePath: "rust/a/src/bridge.rs",
      usageKind: "import",
      referenceLine: 2,
    },
    {
      definitionPath: "rust/b/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 6,
    },
    {
      definitionPath: "rust/b/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 7,
    },
  ]);

const GENERATED_RUST_IMPORTED_NAMESPACE_REEXPORT_ALIAS_MULTI_DEFINITION_FILES =
  Object.freeze<Record<string, string>>({
    "rust/a/src/shared.rs": "pub fn load() -> usize {\n    1\n}\n",
    "rust/a/src/http.rs": "pub fn load() -> usize {\n    10\n}\n",
    "rust/a/src/nested/bridge.rs": [
      "pub(super) use crate::shared::load as shared_load;",
      "pub(super) use crate::http::load as http_load;",
      "",
    ].join("\n"),
    "rust/a/src/nested/consumer.rs": [
      "use crate::nested::bridge;",
      "",
      "pub fn run() -> usize {",
      "    bridge::shared_load() + bridge::http_load()",
      "}",
      "",
    ].join("\n"),
    "rust/a/src/main.rs": [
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
    "rust/b/src/shared.rs": "pub fn load() -> usize {\n    99\n}\n",
    "rust/b/src/http.rs": "pub fn load() -> usize {\n    109\n}\n",
  });

const GENERATED_RUST_IMPORTED_NAMESPACE_REEXPORT_ALIAS_MULTI_DEFINITION_CASES =
  Object.freeze<readonly OwnerRootSymbolCase[]>([
    {
      name: "load",
      kind: "function",
      family: "rust",
      usageKind: "import",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/shared.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/nested/bridge.rs",
      referenceLine: 1,
    },
    {
      name: "load",
      kind: "function",
      family: "rust",
      usageKind: "import",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/http.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/nested/bridge.rs",
      referenceLine: 2,
    },
    {
      name: "load",
      kind: "function",
      family: "rust",
      usageKind: "call",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/shared.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/nested/consumer.rs",
      referenceLine: 4,
    },
    {
      name: "load",
      kind: "function",
      family: "rust",
      usageKind: "call",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/http.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/nested/consumer.rs",
      referenceLine: 4,
    },
  ]);

const GENERATED_RUST_IMPORTED_NAMESPACE_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/nested/bridge.rs",
      usageKind: "import",
      referenceLine: 1,
      resolutionKind: "alias-local",
      resolutionDetailIncludes: "shared_load",
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/nested/bridge.rs",
      usageKind: "import",
      referenceLine: 2,
      resolutionKind: "alias-local",
      resolutionDetailIncludes: "http_load",
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/nested/consumer.rs",
      usageKind: "call",
      referenceLine: 4,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "shared_load",
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/nested/consumer.rs",
      usageKind: "call",
      referenceLine: 4,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "http_load",
    },
  ]);

const GENERATED_RUST_IMPORTED_NAMESPACE_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/nested/bridge.rs",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/nested/bridge.rs",
      usageKind: "import",
      referenceLine: 2,
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/nested/consumer.rs",
      usageKind: "call",
      referenceLine: 4,
      resolutionDetailIncludes: "shared_load",
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/nested/consumer.rs",
      usageKind: "call",
      referenceLine: 4,
      resolutionDetailIncludes: "http_load",
    },
    {
      definitionPath: "rust/b/src/shared.rs",
      referencePath: "rust/a/src/nested/bridge.rs",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "rust/b/src/http.rs",
      referencePath: "rust/a/src/nested/bridge.rs",
      usageKind: "import",
      referenceLine: 2,
    },
    {
      definitionPath: "rust/b/src/shared.rs",
      referencePath: "rust/a/src/nested/consumer.rs",
      usageKind: "call",
      referenceLine: 4,
    },
    {
      definitionPath: "rust/b/src/http.rs",
      referencePath: "rust/a/src/nested/consumer.rs",
      usageKind: "call",
      referenceLine: 4,
    },
  ]);

const GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_FILES =
  Object.freeze<Record<string, string>>({
    "rust/a/src/shared.rs": "pub fn load() -> usize {\n    1\n}\n",
    "rust/a/src/http.rs": "pub fn load() -> usize {\n    10\n}\n",
    "rust/a/src/bridge.rs": [
      "pub use crate::shared::load as shared_load;",
      "pub use crate::http::load as http_load;",
      "",
    ].join("\n"),
  "rust/a/src/main.rs": [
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
    "rust/b/src/shared.rs": "pub fn load() -> usize {\n    99\n}\n",
    "rust/b/src/http.rs": "pub fn load() -> usize {\n    109\n}\n",
    ...createLanguagePaddingFiles({
      count: 210,
      basePath: "rust/a/src/noise",
      extension: ".rs",
      renderContent: (name) =>
        [
          `pub fn unused_${name}() -> usize {`,
          "    0",
          "}",
          "",
        ].join("\n"),
    }),
  });

const GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_CASES =
  Object.freeze<readonly OwnerRootSymbolCase[]>([
    {
      name: "load",
      kind: "function",
      family: "rust",
      usageKind: "import",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/shared.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/main.rs",
      referenceLine: 5,
    },
    {
      name: "load",
      kind: "function",
      family: "rust",
      usageKind: "import",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/http.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/main.rs",
      referenceLine: 5,
    },
    {
      name: "load",
      kind: "function",
      family: "rust",
      usageKind: "read",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/shared.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/main.rs",
      referenceLine: 8,
    },
    {
      name: "load",
      kind: "function",
      family: "rust",
      usageKind: "read",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/http.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/main.rs",
      referenceLine: 9,
    },
    {
      name: "load",
      kind: "function",
      family: "rust",
      usageKind: "call",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/shared.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/main.rs",
      referenceLine: 14,
    },
    {
      name: "load",
      kind: "function",
      family: "rust",
      usageKind: "call",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/http.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/main.rs",
      referenceLine: 15,
    },
  ]);

const GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/bridge.rs",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/bridge.rs",
      usageKind: "import",
      referenceLine: 2,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "import",
      referenceLine: 5,
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "import",
      referenceLine: 5,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 8,
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 9,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 14,
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 15,
    },
  ]);

const GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 8,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 9,
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 14,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 15,
    },
    {
      definitionPath: "rust/b/src/shared.rs",
      referencePath: "rust/a/src/bridge.rs",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "rust/b/src/http.rs",
      referencePath: "rust/a/src/bridge.rs",
      usageKind: "import",
      referenceLine: 2,
    },
    {
      definitionPath: "rust/b/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 8,
    },
    {
      definitionPath: "rust/b/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 9,
    },
    {
      definitionPath: "rust/b/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 14,
    },
    {
      definitionPath: "rust/b/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 15,
    },
  ]);

const GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_FILES =
  Object.freeze<Record<string, string>>({
    "rust/a/src/shared.rs": "pub static mut LIMIT: usize = 1;\n",
    "rust/a/src/http.rs": "pub static mut LIMIT: usize = 10;\n",
    "rust/a/src/bridge.rs": [
      "pub use crate::shared::LIMIT as shared_limit;",
      "pub use crate::http::LIMIT as http_limit;",
      "",
    ].join("\n"),
    "rust/a/src/main.rs": [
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
    "rust/b/src/shared.rs": "pub static mut LIMIT: usize = 99;\n",
    "rust/b/src/http.rs": "pub static mut LIMIT: usize = 109;\n",
    ...createLanguagePaddingFiles({
      count: 210,
      basePath: "rust/a/src/noise",
      extension: ".rs",
      renderContent: (name) =>
        [
          `pub fn unused_${name}() -> usize {`,
          "    0",
          "}",
          "",
        ].join("\n"),
    }),
  });

const GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_CASES =
  Object.freeze<readonly OwnerRootSymbolCase[]>([
    {
      name: "LIMIT",
      kind: "variable",
      family: "rust",
      usageKind: "import",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/shared.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/main.rs",
      referenceLine: 5,
    },
    {
      name: "LIMIT",
      kind: "variable",
      family: "rust",
      usageKind: "import",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/http.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/main.rs",
      referenceLine: 5,
    },
    {
      name: "LIMIT",
      kind: "variable",
      family: "rust",
      usageKind: "read",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/shared.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/main.rs",
      referenceLine: 9,
    },
    {
      name: "LIMIT",
      kind: "variable",
      family: "rust",
      usageKind: "read",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/http.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/main.rs",
      referenceLine: 10,
    },
    {
      name: "LIMIT",
      kind: "variable",
      family: "rust",
      usageKind: "write",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/shared.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/main.rs",
      referenceLine: 11,
    },
    {
      name: "LIMIT",
      kind: "variable",
      family: "rust",
      usageKind: "write",
      expectedRoot: "rust/a",
      definitionPath: "rust/a/src/http.rs",
      definitionLine: 1,
      referencePath: "rust/a/src/main.rs",
      referenceLine: 12,
    },
  ]);

const GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/bridge.rs",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/bridge.rs",
      usageKind: "import",
      referenceLine: 2,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "import",
      referenceLine: 5,
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "import",
      referenceLine: 5,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 9,
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 10,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "write",
      referenceLine: 11,
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "write",
      referenceLine: 12,
    },
  ]);

const GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 9,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 10,
    },
    {
      definitionPath: "rust/a/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "write",
      referenceLine: 11,
    },
    {
      definitionPath: "rust/a/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "write",
      referenceLine: 12,
    },
    {
      definitionPath: "rust/b/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "import",
      referenceLine: 5,
    },
    {
      definitionPath: "rust/b/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "import",
      referenceLine: 5,
    },
    {
      definitionPath: "rust/b/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 9,
    },
    {
      definitionPath: "rust/b/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 10,
    },
    {
      definitionPath: "rust/b/src/shared.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "write",
      referenceLine: 11,
    },
    {
      definitionPath: "rust/b/src/http.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "write",
      referenceLine: 12,
    },
  ]);

const GENERATED_DIRECT_WILDCARD_FUNCTION_READ_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/config.py": 'def load():\n    return 1\n__all__ = ["load"]\n',
  "python/a/src/app/use.py": "from pkg.config import *\n\ncurrent = load\n",
  "python/b/src/pkg/config.py": 'def load():\n    return 99\n__all__ = ["load"]\n',
  "rust/a/src/config.rs": "pub fn normalize_limit() -> usize {\n    10\n}\n",
  "rust/a/src/api.rs": "pub use crate::config::*;\n",
  "rust/a/src/main.rs": [
    "mod config;",
    "mod api;",
    "",
    "use crate::api::*;",
    "",
    "pub fn read_limit() -> fn() -> usize {",
    "    let current = normalize_limit;",
    "    current",
    "}",
    "",
  ].join("\n"),
  "rust/b/src/config.rs": "pub fn normalize_limit() -> usize {\n    99\n}\n",
});

const GENERATED_DIRECT_WILDCARD_FUNCTION_READ_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 1,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 3,
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 4,
    referenceColumn: 17,
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "cfg",
    requireResolutionOccurrenceIsolation: true,
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "read",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 7,
  },
]);

const GENERATED_DIRECT_WILDCARD_FUNCTION_READ_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 3,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/api.rs",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 4,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 7,
  },
]);

const GENERATED_DIRECT_WILDCARD_FUNCTION_READ_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 3,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/api.rs",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 4,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 7,
  },
]);

const GENERATED_DIRECT_WILDCARD_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/config.py": [
    "def load():",
    "    return 1",
    "",
    "value = 1",
    '__all__ = ["load", "value"]',
    "",
  ].join("\n"),
  "python/a/src/app/use.py": [
    "from pkg.config import *",
    "",
    "call_result = load()",
    "load_ref = load",
    "value_ref = value",
    "",
    "def update():",
    "    value = 2",
    "",
  ].join("\n"),
  "python/b/src/pkg/config.py": [
    "def load():",
    "    return 99",
    "",
    "value = 99",
    '__all__ = ["load", "value"]',
    "",
  ].join("\n"),
  "rust/a/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    10",
    "}",
    "",
    "pub static mut LIMIT: usize = 1;",
    "",
  ].join("\n"),
  "rust/a/src/api.rs": "pub use crate::config::*;\n",
  "rust/a/src/main.rs": [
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
  "rust/b/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    99",
    "}",
    "",
    "pub static mut LIMIT: usize = 99;",
    "",
  ].join("\n"),
});

const GENERATED_DIRECT_WILDCARD_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 1,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "call",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 3,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 4,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 4,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 1,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 4,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 5,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "write",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 4,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 8,
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 4,
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "call",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 11,
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "read",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 7,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 4,
    referenceColumn: 17,
    expectedResolutionKind: "alias-local",
    expectedResolutionDetailIncludes: "cfg",
    requireResolutionOccurrenceIsolation: true,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "read",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 9,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "write",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 10,
  },
]);

const GENERATED_DIRECT_WILDCARD_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "call",
    referenceLine: 3,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 4,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 5,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "write",
    referenceLine: 8,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/api.rs",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 4,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 7,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
    referenceLine: 11,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/api.rs",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 4,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 9,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "write",
    referenceLine: 10,
  },
]);

const GENERATED_DIRECT_WILDCARD_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "call",
    referenceLine: 3,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 4,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 5,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "write",
    referenceLine: 8,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/api.rs",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 4,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 7,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
    referenceLine: 11,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 9,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "write",
    referenceLine: 10,
  },
]);

const GENERATED_DIRECT_NAMESPACE_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/config.py": [
    "def load():",
    "    return 1",
    "",
    "value = 1",
    "",
  ].join("\n"),
  "python/a/src/app/use.py": [
    "import pkg.config as cfg",
    "",
    "call_result = cfg.load()",
    "load_ref = cfg.load",
    "value_ref = cfg.value",
    "",
    "def update():",
    "    cfg.value = 2",
    "",
  ].join("\n"),
  "python/b/src/pkg/config.py": [
    "def load():",
    "    return 99",
    "",
    "value = 99",
    "",
  ].join("\n"),
  "rust/a/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    10",
    "}",
    "",
    "pub static mut LIMIT: usize = 1;",
    "",
  ].join("\n"),
  "rust/a/src/main.rs": [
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
  "rust/b/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    99",
    "}",
    "",
    "pub static mut LIMIT: usize = 99;",
    "",
  ].join("\n"),
});

const GENERATED_DIRECT_NAMESPACE_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 1,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "call",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 3,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 4,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 4,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 1,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 4,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 5,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "write",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 4,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 8,
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 3,
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "call",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 10,
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "read",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 6,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 3,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "read",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 8,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "write",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 9,
  },
]);

const GENERATED_DIRECT_NAMESPACE_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "call",
    referenceLine: 3,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 4,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 5,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "write",
    referenceLine: 8,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 6,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
    referenceLine: 10,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 8,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "write",
    referenceLine: 9,
  },
]);

const GENERATED_DIRECT_NAMESPACE_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "call",
    referenceLine: 3,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 4,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 5,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "write",
    referenceLine: 8,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 6,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
    referenceLine: 10,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 8,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "write",
    referenceLine: 9,
  },
]);

const GENERATED_LARGE_PYTHON_NAMESPACE_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/config.py": "value = 1\n",
  "python/a/src/app/use.py": [
    "import pkg.config as cfg",
    "",
    "current = cfg.value",
    "",
    "def update():",
    "    cfg.value = 2",
    "",
  ].join("\n"),
  "python/b/src/pkg/config.py": "value = 99\n",
  ...createLanguagePaddingFiles({
    count: 51,
    basePath: "python/a/src/noise",
    extension: ".py",
    renderContent: (name) =>
      [
        `def unused_${name}():`,
        "    return 0",
        "",
      ].join("\n"),
  }),
});

const GENERATED_LARGE_PYTHON_NAMESPACE_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 1,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 3,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "write",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 6,
  },
]);

const GENERATED_LARGE_PYTHON_NAMESPACE_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 3,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "write",
    referenceLine: 6,
  },
]);

const GENERATED_LARGE_PYTHON_NAMESPACE_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 3,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "write",
    referenceLine: 6,
  },
]);

const GENERATED_RUST_BRACE_NAMESPACE_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "rust/a/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    10",
    "}",
    "",
    "pub static mut LIMIT: usize = 1;",
    "",
  ].join("\n"),
  "rust/a/src/main.rs": [
    "mod config;",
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
  "rust/b/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    99",
    "}",
    "",
    "pub static mut LIMIT: usize = 99;",
    "",
  ].join("\n"),
});

const GENERATED_RUST_BRACE_NAMESPACE_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 2,
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "read",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 5,
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "call",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 9,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 2,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "read",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 7,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "write",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 8,
  },
]);

const GENERATED_RUST_BRACE_NAMESPACE_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 2,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 5,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
    referenceLine: 9,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 2,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 7,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "write",
    referenceLine: 8,
  },
]);

const GENERATED_RUST_BRACE_NAMESPACE_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 2,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 5,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
    referenceLine: 9,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 7,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "write",
    referenceLine: 8,
  },
]);

const GENERATED_RUST_BRACE_DIRECT_REEXPORT_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "rust/a/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    10",
    "}",
    "",
    "pub static mut LIMIT: usize = 1;",
    "",
  ].join("\n"),
  "rust/a/src/api.rs":
    "pub use crate::config::{normalize_limit, LIMIT};\n",
  "rust/a/src/main.rs": [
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
  "rust/b/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    99",
    "}",
    "",
    "pub static mut LIMIT: usize = 99;",
    "",
  ].join("\n"),
});

const GENERATED_RUST_BRACE_DIRECT_REEXPORT_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "call",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 11,
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "read",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 7,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 4,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "read",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 9,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "write",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 10,
  },
]);

const GENERATED_RUST_BRACE_DIRECT_REEXPORT_OWNER_ROOT_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "rust/a/src/config.rs",
      referencePath: "rust/a/src/api.rs",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "rust/a/src/config.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 7,
    },
    {
      definitionPath: "rust/a/src/config.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 11,
    },
    {
      definitionPath: "rust/a/src/config.rs",
      referencePath: "rust/a/src/api.rs",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "rust/a/src/config.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "import",
      referenceLine: 4,
    },
    {
      definitionPath: "rust/a/src/config.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 9,
    },
    {
      definitionPath: "rust/a/src/config.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "write",
      referenceLine: 10,
    },
  ]);

const GENERATED_RUST_BRACE_DIRECT_REEXPORT_OWNER_ROOT_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "rust/b/src/config.rs",
      referencePath: "rust/a/src/api.rs",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "rust/b/src/config.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 7,
    },
    {
      definitionPath: "rust/b/src/config.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 11,
    },
    {
      definitionPath: "rust/b/src/config.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "import",
      referenceLine: 4,
    },
    {
      definitionPath: "rust/b/src/config.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 9,
    },
    {
      definitionPath: "rust/b/src/config.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "write",
      referenceLine: 10,
    },
  ]);

const GENERATED_JAVA_ORDINARY_WILDCARD_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "java/a/src/com/example/api/BudgetService.java": [
    "package com.example.api;",
    "",
    "public class BudgetService {}",
    "",
  ].join("\n"),
  "java/a/src/com/example/api/Base.java": [
    "package com.example.api;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "java/a/src/com/example/api/Contract.java": [
    "package com.example.api;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
  "java/a/src/com/example/app/Main.java": [
    "package com.example.app;",
    "",
    "import com.example.api.*;",
    "",
    "public final class Main {",
    "  private final BudgetService service;",
    "",
    "  public Main(BudgetService service) {",
    "    this.service = service;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java/a/src/com/example/app/Factory.java": [
    "package com.example.app;",
    "",
    "import com.example.api.*;",
    "",
    "public final class Factory {",
    "  public BudgetService create() {",
    "    return new BudgetService();",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java/a/src/com/example/app/Demo.java": [
    "package com.example.app;",
    "",
    "import com.example.api.*;",
    "",
    "public class Demo extends Base {}",
    "",
  ].join("\n"),
  "java/a/src/com/example/app/Worker.java": [
    "package com.example.app;",
    "",
    "import com.example.api.*;",
    "",
    "public class Worker implements Contract {}",
    "",
  ].join("\n"),
  "java/b/src/com/example/api/BudgetService.java": [
    "package com.example.api;",
    "",
    "public class BudgetService {}",
    "",
  ].join("\n"),
  "java/b/src/com/example/api/Base.java": [
    "package com.example.api;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "java/b/src/com/example/api/Contract.java": [
    "package com.example.api;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
});

const GENERATED_JAVA_ORDINARY_WILDCARD_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "BudgetService",
    kind: "class",
    family: "java",
    usageKind: "import",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/api/BudgetService.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/app/Main.java",
    referenceLine: 3,
  },
  {
    name: "BudgetService",
    kind: "class",
    family: "java",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/api/BudgetService.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/app/Main.java",
  },
  {
    name: "BudgetService",
    kind: "class",
    family: "java",
    usageKind: "new",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/api/BudgetService.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/app/Factory.java",
  },
  {
    name: "Base",
    kind: "class",
    family: "java",
    usageKind: "extends",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/api/Base.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/app/Demo.java",
    referenceLine: 5,
  },
  {
    name: "Contract",
    kind: "interface",
    family: "java",
    usageKind: "implements",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/api/Contract.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/app/Worker.java",
    referenceLine: 5,
  },
]);

const GENERATED_JAVA_ORDINARY_WILDCARD_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/a/src/com/example/api/BudgetService.java",
    referencePath: "java/a/src/com/example/app/Main.java",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "java/a/src/com/example/api/BudgetService.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "read",
    },
    {
      definitionPath: "java/a/src/com/example/api/BudgetService.java",
      referencePath: "java/a/src/com/example/app/Factory.java",
      usageKind: "new",
    },
  {
    definitionPath: "java/a/src/com/example/api/Base.java",
    referencePath: "java/a/src/com/example/app/Demo.java",
    usageKind: "extends",
    referenceLine: 5,
  },
  {
    definitionPath: "java/a/src/com/example/api/Contract.java",
    referencePath: "java/a/src/com/example/app/Worker.java",
    usageKind: "implements",
    referenceLine: 5,
  },
]);

const GENERATED_JAVA_ORDINARY_WILDCARD_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "java/b/src/com/example/api/BudgetService.java",
    referencePath: "java/a/src/com/example/app/Main.java",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "java/b/src/com/example/api/BudgetService.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "read",
    },
    {
      definitionPath: "java/b/src/com/example/api/BudgetService.java",
      referencePath: "java/a/src/com/example/app/Factory.java",
      usageKind: "new",
    },
  {
    definitionPath: "java/b/src/com/example/api/Base.java",
    referencePath: "java/a/src/com/example/app/Demo.java",
    usageKind: "extends",
    referenceLine: 5,
  },
  {
    definitionPath: "java/b/src/com/example/api/Contract.java",
    referencePath: "java/a/src/com/example/app/Worker.java",
    usageKind: "implements",
    referenceLine: 5,
  },
]);

const GENERATED_JAVA_ORDINARY_SAME_PACKAGE_OWNER_ROOT_FILES = Object.freeze<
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
  "java/a/src/com/example/shared/ReportUtil.java": [
    "package com.example.shared;",
    "",
    "public final class ReportUtil extends Base implements Contract {",
    "  private final Formatter formatter;",
    "",
    "  public ReportUtil(Formatter formatter) {",
    "    this.formatter = formatter;",
    "  }",
    "",
    "  public int render() {",
    "    return formatter.format(2);",
    "  }",
    "",
    "  public static ReportUtil create() {",
    "    return new ReportUtil(new Formatter());",
    "  }",
    "",
    "  public int renderStatic() {",
    "    return FormatterUtil.read() + FormatterUtil.SIZE;",
    "  }",
    "",
    "  public void updateStatic() {",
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
});

const GENERATED_JAVA_ORDINARY_SAME_PACKAGE_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "Base",
    kind: "class",
    family: "java",
    usageKind: "extends",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Base.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    referenceLine: 3,
  },
  {
    name: "Contract",
    kind: "interface",
    family: "java",
    usageKind: "implements",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Contract.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    referenceLine: 3,
  },
  {
    name: "Formatter",
    kind: "class",
    family: "java",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
  },
  {
    name: "Formatter",
    kind: "class",
    family: "java",
    usageKind: "new",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
  },
  {
    name: "format",
    kind: "function",
    family: "java",
    usageKind: "call",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/Formatter.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    referenceLine: 11,
  },
  {
    name: "read",
    kind: "function",
    family: "java",
    usageKind: "call",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    referenceLine: 19,
    referenceColumn: 26,
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "FormatterUtil.read",
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 8,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    referenceLine: 19,
    referenceColumn: 49,
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "FormatterUtil.SIZE",
  },
  {
    name: "SIZE",
    kind: "variable",
    family: "java",
    usageKind: "write",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
    definitionLine: 8,
    referencePath: "java/a/src/com/example/shared/ReportUtil.java",
    referenceLine: 23,
    referenceColumn: 19,
    expectedResolutionKind: "qualified",
    expectedResolutionDetailIncludes: "FormatterUtil.SIZE",
  },
]);

const GENERATED_JAVA_ORDINARY_SAME_PACKAGE_OWNER_ROOT_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "java/a/src/com/example/shared/Formatter.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "call",
      referenceLine: 11,
    },
  ]);

const GENERATED_JAVA_ORDINARY_SAME_PACKAGE_OWNER_ROOT_SEMANTIC_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "java/a/src/com/example/shared/Base.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "extends",
      referenceLine: 3,
      resolutionKind: "same-package",
      resolutionDetailIncludes: "com.example.shared",
    },
    {
      definitionPath: "java/a/src/com/example/shared/Contract.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "implements",
      referenceLine: 3,
      resolutionKind: "same-package",
      resolutionDetailIncludes: "com.example.shared",
    },
    {
      definitionPath: "java/a/src/com/example/shared/Formatter.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "read",
      resolutionKind: "same-package",
      resolutionDetailIncludes: "com.example.shared",
    },
    {
      definitionPath: "java/a/src/com/example/shared/Formatter.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "new",
      resolutionKind: "same-package",
      resolutionDetailIncludes: "com.example.shared",
    },
    {
      definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "call",
      referenceLine: 19,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "FormatterUtil.read",
    },
    {
      definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "read",
      referenceLine: 19,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "FormatterUtil.SIZE",
    },
    {
      definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "write",
      referenceLine: 23,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "FormatterUtil.SIZE",
    },
  ]);

const GENERATED_JAVA_ORDINARY_SAME_PACKAGE_OWNER_ROOT_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "java/b/src/com/example/shared/Base.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "extends",
      referenceLine: 3,
    },
    {
      definitionPath: "java/b/src/com/example/shared/Contract.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "implements",
      referenceLine: 3,
    },
    {
      definitionPath: "java/b/src/com/example/shared/Formatter.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "read",
    },
    {
      definitionPath: "java/b/src/com/example/shared/Formatter.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "new",
    },
    {
      definitionPath: "java/b/src/com/example/shared/Formatter.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "call",
      referenceLine: 11,
    },
    {
      definitionPath: "java/a/src/com/example/shared/Base.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "extends",
      referenceLine: 3,
      source: "text",
    },
    {
      definitionPath: "java/a/src/com/example/shared/Contract.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "implements",
      referenceLine: 3,
      source: "text",
    },
    {
      definitionPath: "java/a/src/com/example/shared/Formatter.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "read",
      source: "text",
    },
    {
      definitionPath: "java/a/src/com/example/shared/Formatter.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "new",
      source: "text",
    },
    {
      definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "call",
      referenceLine: 19,
      source: "text",
      resolutionKind: "qualified",
      resolutionDetailIncludes: "FormatterUtil.read",
    },
    {
      definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "read",
      referenceLine: 19,
      source: "text",
      resolutionKind: "qualified",
      resolutionDetailIncludes: "FormatterUtil.SIZE",
    },
    {
      definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "write",
      referenceLine: 23,
      source: "text",
      resolutionKind: "qualified",
      resolutionDetailIncludes: "FormatterUtil.SIZE",
    },
    {
      definitionPath: "java/b/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "call",
      referenceLine: 19,
    },
    {
      definitionPath: "java/b/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "read",
      referenceLine: 19,
    },
    {
      definitionPath: "java/b/src/com/example/shared/FormatterUtil.java",
      referencePath: "java/a/src/com/example/shared/ReportUtil.java",
      usageKind: "write",
      referenceLine: 23,
    },
  ]);

const GENERATED_GO_ORDINARY_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "go/a/src/config/load.go": [
    "package config",
    "",
    "func Load() int {",
    "\treturn 1",
    "}",
    "",
  ].join("\n"),
  "go/a/src/config/limit.go": [
    "package config",
    "",
    "var Limit = 1",
    "",
  ].join("\n"),
  "go/a/src/app/qualified.go": [
    "package app",
    "",
    'import cfg "config"',
    "",
    "var currentLoad = cfg.Load",
    "",
    "func runQualified() int {",
    "\treturn cfg.Load() + cfg.Limit",
    "}",
    "",
    "func setQualified() {",
    "\tcfg.Limit = 2",
    "}",
    "",
  ].join("\n"),
  "go/a/src/app/helper.go": [
    "package app",
    "",
    "func load() int {",
    "\treturn 1",
    "}",
    "",
    "var limit = 1",
    "",
  ].join("\n"),
  "go/a/src/app/samepkg.go": [
    "package app",
    "",
    "var currentSame = load",
    "var currentLimit = limit",
    "",
    "func runSame() int {",
    "\treturn load()",
    "}",
    "",
    "func setSame() {",
    "\tlimit = 2",
    "}",
    "",
  ].join("\n"),
  "go/a/src/app/blank.go": [
    "package app",
    "",
    'import _ "config"',
    "",
    "func blank() int {",
    "\treturn 1",
    "}",
    "",
  ].join("\n"),
  "go/b/src/config/load.go": [
    "package config",
    "",
    "func Load() int {",
    "\treturn 99",
    "}",
    "",
  ].join("\n"),
  "go/b/src/config/limit.go": [
    "package config",
    "",
    "var Limit = 99",
    "",
  ].join("\n"),
  "go/b/src/app/helper.go": [
    "package app",
    "",
    "func load() int {",
    "\treturn 99",
    "}",
    "",
    "var limit = 99",
    "",
  ].join("\n"),
});

const GENERATED_GO_ORDINARY_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "Load",
    kind: "function",
    family: "go",
    usageKind: "import",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/load.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/qualified.go",
    referenceLine: 3,
  },
  {
    name: "Load",
    kind: "function",
    family: "go",
    usageKind: "read",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/load.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/qualified.go",
    referenceLine: 5,
  },
  {
    name: "Load",
    kind: "function",
    family: "go",
    usageKind: "call",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/load.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/qualified.go",
    referenceLine: 8,
  },
  {
    name: "Load",
    kind: "function",
    family: "go",
    usageKind: "import",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/load.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/blank.go",
    referenceLine: 3,
  },
  {
    name: "Limit",
    kind: "variable",
    family: "go",
    usageKind: "import",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/qualified.go",
    referenceLine: 3,
  },
  {
    name: "Limit",
    kind: "variable",
    family: "go",
    usageKind: "read",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/qualified.go",
    referenceLine: 8,
  },
  {
    name: "Limit",
    kind: "variable",
    family: "go",
    usageKind: "write",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/limit.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/qualified.go",
    referenceLine: 12,
  },
  {
    name: "load",
    kind: "function",
    family: "go",
    usageKind: "read",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/app/helper.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/samepkg.go",
    referenceLine: 3,
  },
  {
    name: "load",
    kind: "function",
    family: "go",
    usageKind: "call",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/app/helper.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/samepkg.go",
    referenceLine: 7,
  },
  {
    name: "limit",
    kind: "variable",
    family: "go",
    usageKind: "read",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/app/helper.go",
    definitionLine: 7,
    referencePath: "go/a/src/app/samepkg.go",
    referenceLine: 4,
  },
  {
    name: "limit",
    kind: "variable",
    family: "go",
    usageKind: "write",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/app/helper.go",
    definitionLine: 7,
    referencePath: "go/a/src/app/samepkg.go",
    referenceLine: 11,
  },
]);

const GENERATED_GO_ORDINARY_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "go/a/src/config/load.go",
    referencePath: "go/a/src/app/qualified.go",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "go/a/src/config/load.go",
    referencePath: "go/a/src/app/qualified.go",
    usageKind: "read",
    referenceLine: 5,
  },
  {
    definitionPath: "go/a/src/config/load.go",
    referencePath: "go/a/src/app/qualified.go",
    usageKind: "call",
    referenceLine: 8,
  },
  {
    definitionPath: "go/a/src/config/load.go",
    referencePath: "go/a/src/app/blank.go",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "go/a/src/config/limit.go",
    referencePath: "go/a/src/app/qualified.go",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "go/a/src/config/limit.go",
    referencePath: "go/a/src/app/qualified.go",
    usageKind: "read",
    referenceLine: 8,
  },
  {
    definitionPath: "go/a/src/config/limit.go",
    referencePath: "go/a/src/app/qualified.go",
    usageKind: "write",
    referenceLine: 12,
  },
  {
    definitionPath: "go/a/src/app/helper.go",
    referencePath: "go/a/src/app/samepkg.go",
    usageKind: "read",
    referenceLine: 3,
  },
  {
    definitionPath: "go/a/src/app/helper.go",
    referencePath: "go/a/src/app/samepkg.go",
    usageKind: "call",
    referenceLine: 7,
  },
  {
    definitionPath: "go/a/src/app/helper.go",
    referencePath: "go/a/src/app/samepkg.go",
    usageKind: "read",
    referenceLine: 4,
  },
  {
    definitionPath: "go/a/src/app/helper.go",
    referencePath: "go/a/src/app/samepkg.go",
    usageKind: "write",
    referenceLine: 11,
  },
]);

const GENERATED_GO_ORDINARY_OWNER_ROOT_SAME_PACKAGE_SEMANTIC_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "go/a/src/app/helper.go",
      referencePath: "go/a/src/app/samepkg.go",
      usageKind: "read",
      referenceLine: 3,
      resolutionKind: "same-package",
      resolutionDetailIncludes: "app",
    },
    {
      definitionPath: "go/a/src/app/helper.go",
      referencePath: "go/a/src/app/samepkg.go",
      usageKind: "call",
      referenceLine: 7,
      resolutionKind: "same-package",
      resolutionDetailIncludes: "app",
    },
    {
      definitionPath: "go/a/src/app/helper.go",
      referencePath: "go/a/src/app/samepkg.go",
      usageKind: "read",
      referenceLine: 4,
      resolutionKind: "same-package",
      resolutionDetailIncludes: "app",
    },
    {
      definitionPath: "go/a/src/app/helper.go",
      referencePath: "go/a/src/app/samepkg.go",
      usageKind: "write",
      referenceLine: 11,
      resolutionKind: "same-package",
      resolutionDetailIncludes: "app",
    },
  ]);

const GENERATED_GO_ORDINARY_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "go/b/src/config/load.go",
    referencePath: "go/a/src/app/qualified.go",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "go/b/src/config/load.go",
    referencePath: "go/a/src/app/qualified.go",
    usageKind: "read",
    referenceLine: 5,
  },
  {
    definitionPath: "go/b/src/config/load.go",
    referencePath: "go/a/src/app/qualified.go",
    usageKind: "call",
    referenceLine: 8,
  },
  {
    definitionPath: "go/b/src/config/load.go",
    referencePath: "go/a/src/app/blank.go",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "go/b/src/config/limit.go",
    referencePath: "go/a/src/app/qualified.go",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "go/b/src/config/limit.go",
    referencePath: "go/a/src/app/qualified.go",
    usageKind: "read",
    referenceLine: 8,
  },
  {
    definitionPath: "go/b/src/config/limit.go",
    referencePath: "go/a/src/app/qualified.go",
    usageKind: "write",
    referenceLine: 12,
  },
  {
    definitionPath: "go/b/src/app/helper.go",
    referencePath: "go/a/src/app/samepkg.go",
    usageKind: "read",
    referenceLine: 3,
  },
  {
    definitionPath: "go/b/src/app/helper.go",
    referencePath: "go/a/src/app/samepkg.go",
    usageKind: "call",
    referenceLine: 7,
  },
  {
    definitionPath: "go/b/src/app/helper.go",
    referencePath: "go/a/src/app/samepkg.go",
    usageKind: "read",
    referenceLine: 4,
  },
    {
      definitionPath: "go/b/src/app/helper.go",
      referencePath: "go/a/src/app/samepkg.go",
      usageKind: "write",
      referenceLine: 11,
    },
    {
      definitionPath: "go/a/src/app/helper.go",
      referencePath: "go/a/src/app/samepkg.go",
      usageKind: "read",
      referenceLine: 3,
      source: "text",
      resolutionKind: "same-package",
      resolutionDetailIncludes: "app",
    },
    {
      definitionPath: "go/a/src/app/helper.go",
      referencePath: "go/a/src/app/samepkg.go",
      usageKind: "call",
      referenceLine: 7,
      source: "text",
      resolutionKind: "same-package",
      resolutionDetailIncludes: "app",
    },
    {
      definitionPath: "go/a/src/app/helper.go",
      referencePath: "go/a/src/app/samepkg.go",
      usageKind: "read",
      referenceLine: 4,
      source: "text",
      resolutionKind: "same-package",
      resolutionDetailIncludes: "app",
    },
    {
      definitionPath: "go/a/src/app/helper.go",
      referencePath: "go/a/src/app/samepkg.go",
      usageKind: "write",
      referenceLine: 11,
      source: "text",
      resolutionKind: "same-package",
      resolutionDetailIncludes: "app",
    },
  ]);

const GENERATED_RUST_REEXPORT_NAMESPACE_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "rust/a/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    10",
    "}",
    "",
    "pub static mut LIMIT: usize = 1;",
    "",
  ].join("\n"),
  "rust/a/src/api.rs": "pub use crate::config as cfg;\n",
  "rust/a/src/main.rs": [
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
  "rust/b/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    99",
    "}",
    "",
    "pub static mut LIMIT: usize = 99;",
    "",
  ].join("\n"),
});

const GENERATED_RUST_REEXPORT_NAMESPACE_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 4,
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "read",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 7,
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "call",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 11,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 4,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "read",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 9,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "write",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 10,
  },
]);

const GENERATED_RUST_REEXPORT_NAMESPACE_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/api.rs",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 4,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 7,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
    referenceLine: 11,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/api.rs",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 4,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 9,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "write",
    referenceLine: 10,
  },
]);

const GENERATED_RUST_REEXPORT_NAMESPACE_OWNER_ROOT_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "rust/b/src/config.rs",
      referencePath: "rust/a/src/api.rs",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "rust/b/src/config.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "import",
      referenceLine: 4,
    },
    {
      definitionPath: "rust/b/src/config.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 7,
    },
    {
      definitionPath: "rust/b/src/config.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "call",
      referenceLine: 11,
    },
    {
      definitionPath: "rust/b/src/config.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "read",
      referenceLine: 9,
    },
    {
      definitionPath: "rust/b/src/config.rs",
      referencePath: "rust/a/src/main.rs",
      usageKind: "write",
      referenceLine: 10,
    },
  ]);

const GENERATED_RUST_IMPORTED_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "rust/a/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    10",
    "}",
    "",
    "pub static mut LIMIT: usize = 1;",
    "",
  ].join("\n"),
  "rust/a/src/main.rs": [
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
  "rust/b/src/config.rs": [
    "pub fn normalize_limit() -> usize {",
    "    99",
    "}",
    "",
    "pub static mut LIMIT: usize = 99;",
    "",
  ].join("\n"),
});

const GENERATED_RUST_IMPORTED_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 3,
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "read",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 6,
  },
  {
    name: "normalize_limit",
    kind: "function",
    family: "rust",
    usageKind: "call",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 10,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "import",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 3,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "read",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 8,
  },
  {
    name: "LIMIT",
    kind: "variable",
    family: "rust",
    usageKind: "write",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/config.rs",
    definitionLine: 5,
    referencePath: "rust/a/src/main.rs",
    referenceLine: 9,
  },
]);

const GENERATED_RUST_IMPORTED_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 6,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
    referenceLine: 10,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 8,
  },
  {
    definitionPath: "rust/a/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "write",
    referenceLine: 9,
  },
]);

const GENERATED_RUST_IMPORTED_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "import",
    referenceLine: 3,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 6,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
    referenceLine: 10,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "read",
    referenceLine: 8,
  },
  {
    definitionPath: "rust/b/src/config.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "write",
    referenceLine: 9,
  },
]);

const GENERATED_JAVA_FULLY_QUALIFIED_ORDINARY_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "java/a/src/com/example/api/BudgetService.java": [
    "package com.example.api;",
    "",
    "public class BudgetService {",
    "  public int load() {",
    "    return 1;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java/a/src/com/example/api/Base.java": [
    "package com.example.api;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "java/a/src/com/example/api/Contract.java": [
    "package com.example.api;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
  "java/a/src/com/example/app/Main.java": [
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
  "java/a/src/com/example/app/Demo.java": [
    "package com.example.app;",
    "",
    "public class Demo extends com.example.api.Base {}",
    "",
  ].join("\n"),
  "java/a/src/com/example/app/Worker.java": [
    "package com.example.app;",
    "",
    "public class Worker implements com.example.api.Contract {}",
    "",
  ].join("\n"),
  "java/b/src/com/example/api/BudgetService.java": [
    "package com.example.api;",
    "",
    "public class BudgetService {",
    "  public int load() {",
    "    return 99;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "java/b/src/com/example/api/Base.java": [
    "package com.example.api;",
    "",
    "public class Base {}",
    "",
  ].join("\n"),
  "java/b/src/com/example/api/Contract.java": [
    "package com.example.api;",
    "",
    "public interface Contract {}",
    "",
  ].join("\n"),
});

const GENERATED_JAVA_FULLY_QUALIFIED_ORDINARY_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "BudgetService",
    kind: "class",
    family: "java",
    usageKind: "read",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/api/BudgetService.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/app/Main.java",
    referenceLine: 4,
  },
  {
    name: "BudgetService",
    kind: "class",
    family: "java",
    usageKind: "new",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/api/BudgetService.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/app/Main.java",
    referenceLine: 11,
  },
  {
    name: "Base",
    kind: "class",
    family: "java",
    usageKind: "extends",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/api/Base.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/app/Demo.java",
    referenceLine: 3,
  },
  {
    name: "Contract",
    kind: "interface",
    family: "java",
    usageKind: "implements",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/api/Contract.java",
    definitionLine: 3,
    referencePath: "java/a/src/com/example/app/Worker.java",
    referenceLine: 3,
  },
  {
    name: "load",
    kind: "function",
    family: "java",
    usageKind: "call",
    expectedRoot: "java/a/src/com/example",
    definitionPath: "java/a/src/com/example/api/BudgetService.java",
    definitionLine: 4,
    referencePath: "java/a/src/com/example/app/Main.java",
    referenceLine: 11,
  },
]);

const GENERATED_JAVA_FULLY_QUALIFIED_ORDINARY_OWNER_ROOT_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "java/a/src/com/example/api/BudgetService.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "read",
      referenceLine: 4,
    },
    {
      definitionPath: "java/a/src/com/example/api/BudgetService.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "new",
      referenceLine: 11,
    },
    {
      definitionPath: "java/a/src/com/example/api/Base.java",
      referencePath: "java/a/src/com/example/app/Demo.java",
      usageKind: "extends",
      referenceLine: 3,
    },
    {
      definitionPath: "java/a/src/com/example/api/Contract.java",
      referencePath: "java/a/src/com/example/app/Worker.java",
      usageKind: "implements",
      referenceLine: 3,
    },
    {
      definitionPath: "java/a/src/com/example/api/BudgetService.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "call",
      referenceLine: 11,
    },
  ]);

const GENERATED_JAVA_FULLY_QUALIFIED_ORDINARY_OWNER_ROOT_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "java/b/src/com/example/api/BudgetService.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "read",
      referenceLine: 4,
    },
    {
      definitionPath: "java/b/src/com/example/api/BudgetService.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "new",
      referenceLine: 11,
    },
    {
      definitionPath: "java/b/src/com/example/api/Base.java",
      referencePath: "java/a/src/com/example/app/Demo.java",
      usageKind: "extends",
      referenceLine: 3,
    },
    {
      definitionPath: "java/b/src/com/example/api/Contract.java",
      referencePath: "java/a/src/com/example/app/Worker.java",
      usageKind: "implements",
      referenceLine: 3,
    },
    {
      definitionPath: "java/b/src/com/example/api/BudgetService.java",
      referencePath: "java/a/src/com/example/app/Main.java",
      usageKind: "call",
      referenceLine: 11,
    },
  ]);

const GENERATED_PYTHON_PACKAGE_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "pkg/__init__.py": [
    "from .config import load as normalize",
    "from .config import value as current_limit",
    "",
  ].join("\n"),
  "pkg/config.py": [
    "def load():",
    "    return 1",
    "",
    "value = 1",
    "",
  ].join("\n"),
  "app/use.py": [
    "import pkg as api",
    "",
    "call_result = api.normalize()",
    "normalize_ref = api.normalize",
    "current = api.current_limit",
    "api.current_limit = 2",
    "",
  ].join("\n"),
  "other/pkg/__init__.py": [
    "from .config import load as normalize",
    "from .config import value as current_limit",
    "",
  ].join("\n"),
  "other/pkg/config.py": [
    "def load():",
    "    return 99",
    "",
    "value = 99",
    "",
  ].join("\n"),
});

const GENERATED_PYTHON_PACKAGE_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "normalize",
    kind: "function",
    family: "python",
    usageKind: "import",
    expectedRoot: ".",
    definitionPath: "pkg/config.py",
    definitionLine: 1,
    referencePath: "app/use.py",
    referenceLine: 1,
  },
  {
    name: "normalize",
    kind: "function",
    family: "python",
    usageKind: "call",
    expectedRoot: ".",
    definitionPath: "pkg/config.py",
    definitionLine: 1,
    referencePath: "app/use.py",
    referenceLine: 3,
  },
  {
    name: "normalize",
    kind: "function",
    family: "python",
    usageKind: "read",
    expectedRoot: ".",
    definitionPath: "pkg/config.py",
    definitionLine: 1,
    referencePath: "app/use.py",
    referenceLine: 4,
  },
  {
    name: "current_limit",
    kind: "variable",
    family: "python",
    usageKind: "import",
    expectedRoot: ".",
    definitionPath: "pkg/config.py",
    definitionLine: 4,
    referencePath: "app/use.py",
    referenceLine: 1,
  },
  {
    name: "current_limit",
    kind: "variable",
    family: "python",
    usageKind: "read",
    expectedRoot: ".",
    definitionPath: "pkg/config.py",
    definitionLine: 4,
    referencePath: "app/use.py",
    referenceLine: 5,
  },
  {
    name: "current_limit",
    kind: "variable",
    family: "python",
    usageKind: "write",
    expectedRoot: ".",
    definitionPath: "pkg/config.py",
    definitionLine: 4,
    referencePath: "app/use.py",
    referenceLine: 6,
  },
]);

const GENERATED_PYTHON_PACKAGE_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "pkg/config.py",
    referencePath: "app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "pkg/config.py",
    referencePath: "app/use.py",
    usageKind: "call",
    referenceLine: 3,
  },
  {
    definitionPath: "pkg/config.py",
    referencePath: "app/use.py",
    usageKind: "read",
    referenceLine: 4,
  },
  {
    definitionPath: "pkg/config.py",
    referencePath: "app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "pkg/config.py",
    referencePath: "app/use.py",
    usageKind: "read",
    referenceLine: 5,
  },
  {
    definitionPath: "pkg/config.py",
    referencePath: "app/use.py",
    usageKind: "write",
    referenceLine: 6,
  },
]);

const GENERATED_PYTHON_PACKAGE_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "other/pkg/config.py",
    referencePath: "app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "other/pkg/config.py",
    referencePath: "app/use.py",
    usageKind: "call",
    referenceLine: 3,
  },
  {
    definitionPath: "other/pkg/config.py",
    referencePath: "app/use.py",
    usageKind: "read",
    referenceLine: 4,
  },
  {
    definitionPath: "other/pkg/config.py",
    referencePath: "app/use.py",
    usageKind: "read",
    referenceLine: 5,
  },
  {
    definitionPath: "other/pkg/config.py",
    referencePath: "app/use.py",
    usageKind: "write",
    referenceLine: 6,
  },
]);

const GENERATED_PYTHON_IMPORTED_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/__init__.py": "",
  "python/a/src/pkg/config.py": [
    "def load():",
    "    return 1",
    "",
    "value = 1",
    "",
  ].join("\n"),
  "python/a/src/app/use.py": [
    "from pkg.config import load, value",
    "",
    "call_result = load()",
    "load_ref = load",
    "current = value",
    "",
    "def update():",
    "    value = 2",
    "",
  ].join("\n"),
  "python/b/src/pkg/__init__.py": "",
  "python/b/src/pkg/config.py": [
    "def load():",
    "    return 99",
    "",
    "value = 99",
    "",
  ].join("\n"),
});

const GENERATED_PYTHON_IMPORTED_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 1,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "call",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 3,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 4,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 4,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 1,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 4,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 5,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "write",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 4,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 8,
  },
]);

const GENERATED_PYTHON_IMPORTED_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "call",
    referenceLine: 3,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 4,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 5,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "write",
    referenceLine: 8,
  },
]);

const GENERATED_PYTHON_IMPORTED_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "call",
    referenceLine: 3,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 4,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 5,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "write",
    referenceLine: 8,
  },
]);

const GENERATED_PYTHON_MODULE_ALIAS_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/__init__.py": "",
  "python/a/src/pkg/config.py": [
    "def load():",
    "    return 1",
    "",
    "value = 1",
    "",
  ].join("\n"),
  "python/a/src/app/use.py": [
    "from pkg import config as cfg",
    "",
    "call_result = cfg.load()",
    "load_ref = cfg.load",
    "current = cfg.value",
    "",
    "def update():",
    "    cfg.value = 2",
    "",
  ].join("\n"),
  "python/b/src/pkg/__init__.py": "",
  "python/b/src/pkg/config.py": [
    "def load():",
    "    return 99",
    "",
    "value = 99",
    "",
  ].join("\n"),
});

const GENERATED_PYTHON_MODULE_ALIAS_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 1,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "call",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 3,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 4,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 4,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 1,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 4,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 5,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "write",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 4,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 8,
  },
]);

const GENERATED_PYTHON_MODULE_ALIAS_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "call",
    referenceLine: 3,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 4,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 5,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "write",
    referenceLine: 8,
  },
]);

const GENERATED_PYTHON_MODULE_ALIAS_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "call",
    referenceLine: 3,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 4,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 5,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "write",
    referenceLine: 8,
  },
]);

const GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_MULTI_DEFINITION_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/__init__.py": "",
  "python/a/src/pkg/shared.py": "def load():\n    return 1\n",
  "python/a/src/pkg/http.py": "def load():\n    return 10\n",
  "python/a/src/pkg/bridge.py": [
    "from .shared import load as left_edge",
    "from .http import load as right_edge",
    "",
  ].join("\n"),
  "python/a/src/pkg/main.py": [
    "from pkg import bridge as api",
    "",
    "left_ref = api.left_edge",
    "right_ref = api.right_edge",
    "",
    "def run():",
    "    return api.left_edge() + api.right_edge()",
    "",
  ].join("\n"),
  "python/b/src/pkg/__init__.py": "",
  "python/b/src/pkg/shared.py": "def load():\n    return 99\n",
  "python/b/src/pkg/http.py": "def load():\n    return 109\n",
});

const GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_MULTI_DEFINITION_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 1,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 1,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 3,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 4,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "call",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 7,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "call",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 7,
  },
]);

const GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_MULTI_DEFINITION_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
      resolutionKind: "import-path",
      resolutionDetailIncludes: "bridge.py",
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
      resolutionKind: "import-path",
      resolutionDetailIncludes: "bridge.py",
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.left_edge",
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 4,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.right_edge",
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 7,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.left_edge",
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 7,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.right_edge",
    },
  ]);

const GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_MULTI_DEFINITION_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 4,
    },
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 4,
    },
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 7,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 7,
    },
  ]);

const GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/__init__.py": "",
  "python/a/src/pkg/shared.py": "def load():\n    return 1\n",
  "python/a/src/pkg/http.py": "def load():\n    return 10\n",
  "python/a/src/pkg/metrics.py": "def load():\n    return 20\n",
  "python/a/src/pkg/bridge.py": [
    "from .shared import load as left_edge",
    "from .http import load as right_edge",
    "from .metrics import load as metrics_edge",
    "",
  ].join("\n"),
  "python/a/src/pkg/main.py": [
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
  "python/b/src/pkg/__init__.py": "",
  "python/b/src/pkg/shared.py": "def load():\n    return 99\n",
  "python/b/src/pkg/http.py": "def load():\n    return 109\n",
  "python/b/src/pkg/metrics.py": "def load():\n    return 209\n",
});

const GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 1,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 1,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/metrics.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 1,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 3,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 4,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/metrics.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 5,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "call",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 8,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "call",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 8,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "call",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/metrics.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 8,
  },
]);

const GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
      resolutionKind: "import-path",
      resolutionDetailIncludes: "left_edge",
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
      resolutionKind: "import-path",
      resolutionDetailIncludes: "right_edge",
    },
    {
      definitionPath: "python/a/src/pkg/metrics.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
      resolutionKind: "import-path",
      resolutionDetailIncludes: "metrics_edge",
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.left_edge",
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 4,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.right_edge",
    },
    {
      definitionPath: "python/a/src/pkg/metrics.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 5,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.metrics_edge",
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 8,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.left_edge",
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 8,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.right_edge",
    },
    {
      definitionPath: "python/a/src/pkg/metrics.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 8,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.metrics_edge",
    },
  ]);

const GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
    },
    {
      definitionPath: "python/a/src/pkg/metrics.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 4,
    },
    {
      definitionPath: "python/a/src/pkg/metrics.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 4,
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 5,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 5,
    },
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/b/src/pkg/metrics.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
  ]);

const GENERATED_HEAVY_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_FILES =
  Object.freeze<Record<string, string>>({
    ...GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_FILES,
    ...createLanguagePaddingFiles({
      count: 210,
      basePath: "python/a/src/noise",
      extension: ".py",
      renderContent: (name) =>
        [
          `def unused_${name}():`,
          "    return 0",
          "",
        ].join("\n"),
    }),
  });

const GENERATED_BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_FILES =
  Object.freeze<Record<string, string>>({
    "python/a/src/pkg/__init__.py": "",
    "python/a/src/pkg/shared.py": [
      "def load_alpha():",
      "    return 1",
      "",
      "def load_omega():",
      "    return 2",
      "",
    ].join("\n"),
    "python/a/src/pkg/http.py": [
      "def load_alpha():",
      "    return 10",
      "",
      "def load_omega():",
      "    return 20",
      "",
    ].join("\n"),
    "python/a/src/pkg/metrics.py": [
      "def load_alpha():",
      "    return 100",
      "",
      "def load_omega():",
      "    return 200",
      "",
    ].join("\n"),
    "python/a/src/pkg/bridge.py": [
      "from .shared import load_alpha as left_alpha",
      "from .http import load_alpha as right_alpha",
      "from .metrics import load_alpha as metrics_alpha",
      "from .shared import load_omega as left_omega",
      "from .http import load_omega as right_omega",
      "from .metrics import load_omega as metrics_omega",
      "",
    ].join("\n"),
    "python/a/src/pkg/main.py": [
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
    "python/b/src/pkg/__init__.py": "",
    "python/b/src/pkg/shared.py": [
      "def load_alpha():",
      "    return 99",
      "",
      "def load_omega():",
      "    return 199",
      "",
    ].join("\n"),
    "python/b/src/pkg/http.py": [
      "def load_alpha():",
      "    return 109",
      "",
      "def load_omega():",
      "    return 209",
      "",
    ].join("\n"),
    "python/b/src/pkg/metrics.py": [
      "def load_alpha():",
      "    return 119",
      "",
      "def load_omega():",
      "    return 219",
      "",
    ].join("\n"),
  });

const GENERATED_BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_CASES =
  Object.freeze<readonly OwnerRootSymbolCase[]>([
    {
      name: "load_alpha",
      kind: "function",
      family: "python",
      usageKind: "import",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/shared.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 1,
    },
    {
      name: "load_alpha",
      kind: "function",
      family: "python",
      usageKind: "import",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/http.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 1,
    },
    {
      name: "load_alpha",
      kind: "function",
      family: "python",
      usageKind: "import",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/metrics.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 1,
    },
    {
      name: "load_alpha",
      kind: "function",
      family: "python",
      usageKind: "read",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/shared.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 3,
    },
    {
      name: "load_alpha",
      kind: "function",
      family: "python",
      usageKind: "read",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/http.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 4,
    },
    {
      name: "load_alpha",
      kind: "function",
      family: "python",
      usageKind: "read",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/metrics.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 5,
    },
    {
      name: "load_alpha",
      kind: "function",
      family: "python",
      usageKind: "call",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/shared.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 12,
    },
    {
      name: "load_alpha",
      kind: "function",
      family: "python",
      usageKind: "call",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/http.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 12,
    },
    {
      name: "load_alpha",
      kind: "function",
      family: "python",
      usageKind: "call",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/metrics.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 12,
    },
  ]);

const GENERATED_BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
      resolutionKind: "import-path",
      resolutionDetailIncludes: "left_alpha",
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
      resolutionKind: "import-path",
      resolutionDetailIncludes: "right_alpha",
    },
    {
      definitionPath: "python/a/src/pkg/metrics.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
      resolutionKind: "import-path",
      resolutionDetailIncludes: "metrics_alpha",
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.left_alpha",
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 4,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.right_alpha",
    },
    {
      definitionPath: "python/a/src/pkg/metrics.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 5,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.metrics_alpha",
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 12,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.left_alpha",
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 12,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.right_alpha",
    },
    {
      definitionPath: "python/a/src/pkg/metrics.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 12,
      resolutionKind: "qualified",
      resolutionDetailIncludes: "api.metrics_alpha",
    },
  ]);

const GENERATED_BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/b/src/pkg/metrics.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 7,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 8,
    },
    {
      definitionPath: "python/b/src/pkg/metrics.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 9,
    },
  ]);

const GENERATED_GO_ROOT_AMBIGUITY_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  "go/a/src/config/load.go": [
    "package config",
    "",
    "func Load() int {",
    "\treturn 1",
    "}",
    "",
  ].join("\n"),
  "go/a/src/shared/util/render.go": [
    "package util",
    "",
    "func Render() int {",
    "\treturn 2",
    "}",
    "",
  ].join("\n"),
  "go/a/src/app/runner.go": [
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
  "go/b/src/config/load.go": [
    "package config",
    "",
    "func Load() int {",
    "\treturn 99",
    "}",
    "",
  ].join("\n"),
});

const GENERATED_GO_ROOT_AMBIGUITY_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "Load",
    kind: "function",
    family: "go",
    usageKind: "import",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/load.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 4,
  },
  {
    name: "Load",
    kind: "function",
    family: "go",
    usageKind: "read",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/load.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 8,
  },
  {
    name: "Load",
    kind: "function",
    family: "go",
    usageKind: "call",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/config/load.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
    referenceLine: 11,
  },
]);

const GENERATED_GO_ROOT_AMBIGUITY_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "go/a/src/config/load.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "import",
    referenceLine: 4,
    resolutionKind: "import-path",
    resolutionDetailIncludes: "cfg:config",
  },
  {
    definitionPath: "go/a/src/config/load.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "read",
    referenceLine: 8,
    resolutionKind: "qualified",
    resolutionDetailIncludes: "cfg",
  },
  {
    definitionPath: "go/a/src/config/load.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "call",
    referenceLine: 11,
    resolutionKind: "qualified",
    resolutionDetailIncludes: "cfg",
  },
]);

const GENERATED_GO_ROOT_AMBIGUITY_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "go/b/src/config/load.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "import",
    referenceLine: 4,
  },
  {
    definitionPath: "go/b/src/config/load.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "read",
    referenceLine: 8,
  },
  {
    definitionPath: "go/b/src/config/load.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "call",
    referenceLine: 11,
  },
]);

const GENERATED_OVER_LIMIT_GO_ROOT_AMBIGUITY_OWNER_ROOT_FILES = Object.freeze<
  Record<string, string>
>({
  ...GENERATED_GO_ROOT_AMBIGUITY_OWNER_ROOT_FILES,
  ...createLanguagePaddingFiles({
    count: 49,
    basePath: "go/a/src/config/noise",
    extension: ".go",
    renderContent: (name) =>
      [
        "package noise",
        "",
        `func configNoise${name}() int {`,
        "\treturn 0",
        "}",
        "",
      ].join("\n"),
  }),
});

const GENERATED_LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_FILES = (() => {
  const files: Record<string, string> = {
    "python/a/src/pkg/__init__.py": "",
    "python/a/src/pkg/config.py": "value = 1\n",
    "python/a/src/app/use.py": [
      "from pkg.config import value",
      "",
      "current = value",
      "",
      "def update():",
      "    value = 2",
      "",
    ].join("\n"),
    "python/b/src/pkg/__init__.py": "",
    "python/b/src/pkg/config.py": "value = 99\n",
  };
  Object.assign(
    files,
    createLanguagePaddingFiles({
      count: 45,
      basePath: "python/a/src/refs",
      extension: ".py",
      renderContent: (name) =>
        [
          "from pkg.config import value",
          "",
          `current_${name} = value`,
          "",
        ].join("\n"),
    }),
  );
  return Object.freeze(files);
})();

const GENERATED_LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 1,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 3,
  },
  {
    name: "value",
    kind: "variable",
    family: "python",
    usageKind: "write",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/config.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use.py",
    referenceLine: 6,
  },
]);

const GENERATED_LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 3,
  },
  {
    definitionPath: "python/a/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "write",
    referenceLine: 6,
  },
]);

const GENERATED_LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "read",
    referenceLine: 3,
  },
  {
    definitionPath: "python/b/src/pkg/config.py",
    referencePath: "python/a/src/app/use.py",
    usageKind: "write",
    referenceLine: 6,
  },
]);

const GENERATED_MANY_PYTHON_TARGETS_OWNER_ROOT_FILES = (() => {
  const files: Record<string, string> = {
    "python/a/src/pkg/__init__.py": "",
    "python/b/src/pkg/__init__.py": "",
  };
  for (let index = 0; index <= 30; index += 1) {
    const suffix = String(index).padStart(3, "0");
    files[`python/a/src/pkg/value${suffix}.py`] = `VALUE_${suffix} = ${index}\n`;
    files[`python/a/src/app/use${suffix}.py`] = [
      `from pkg.value${suffix} import VALUE_${suffix}`,
      "",
      `current = VALUE_${suffix}`,
      "",
    ].join("\n");
    files[`python/b/src/pkg/value${suffix}.py`] = `VALUE_${suffix} = ${index + 1000}\n`;
  }
  return Object.freeze(files);
})();

const GENERATED_MANY_PYTHON_TARGETS_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "VALUE_030",
    kind: "variable",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/value030.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use030.py",
    referenceLine: 1,
  },
  {
    name: "VALUE_030",
    kind: "variable",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/value030.py",
    definitionLine: 1,
    referencePath: "python/a/src/app/use030.py",
    referenceLine: 3,
  },
]);

const GENERATED_MANY_PYTHON_TARGETS_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/a/src/pkg/value030.py",
    referencePath: "python/a/src/app/use030.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/a/src/pkg/value030.py",
    referencePath: "python/a/src/app/use030.py",
    usageKind: "read",
    referenceLine: 3,
  },
]);

const GENERATED_MANY_PYTHON_TARGETS_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/b/src/pkg/value030.py",
    referencePath: "python/a/src/app/use030.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/b/src/pkg/value030.py",
    referencePath: "python/a/src/app/use030.py",
    usageKind: "read",
    referenceLine: 3,
  },
]);

const GENERATED_TOTAL_CANDIDATE_BUDGET_OWNER_ROOT_FILES = (() => {
  const files: Record<string, string> = {
    "python/a/src/pkg/__init__.py": "",
    "python/b/src/pkg/__init__.py": "",
    "python/a/src/pkg/values.py": "",
    "python/b/src/pkg/values.py": "",
  };
  for (let index = 0; index < 40; index += 1) {
    const suffix = String(index).padStart(3, "0");
    files["python/a/src/pkg/values.py"] += `VALUE_${suffix} = ${index}\n`;
    files["python/b/src/pkg/values.py"] += `VALUE_${suffix} = ${index + 1000}\n`;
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
    files[`python/a/src/app/use${referenceSuffix}.py`] = lines.join("\n");
  }
  return Object.freeze(files);
})();

const GENERATED_TOTAL_CANDIDATE_BUDGET_OWNER_ROOT_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "VALUE_039",
    kind: "variable",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/values.py",
    definitionLine: 40,
    referencePath: "python/a/src/app/use00.py",
    referenceLine: 118,
  },
  {
    name: "VALUE_039",
    kind: "variable",
    family: "python",
    usageKind: "read",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/values.py",
    definitionLine: 40,
    referencePath: "python/a/src/app/use00.py",
    referenceLine: 119,
  },
]);

const GENERATED_TOTAL_CANDIDATE_BUDGET_OWNER_ROOT_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/a/src/pkg/values.py",
    referencePath: "python/a/src/app/use00.py",
    usageKind: "import",
    referenceLine: 118,
  },
  {
    definitionPath: "python/a/src/pkg/values.py",
    referencePath: "python/a/src/app/use00.py",
    usageKind: "read",
    referenceLine: 119,
  },
]);

const GENERATED_TOTAL_CANDIDATE_BUDGET_OWNER_ROOT_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/b/src/pkg/values.py",
    referencePath: "python/a/src/app/use00.py",
    usageKind: "import",
    referenceLine: 118,
  },
  {
    definitionPath: "python/b/src/pkg/values.py",
    referencePath: "python/a/src/app/use00.py",
    usageKind: "read",
    referenceLine: 119,
  },
]);

const GENERATED_PYTHON_ALIAS_MULTI_DEFINITION_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/__init__.py": "",
  "python/a/src/pkg/shared.py": "def load():\n    return 1\n",
  "python/a/src/pkg/http.py": "def load():\n    return 10\n",
  "python/a/src/pkg/main.py": [
    "from .shared import load as shared_load",
    "from .http import load as http_load",
    "",
    "def run():",
    "    left = shared_load()",
    "    right = http_load()",
    "    return left + right",
    "",
  ].join("\n"),
  "python/b/src/pkg/__init__.py": "",
  "python/b/src/pkg/shared.py": "def load():\n    return 99\n",
  "python/b/src/pkg/http.py": "def load():\n    return 109\n",
});

const GENERATED_PYTHON_ALIAS_MULTI_DEFINITION_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 1,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "import",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 2,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "call",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/shared.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 5,
  },
  {
    name: "load",
    kind: "function",
    family: "python",
    usageKind: "call",
    expectedRoot: "python/a/src",
    definitionPath: "python/a/src/pkg/http.py",
    definitionLine: 1,
    referencePath: "python/a/src/pkg/main.py",
    referenceLine: 6,
  },
]);

const GENERATED_PYTHON_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/a/src/pkg/shared.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "import",
    referenceLine: 1,
    resolutionKind: "alias-local",
    resolutionDetailIncludes: "shared_load",
  },
  {
    definitionPath: "python/a/src/pkg/http.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "import",
    referenceLine: 2,
    resolutionKind: "alias-local",
    resolutionDetailIncludes: "http_load",
  },
  {
    definitionPath: "python/a/src/pkg/shared.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "call",
    referenceLine: 5,
    resolutionKind: "alias-local",
    resolutionDetailIncludes: "shared_load",
  },
  {
    definitionPath: "python/a/src/pkg/http.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "call",
    referenceLine: 6,
    resolutionKind: "alias-local",
    resolutionDetailIncludes: "http_load",
  },
]);

const GENERATED_PYTHON_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "python/a/src/pkg/http.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/a/src/pkg/shared.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "import",
    referenceLine: 2,
  },
  {
    definitionPath: "python/a/src/pkg/http.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "call",
    referenceLine: 5,
  },
  {
    definitionPath: "python/a/src/pkg/shared.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "call",
    referenceLine: 6,
  },
  {
    definitionPath: "python/b/src/pkg/shared.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "import",
    referenceLine: 1,
  },
  {
    definitionPath: "python/b/src/pkg/http.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "import",
    referenceLine: 2,
  },
  {
    definitionPath: "python/b/src/pkg/shared.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "call",
    referenceLine: 5,
  },
  {
    definitionPath: "python/b/src/pkg/http.py",
    referencePath: "python/a/src/pkg/main.py",
    usageKind: "call",
    referenceLine: 6,
  },
]);

const GENERATED_HEAVY_PYTHON_REEXPORT_ALIAS_MULTI_DEFINITION_FILES = Object.freeze<
  Record<string, string>
>({
  "python/a/src/pkg/__init__.py": "",
  "python/a/src/pkg/shared.py": "def load():\n    return 1\n",
  "python/a/src/pkg/http.py": "def load():\n    return 10\n",
  "python/a/src/pkg/bridge.py": [
    "from .shared import load as shared_load",
    "from .http import load as http_load",
    "",
  ].join("\n"),
  "python/a/src/pkg/main.py": [
    "from .bridge import shared_load, http_load",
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
  "python/b/src/pkg/__init__.py": "",
  "python/b/src/pkg/shared.py": "def load():\n    return 99\n",
  "python/b/src/pkg/http.py": "def load():\n    return 109\n",
  ...createLanguagePaddingFiles({
    count: 210,
    basePath: "python/a/src/noise",
    extension: ".py",
    renderContent: (name) =>
      [
        `def unused_${name}():`,
        "    return 0",
        "",
      ].join("\n"),
  }),
});

const GENERATED_HEAVY_PYTHON_REEXPORT_ALIAS_MULTI_DEFINITION_CASES =
  Object.freeze<readonly OwnerRootSymbolCase[]>([
    {
      name: "load",
      kind: "function",
      family: "python",
      usageKind: "import",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/shared.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 1,
    },
    {
      name: "load",
      kind: "function",
      family: "python",
      usageKind: "import",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/http.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 1,
    },
    {
      name: "load",
      kind: "function",
      family: "python",
      usageKind: "read",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/shared.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 3,
    },
    {
      name: "load",
      kind: "function",
      family: "python",
      usageKind: "read",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/http.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 4,
    },
    {
      name: "load",
      kind: "function",
      family: "python",
      usageKind: "call",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/shared.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 7,
    },
    {
      name: "load",
      kind: "function",
      family: "python",
      usageKind: "call",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/http.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 8,
    },
  ]);

const GENERATED_HEAVY_PYTHON_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 4,
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 7,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 8,
    },
  ]);

const GENERATED_HEAVY_PYTHON_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 4,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 8,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 7,
    },
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 4,
    },
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 7,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 8,
    },
  ]);

const GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_FILES =
  Object.freeze<Record<string, string>>({
    "python/a/src/pkg/__init__.py": "",
    "python/a/src/pkg/shared.py": "def load():\n    return 1\n",
    "python/a/src/pkg/http.py": "def load():\n    return 10\n",
    "python/a/src/pkg/bridge.py": [
      "from .shared import load as shared_load",
      "from .http import load as http_load",
      "",
    ].join("\n"),
  "python/a/src/pkg/main.py": [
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
    "python/b/src/pkg/__init__.py": "",
    "python/b/src/pkg/shared.py": "def load():\n    return 99\n",
    "python/b/src/pkg/http.py": "def load():\n    return 109\n",
    ...createLanguagePaddingFiles({
      count: 210,
      basePath: "python/a/src/noise",
      extension: ".py",
      renderContent: (name) =>
        [
          `def unused_${name}():`,
          "    return 0",
          "",
        ].join("\n"),
    }),
  });

const GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_CASES =
  Object.freeze<readonly OwnerRootSymbolCase[]>([
    {
      name: "load",
      kind: "function",
      family: "python",
      usageKind: "import",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/shared.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 1,
    },
    {
      name: "load",
      kind: "function",
      family: "python",
      usageKind: "import",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/http.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 1,
    },
    {
      name: "load",
      kind: "function",
      family: "python",
      usageKind: "read",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/shared.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 3,
    },
    {
      name: "load",
      kind: "function",
      family: "python",
      usageKind: "read",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/http.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 4,
    },
    {
      name: "load",
      kind: "function",
      family: "python",
      usageKind: "call",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/shared.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 7,
    },
    {
      name: "load",
      kind: "function",
      family: "python",
      usageKind: "call",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/http.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 8,
    },
  ]);

const GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/bridge.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/bridge.py",
      usageKind: "import",
      referenceLine: 2,
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 4,
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 7,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 8,
    },
  ]);

const GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 4,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 8,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 7,
    },
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/bridge.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/bridge.py",
      usageKind: "import",
      referenceLine: 2,
    },
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 4,
    },
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 7,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "call",
      referenceLine: 8,
    },
  ]);

const GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_FILES =
  Object.freeze<Record<string, string>>({
    "python/a/src/pkg/__init__.py": "",
    "python/a/src/pkg/shared.py": "value = 1\n",
    "python/a/src/pkg/http.py": "value = 10\n",
    "python/a/src/pkg/bridge.py": [
      "from .shared import value as shared_value",
      "from .http import value as http_value",
      "",
    ].join("\n"),
    "python/a/src/pkg/main.py": [
      "from .bridge import *",
      "",
      "current = shared_value + http_value",
      "shared_value = 2",
      "http_value = 3",
      "",
    ].join("\n"),
    "python/b/src/pkg/__init__.py": "",
    "python/b/src/pkg/shared.py": "value = 99\n",
    "python/b/src/pkg/http.py": "value = 109\n",
    ...createLanguagePaddingFiles({
      count: 210,
      basePath: "python/a/src/noise",
      extension: ".py",
      renderContent: (name) =>
        [
          `def unused_${name}():`,
          "    return 0",
          "",
        ].join("\n"),
    }),
  });

const GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_CASES =
  Object.freeze<readonly OwnerRootSymbolCase[]>([
    {
      name: "value",
      kind: "variable",
      family: "python",
      usageKind: "import",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/shared.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 1,
    },
    {
      name: "value",
      kind: "variable",
      family: "python",
      usageKind: "import",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/http.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 1,
    },
    {
      name: "value",
      kind: "variable",
      family: "python",
      usageKind: "read",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/shared.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 3,
    },
    {
      name: "value",
      kind: "variable",
      family: "python",
      usageKind: "read",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/http.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 3,
    },
    {
      name: "value",
      kind: "variable",
      family: "python",
      usageKind: "write",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/shared.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 4,
    },
    {
      name: "value",
      kind: "variable",
      family: "python",
      usageKind: "write",
      expectedRoot: "python/a/src",
      definitionPath: "python/a/src/pkg/http.py",
      definitionLine: 1,
      referencePath: "python/a/src/pkg/main.py",
      referenceLine: 5,
    },
  ]);

const GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_EXPECTED_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/bridge.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/bridge.py",
      usageKind: "import",
      referenceLine: 2,
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
    },
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "write",
      referenceLine: 4,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "write",
      referenceLine: 5,
    },
  ]);

const GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_FORBIDDEN_EDGES =
  Object.freeze<readonly PersistedTextEdgeAssertion[]>([
    {
      definitionPath: "python/a/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "write",
      referenceLine: 5,
    },
    {
      definitionPath: "python/a/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "write",
      referenceLine: 4,
    },
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "import",
      referenceLine: 1,
    },
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "read",
      referenceLine: 3,
    },
    {
      definitionPath: "python/b/src/pkg/shared.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "write",
      referenceLine: 4,
    },
    {
      definitionPath: "python/b/src/pkg/http.py",
      referencePath: "python/a/src/pkg/main.py",
      usageKind: "write",
      referenceLine: 5,
    },
  ]);

const GENERATED_HEAVY_GO_PACKAGE_NOISE_FILES = Object.freeze<
  Record<string, string>
>({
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
  "go/b/src/app/helper.go": [
    "package app",
    "",
    "func load() int {",
    "\treturn 99",
    "}",
    "",
  ].join("\n"),
  ...createLanguagePaddingFiles({
    count: 210,
    basePath: "go/a/src/noise",
    extension: ".go",
    renderContent: () =>
      [
        "package noise",
        "",
        "func load() int {",
        "\treturn 1",
        "}",
        "",
      ].join("\n"),
  }),
});

const GENERATED_HEAVY_GO_PACKAGE_NOISE_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "go",
    usageKind: "call",
    expectedRoot: "go/a/src",
    definitionPath: "go/a/src/app/helper.go",
    definitionLine: 3,
    referencePath: "go/a/src/app/runner.go",
  },
]);

const GENERATED_HEAVY_GO_PACKAGE_NOISE_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "go/a/src/app/helper.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "call",
  },
]);

const GENERATED_HEAVY_GO_PACKAGE_NOISE_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "go/b/src/app/helper.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "call",
  },
  {
    definitionPath: "go/a/src/noise/noise-000.go",
    referencePath: "go/a/src/app/runner.go",
    usageKind: "call",
  },
]);

const GENERATED_HEAVY_RUST_MODULE_NOISE_FILES = Object.freeze<
  Record<string, string>
>({
  "rust/a/src/helper.rs": "pub fn load() -> usize {\n    1\n}\n",
  "rust/a/src/main.rs": [
    "mod helper;",
    "",
    "pub fn run() -> usize {",
    "    helper::load()",
    "}",
    "",
  ].join("\n"),
  "rust/b/src/helper.rs": "pub fn load() -> usize {\n    99\n}\n",
  ...createLanguagePaddingFiles({
    count: 45,
    basePath: "rust/a/src",
    extension: ".rs",
    renderContent: () => "pub fn load() -> usize {\n    1\n}\n",
  }),
});

const GENERATED_HEAVY_RUST_MODULE_NOISE_CASES = Object.freeze<
  readonly OwnerRootSymbolCase[]
>([
  {
    name: "load",
    kind: "function",
    family: "rust",
    usageKind: "call",
    expectedRoot: "rust/a",
    definitionPath: "rust/a/src/helper.rs",
    definitionLine: 1,
    referencePath: "rust/a/src/main.rs",
  },
]);

const GENERATED_HEAVY_RUST_MODULE_NOISE_EXPECTED_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "rust/a/src/helper.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
  },
]);

const GENERATED_HEAVY_RUST_MODULE_NOISE_FORBIDDEN_EDGES = Object.freeze<
  readonly PersistedTextEdgeAssertion[]
>([
  {
    definitionPath: "rust/b/src/helper.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
  },
  {
    definitionPath: "rust/a/src/noise_000.rs",
    referencePath: "rust/a/src/main.rs",
    usageKind: "call",
  },
]);

async function main(): Promise<void> {
  const generatedSmokeRoot = resolve(process.cwd(), GENERATED_SMOKE_ROOT);
  const optionalReferenceWorkspaceRoot =
    process.env.AUTO_CODE_OPTIONAL_REAL_WORKSPACE ??
    resolve(process.cwd(), "..", "external-reference-workspace");
  const requestedCaseIds = new Set(
    process.argv.slice(2).flatMap((value) =>
      value
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    ),
  );
  const allSmokeCases: RealWorkspaceOwnerRootSmokeCase[] = [
    {
      id: "current-auto-code-owner-root-workspace",
      workspaceRoot: process.cwd(),
      minTotalFiles: 150,
      minSymbolCases: 9,
      referencePathPrefixes: ["src/"],
      usageKinds: [
        "import",
        "call",
        "read",
        "type",
        "write",
        "new",
        "extends",
        "implements",
        "export",
      ],
      optionalUsageKinds: ["jsx"],
    },
    {
      id: "local-reference-rootless-js-ts-owner-root-workspace",
      workspaceRoot: optionalReferenceWorkspaceRoot,
      minTotalFiles: 1000,
      minSymbolCases: 9,
      referencePathPrefixes: ["src/"],
      usageKinds: [
        "import",
        "call",
        "read",
        "type",
        "write",
        "new",
        "extends",
        "implements",
        "export",
      ],
      optionalUsageKinds: ["jsx"],
      optional: true,
    },
    {
      id: "generated-rootless-multilang-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-rootless-multilang-owner-root-workspace",
      ),
      minTotalFiles: 20,
      minSymbolReferenceEdgeCount: 7,
      minTextSymbolReferenceEdgeCount: 5,
      minSemanticSymbolReferenceEdgeCount: 2,
      minSymbolCases: 7,
      referencePathPrefixes: ["python", "rust", "go", "java"],
      usageKinds: [
        "import",
        "call",
        "read",
        "write",
        "new",
        "extends",
        "implements",
      ],
      generatedFiles: GENERATED_ROOTLESS_MULTILANG_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_ROOTLESS_MULTILANG_OWNER_ROOT_CASES,
      expectedPersistedTextEdges: [
        {
          definitionPath: "java-path/a/src/com/example/shared/Formatter.java",
          referencePath: "java-path/a/src/com/example/shared/ReportUtil.java",
          usageKind: "read",
        },
        {
          definitionPath: "go-local/a/src/app/helper.go",
          referencePath: "go-local/a/src/app/runner.go",
          usageKind: "call",
        },
      ],
      expectedPersistedSemanticEdges: [
        {
          definitionPath: "go-path/a/src/config/limit.go",
          referencePath: "go-path/a/src/app/runner.go",
          usageKind: "read",
          resolutionKind: "qualified",
          resolutionDetailIncludes: "cfg",
        },
        {
          definitionPath: "rust-path/workspace/a/src/helper.rs",
          referencePath: "rust-path/workspace/a/src/main.rs",
          usageKind: "call",
          resolutionKind: "qualified",
          resolutionDetailIncludes: "helper::load",
        },
      ],
      forbiddenPersistedTextEdges: [
        {
          definitionPath: "java-path/a/src/com/example/shared/Formatter.java",
          referencePath: "java-path/a/src/com/example/http/Formatter.java",
          usageKind: "read",
        },
        {
          definitionPath: "go-path/a/src/alt/limit.go",
          referencePath: "go-path/a/src/app/runner.go",
          usageKind: "read",
        },
        {
          definitionPath: "go-local/a/src/other/helper.go",
          referencePath: "go-local/a/src/app/runner.go",
          usageKind: "call",
        },
        {
          definitionPath: "rust-path/workspace/a/src/alt.rs",
          referencePath: "rust-path/workspace/a/src/main.rs",
          usageKind: "call",
        },
        {
          definitionPath: "rust-path/workspace/a/src/helper.rs",
          referencePath: "rust-path/workspace/a/src/main.rs",
          usageKind: "call",
        },
      ],
    },
    {
      id: "generated-persisted-text-edge-precision-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-persisted-text-edge-precision-workspace",
      ),
      minTotalFiles: 18,
      minSymbolReferenceEdgeCount: 6,
      minTextSymbolReferenceEdgeCount: 3,
      minSemanticSymbolReferenceEdgeCount: 3,
      minSymbolCases: 5,
      referencePathPrefixes: ["python", "rust", "go", "java"],
      usageKinds: ["call", "call", "call", "call", "read"],
      generatedFiles: GENERATED_PERSISTED_TEXT_EDGE_PRECISION_FILES,
      explicitSymbolCases: GENERATED_PERSISTED_TEXT_EDGE_PRECISION_CASES,
      expectedPersistedTextEdges: [
        {
          definitionPath: "go/a/src/app/helper.go",
          referencePath: "go/a/src/app/runner.go",
          usageKind: "call",
        },
        {
          definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
          referencePath: "java/a/src/com/example/shared/ReportUtil.java",
          usageKind: "call",
        },
        {
          definitionPath: "java/a/src/com/example/shared/FormatterUtil.java",
          referencePath: "java/a/src/com/example/shared/ReportUtil.java",
          usageKind: "read",
        },
      ],
      expectedPersistedSemanticEdges: [
        {
          definitionPath: "python/a/src/pkg/helper.py",
          referencePath: "python/a/src/pkg/main.py",
          usageKind: "import",
          resolutionKind: "import-path",
          resolutionDetailIncludes: "load:python/a/src/pkg/helper.py",
        },
        {
          definitionPath: "python/a/src/pkg/helper.py",
          referencePath: "python/a/src/pkg/main.py",
          usageKind: "call",
          resolutionKind: "import-path",
          resolutionDetailIncludes: "load:python/a/src/pkg/helper.py",
        },
        {
          definitionPath: "rust/a/src/helper.rs",
          referencePath: "rust/a/src/main.rs",
          usageKind: "call",
          resolutionKind: "qualified",
          resolutionDetailIncludes: "helper::load",
        },
      ],
      forbiddenPersistedTextEdges: [
        {
          definitionPath: "python/a/src/pkg/alt.py",
          referencePath: "python/a/src/pkg/main.py",
          usageKind: "import",
        },
        {
          definitionPath: "python/a/src/pkg/alt.py",
          referencePath: "python/a/src/pkg/main.py",
          usageKind: "call",
        },
        {
          definitionPath: "rust/a/src/helper.rs",
          referencePath: "rust/a/src/main.rs",
          usageKind: "call",
        },
        {
          definitionPath: "rust/a/src/alt.rs",
          referencePath: "rust/a/src/main.rs",
          usageKind: "call",
        },
        {
          definitionPath: "go/a/src/other/helper.go",
          referencePath: "go/a/src/app/runner.go",
          usageKind: "call",
        },
        {
          definitionPath: "java/a/src/com/example/shared/AltFormatterUtil.java",
          referencePath: "java/a/src/com/example/shared/ReportUtil.java",
          usageKind: "call",
        },
        {
          definitionPath: "java/a/src/com/example/shared/AltFormatterUtil.java",
          referencePath: "java/a/src/com/example/shared/ReportUtil.java",
          usageKind: "read",
        },
      ],
    },
    {
      id: "generated-persisted-text-edge-polyglot-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-persisted-text-edge-polyglot-workspace",
      ),
      minTotalFiles: 16,
      minSymbolReferenceEdgeCount: 7,
      minTextSymbolReferenceEdgeCount: 4,
      minSemanticSymbolReferenceEdgeCount: 3,
      minSymbolCases: 7,
      referencePathPrefixes: ["python", "go", "rust", "java"],
      usageKinds: ["import", "read", "read", "write", "read", "read", "write"],
      generatedFiles: GENERATED_PERSISTED_TEXT_EDGE_POLYGLOT_FILES,
      explicitSymbolCases: GENERATED_PERSISTED_TEXT_EDGE_POLYGLOT_CASES,
      expectedPersistedTextEdges:
        GENERATED_PERSISTED_TEXT_EDGE_POLYGLOT_EXPECTED_EDGES.slice(2),
      expectedPersistedSemanticEdges: [
        {
          definitionPath: "python/a/src/pkg/config.py",
          referencePath: "python/a/src/pkg/main.py",
          usageKind: "import",
        },
        {
          definitionPath: "python/a/src/pkg/config.py",
          referencePath: "python/a/src/pkg/main.py",
          usageKind: "read",
        },
        {
          definitionPath: "rust/a/src/helper.rs",
          referencePath: "rust/a/src/main.rs",
          usageKind: "read",
          resolutionKind: "qualified",
          resolutionDetailIncludes: "helper::LIMIT",
        },
      ],
      forbiddenPersistedTextEdges: [
        ...GENERATED_PERSISTED_TEXT_EDGE_POLYGLOT_FORBIDDEN_EDGES,
        {
          definitionPath: "rust/a/src/helper.rs",
          referencePath: "rust/a/src/main.rs",
          usageKind: "read",
        },
      ],
      forbiddenPersistedSemanticEdges:
        GENERATED_PERSISTED_TEXT_EDGE_POLYGLOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-large-persisted-text-edge-polyglot-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-large-persisted-text-edge-polyglot-workspace",
      ),
      minTotalFiles: 220,
      minSymbolReferenceEdgeCount: 7,
      minTextSymbolReferenceEdgeCount: 4,
      minSemanticSymbolReferenceEdgeCount: 3,
      minSymbolCases: 7,
      referencePathPrefixes: ["python", "go", "rust", "java"],
      usageKinds: ["import", "read", "read", "write", "read", "read", "write"],
      generatedFiles: GENERATED_LARGE_PERSISTED_TEXT_EDGE_POLYGLOT_FILES,
      explicitSymbolCases: GENERATED_PERSISTED_TEXT_EDGE_POLYGLOT_CASES,
      expectedPersistedTextEdges:
        GENERATED_PERSISTED_TEXT_EDGE_POLYGLOT_EXPECTED_EDGES.slice(2),
      expectedPersistedSemanticEdges: [
        {
          definitionPath: "python/a/src/pkg/config.py",
          referencePath: "python/a/src/pkg/main.py",
          usageKind: "import",
        },
        {
          definitionPath: "python/a/src/pkg/config.py",
          referencePath: "python/a/src/pkg/main.py",
          usageKind: "read",
        },
        {
          definitionPath: "rust/a/src/helper.rs",
          referencePath: "rust/a/src/main.rs",
          usageKind: "read",
          resolutionKind: "qualified",
          resolutionDetailIncludes: "helper::LIMIT",
        },
      ],
      forbiddenPersistedTextEdges: [
        ...GENERATED_PERSISTED_TEXT_EDGE_POLYGLOT_FORBIDDEN_EDGES,
        {
          definitionPath: "rust/a/src/helper.rs",
          referencePath: "rust/a/src/main.rs",
          usageKind: "read",
        },
      ],
      forbiddenPersistedSemanticEdges:
        GENERATED_PERSISTED_TEXT_EDGE_POLYGLOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-python-root-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-python-root-owner-root-workspace",
      ),
      minTotalFiles: 215,
      minSymbolReferenceEdgeCount: 2,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 2,
      minSymbolCases: 2,
      referencePathPrefixes: ["python"],
      usageKinds: ["import", "read"],
      generatedFiles: GENERATED_HEAVY_PYTHON_ROOT_FILES,
      explicitSymbolCases: GENERATED_HEAVY_PYTHON_ROOT_CASES,
      expectedPersistedSemanticEdges: GENERATED_HEAVY_PYTHON_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges: GENERATED_HEAVY_PYTHON_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_HEAVY_PYTHON_ROOT_FORBIDDEN_EDGES,
      queryAssertionMode: "default-only",
    },
    {
      id: "generated-heavy-python-package-noise-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-python-package-noise-owner-root-workspace",
      ),
      minTotalFiles: 215,
      minSymbolReferenceEdgeCount: 2,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 2,
      minSymbolCases: 2,
      referencePathPrefixes: ["python"],
      usageKinds: ["import", "call"],
      generatedFiles: GENERATED_HEAVY_PYTHON_PACKAGE_NOISE_FILES,
      explicitSymbolCases: GENERATED_HEAVY_PYTHON_PACKAGE_NOISE_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_HEAVY_PYTHON_PACKAGE_NOISE_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_HEAVY_PYTHON_PACKAGE_NOISE_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_HEAVY_PYTHON_PACKAGE_NOISE_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-python-editable-src-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-python-editable-src-owner-root-workspace",
      ),
      minTotalFiles: 218,
      minSymbolReferenceEdgeCount: 4,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 4,
      minSymbolCases: 4,
      referencePathPrefixes: ["python-editable/services/api"],
      usageKinds: ["import", "import", "call", "call"],
      generatedFiles: GENERATED_HEAVY_PYTHON_EDITABLE_SRC_FILES,
      explicitSymbolCases: GENERATED_HEAVY_PYTHON_EDITABLE_SRC_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_HEAVY_PYTHON_EDITABLE_SRC_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_HEAVY_PYTHON_EDITABLE_SRC_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_HEAVY_PYTHON_EDITABLE_SRC_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-java-path-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-java-path-owner-root-workspace",
      ),
      minTotalFiles: 216,
      minSymbolReferenceEdgeCount: 1,
      minTextSymbolReferenceEdgeCount: 1,
      minSymbolCases: 1,
      referencePathPrefixes: ["java"],
      usageKinds: ["read"],
      generatedFiles: GENERATED_HEAVY_JAVA_PATH_FILES,
      explicitSymbolCases: GENERATED_HEAVY_JAVA_PATH_CASES,
      expectedPersistedTextEdges: GENERATED_HEAVY_JAVA_PATH_EXPECTED_EDGES,
      forbiddenPersistedTextEdges: GENERATED_HEAVY_JAVA_PATH_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-java-comment-noise-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-java-comment-noise-owner-root-workspace",
      ),
      minTotalFiles: 214,
      minSymbolReferenceEdgeCount: 1,
      minTextSymbolReferenceEdgeCount: 1,
      minSymbolCases: 1,
      referencePathPrefixes: ["java"],
      usageKinds: ["read"],
      generatedFiles: GENERATED_HEAVY_JAVA_COMMENT_NOISE_FILES,
      explicitSymbolCases: GENERATED_HEAVY_JAVA_COMMENT_NOISE_CASES,
      expectedPersistedTextEdges:
        GENERATED_HEAVY_JAVA_COMMENT_NOISE_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_HEAVY_JAVA_COMMENT_NOISE_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-java-string-noise-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-java-string-noise-owner-root-workspace",
      ),
      minTotalFiles: 214,
      minSymbolReferenceEdgeCount: 1,
      minTextSymbolReferenceEdgeCount: 1,
      minSymbolCases: 1,
      referencePathPrefixes: ["java"],
      usageKinds: ["read"],
      generatedFiles: GENERATED_HEAVY_JAVA_STRING_NOISE_FILES,
      explicitSymbolCases: GENERATED_HEAVY_JAVA_STRING_NOISE_CASES,
      expectedPersistedTextEdges:
        GENERATED_HEAVY_JAVA_STRING_NOISE_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_HEAVY_JAVA_STRING_NOISE_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-java-package-noise-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-java-package-noise-owner-root-workspace",
      ),
      minTotalFiles: 214,
      minSymbolReferenceEdgeCount: 1,
      minTextSymbolReferenceEdgeCount: 1,
      minSymbolCases: 1,
      referencePathPrefixes: ["java"],
      usageKinds: ["read"],
      generatedFiles: GENERATED_HEAVY_JAVA_PACKAGE_NOISE_FILES,
      explicitSymbolCases: GENERATED_HEAVY_JAVA_PACKAGE_NOISE_CASES,
      expectedPersistedTextEdges:
        GENERATED_HEAVY_JAVA_PACKAGE_NOISE_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_HEAVY_JAVA_PACKAGE_NOISE_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-java-static-noise-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-java-static-noise-owner-root-workspace",
      ),
      minTotalFiles: 214,
      minSymbolReferenceEdgeCount: 1,
      minTextSymbolReferenceEdgeCount: 1,
      minSymbolCases: 1,
      referencePathPrefixes: ["java"],
      usageKinds: ["call"],
      generatedFiles: GENERATED_HEAVY_JAVA_STATIC_NOISE_FILES,
      explicitSymbolCases: GENERATED_HEAVY_JAVA_STATIC_NOISE_CASES,
      expectedPersistedTextEdges:
        GENERATED_HEAVY_JAVA_STATIC_NOISE_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_HEAVY_JAVA_STATIC_NOISE_FORBIDDEN_EDGES,
    },
    {
      id: "generated-java-qualified-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-java-qualified-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 5,
      minSymbolReferenceEdgeCount: 2,
      minTextSymbolReferenceEdgeCount: 2,
      minSymbolCases: 2,
      referencePathPrefixes: ["java"],
      usageKinds: ["new", "read"],
      generatedFiles: GENERATED_JAVA_QUALIFIED_MULTI_DEFINITION_FILES,
      explicitSymbolCases: GENERATED_JAVA_QUALIFIED_MULTI_DEFINITION_CASES,
      expectedPersistedTextEdges:
        GENERATED_JAVA_QUALIFIED_MULTI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_JAVA_QUALIFIED_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-java-qualified-static-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-java-qualified-static-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 5,
      minSymbolReferenceEdgeCount: 6,
      minTextSymbolReferenceEdgeCount: 6,
      minSymbolCases: 6,
      referencePathPrefixes: ["java"],
      usageKinds: ["call", "call", "read", "read", "write", "write"],
      generatedFiles: GENERATED_JAVA_QUALIFIED_STATIC_MULTI_DEFINITION_FILES,
      explicitSymbolCases: GENERATED_JAVA_QUALIFIED_STATIC_MULTI_DEFINITION_CASES,
      expectedPersistedTextEdges:
        GENERATED_JAVA_QUALIFIED_STATIC_MULTI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_JAVA_QUALIFIED_STATIC_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-java-same-file-overload-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-java-same-file-overload-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 3,
      minSymbolReferenceEdgeCount: 3,
      minTextSymbolReferenceEdgeCount: 3,
      minSymbolCases: 3,
      referencePathPrefixes: ["java"],
      usageKinds: ["call", "call", "call"],
      generatedFiles: GENERATED_JAVA_SAME_FILE_OVERLOAD_MULTI_DEFINITION_FILES,
      explicitSymbolCases:
        GENERATED_JAVA_SAME_FILE_OVERLOAD_MULTI_DEFINITION_CASES,
      expectedPersistedTextEdges:
        GENERATED_JAVA_SAME_FILE_OVERLOAD_MULTI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_JAVA_SAME_FILE_OVERLOAD_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-over-limit-java-qualified-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-over-limit-java-qualified-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 50,
      minSymbolReferenceEdgeCount: 2,
      minTextSymbolReferenceEdgeCount: 2,
      minSymbolCases: 2,
      referencePathPrefixes: ["java"],
      usageKinds: ["new", "read"],
      environment: {
        AUTOCODE_TEXT_EDGE_CONTENT_SCAN_FILES_PER_TARGET: "50",
      },
      generatedFiles: GENERATED_OVER_LIMIT_JAVA_QUALIFIED_MULTI_DEFINITION_FILES,
      explicitSymbolCases: GENERATED_JAVA_QUALIFIED_MULTI_DEFINITION_CASES,
      expectedPersistedTextEdges:
        GENERATED_JAVA_QUALIFIED_MULTI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_JAVA_QUALIFIED_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-java-static-wildcard-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-java-static-wildcard-owner-root-workspace",
      ),
      minTotalFiles: 3,
      minSymbolReferenceEdgeCount: 5,
      minTextSymbolReferenceEdgeCount: 1,
      minSemanticSymbolReferenceEdgeCount: 5,
      minSymbolCases: 5,
      referencePathPrefixes: ["java"],
      usageKinds: ["import", "import", "read", "write", "call"],
      generatedFiles: GENERATED_JAVA_STATIC_WILDCARD_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_JAVA_STATIC_WILDCARD_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_JAVA_STATIC_WILDCARD_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_JAVA_STATIC_WILDCARD_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-java-maven-multi-module-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-java-maven-multi-module-owner-root-workspace",
      ),
      minTotalFiles: 6,
      minSymbolReferenceEdgeCount: 3,
      minTextSymbolReferenceEdgeCount: 1,
      minSemanticSymbolReferenceEdgeCount: 2,
      minSymbolCases: 2,
      referencePathPrefixes: ["services/billing"],
      usageKinds: ["import", "new"],
      generatedFiles: GENERATED_JAVA_MAVEN_MULTI_MODULE_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_JAVA_MAVEN_MULTI_MODULE_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_JAVA_MAVEN_MULTI_MODULE_OWNER_ROOT_EXPECTED_SEMANTIC_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_JAVA_MAVEN_MULTI_MODULE_OWNER_ROOT_FORBIDDEN_SEMANTIC_EDGES,
    },
    {
      id: "generated-java-gradle-multi-module-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-java-gradle-multi-module-owner-root-workspace",
      ),
      minTotalFiles: 6,
      minSymbolReferenceEdgeCount: 4,
      minTextSymbolReferenceEdgeCount: 3,
      minSemanticSymbolReferenceEdgeCount: 1,
      minSymbolCases: 4,
      referencePathPrefixes: ["services/orders"],
      usageKinds: ["import", "call", "read", "write"],
      generatedFiles: GENERATED_JAVA_GRADLE_MULTI_MODULE_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_JAVA_GRADLE_MULTI_MODULE_OWNER_ROOT_CASES,
      expectedPersistedTextEdges:
        GENERATED_JAVA_GRADLE_MULTI_MODULE_OWNER_ROOT_EXPECTED_TEXT_EDGES,
      expectedPersistedSemanticEdges:
        GENERATED_JAVA_GRADLE_MULTI_MODULE_OWNER_ROOT_EXPECTED_SEMANTIC_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_JAVA_GRADLE_MULTI_MODULE_OWNER_ROOT_FORBIDDEN_TEXT_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_JAVA_GRADLE_MULTI_MODULE_OWNER_ROOT_FORBIDDEN_SEMANTIC_EDGES,
    },
    {
      id: "generated-go-module-path-import-fact-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-go-module-path-import-fact-owner-root-workspace",
      ),
      minTotalFiles: 4,
      minSymbolReferenceEdgeCount: 2,
      minTextSymbolReferenceEdgeCount: 2,
      minSymbolCases: 2,
      referencePathPrefixes: ["services/go-api"],
      usageKinds: ["import", "call"],
      generatedFiles: GENERATED_GO_MODULE_PATH_IMPORT_FACT_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_GO_MODULE_PATH_IMPORT_FACT_OWNER_ROOT_CASES,
      expectedPersistedTextEdges:
        GENERATED_GO_MODULE_PATH_IMPORT_FACT_OWNER_ROOT_EXPECTED_EDGES,
    },
    {
      id: "generated-go-module-path-root-score-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-go-module-path-root-score-owner-root-workspace",
      ),
      minTotalFiles: 5,
      minSymbolReferenceEdgeCount: 2,
      minTextSymbolReferenceEdgeCount: 2,
      minSymbolCases: 2,
      referencePathPrefixes: ["services/go-api"],
      usageKinds: ["import", "call"],
      generatedFiles: GENERATED_GO_MODULE_PATH_ROOT_SCORE_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_GO_MODULE_PATH_ROOT_SCORE_OWNER_ROOT_CASES,
      expectedPersistedTextEdges:
        GENERATED_GO_MODULE_PATH_ROOT_SCORE_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_GO_MODULE_PATH_ROOT_SCORE_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-go-alias-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-go-alias-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 5,
      minSymbolReferenceEdgeCount: 6,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 6,
      minSymbolCases: 6,
      referencePathPrefixes: ["go"],
      usageKinds: ["import", "import", "read", "read", "write", "write"],
      generatedFiles: GENERATED_GO_ALIAS_MULTI_DEFINITION_FILES,
      explicitSymbolCases: GENERATED_GO_ALIAS_MULTI_DEFINITION_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_GO_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_GO_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_GO_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-over-limit-go-root-ambiguity-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-over-limit-go-root-ambiguity-owner-root-workspace",
      ),
      minTotalFiles: 50,
      minSymbolReferenceEdgeCount: 3,
      minTextSymbolReferenceEdgeCount: 2,
      minSemanticSymbolReferenceEdgeCount: 3,
      minSymbolCases: 3,
      referencePathPrefixes: ["go"],
      usageKinds: ["import", "read", "call"],
      environment: {
        AUTOCODE_TEXT_EDGE_CONTENT_SCAN_FILES_PER_TARGET: "50",
      },
      generatedFiles: GENERATED_OVER_LIMIT_GO_ROOT_AMBIGUITY_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_GO_ROOT_AMBIGUITY_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_GO_ROOT_AMBIGUITY_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_GO_ROOT_AMBIGUITY_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_GO_ROOT_AMBIGUITY_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-go-dot-import-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-go-dot-import-owner-root-workspace",
      ),
      minTotalFiles: 3,
      minSymbolReferenceEdgeCount: 3,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 3,
      minSymbolCases: 3,
      referencePathPrefixes: ["go"],
      usageKinds: ["import", "read", "write"],
      generatedFiles: GENERATED_GO_DOT_IMPORT_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_GO_DOT_IMPORT_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges: GENERATED_GO_DOT_IMPORT_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges: GENERATED_GO_DOT_IMPORT_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges: GENERATED_GO_DOT_IMPORT_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-rust-alias-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-rust-alias-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 5,
      minSymbolReferenceEdgeCount: 4,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 4,
      minSymbolCases: 4,
      referencePathPrefixes: ["rust"],
      usageKinds: ["import", "import", "call", "call"],
      generatedFiles: GENERATED_RUST_ALIAS_MULTI_DEFINITION_FILES,
      explicitSymbolCases: GENERATED_RUST_ALIAS_MULTI_DEFINITION_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_RUST_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_RUST_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_RUST_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-rust-alias-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-rust-alias-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 215,
      minSymbolReferenceEdgeCount: 4,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 4,
      minSymbolCases: 4,
      referencePathPrefixes: ["rust"],
      usageKinds: ["import", "import", "call", "call"],
      generatedFiles: GENERATED_HEAVY_RUST_ALIAS_MULTI_DEFINITION_FILES,
      explicitSymbolCases: GENERATED_RUST_ALIAS_MULTI_DEFINITION_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_RUST_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_RUST_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_RUST_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-rust-reexport-alias-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-rust-reexport-alias-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 216,
      minSymbolReferenceEdgeCount: 4,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 4,
      minSymbolCases: 4,
      referencePathPrefixes: ["rust"],
      usageKinds: ["import", "import", "call", "call"],
      generatedFiles: GENERATED_HEAVY_RUST_REEXPORT_ALIAS_MULTI_DEFINITION_FILES,
      explicitSymbolCases:
        GENERATED_HEAVY_RUST_REEXPORT_ALIAS_MULTI_DEFINITION_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_HEAVY_RUST_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_HEAVY_RUST_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_HEAVY_RUST_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-rust-qualified-reexport-alias-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-rust-qualified-reexport-alias-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 6,
      minSymbolReferenceEdgeCount: 4,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 4,
      minSymbolCases: 4,
      referencePathPrefixes: ["rust"],
      usageKinds: ["import", "import", "call", "call"],
      generatedFiles:
        GENERATED_RUST_QUALIFIED_REEXPORT_ALIAS_MULTI_DEFINITION_FILES,
      explicitSymbolCases:
        GENERATED_RUST_QUALIFIED_REEXPORT_ALIAS_MULTI_DEFINITION_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_RUST_QUALIFIED_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_RUST_QUALIFIED_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_RUST_QUALIFIED_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-rust-imported-namespace-reexport-alias-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-rust-imported-namespace-reexport-alias-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 7,
      minSymbolReferenceEdgeCount: 4,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 4,
      minSymbolCases: 4,
      referencePathPrefixes: ["rust"],
      usageKinds: ["import", "import", "call", "call"],
      generatedFiles:
        GENERATED_RUST_IMPORTED_NAMESPACE_REEXPORT_ALIAS_MULTI_DEFINITION_FILES,
      explicitSymbolCases:
        GENERATED_RUST_IMPORTED_NAMESPACE_REEXPORT_ALIAS_MULTI_DEFINITION_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_RUST_IMPORTED_NAMESPACE_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_RUST_IMPORTED_NAMESPACE_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_RUST_IMPORTED_NAMESPACE_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-rust-wildcard-reexport-alias-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-rust-wildcard-reexport-alias-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 216,
      minSymbolReferenceEdgeCount: 8,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 8,
      minSymbolCases: 6,
      referencePathPrefixes: ["rust"],
      usageKinds: ["import", "import", "read", "read", "call", "call"],
      generatedFiles:
        GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_FILES,
      explicitSymbolCases:
        GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_CASES,
      expectedPersistedSemanticEdges: [
        ...GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES,
      ],
      forbiddenPersistedTextEdges:
        GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-rust-wildcard-reexport-variable-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-rust-wildcard-reexport-variable-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 216,
      minSymbolReferenceEdgeCount: 8,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 8,
      minSymbolCases: 6,
      referencePathPrefixes: ["rust"],
      usageKinds: ["import", "import", "read", "read", "write", "write"],
      generatedFiles:
        GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_FILES,
      explicitSymbolCases:
        GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_CASES,
      expectedPersistedSemanticEdges: [
        ...GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_EXPECTED_EDGES,
      ],
      forbiddenPersistedTextEdges:
        GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_HEAVY_RUST_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-direct-wildcard-function-read-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-direct-wildcard-function-read-owner-root-workspace",
      ),
      minTotalFiles: 7,
      minSymbolReferenceEdgeCount: 5,
      minTextSymbolReferenceEdgeCount: 2,
      minSemanticSymbolReferenceEdgeCount: 3,
      minSymbolCases: 4,
      referencePathPrefixes: ["python", "rust"],
      usageKinds: ["import", "read", "import", "read"],
      generatedFiles: GENERATED_DIRECT_WILDCARD_FUNCTION_READ_FILES,
      explicitSymbolCases: GENERATED_DIRECT_WILDCARD_FUNCTION_READ_CASES,
      expectedPersistedTextEdges: [
        GENERATED_DIRECT_WILDCARD_FUNCTION_READ_EXPECTED_EDGES[0]!,
        GENERATED_DIRECT_WILDCARD_FUNCTION_READ_EXPECTED_EDGES[1]!,
      ],
      expectedPersistedSemanticEdges: [
        GENERATED_DIRECT_WILDCARD_FUNCTION_READ_EXPECTED_EDGES[2]!,
        GENERATED_DIRECT_WILDCARD_FUNCTION_READ_EXPECTED_EDGES[3]!,
        GENERATED_DIRECT_WILDCARD_FUNCTION_READ_EXPECTED_EDGES[4]!,
      ],
      forbiddenPersistedTextEdges:
        GENERATED_DIRECT_WILDCARD_FUNCTION_READ_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_DIRECT_WILDCARD_FUNCTION_READ_FORBIDDEN_EDGES,
    },
    {
      id: "generated-direct-wildcard-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-direct-wildcard-owner-root-workspace",
      ),
      minTotalFiles: 7,
      minSymbolReferenceEdgeCount: 14,
      minTextSymbolReferenceEdgeCount: 6,
      minSemanticSymbolReferenceEdgeCount: 8,
      minSymbolCases: 12,
      referencePathPrefixes: ["python", "rust"],
      usageKinds: [
        "import",
        "call",
        "read",
        "import",
        "read",
        "write",
        "import",
        "call",
        "read",
        "import",
        "read",
        "write",
      ],
      generatedFiles: GENERATED_DIRECT_WILDCARD_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_DIRECT_WILDCARD_OWNER_ROOT_CASES,
      expectedPersistedTextEdges: [
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_EXPECTED_EDGES[0]!,
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_EXPECTED_EDGES[1]!,
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_EXPECTED_EDGES[2]!,
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_EXPECTED_EDGES[3]!,
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_EXPECTED_EDGES[4]!,
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_EXPECTED_EDGES[5]!,
      ],
      expectedPersistedSemanticEdges: [
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_EXPECTED_EDGES[6]!,
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_EXPECTED_EDGES[7]!,
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_EXPECTED_EDGES[8]!,
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_EXPECTED_EDGES[9]!,
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_EXPECTED_EDGES[10]!,
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_EXPECTED_EDGES[11]!,
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_EXPECTED_EDGES[12]!,
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_EXPECTED_EDGES[13]!,
      ],
      forbiddenPersistedTextEdges:
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_DIRECT_WILDCARD_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-direct-namespace-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-direct-namespace-owner-root-workspace",
      ),
      minTotalFiles: 6,
      minSymbolReferenceEdgeCount: 12,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 12,
      minSymbolCases: 12,
      referencePathPrefixes: ["python", "rust"],
      usageKinds: [
        "import",
        "call",
        "read",
        "import",
        "read",
        "write",
        "import",
        "call",
        "read",
        "import",
        "read",
        "write",
      ],
      generatedFiles: GENERATED_DIRECT_NAMESPACE_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_DIRECT_NAMESPACE_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_DIRECT_NAMESPACE_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_DIRECT_NAMESPACE_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_DIRECT_NAMESPACE_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-large-python-namespace-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-large-python-namespace-owner-root-workspace",
      ),
      minTotalFiles: 54,
      minSymbolReferenceEdgeCount: 3,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 3,
      minSymbolCases: 3,
      referencePathPrefixes: ["python"],
      usageKinds: ["import", "read", "write"],
      environment: {
        AUTOCODE_TEXT_EDGE_CONTENT_SCAN_FILES_PER_TARGET: "50",
      },
      generatedFiles: GENERATED_LARGE_PYTHON_NAMESPACE_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_LARGE_PYTHON_NAMESPACE_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_LARGE_PYTHON_NAMESPACE_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_LARGE_PYTHON_NAMESPACE_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_LARGE_PYTHON_NAMESPACE_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-rust-brace-namespace-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-rust-brace-namespace-owner-root-workspace",
      ),
      minTotalFiles: 3,
      minSymbolReferenceEdgeCount: 6,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 6,
      minSymbolCases: 6,
      referencePathPrefixes: ["rust"],
      usageKinds: ["import", "read", "call", "import", "read", "write"],
      generatedFiles: GENERATED_RUST_BRACE_NAMESPACE_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_RUST_BRACE_NAMESPACE_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_RUST_BRACE_NAMESPACE_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_RUST_BRACE_NAMESPACE_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_RUST_BRACE_NAMESPACE_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-rust-brace-direct-reexport-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-rust-brace-direct-reexport-owner-root-workspace",
      ),
      minTotalFiles: 4,
      minSymbolReferenceEdgeCount: 7,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 7,
      minSymbolCases: 5,
      referencePathPrefixes: ["rust"],
      usageKinds: ["call", "read", "import", "read", "write"],
      generatedFiles: GENERATED_RUST_BRACE_DIRECT_REEXPORT_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_RUST_BRACE_DIRECT_REEXPORT_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_RUST_BRACE_DIRECT_REEXPORT_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_RUST_BRACE_DIRECT_REEXPORT_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_RUST_BRACE_DIRECT_REEXPORT_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-java-ordinary-wildcard-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-java-ordinary-wildcard-owner-root-workspace",
      ),
      minTotalFiles: 9,
      minSymbolReferenceEdgeCount: 5,
      minTextSymbolReferenceEdgeCount: 5,
      minSemanticSymbolReferenceEdgeCount: 18,
      minSymbolCases: 5,
      referencePathPrefixes: ["java"],
      usageKinds: ["import", "read", "new", "extends", "implements"],
      generatedFiles: GENERATED_JAVA_ORDINARY_WILDCARD_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_JAVA_ORDINARY_WILDCARD_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_JAVA_ORDINARY_WILDCARD_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_JAVA_ORDINARY_WILDCARD_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-java-ordinary-same-package-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-java-ordinary-same-package-owner-root-workspace",
      ),
      minTotalFiles: 9,
      minSymbolReferenceEdgeCount: 8,
      minTextSymbolReferenceEdgeCount: 1,
      minSemanticSymbolReferenceEdgeCount: 7,
      minSymbolCases: 8,
      referencePathPrefixes: ["java"],
      usageKinds: [
        "extends",
        "implements",
        "read",
        "new",
        "call",
        "call",
        "read",
        "write",
      ],
      generatedFiles: GENERATED_JAVA_ORDINARY_SAME_PACKAGE_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_JAVA_ORDINARY_SAME_PACKAGE_OWNER_ROOT_CASES,
      expectedPersistedTextEdges:
        GENERATED_JAVA_ORDINARY_SAME_PACKAGE_OWNER_ROOT_EXPECTED_EDGES,
      expectedPersistedSemanticEdges:
        GENERATED_JAVA_ORDINARY_SAME_PACKAGE_OWNER_ROOT_SEMANTIC_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_JAVA_ORDINARY_SAME_PACKAGE_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_JAVA_ORDINARY_SAME_PACKAGE_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-go-ordinary-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-go-ordinary-owner-root-workspace",
      ),
      minTotalFiles: 9,
      minSymbolReferenceEdgeCount: 11,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 11,
      minSymbolCases: 11,
      referencePathPrefixes: ["go"],
      usageKinds: [
        "import",
        "read",
        "call",
        "import",
        "import",
        "read",
        "write",
        "read",
        "call",
        "read",
        "write",
      ],
      generatedFiles: GENERATED_GO_ORDINARY_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_GO_ORDINARY_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges: [
        GENERATED_GO_ORDINARY_OWNER_ROOT_EXPECTED_EDGES[0]!,
        GENERATED_GO_ORDINARY_OWNER_ROOT_EXPECTED_EDGES[1]!,
        GENERATED_GO_ORDINARY_OWNER_ROOT_EXPECTED_EDGES[2]!,
        GENERATED_GO_ORDINARY_OWNER_ROOT_EXPECTED_EDGES[3]!,
        GENERATED_GO_ORDINARY_OWNER_ROOT_EXPECTED_EDGES[4]!,
        GENERATED_GO_ORDINARY_OWNER_ROOT_EXPECTED_EDGES[5]!,
        GENERATED_GO_ORDINARY_OWNER_ROOT_EXPECTED_EDGES[6]!,
        ...GENERATED_GO_ORDINARY_OWNER_ROOT_SAME_PACKAGE_SEMANTIC_EXPECTED_EDGES,
      ],
      forbiddenPersistedTextEdges:
        GENERATED_GO_ORDINARY_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_GO_ORDINARY_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-rust-reexport-namespace-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-rust-reexport-namespace-owner-root-workspace",
      ),
      minTotalFiles: 4,
      minSymbolReferenceEdgeCount: 8,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 8,
      minSymbolCases: 6,
      referencePathPrefixes: ["rust"],
      usageKinds: ["import", "read", "call", "import", "read", "write"],
      generatedFiles: GENERATED_RUST_REEXPORT_NAMESPACE_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_RUST_REEXPORT_NAMESPACE_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges: [
        {
          definitionPath: "rust/a/src/config.rs",
          referencePath: "rust/a/src/api.rs",
          usageKind: "import",
          referenceLine: 1,
          resolutionKind: "alias-local",
          resolutionDetailIncludes: "cfg",
        },
        {
          definitionPath: "rust/a/src/config.rs",
          referencePath: "rust/a/src/main.rs",
          usageKind: "import",
          referenceLine: 4,
          resolutionKind: "alias-local",
          resolutionDetailIncludes: "cfg",
        },
        {
          definitionPath: "rust/a/src/config.rs",
          referencePath: "rust/a/src/main.rs",
          usageKind: "read",
          referenceLine: 7,
          resolutionKind: "qualified",
          resolutionDetailIncludes: "cfg::normalize_limit",
        },
        {
          definitionPath: "rust/a/src/config.rs",
          referencePath: "rust/a/src/main.rs",
          usageKind: "call",
          referenceLine: 11,
          resolutionKind: "qualified",
          resolutionDetailIncludes: "cfg::normalize_limit",
        },
        {
          definitionPath: "rust/a/src/config.rs",
          referencePath: "rust/a/src/api.rs",
          usageKind: "import",
          referenceLine: 1,
          resolutionKind: "alias-local",
          resolutionDetailIncludes: "cfg",
        },
        {
          definitionPath: "rust/a/src/config.rs",
          referencePath: "rust/a/src/main.rs",
          usageKind: "import",
          referenceLine: 4,
          resolutionKind: "alias-local",
          resolutionDetailIncludes: "cfg",
        },
        {
          definitionPath: "rust/a/src/config.rs",
          referencePath: "rust/a/src/main.rs",
          usageKind: "read",
          referenceLine: 9,
          resolutionKind: "qualified",
          resolutionDetailIncludes: "cfg::LIMIT",
        },
        {
          definitionPath: "rust/a/src/config.rs",
          referencePath: "rust/a/src/main.rs",
          usageKind: "write",
          referenceLine: 10,
          resolutionKind: "qualified",
          resolutionDetailIncludes: "cfg::LIMIT",
        },
      ],
      forbiddenPersistedTextEdges:
        GENERATED_RUST_REEXPORT_NAMESPACE_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_RUST_REEXPORT_NAMESPACE_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-rust-imported-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-rust-imported-owner-root-workspace",
      ),
      minTotalFiles: 3,
      minSymbolReferenceEdgeCount: 6,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 6,
      minSymbolCases: 6,
      referencePathPrefixes: ["rust"],
      usageKinds: ["import", "read", "call", "import", "read", "write"],
      generatedFiles: GENERATED_RUST_IMPORTED_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_RUST_IMPORTED_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges: GENERATED_RUST_IMPORTED_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_RUST_IMPORTED_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_RUST_IMPORTED_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-java-fully-qualified-ordinary-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-java-fully-qualified-ordinary-owner-root-workspace",
      ),
      minTotalFiles: 9,
      minSymbolReferenceEdgeCount: 5,
      minTextSymbolReferenceEdgeCount: 5,
      minSymbolCases: 5,
      referencePathPrefixes: ["java"],
      usageKinds: ["read", "new", "extends", "implements", "call"],
      generatedFiles: GENERATED_JAVA_FULLY_QUALIFIED_ORDINARY_OWNER_ROOT_FILES,
      explicitSymbolCases:
        GENERATED_JAVA_FULLY_QUALIFIED_ORDINARY_OWNER_ROOT_CASES,
      expectedPersistedTextEdges:
        GENERATED_JAVA_FULLY_QUALIFIED_ORDINARY_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_JAVA_FULLY_QUALIFIED_ORDINARY_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-python-package-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-python-package-owner-root-workspace",
      ),
      minTotalFiles: 5,
      minSymbolReferenceEdgeCount: 6,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 6,
      minSymbolCases: 6,
      referencePathPrefixes: ["app", "pkg"],
      usageKinds: ["import", "call", "read", "import", "read", "write"],
      generatedFiles: GENERATED_PYTHON_PACKAGE_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_PYTHON_PACKAGE_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_PYTHON_PACKAGE_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_PYTHON_PACKAGE_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_PYTHON_PACKAGE_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-python-imported-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-python-imported-owner-root-workspace",
      ),
      minTotalFiles: 5,
      minSymbolReferenceEdgeCount: 6,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 6,
      minSymbolCases: 6,
      referencePathPrefixes: ["python"],
      usageKinds: ["import", "call", "read", "import", "read", "write"],
      generatedFiles: GENERATED_PYTHON_IMPORTED_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_PYTHON_IMPORTED_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_PYTHON_IMPORTED_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_PYTHON_IMPORTED_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_PYTHON_IMPORTED_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-python-module-alias-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-python-module-alias-owner-root-workspace",
      ),
      minTotalFiles: 5,
      minSymbolReferenceEdgeCount: 6,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 6,
      minSymbolCases: 6,
      referencePathPrefixes: ["python"],
      usageKinds: ["import", "call", "read", "import", "read", "write"],
      generatedFiles: GENERATED_PYTHON_MODULE_ALIAS_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_PYTHON_MODULE_ALIAS_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_PYTHON_MODULE_ALIAS_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_PYTHON_MODULE_ALIAS_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_PYTHON_MODULE_ALIAS_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-python-module-alias-reexport-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-python-module-alias-reexport-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 8,
      minSymbolReferenceEdgeCount: 6,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 6,
      minSymbolCases: 6,
      referencePathPrefixes: ["python"],
      usageKinds: ["import", "import", "read", "read", "call", "call"],
      generatedFiles:
        GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_MULTI_DEFINITION_FILES,
      explicitSymbolCases:
        GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_MULTI_DEFINITION_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_MULTI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_MULTI_DEFINITION_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-python-module-alias-reexport-tri-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-python-module-alias-reexport-tri-definition-owner-root-workspace",
      ),
      minTotalFiles: 10,
      minSymbolReferenceEdgeCount: 9,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 9,
      minSymbolCases: 9,
      referencePathPrefixes: ["python"],
      usageKinds: [
        "import",
        "import",
        "import",
        "read",
        "read",
        "read",
        "call",
        "call",
        "call",
      ],
      generatedFiles:
        GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_FILES,
      explicitSymbolCases:
        GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-python-module-alias-reexport-tri-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-python-module-alias-reexport-tri-definition-owner-root-workspace",
      ),
      minTotalFiles: 220,
      minSymbolReferenceEdgeCount: 9,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 9,
      minSymbolCases: 9,
      referencePathPrefixes: ["python"],
      usageKinds: [
        "import",
        "import",
        "import",
        "read",
        "read",
        "read",
        "call",
        "call",
        "call",
      ],
      generatedFiles:
        GENERATED_HEAVY_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_FILES,
      explicitSymbolCases:
        GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-budgeted-python-module-alias-reexport-tri-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-budgeted-python-module-alias-reexport-tri-definition-owner-root-workspace",
      ),
      minTotalFiles: 10,
      minSymbolReferenceEdgeCount: 9,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 9,
      minSymbolCases: 9,
      referencePathPrefixes: ["python"],
      usageKinds: [
        "import",
        "import",
        "import",
        "read",
        "read",
        "read",
        "call",
        "call",
        "call",
      ],
      environment: {
        AUTOCODE_TEXT_EDGE_TOTAL_CANDIDATE_FILES: "7",
      },
      generatedFiles:
        GENERATED_BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_FILES,
      explicitSymbolCases:
        GENERATED_BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_BUDGETED_PYTHON_MODULE_ALIAS_REEXPORT_TRI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-go-root-ambiguity-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-go-root-ambiguity-owner-root-workspace",
      ),
      minTotalFiles: 4,
      minSymbolReferenceEdgeCount: 3,
      minTextSymbolReferenceEdgeCount: 2,
      minSemanticSymbolReferenceEdgeCount: 3,
      minSymbolCases: 3,
      referencePathPrefixes: ["go"],
      usageKinds: ["import", "read", "call"],
      generatedFiles: GENERATED_GO_ROOT_AMBIGUITY_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_GO_ROOT_AMBIGUITY_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_GO_ROOT_AMBIGUITY_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_GO_ROOT_AMBIGUITY_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_GO_ROOT_AMBIGUITY_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-large-python-imported-candidate-budget-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-large-python-imported-candidate-budget-owner-root-workspace",
      ),
      minTotalFiles: 50,
      minSymbolReferenceEdgeCount: 3,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 3,
      minSymbolCases: 3,
      referencePathPrefixes: ["python"],
      usageKinds: ["import", "read", "write"],
      environment: {
        AUTOCODE_TEXT_EDGE_FILES_PER_TARGET: "40",
      },
      generatedFiles: GENERATED_LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_FILES,
      explicitSymbolCases:
        GENERATED_LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_LARGE_PYTHON_IMPORTED_CANDIDATE_BUDGET_FORBIDDEN_EDGES,
    },
    {
      id: "generated-many-python-targets-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-many-python-targets-owner-root-workspace",
      ),
      minTotalFiles: 95,
      minSymbolReferenceEdgeCount: 2,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 2,
      minSymbolCases: 2,
      referencePathPrefixes: ["python"],
      usageKinds: ["import", "read"],
      generatedFiles: GENERATED_MANY_PYTHON_TARGETS_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_MANY_PYTHON_TARGETS_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_MANY_PYTHON_TARGETS_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_MANY_PYTHON_TARGETS_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_MANY_PYTHON_TARGETS_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-total-candidate-budget-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-total-candidate-budget-owner-root-workspace",
      ),
      minTotalFiles: 16,
      minSymbolReferenceEdgeCount: 2,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 2,
      minSymbolCases: 2,
      referencePathPrefixes: ["python"],
      usageKinds: ["import", "read"],
      generatedFiles: GENERATED_TOTAL_CANDIDATE_BUDGET_OWNER_ROOT_FILES,
      explicitSymbolCases: GENERATED_TOTAL_CANDIDATE_BUDGET_OWNER_ROOT_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_TOTAL_CANDIDATE_BUDGET_OWNER_ROOT_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_TOTAL_CANDIDATE_BUDGET_OWNER_ROOT_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_TOTAL_CANDIDATE_BUDGET_OWNER_ROOT_FORBIDDEN_EDGES,
    },
    {
      id: "generated-python-alias-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-python-alias-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 7,
      minSymbolReferenceEdgeCount: 4,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 4,
      minSymbolCases: 4,
      referencePathPrefixes: ["python"],
      usageKinds: ["import", "import", "call", "call"],
      generatedFiles: GENERATED_PYTHON_ALIAS_MULTI_DEFINITION_FILES,
      explicitSymbolCases: GENERATED_PYTHON_ALIAS_MULTI_DEFINITION_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_PYTHON_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_PYTHON_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_PYTHON_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-python-reexport-alias-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-python-reexport-alias-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 218,
      minSymbolReferenceEdgeCount: 6,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 6,
      minSymbolCases: 6,
      referencePathPrefixes: ["python"],
      usageKinds: ["import", "import", "read", "read", "call", "call"],
      generatedFiles: GENERATED_HEAVY_PYTHON_REEXPORT_ALIAS_MULTI_DEFINITION_FILES,
      explicitSymbolCases:
        GENERATED_HEAVY_PYTHON_REEXPORT_ALIAS_MULTI_DEFINITION_CASES,
      expectedPersistedSemanticEdges:
        GENERATED_HEAVY_PYTHON_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_HEAVY_PYTHON_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
      forbiddenPersistedSemanticEdges:
        GENERATED_HEAVY_PYTHON_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-python-wildcard-reexport-alias-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-python-wildcard-reexport-alias-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 218,
      minSymbolReferenceEdgeCount: 6,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 6,
      minSymbolCases: 6,
      referencePathPrefixes: ["python"],
      usageKinds: ["import", "import", "read", "read", "call", "call"],
      generatedFiles:
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_FILES,
      explicitSymbolCases:
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_CASES,
      expectedPersistedSemanticEdges: [
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES[2]!,
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES[3]!,
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES[4]!,
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES[5]!,
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES[6]!,
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES[7]!,
      ],
      expectedPersistedTextEdges: [],
      forbiddenPersistedTextEdges: [
        ...GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_EXPECTED_EDGES,
        ...GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
      ],
      forbiddenPersistedSemanticEdges:
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_ALIAS_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-python-wildcard-reexport-variable-multi-definition-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-python-wildcard-reexport-variable-multi-definition-owner-root-workspace",
      ),
      minTotalFiles: 218,
      minSymbolReferenceEdgeCount: 6,
      minTextSymbolReferenceEdgeCount: 0,
      minSemanticSymbolReferenceEdgeCount: 6,
      minSymbolCases: 6,
      referencePathPrefixes: ["python"],
      usageKinds: ["import", "import", "read", "read", "write", "write"],
      generatedFiles:
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_FILES,
      explicitSymbolCases:
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_CASES,
      expectedPersistedSemanticEdges: [
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_EXPECTED_EDGES[2]!,
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_EXPECTED_EDGES[3]!,
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_EXPECTED_EDGES[4]!,
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_EXPECTED_EDGES[5]!,
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_EXPECTED_EDGES[6]!,
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_EXPECTED_EDGES[7]!,
      ],
      expectedPersistedTextEdges: [],
      forbiddenPersistedTextEdges: [
        ...GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_EXPECTED_EDGES,
        ...GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_FORBIDDEN_EDGES,
      ],
      forbiddenPersistedSemanticEdges:
        GENERATED_HEAVY_PYTHON_WILDCARD_REEXPORT_VARIABLE_MULTI_DEFINITION_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-go-package-noise-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-go-package-noise-owner-root-workspace",
      ),
      minTotalFiles: 213,
      minSymbolReferenceEdgeCount: 1,
      minTextSymbolReferenceEdgeCount: 1,
      minSymbolCases: 1,
      referencePathPrefixes: ["go"],
      usageKinds: ["call"],
      generatedFiles: GENERATED_HEAVY_GO_PACKAGE_NOISE_FILES,
      explicitSymbolCases: GENERATED_HEAVY_GO_PACKAGE_NOISE_CASES,
      expectedPersistedTextEdges:
        GENERATED_HEAVY_GO_PACKAGE_NOISE_EXPECTED_EDGES,
      forbiddenPersistedTextEdges:
        GENERATED_HEAVY_GO_PACKAGE_NOISE_FORBIDDEN_EDGES,
    },
    {
      id: "generated-heavy-rust-module-noise-owner-root-workspace",
      workspaceRoot: resolve(
        generatedSmokeRoot,
        "generated-heavy-rust-module-noise-owner-root-workspace",
      ),
      minTotalFiles: 48,
      minSymbolReferenceEdgeCount: 1,
      minSemanticSymbolReferenceEdgeCount: 1,
      minSymbolCases: 1,
      referencePathPrefixes: ["rust"],
      usageKinds: ["call"],
      environment: {
        AUTOCODE_TEXT_EDGE_FILES_PER_TARGET: "40",
      },
      generatedFiles: GENERATED_HEAVY_RUST_MODULE_NOISE_FILES,
      explicitSymbolCases: GENERATED_HEAVY_RUST_MODULE_NOISE_CASES,
      expectedPersistedSemanticEdges: [
        {
          definitionPath: "rust/a/src/helper.rs",
          referencePath: "rust/a/src/main.rs",
          usageKind: "call",
          resolutionKind: "qualified",
          resolutionDetailIncludes: "helper::load",
        },
      ],
      forbiddenPersistedTextEdges:
        [
          ...GENERATED_HEAVY_RUST_MODULE_NOISE_FORBIDDEN_EDGES,
          {
            definitionPath: "rust/a/src/helper.rs",
            referencePath: "rust/a/src/main.rs",
            usageKind: "call",
          },
        ],
      forbiddenPersistedSemanticEdges:
        GENERATED_HEAVY_RUST_MODULE_NOISE_FORBIDDEN_EDGES,
    },
  ];

  const smokeCases =
    requestedCaseIds.size === 0
      ? allSmokeCases
      : allSmokeCases.filter((smokeCase) => requestedCaseIds.has(smokeCase.id));
  assert(
    smokeCases.length > 0,
    requestedCaseIds.size === 0
      ? "no real workspace owner-root smoke cases configured"
      : `no real workspace owner-root smoke cases matched filter: ${[...requestedCaseIds].join(", ")}`,
  );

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

      await runRealWorkspaceOwnerRootSmokeCase(smokeCase);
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

  assert(executedCount > 0, "no real workspace owner-root smoke cases executed");
  console.log(
    `P3-H2 real-workspace owner-root smoke passed for ${executedCount} workspaces.`,
  );
}

async function runRealWorkspaceOwnerRootSmokeCase(
  smokeCase: RealWorkspaceOwnerRootSmokeCase,
): Promise<void> {
  const effectiveQueryAssertionMode = resolveEffectiveQueryAssertionMode(smokeCase);
  const { refreshedSummary, cachedSummary, knowledgeStore } =
    await withEnvironmentOverrides(smokeCase.environment, async () => {
      const knowledgeStore = new InstrumentedInMemoryRepositoryKnowledgeStore();
      const refreshedContext = createWorkspaceRepositoryContext({
        workspaceRoot: smokeCase.workspaceRoot,
        repositoryKnowledgeStore: knowledgeStore,
      });
      const refreshedSummary = await refreshedContext.getSummary({
        forceRefresh: true,
      });
      const cachedContext = createWorkspaceRepositoryContext({
        workspaceRoot: smokeCase.workspaceRoot,
        repositoryKnowledgeStore: knowledgeStore,
      });
      const cachedSummary = await cachedContext.getSummary();
      return {
        refreshedSummary,
        cachedSummary,
        knowledgeStore,
      };
    });
  const cachedContext = createWorkspaceRepositoryContext({
    workspaceRoot: smokeCase.workspaceRoot,
    repositoryKnowledgeStore: knowledgeStore,
  });

  assert(
    cachedSummary.totalFiles >= smokeCase.minTotalFiles,
    `${smokeCase.id}: expected at least ${smokeCase.minTotalFiles} files, got ${cachedSummary.totalFiles}`,
  );
  assertEqual(
    cachedSummary.totalFiles,
    refreshedSummary.totalFiles,
    `${smokeCase.id}: cached totalFiles diverged from forceRefresh result`,
  );
  assertEqual(
    cachedSummary.projects.length,
    refreshedSummary.projects.length,
    `${smokeCase.id}: cached project count diverged from forceRefresh result`,
  );
  assertEqual(
    cachedSummary.symbolReferenceEdges.length,
    refreshedSummary.symbolReferenceEdges.length,
    `${smokeCase.id}: persisted symbol reference edge count`,
  );
  if (smokeCase.minSymbolReferenceEdgeCount !== undefined) {
    assert(
      cachedSummary.symbolReferenceEdges.length >=
        smokeCase.minSymbolReferenceEdgeCount,
      `${smokeCase.id}: expected at least ${smokeCase.minSymbolReferenceEdgeCount} persisted symbol reference edges, got ${cachedSummary.symbolReferenceEdges.length}`,
    );
  }
  if (smokeCase.minTextSymbolReferenceEdgeCount !== undefined) {
    const textReferenceEdgeCount = cachedSummary.symbolReferenceEdges.filter(
      (edge) => edge.source === "text",
    ).length;
    assert(
      textReferenceEdgeCount >= smokeCase.minTextSymbolReferenceEdgeCount,
      `${smokeCase.id}: expected at least ${smokeCase.minTextSymbolReferenceEdgeCount} persisted text symbol reference edges, got ${textReferenceEdgeCount}`,
    );
  }
  if (smokeCase.minSemanticSymbolReferenceEdgeCount !== undefined) {
    const semanticReferenceEdgeCount = cachedSummary.symbolReferenceEdges.filter(
      (edge) => edge.source === "semantic",
    ).length;
    assert(
      semanticReferenceEdgeCount >= smokeCase.minSemanticSymbolReferenceEdgeCount,
      `${smokeCase.id}: expected at least ${smokeCase.minSemanticSymbolReferenceEdgeCount} persisted semantic symbol reference edges, got ${semanticReferenceEdgeCount}`,
    );
  }
  if (smokeCase.expectedPersistedTextEdges) {
    for (const expectedEdge of smokeCase.expectedPersistedTextEdges) {
      assert(
        cachedSummary.symbolReferenceEdges.some(
          (edge) =>
            edge.source === (expectedEdge.source ?? "text") &&
            edge.definitionPath === expectedEdge.definitionPath &&
            edge.referencePath === expectedEdge.referencePath &&
            edge.usageKind === expectedEdge.usageKind &&
            (expectedEdge.resolutionKind === undefined ||
              edge.resolutionKind === expectedEdge.resolutionKind) &&
            (expectedEdge.resolutionDetailIncludes === undefined ||
              edge.resolutionDetail?.includes(
                expectedEdge.resolutionDetailIncludes,
              ) === true) &&
            (expectedEdge.referenceLine === undefined ||
              edge.referenceLine === expectedEdge.referenceLine),
        ),
        `${smokeCase.id}: missing persisted text edge ${expectedEdge.definitionPath} -> ${expectedEdge.referencePath} (${expectedEdge.usageKind})`,
      );
    }
  }
  if (smokeCase.expectedPersistedSemanticEdges) {
    for (const expectedEdge of smokeCase.expectedPersistedSemanticEdges) {
      assert(
        cachedSummary.symbolReferenceEdges.some(
          (edge) =>
            edge.source === (expectedEdge.source ?? "semantic") &&
            edge.definitionPath === expectedEdge.definitionPath &&
            edge.referencePath === expectedEdge.referencePath &&
            edge.usageKind === expectedEdge.usageKind &&
            (expectedEdge.resolutionKind === undefined ||
              edge.resolutionKind === expectedEdge.resolutionKind) &&
            (expectedEdge.resolutionDetailIncludes === undefined ||
              edge.resolutionDetail?.includes(
                expectedEdge.resolutionDetailIncludes,
              ) === true) &&
            (expectedEdge.referenceLine === undefined ||
              edge.referenceLine === expectedEdge.referenceLine),
        ),
        `${smokeCase.id}: missing persisted semantic edge ${expectedEdge.definitionPath} -> ${expectedEdge.referencePath} (${expectedEdge.usageKind})`,
      );
    }
  }
  if (smokeCase.forbiddenPersistedTextEdges) {
    for (const forbiddenEdge of smokeCase.forbiddenPersistedTextEdges) {
      assert(
        !cachedSummary.symbolReferenceEdges.some(
          (edge) =>
            edge.source === (forbiddenEdge.source ?? "text") &&
            edge.definitionPath === forbiddenEdge.definitionPath &&
            edge.referencePath === forbiddenEdge.referencePath &&
            edge.usageKind === forbiddenEdge.usageKind &&
            (forbiddenEdge.resolutionKind === undefined ||
              edge.resolutionKind === forbiddenEdge.resolutionKind) &&
            (forbiddenEdge.resolutionDetailIncludes === undefined ||
              edge.resolutionDetail?.includes(
                forbiddenEdge.resolutionDetailIncludes,
              ) === true) &&
            (forbiddenEdge.referenceLine === undefined ||
              edge.referenceLine === forbiddenEdge.referenceLine),
        ),
        `${smokeCase.id}: unexpected persisted text edge ${forbiddenEdge.definitionPath} -> ${forbiddenEdge.referencePath} (${forbiddenEdge.usageKind})`,
      );
    }
  }
  if (smokeCase.forbiddenPersistedSemanticEdges) {
    for (const forbiddenEdge of smokeCase.forbiddenPersistedSemanticEdges) {
      assert(
        !cachedSummary.symbolReferenceEdges.some(
          (edge) =>
            edge.source === (forbiddenEdge.source ?? "semantic") &&
            edge.definitionPath === forbiddenEdge.definitionPath &&
            edge.referencePath === forbiddenEdge.referencePath &&
            edge.usageKind === forbiddenEdge.usageKind &&
            (forbiddenEdge.resolutionKind === undefined ||
              edge.resolutionKind === forbiddenEdge.resolutionKind) &&
            (forbiddenEdge.resolutionDetailIncludes === undefined ||
              edge.resolutionDetail?.includes(
                forbiddenEdge.resolutionDetailIncludes,
              ) === true) &&
            (forbiddenEdge.referenceLine === undefined ||
              edge.referenceLine === forbiddenEdge.referenceLine),
        ),
        `${smokeCase.id}: unexpected persisted semantic edge ${forbiddenEdge.definitionPath} -> ${forbiddenEdge.referencePath} (${forbiddenEdge.usageKind})`,
      );
    }
  }

  const symbolCases = smokeCase.explicitSymbolCases
    ? smokeCase.explicitSymbolCases
    : selectOwnerRootSymbolCases(cachedSummary, smokeCase);
  assert(
    symbolCases.length >= smokeCase.minSymbolCases,
    `${smokeCase.id}: expected at least ${smokeCase.minSymbolCases} owner-root symbol cases, got ${symbolCases.length}`,
  );
  assertEqual(
    symbolCases.map((symbolCase) => symbolCase.usageKind).join(","),
    smokeCase.usageKinds.join(","),
    `${smokeCase.id}: selected usage kinds`,
  );
  const optionalSymbolCases = selectOptionalOwnerRootSymbolCases(
    cachedSummary,
    smokeCase,
    symbolCases,
  );
  const defaultOriginalExportCase = smokeCase.explicitSymbolCases
    ? null
    : selectOptionalDefaultOriginalExportCase(
        cachedSummary,
        smokeCase,
        symbolCases,
        optionalSymbolCases,
        "export",
      );
  const defaultOriginalImportCase = smokeCase.explicitSymbolCases
    ? null
    : selectOptionalDefaultOriginalExportCase(
        cachedSummary,
        smokeCase,
        symbolCases,
        optionalSymbolCases,
        "import",
      );

  let kindConsistencyCaseCount = 0;
  let requiredKindConsistencyCaseCount = 0;
  const requiresKindConsistency = effectiveQueryAssertionMode === "full";
  for (const symbolCase of symbolCases) {
    const supported = await assertOwnerRootSymbolCase(
      cachedContext,
      smokeCase.id,
      symbolCase,
      effectiveQueryAssertionMode,
    );
    if (requiresKindConsistency) {
      assert(
        supported,
        `${smokeCase.id}/${formatSymbolCase(symbolCase)}: expected selected owner-root symbol case to support kind consistency`,
      );
    }
    kindConsistencyCaseCount += supported ? 1 : 0;
    requiredKindConsistencyCaseCount += requiresKindConsistency ? 1 : 0;
  }
  for (const symbolCase of optionalSymbolCases) {
    const supported = await assertOwnerRootSymbolCase(
      cachedContext,
      smokeCase.id,
      symbolCase,
      effectiveQueryAssertionMode,
    );
    if (requiresKindConsistency) {
      assert(
        supported,
        `${smokeCase.id}/${formatSymbolCase(symbolCase)}: expected optional owner-root symbol case to support kind consistency`,
      );
    }
    kindConsistencyCaseCount += supported ? 1 : 0;
    requiredKindConsistencyCaseCount += requiresKindConsistency ? 1 : 0;
  }
  if (defaultOriginalExportCase) {
    kindConsistencyCaseCount += (await assertOwnerRootSymbolCase(
      cachedContext,
      smokeCase.id,
      defaultOriginalExportCase,
      effectiveQueryAssertionMode,
    ))
      ? 1
      : 0;
  }
  if (defaultOriginalImportCase) {
    kindConsistencyCaseCount += (await assertOwnerRootSymbolCase(
      cachedContext,
      smokeCase.id,
      defaultOriginalImportCase,
      effectiveQueryAssertionMode,
    ))
      ? 1
      : 0;
  }
  if (requiredKindConsistencyCaseCount > 0) {
    assert(
      kindConsistencyCaseCount > 0,
      `${smokeCase.id}: expected at least one real-workspace kind-consistency case`,
    );
    assertEqual(
      kindConsistencyCaseCount >= requiredKindConsistencyCaseCount,
      true,
      `${smokeCase.id}: required kind-consistency cases`,
    );
  }

  assertEqual(
    knowledgeStore.writeCount,
    1,
    `${smokeCase.id}: owner-root smoke should not force extra knowledge snapshot writes`,
  );
  assert(
    knowledgeStore.readCount >= 1,
    `${smokeCase.id}: cached owner-root smoke did not read the in-memory snapshot`,
  );

  console.log(
    [
      `${smokeCase.id}: ok`,
      `totalFiles=${cachedSummary.totalFiles}`,
      `projects=${cachedSummary.projects.length}`,
      `edges=${cachedSummary.symbolReferenceEdges.length}`,
      `cases=${symbolCases.length}`,
      `usage=${symbolCases.map((symbolCase) => symbolCase.usageKind).join(",")}`,
      `optionalUsage=${optionalSymbolCases.map((symbolCase) => symbolCase.usageKind).join(",") || "none"}`,
      `kindCases=${
        requiredKindConsistencyCaseCount > 0
          ? `${kindConsistencyCaseCount}/${requiredKindConsistencyCaseCount}`
          : "not-required"
      }`,
      `defaultOriginalExport=${defaultOriginalExportCase?.usageKind ?? "none"}`,
      `defaultOriginalImport=${defaultOriginalImportCase?.usageKind ?? "none"}`,
      `queryMode=${effectiveQueryAssertionMode}`,
      `snapshotWrites=${knowledgeStore.writeCount}`,
    ].join(" | "),
  );
}

function resolveEffectiveQueryAssertionMode(
  smokeCase: RealWorkspaceOwnerRootSmokeCase,
): OwnerRootQueryAssertionMode {
  if (smokeCase.queryAssertionMode) {
    return smokeCase.queryAssertionMode;
  }

  return smokeCase.minTotalFiles >= 200
    ? "default-only"
    : "full";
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

function selectOwnerRootSymbolCases(
  summary: RepoSummary,
  smokeCase: RealWorkspaceOwnerRootSmokeCase,
): readonly OwnerRootSymbolCase[] {
  const candidateGroups = collectCandidateGroups(summary, smokeCase);

  const selected: OwnerRootSymbolCase[] = [];
  const selectedNames = new Set<string>();
  for (const usageKind of smokeCase.usageKinds) {
    const group = candidateGroups.find(
      (candidate) =>
        candidate.usageKind === usageKind && !selectedNames.has(candidate.name),
    );
    if (!group) {
      continue;
    }

    selected.push(createOwnerRootSymbolCase(group));
    selectedNames.add(group.name);
  }

  return Object.freeze(selected);
}

function selectOptionalOwnerRootSymbolCases(
  summary: RepoSummary,
  smokeCase: RealWorkspaceOwnerRootSmokeCase,
  selectedCases: readonly OwnerRootSymbolCase[],
): readonly OwnerRootSymbolCase[] {
  if (smokeCase.explicitSymbolCases) {
    return Object.freeze([]);
  }

  if (!smokeCase.optionalUsageKinds || smokeCase.optionalUsageKinds.length === 0) {
    return Object.freeze([]);
  }

  const candidateGroups = collectCandidateGroups(summary, smokeCase);
  const selectedNames = new Set(selectedCases.map((symbolCase) => symbolCase.name));
  const optionalCases: OwnerRootSymbolCase[] = [];
  for (const usageKind of smokeCase.optionalUsageKinds) {
    const group = candidateGroups.find(
      (candidate) =>
        candidate.usageKind === usageKind && !selectedNames.has(candidate.name),
    );
    if (!group) {
      continue;
    }

    optionalCases.push(createOwnerRootSymbolCase(group));
    selectedNames.add(group.name);
  }

  return Object.freeze(optionalCases);
}

function selectOptionalDefaultOriginalExportCase(
  summary: RepoSummary,
  smokeCase: RealWorkspaceOwnerRootSmokeCase,
  selectedCases: readonly OwnerRootSymbolCase[],
  optionalCases: readonly OwnerRootSymbolCase[],
  usageKind: RepositorySymbolReferenceUsageKind,
): OwnerRootSymbolCase | null {
  const candidateGroups = collectCandidateGroups(summary, smokeCase);
  const selectedNames = new Set([
    ...selectedCases.map((symbolCase) => symbolCase.name),
    ...optionalCases.map((symbolCase) => symbolCase.name),
  ]);
  const group = candidateGroups.find(
    (candidate) =>
      candidate.usageKind === usageKind &&
      candidate.name === "default" &&
      !selectedNames.has(candidate.name),
  );
  return group ? createOwnerRootSymbolCase(group) : null;
}

function collectCandidateGroups(
  summary: RepoSummary,
  smokeCase: RealWorkspaceOwnerRootSmokeCase,
): readonly CandidateGroup[] {
  const groupsByKey = new Map<string, RepositorySymbolReferenceEdgeEntry[]>();
  for (const edge of summary.symbolReferenceEdges) {
    if (!edge.family || !edge.root) {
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
  return Object.freeze(candidateGroups);
}

function createCandidateGroup(params: {
  key: string;
  edges: readonly RepositorySymbolReferenceEdgeEntry[];
  smokeCase: RealWorkspaceOwnerRootSmokeCase;
}): CandidateGroup | null {
  if (params.edges.length === 0 || params.edges.length > MAX_GROUP_REFERENCE_EDGES) {
    return null;
  }

  const [firstEdge] = params.edges;
  if (!firstEdge?.family || !firstEdge.root) {
    return null;
  }

  const allowedUsageKinds = [
    ...params.smokeCase.usageKinds,
    ...(params.smokeCase.optionalUsageKinds ?? []),
  ];
  if (!allowedUsageKinds.includes(firstEdge.usageKind)) {
    return null;
  }

  const roots = new Set(params.edges.map((edge) => edge.root));
  const families = new Set(params.edges.map((edge) => edge.family));
  if (roots.size !== 1 || families.size !== 1) {
    return null;
  }

  const representative = params.edges
    .filter((edge) =>
      isWithinAnyPrefix(edge.referencePath, params.smokeCase.referencePathPrefixes),
    )
    .filter((edge) =>
      isWithinAnyPrefix(edge.definitionPath, params.smokeCase.referencePathPrefixes),
    )
    .sort(compareReferenceEdges)[0];
  if (!representative || !representative.family || !representative.root) {
    return null;
  }

  return {
    key: params.key,
    name: representative.definitionName,
    kind: representative.definitionKind,
    family: representative.family,
    usageKind: representative.usageKind,
    root: representative.root,
    edges: Object.freeze([...params.edges].sort(compareReferenceEdges)),
    representative,
  };
}

function createOwnerRootSymbolCase(group: CandidateGroup): OwnerRootSymbolCase {
  return Object.freeze({
    name: group.name,
    kind: group.kind,
    family: group.family,
    usageKind: group.usageKind,
    expectedRoot: group.root,
    definitionPath: group.representative.definitionPath,
    definitionLine: group.representative.definitionLine,
    referencePath: group.representative.referencePath,
  });
}

async function assertOwnerRootSymbolCase(
  context: ReturnType<typeof createWorkspaceRepositoryContext>,
  workspaceId: string,
  symbolCase: OwnerRootSymbolCase,
  queryAssertionMode: OwnerRootQueryAssertionMode,
): Promise<boolean> {
  const projectSignals = await context.getProjectSignals({
    path: symbolCase.referencePath,
    primaryOnly: true,
  });
  const primaryProject = projectSignals.primaryProject;
  assert(
    primaryProject !== null,
    `${workspaceId}/${formatSymbolCase(symbolCase)}: missing primary project`,
  );
  assertEqual(
    primaryProject.root,
    symbolCase.expectedRoot,
    `${workspaceId}/${formatSymbolCase(symbolCase)}: primary project root`,
  );
  assertEqual(
    primaryProject.family,
    symbolCase.family,
    `${workspaceId}/${formatSymbolCase(symbolCase)}: primary project family`,
  );

  const symbolReferences = await context.getSymbolReferences({
    name: symbolCase.name,
    kind: symbolCase.kind,
    family: symbolCase.family,
    usageKind: symbolCase.usageKind,
    limit: QUERY_LIMIT,
    projectLimit: QUERY_LIMIT,
  });
  assertSymbolReferencesAlign({
    workspaceId,
    symbolCase,
    primaryProject,
    symbolReferences,
  });
  const symbolGraph = await context.getSymbolGraph({
    name: symbolCase.name,
    kind: symbolCase.kind,
    family: symbolCase.family,
    usageKind: symbolCase.usageKind,
    limit: QUERY_LIMIT,
    projectLimit: QUERY_LIMIT,
    edgeLimit: QUERY_LIMIT,
  });
  assertSymbolGraphAligns({
    workspaceId,
    symbolCase,
    primaryProject,
    symbolGraph,
  });
  const requiresResolutionOccurrenceIsolation =
    symbolCase.requireResolutionOccurrenceIsolation === true &&
    symbolCase.referenceLine !== undefined &&
    symbolCase.referenceColumn !== undefined;
  if (
    symbolCase.expectedResolutionKind !== undefined ||
    symbolCase.expectedResolutionDetailIncludes !== undefined
  ) {
    const resolvedSymbolReferences = await context.getSymbolReferences({
      name: symbolCase.name,
      kind: symbolCase.kind,
      family: symbolCase.family,
      root: primaryProject.root,
      usageKind: symbolCase.usageKind,
      resolutionKind: symbolCase.expectedResolutionKind,
      resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
      limit: QUERY_LIMIT,
      projectLimit: QUERY_LIMIT,
    });
    assert(
      resolvedSymbolReferences.found &&
        resolvedSymbolReferences.matchedDefinitionCount === 1 &&
        resolvedSymbolReferences.definitions.length === 1 &&
        resolvedSymbolReferences.definitions[0]?.path ===
          symbolCase.definitionPath &&
        resolvedSymbolReferences.definitions[0]?.line ===
          symbolCase.definitionLine &&
        resolvedSymbolReferences.files.some(
          (file) =>
            file.path === symbolCase.referencePath &&
            file.usageKinds.includes(symbolCase.usageKind),
        ),
      `${workspaceId}/${formatSymbolCase(symbolCase)}: resolved symbol references did not keep the selected definition`,
    );

    const resolvedSymbolGraph = await context.getSymbolGraph({
      name: symbolCase.name,
      kind: symbolCase.kind,
      family: symbolCase.family,
      root: primaryProject.root,
      usageKind: symbolCase.usageKind,
      resolutionKind: symbolCase.expectedResolutionKind,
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
      `${workspaceId}/${formatSymbolCase(symbolCase)}: resolved symbol graph did not keep the selected definition`,
    );

    if (requiresResolutionOccurrenceIsolation) {
      const resolvedOccurrenceReferences = await context.getSymbolReferences({
        name: symbolCase.name,
        kind: symbolCase.kind,
        family: symbolCase.family,
        root: primaryProject.root,
        usageKind: symbolCase.usageKind,
        resolutionKind: symbolCase.expectedResolutionKind,
        resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
        referenceLine: symbolCase.referenceLine,
        referenceColumn: symbolCase.referenceColumn,
        limit: QUERY_LIMIT,
        projectLimit: QUERY_LIMIT,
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
        `${workspaceId}/${formatSymbolCase(symbolCase)}: resolution + occurrence symbol references did not isolate the selected import site`,
      );

      const resolvedOccurrenceGraph = await context.getSymbolGraph({
        name: symbolCase.name,
        kind: symbolCase.kind,
        family: symbolCase.family,
        root: primaryProject.root,
        usageKind: symbolCase.usageKind,
        resolutionKind: symbolCase.expectedResolutionKind,
        resolutionDetail: symbolCase.expectedResolutionDetailIncludes,
        referenceLine: symbolCase.referenceLine,
        referenceColumn: symbolCase.referenceColumn,
        limit: QUERY_LIMIT,
        projectLimit: QUERY_LIMIT,
        edgeLimit: QUERY_LIMIT,
      });
      assert(
        resolvedOccurrenceGraph.found &&
          resolvedOccurrenceGraph.matchedDefinitionCount === 1 &&
          resolvedOccurrenceGraph.definitions.length === 1 &&
          resolvedOccurrenceGraph.definitions[0]?.path ===
            symbolCase.definitionPath &&
          resolvedOccurrenceGraph.definitions[0]?.line ===
            symbolCase.definitionLine &&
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
        `${workspaceId}/${formatSymbolCase(symbolCase)}: resolution + occurrence symbol graph did not isolate the selected import site`,
      );
    }
  }
  if (queryAssertionMode === "default-only") {
    return false;
  }

  const unkindedSymbolReferences = await context.getSymbolReferences({
    name: symbolCase.name,
    family: symbolCase.family,
    usageKind: symbolCase.usageKind,
    limit: QUERY_LIMIT,
    projectLimit: QUERY_LIMIT,
  });
  const rootScopedSymbolReferences = await context.getSymbolReferences({
    name: symbolCase.name,
    kind: symbolCase.kind,
    family: symbolCase.family,
    root: primaryProject.root,
    usageKind: symbolCase.usageKind,
    limit: QUERY_LIMIT,
    projectLimit: QUERY_LIMIT,
  });
  assertSymbolReferencesAlign({
    workspaceId: `${workspaceId}/root-scoped`,
    symbolCase,
    primaryProject,
    symbolReferences: rootScopedSymbolReferences,
  });
  const pathScopedSymbolReferences = await context.getSymbolReferences({
    name: symbolCase.name,
    kind: symbolCase.kind,
    family: symbolCase.family,
    path: primaryProject.root,
    usageKind: symbolCase.usageKind,
    limit: QUERY_LIMIT,
    projectLimit: QUERY_LIMIT,
  });
  assertSymbolReferencesAlign({
    workspaceId: `${workspaceId}/path-scoped`,
    symbolCase,
    primaryProject,
    symbolReferences: pathScopedSymbolReferences,
  });
  assertEquivalentVisibleSymbolReferences({
    workspaceId,
    symbolCase,
    expectedRoot: primaryProject.root,
    unscoped: symbolReferences,
    rootScoped: rootScopedSymbolReferences,
  });
  assertEquivalentPathScopedSymbolReferences({
    workspaceId,
    symbolCase,
    expectedPath: primaryProject.root,
    baseline: rootScopedSymbolReferences,
    pathScoped: pathScopedSymbolReferences,
  });

  const unkindedSymbolGraph = await context.getSymbolGraph({
    name: symbolCase.name,
    family: symbolCase.family,
    usageKind: symbolCase.usageKind,
    limit: QUERY_LIMIT,
    projectLimit: QUERY_LIMIT,
    edgeLimit: QUERY_LIMIT,
  });
  const rootScopedSymbolGraph = await context.getSymbolGraph({
    name: symbolCase.name,
    kind: symbolCase.kind,
    family: symbolCase.family,
    root: primaryProject.root,
    usageKind: symbolCase.usageKind,
    limit: QUERY_LIMIT,
    projectLimit: QUERY_LIMIT,
    edgeLimit: QUERY_LIMIT,
  });
  assertSymbolGraphAligns({
    workspaceId: `${workspaceId}/root-scoped`,
    symbolCase,
    primaryProject,
    symbolGraph: rootScopedSymbolGraph,
  });
  const pathScopedSymbolGraph = await context.getSymbolGraph({
    name: symbolCase.name,
    kind: symbolCase.kind,
    family: symbolCase.family,
    path: primaryProject.root,
    usageKind: symbolCase.usageKind,
    limit: QUERY_LIMIT,
    projectLimit: QUERY_LIMIT,
    edgeLimit: QUERY_LIMIT,
  });
  assertSymbolGraphAligns({
    workspaceId: `${workspaceId}/path-scoped`,
    symbolCase,
    primaryProject,
    symbolGraph: pathScopedSymbolGraph,
  });
  assertEquivalentVisibleSymbolGraph({
    workspaceId,
    symbolCase,
    expectedRoot: primaryProject.root,
    unscoped: symbolGraph,
    rootScoped: rootScopedSymbolGraph,
  });
  assertEquivalentPathScopedSymbolGraph({
    workspaceId,
    symbolCase,
    expectedPath: primaryProject.root,
    baseline: rootScopedSymbolGraph,
    pathScoped: pathScopedSymbolGraph,
  });
  const inferredReferenceKind = resolveSingleVisibleDefinitionKind(
    unkindedSymbolReferences.definitions,
  );
  const inferredGraphKind = resolveSingleVisibleDefinitionKind(
    unkindedSymbolGraph.definitions,
  );
  assertEqual(
    inferredGraphKind,
    inferredReferenceKind,
    `${workspaceId}/${formatSymbolCase(symbolCase)}: unkinded symbol references and graph inferred different definition kinds`,
  );
  const canCheckKindConsistency =
    inferredReferenceKind !== null &&
    inferredReferenceKind === symbolCase.kind &&
    visibleSymbolReferencesStayWithinPrimaryProject(
      unkindedSymbolReferences,
      primaryProject.root,
    ) &&
    visibleSymbolGraphStaysWithinPrimaryProject(
      unkindedSymbolGraph,
      primaryProject.root,
    ) &&
    hasExpectedReferenceFileForSymbolCase(
      unkindedSymbolReferences.files,
      symbolCase,
    ) &&
    hasExpectedReferenceFileForSymbolCase(unkindedSymbolGraph.files, symbolCase) &&
    hasExpectedGraphEdgeForSymbolCase(unkindedSymbolGraph.edges, symbolCase);
  if (canCheckKindConsistency && inferredReferenceKind !== null) {
    assertEqual(
      inferredReferenceKind,
      symbolCase.kind,
      `${workspaceId}/${formatSymbolCase(symbolCase)}: unkinded visible definition kind`,
    );
    assertEquivalentKindScopedSymbolReferences({
      workspaceId,
      symbolCase,
      expectedKind: inferredReferenceKind,
      baseline: unkindedSymbolReferences,
      kindScoped: symbolReferences,
    });
    assertEquivalentKindScopedSymbolGraph({
      workspaceId,
      symbolCase,
      expectedKind: inferredReferenceKind,
      baseline: unkindedSymbolGraph,
      kindScoped: symbolGraph,
    });
  }
  return canCheckKindConsistency;
}

function assertSymbolReferencesAlign(params: {
  workspaceId: string;
  symbolCase: OwnerRootSymbolCase;
  primaryProject: RepositoryProjectModel;
  symbolReferences: RepositorySymbolReferences;
}): void {
  const { primaryProject, symbolCase, symbolReferences, workspaceId } = params;
  const label = `${workspaceId}/${formatSymbolCase(symbolCase)}`;
  assert(symbolReferences.found, `${label}: symbol references not found`);
  assert(
    symbolReferences.projects.some((project) => project.root === primaryProject.root),
    `${label}: symbol references project aggregation root mismatch`,
  );
  assert(
    symbolReferences.projects.every((project) => project.root === primaryProject.root),
    `${label}: symbol references leaked a non-primary visible project root`,
  );
  assert(
    symbolReferences.definitions.length > 0,
    `${label}: symbol references returned no visible definitions`,
  );
  assert(
    symbolReferences.definitions.every(
      (definition) => definition.root === primaryProject.root,
    ),
    `${label}: symbol references definition roots diverged from primary root`,
  );
  assert(
    symbolReferences.files.every((file) =>
      isPathWithinRepositoryProjectRoot(file.path, primaryProject.root),
    ),
    `${label}: symbol references leaked a non-primary visible reference file`,
  );
  assert(
    symbolReferences.files.some(
      (file) =>
        file.path === symbolCase.referencePath &&
        file.usageKinds.includes(symbolCase.usageKind),
    ),
    `${label}: symbol references did not keep the expected reference file`,
  );
}

function assertSymbolGraphAligns(params: {
  workspaceId: string;
  symbolCase: OwnerRootSymbolCase;
  primaryProject: RepositoryProjectModel;
  symbolGraph: RepositorySymbolGraph;
}): void {
  const { primaryProject, symbolCase, symbolGraph, workspaceId } = params;
  const label = `${workspaceId}/${formatSymbolCase(symbolCase)}`;
  assert(symbolGraph.found, `${label}: symbol graph not found`);
  assert(
    symbolGraph.projects.some((project) => project.root === primaryProject.root),
    `${label}: symbol graph project aggregation root mismatch`,
  );
  assert(
    symbolGraph.projects.every((project) => project.root === primaryProject.root),
    `${label}: symbol graph leaked a non-primary visible project root`,
  );
  assert(
    symbolGraph.definitions.length > 0,
    `${label}: symbol graph returned no visible definitions`,
  );
  assert(
    symbolGraph.definitions.every(
      (definition) => definition.root === primaryProject.root,
    ),
    `${label}: symbol graph definition roots diverged from primary root`,
  );
  assert(
    symbolGraph.files.every((file) =>
      isPathWithinRepositoryProjectRoot(file.path, primaryProject.root),
    ),
    `${label}: symbol graph leaked a non-primary visible reference file`,
  );
  assert(
    symbolGraph.edges.every(
      (edge) =>
        isPathWithinRepositoryProjectRoot(edge.definitionPath, primaryProject.root) &&
        isPathWithinRepositoryProjectRoot(edge.referencePath, primaryProject.root),
    ),
    `${label}: symbol graph leaked a non-primary visible edge`,
  );
  assert(
    symbolGraph.files.some(
      (file) =>
        file.path === symbolCase.referencePath &&
        file.usageKinds.includes(symbolCase.usageKind),
    ),
    `${label}: symbol graph did not keep the expected reference file`,
  );
  assert(
    symbolGraph.edges.some(
      (edge) =>
        edge.definitionPath === symbolCase.definitionPath &&
        edge.definitionLine === symbolCase.definitionLine &&
        edge.referencePath === symbolCase.referencePath &&
        (symbolCase.referenceLine === undefined ||
          edge.referenceLine === symbolCase.referenceLine) &&
        edge.usageKind === symbolCase.usageKind,
    ),
    `${label}: symbol graph did not expose the expected usage edge`,
  );
}

function assertEquivalentVisibleSymbolReferences(params: {
  workspaceId: string;
  symbolCase: OwnerRootSymbolCase;
  expectedRoot: string;
  unscoped: RepositorySymbolReferences;
  rootScoped: RepositorySymbolReferences;
}): void {
  const { expectedRoot, rootScoped, symbolCase, unscoped, workspaceId } = params;
  const label = `${workspaceId}/${formatSymbolCase(symbolCase)}`;
  assertEqual(
    rootScoped.root,
    expectedRoot,
    `${label}: root-scoped symbol references root filter`,
  );
  assertEqual(
    rootScoped.totalReferenceCount,
    unscoped.totalReferenceCount,
    `${label}: root-scoped symbol references total reference count`,
  );
  assertEqual(
    rootScoped.matchedFileCount,
    unscoped.matchedFileCount,
    `${label}: root-scoped symbol references matched file count`,
  );
  assertEqual(
    rootScoped.matchedProjectCount,
    unscoped.matchedProjectCount,
    `${label}: root-scoped symbol references matched project count`,
  );
  assertEqual(
    serializeDefinitions(rootScoped.definitions),
    serializeDefinitions(unscoped.definitions),
    `${label}: root-scoped symbol references visible definitions`,
  );
  assertEqual(
    serializeReferenceFiles(rootScoped.files),
    serializeReferenceFiles(unscoped.files),
    `${label}: root-scoped symbol references visible files`,
  );
}

function assertEquivalentVisibleSymbolGraph(params: {
  workspaceId: string;
  symbolCase: OwnerRootSymbolCase;
  expectedRoot: string;
  unscoped: RepositorySymbolGraph;
  rootScoped: RepositorySymbolGraph;
}): void {
  const { expectedRoot, rootScoped, symbolCase, unscoped, workspaceId } = params;
  const label = `${workspaceId}/${formatSymbolCase(symbolCase)}`;
  assertEqual(
    rootScoped.root,
    expectedRoot,
    `${label}: root-scoped symbol graph root filter`,
  );
  assertEqual(
    rootScoped.totalReferenceCount,
    unscoped.totalReferenceCount,
    `${label}: root-scoped symbol graph total reference count`,
  );
  assertEqual(
    rootScoped.matchedFileCount,
    unscoped.matchedFileCount,
    `${label}: root-scoped symbol graph matched file count`,
  );
  assertEqual(
    rootScoped.matchedProjectCount,
    unscoped.matchedProjectCount,
    `${label}: root-scoped symbol graph matched project count`,
  );
  assertEqual(
    rootScoped.matchedEdgeCount,
    unscoped.matchedEdgeCount,
    `${label}: root-scoped symbol graph matched edge count`,
  );
  assertEqual(
    serializeDefinitions(rootScoped.definitions),
    serializeDefinitions(unscoped.definitions),
    `${label}: root-scoped symbol graph visible definitions`,
  );
  assertEqual(
    serializeReferenceFiles(rootScoped.files),
    serializeReferenceFiles(unscoped.files),
    `${label}: root-scoped symbol graph visible files`,
  );
  assertEqual(
    serializeGraphEdges(rootScoped.edges),
    serializeGraphEdges(unscoped.edges),
    `${label}: root-scoped symbol graph visible edges`,
  );
}

function assertEquivalentPathScopedSymbolReferences(params: {
  workspaceId: string;
  symbolCase: OwnerRootSymbolCase;
  expectedPath: string;
  baseline: RepositorySymbolReferences;
  pathScoped: RepositorySymbolReferences;
}): void {
  const { baseline, expectedPath, pathScoped, symbolCase, workspaceId } = params;
  const label = `${workspaceId}/${formatSymbolCase(symbolCase)}`;
  assertEqual(
    pathScoped.path,
    expectedPath,
    `${label}: path-scoped symbol references path filter`,
  );
  assertEqual(
    pathScoped.totalReferenceCount,
    baseline.totalReferenceCount,
    `${label}: path-scoped symbol references total reference count`,
  );
  assertEqual(
    pathScoped.matchedFileCount,
    baseline.matchedFileCount,
    `${label}: path-scoped symbol references matched file count`,
  );
  assertEqual(
    pathScoped.matchedProjectCount,
    baseline.matchedProjectCount,
    `${label}: path-scoped symbol references matched project count`,
  );
  assertEqual(
    serializeDefinitions(pathScoped.definitions),
    serializeDefinitions(baseline.definitions),
    `${label}: path-scoped symbol references visible definitions`,
  );
  assertEqual(
    serializeReferenceFiles(pathScoped.files),
    serializeReferenceFiles(baseline.files),
    `${label}: path-scoped symbol references visible files`,
  );
}

function assertEquivalentPathScopedSymbolGraph(params: {
  workspaceId: string;
  symbolCase: OwnerRootSymbolCase;
  expectedPath: string;
  baseline: RepositorySymbolGraph;
  pathScoped: RepositorySymbolGraph;
}): void {
  const { baseline, expectedPath, pathScoped, symbolCase, workspaceId } = params;
  const label = `${workspaceId}/${formatSymbolCase(symbolCase)}`;
  assertEqual(
    pathScoped.path,
    expectedPath,
    `${label}: path-scoped symbol graph path filter`,
  );
  assertEqual(
    pathScoped.totalReferenceCount,
    baseline.totalReferenceCount,
    `${label}: path-scoped symbol graph total reference count`,
  );
  assertEqual(
    pathScoped.matchedFileCount,
    baseline.matchedFileCount,
    `${label}: path-scoped symbol graph matched file count`,
  );
  assertEqual(
    pathScoped.matchedProjectCount,
    baseline.matchedProjectCount,
    `${label}: path-scoped symbol graph matched project count`,
  );
  assertEqual(
    pathScoped.matchedEdgeCount,
    baseline.matchedEdgeCount,
    `${label}: path-scoped symbol graph matched edge count`,
  );
  assertEqual(
    serializeDefinitions(pathScoped.definitions),
    serializeDefinitions(baseline.definitions),
    `${label}: path-scoped symbol graph visible definitions`,
  );
  assertEqual(
    serializeReferenceFiles(pathScoped.files),
    serializeReferenceFiles(baseline.files),
    `${label}: path-scoped symbol graph visible files`,
  );
  assertEqual(
    serializeGraphEdges(pathScoped.edges),
    serializeGraphEdges(baseline.edges),
    `${label}: path-scoped symbol graph visible edges`,
  );
}

function assertEquivalentKindScopedSymbolReferences(params: {
  workspaceId: string;
  symbolCase: OwnerRootSymbolCase;
  expectedKind: RepositorySymbolKind;
  baseline: RepositorySymbolReferences;
  kindScoped: RepositorySymbolReferences;
}): void {
  const { baseline, expectedKind, kindScoped, symbolCase, workspaceId } = params;
  const label = `${workspaceId}/${formatSymbolCase(symbolCase)}`;
  assertEqual(
    kindScoped.kind,
    expectedKind,
    `${label}: kind-scoped symbol references kind filter`,
  );
  assertEqual(
    kindScoped.totalReferenceCount,
    baseline.totalReferenceCount,
    `${label}: kind-scoped symbol references total reference count`,
  );
  assertEqual(
    kindScoped.matchedDefinitionCount,
    baseline.matchedDefinitionCount,
    `${label}: kind-scoped symbol references matched definition count`,
  );
  assertEqual(
    kindScoped.matchedFileCount,
    baseline.matchedFileCount,
    `${label}: kind-scoped symbol references matched file count`,
  );
  assertEqual(
    kindScoped.matchedProjectCount,
    baseline.matchedProjectCount,
    `${label}: kind-scoped symbol references matched project count`,
  );
  assertEqual(
    serializeDefinitions(kindScoped.definitions),
    serializeDefinitions(baseline.definitions),
    `${label}: kind-scoped symbol references visible definitions`,
  );
  assertEqual(
    serializeReferenceFiles(kindScoped.files),
    serializeReferenceFiles(baseline.files),
    `${label}: kind-scoped symbol references visible files`,
  );
}

function assertEquivalentKindScopedSymbolGraph(params: {
  workspaceId: string;
  symbolCase: OwnerRootSymbolCase;
  expectedKind: RepositorySymbolKind;
  baseline: RepositorySymbolGraph;
  kindScoped: RepositorySymbolGraph;
}): void {
  const { baseline, expectedKind, kindScoped, symbolCase, workspaceId } = params;
  const label = `${workspaceId}/${formatSymbolCase(symbolCase)}`;
  assertEqual(
    kindScoped.kind,
    expectedKind,
    `${label}: kind-scoped symbol graph kind filter`,
  );
  assertEqual(
    kindScoped.totalReferenceCount,
    baseline.totalReferenceCount,
    `${label}: kind-scoped symbol graph total reference count`,
  );
  assertEqual(
    kindScoped.matchedDefinitionCount,
    baseline.matchedDefinitionCount,
    `${label}: kind-scoped symbol graph matched definition count`,
  );
  assertEqual(
    kindScoped.matchedFileCount,
    baseline.matchedFileCount,
    `${label}: kind-scoped symbol graph matched file count`,
  );
  assertEqual(
    kindScoped.matchedProjectCount,
    baseline.matchedProjectCount,
    `${label}: kind-scoped symbol graph matched project count`,
  );
  assertEqual(
    kindScoped.matchedEdgeCount,
    baseline.matchedEdgeCount,
    `${label}: kind-scoped symbol graph matched edge count`,
  );
  assertEqual(
    serializeDefinitions(kindScoped.definitions),
    serializeDefinitions(baseline.definitions),
    `${label}: kind-scoped symbol graph visible definitions`,
  );
  assertEqual(
    serializeReferenceFiles(kindScoped.files),
    serializeReferenceFiles(baseline.files),
    `${label}: kind-scoped symbol graph visible files`,
  );
  assertEqual(
    serializeGraphEdges(kindScoped.edges),
    serializeGraphEdges(baseline.edges),
    `${label}: kind-scoped symbol graph visible edges`,
  );
}

function visibleSymbolReferencesStayWithinPrimaryProject(
  symbolReferences: RepositorySymbolReferences,
  primaryRoot: string,
): boolean {
  return (
    symbolReferences.projects.every((project) => project.root === primaryRoot) &&
    symbolReferences.definitions.every(
      (definition) => definition.root === primaryRoot,
    ) &&
    symbolReferences.files.every((file) =>
      isPathWithinRepositoryProjectRoot(file.path, primaryRoot),
    )
  );
}

function visibleSymbolGraphStaysWithinPrimaryProject(
  symbolGraph: RepositorySymbolGraph,
  primaryRoot: string,
): boolean {
  return (
    symbolGraph.projects.every((project) => project.root === primaryRoot) &&
    symbolGraph.definitions.every((definition) => definition.root === primaryRoot) &&
    symbolGraph.files.every((file) =>
      isPathWithinRepositoryProjectRoot(file.path, primaryRoot),
    ) &&
    symbolGraph.edges.every(
      (edge) =>
        isPathWithinRepositoryProjectRoot(edge.definitionPath, primaryRoot) &&
        isPathWithinRepositoryProjectRoot(edge.referencePath, primaryRoot),
    )
  );
}

function hasExpectedReferenceFileForSymbolCase(
  files: RepositorySymbolReferences["files"] | RepositorySymbolGraph["files"],
  symbolCase: OwnerRootSymbolCase,
): boolean {
  return files.some(
    (file) =>
      file.path === symbolCase.referencePath &&
      file.usageKinds.includes(symbolCase.usageKind),
  );
}

function hasExpectedGraphEdgeForSymbolCase(
  edges: RepositorySymbolGraph["edges"],
  symbolCase: OwnerRootSymbolCase,
): boolean {
  return edges.some(
    (edge) =>
      edge.definitionPath === symbolCase.definitionPath &&
      edge.definitionLine === symbolCase.definitionLine &&
      edge.referencePath === symbolCase.referencePath &&
      (symbolCase.referenceLine === undefined ||
        edge.referenceLine === symbolCase.referenceLine) &&
      edge.usageKind === symbolCase.usageKind,
  );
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
    compareUsageKindPriority(left.usageKind) -
    compareUsageKindPriority(right.usageKind);
  if (usageDifference !== 0) {
    return usageDifference;
  }

  const edgeCountDifference = left.edges.length - right.edges.length;
  if (edgeCountDifference !== 0) {
    return edgeCountDifference;
  }

  return left.key.localeCompare(right.key);
}

function compareUsageKindPriority(
  usageKind: RepositorySymbolReferenceUsageKind,
): number {
  switch (usageKind) {
    case "import":
      return 0;
    case "call":
      return 1;
    case "read":
      return 2;
    default:
      return 3;
  }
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

function isWithinAnyPrefix(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => path === prefix || path.startsWith(prefix));
}

function formatSymbolCase(symbolCase: OwnerRootSymbolCase): string {
  return [
    symbolCase.family,
    symbolCase.expectedRoot,
    symbolCase.name,
    symbolCase.kind,
    symbolCase.usageKind,
    symbolCase.referencePath,
    symbolCase.referenceLine ?? "line:any",
  ].join(":");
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

function createWorkspacePaddingFiles(count: number): Record<string, string> {
  const files: Record<string, string> = {};
  for (let index = 0; index < count; index += 1) {
    const group = String(Math.floor(index / 10)).padStart(2, "0");
    const name = String(index).padStart(3, "0");
    files[`padding/group-${group}/note-${name}.md`] = `padding ${name}\n`;
  }
  return files;
}

function createLanguagePaddingFiles(params: {
  count: number;
  basePath: string;
  extension: string;
  renderContent: (name: string) => string;
}): Record<string, string> {
  const files: Record<string, string> = {};
  for (let index = 0; index < params.count; index += 1) {
    const name = String(index).padStart(3, "0");
    files[`${params.basePath}/noise-${name}${params.extension}`] =
      params.renderContent(name);
  }
  return files;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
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

await main();
