import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { searchRepositoryContent } from "./repositoryContentSearch.js";
import { retrieveRelevantFiles } from "./repositoryRetrieval.js";
import { buildRipgrepSearchArgs } from "./repositoryRipgrepSearch.js";
import type { RepoSummary } from "../repo/types.js";

async function main(): Promise<void> {
  await structuredSymbolRetrievalUsesOrderedQueryTerms();
  await semanticSecondHopRetrievalUsesTaskHintsBeyondStructuredQuery();
  await semanticSecondHopInfersImplementationPeerFromOracleAndFormatAlias();
  await contentSearchContinuesAfterNoMatch();
  ripgrepArgsProtectLeadingDashTerms();
  console.log("Repository retrieval smoke passed.");
}

async function structuredSymbolRetrievalUsesOrderedQueryTerms(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-retrieval-"));
  try {
    await writeWorkspaceFile(workspaceRoot, "src/ref.ts", "readFoo(foo);\n");
    await writeWorkspaceFile(workspaceRoot, "src/def.ts", "export function foo() {}\n");

    const summary = createSummary(workspaceRoot);
    const result = await retrieveRelevantFiles({
      workspaceRoot,
      summary,
      query: "foo function read src/ref.ts",
      focusPath: "src/ref.ts",
      limit: 4,
    });

    assert(result.matches.some((match) => match.path === "src/ref.ts"));
    assert(result.matches.some((match) => match.path === "src/def.ts"));
    assert(
      result.matches.some((match) =>
        match.reasons.some((reason) =>
          reason.includes("matches symbol reference edge"),
        ),
      ),
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function contentSearchContinuesAfterNoMatch(): Promise<void> {
  const searchedTerms: string[] = [];
  const matches = await searchRepositoryContent({
    workspaceRoot: "unused",
    queryTerms: ["nomatchterm", "needle_here"],
    searchContentPaths: async (term) => {
      searchedTerms.push(term);
      return term === "needle_here" ? ["src/hit.ts"] : [];
    },
  });

  assert.deepEqual(searchedTerms, ["nomatchterm", "needle_here"]);
  assert.deepEqual(matches.map((match) => match.path), ["src/hit.ts"]);
}

async function semanticSecondHopRetrievalUsesTaskHintsBeyondStructuredQuery(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-retrieval-second-hop-"));
  try {
    const files = [
      "astropy/io/ascii/rst.py",
      "astropy/io/ascii/core.py",
      "astropy/io/ascii/rst_reader.py",
      "astropy/io/ascii/tests/test_rst.py",
      "astropy/io/ascii/qdp.py",
      "astropy/io/ascii/tests/test_qdp.py",
      "django/conf/__init__.py",
      "django/templatetags/static.py",
      "django/core/checks/model_checks.py",
      "django/core/checks/tests/test_model_checks.py",
      "docs/noise.md",
    ];
    for (const file of files) {
      await writeWorkspaceFile(workspaceRoot, file, `${file}\n`);
    }

    const summary = createSecondHopSummary(workspaceRoot, files);
    const result = await retrieveRelevantFiles({
      workspaceRoot,
      summary,
      query: "support header_rows lowercase no script_name severity type",
      focusPath: "astropy/io/ascii/rst.py",
      semanticInspectionHints: {
        entryPaths: [
          "astropy/io/ascii/rst.py",
          "django/conf/__init__.py",
          "django/core/checks/model_checks.py",
        ],
        testOraclePaths: [
          "astropy/io/ascii/tests/test_rst.py",
          "astropy/io/ascii/tests/test_qdp.py",
          "django/core/checks/tests/test_model_checks.py",
        ],
        oracleNames: ["test_rst_with_header_rows", "test_roundtrip", "test_warning_type"],
        symbolLikeNames: ["RST", "STATIC_URL", "MEDIA_URL", "ModelCheck"],
        constants: ["NO", "no", "SCRIPT_NAME"],
        downstreamTargets: [
          "downstream layout/state consumer",
          "parser/value-conversion path",
          "downstream settings/prefix consumer",
          "error construction and assertion path",
          "nearby test assertion neighborhood",
        ],
        verifierPatchContextPresent: true,
      },
      limit: 12,
    });

    const paths = result.matches.map((match) => match.path);
    const secondHopPaths =
      result.semanticSecondHopMatches?.map((match) => match.path) ?? [];
    assert(
      result.matches.every((match) =>
        match.reasons.every((reason) => !reason.includes("semantic second-hop"))
      ),
    );
    assert(secondHopPaths.includes("astropy/io/ascii/core.py"));
    assert(secondHopPaths.includes("astropy/io/ascii/rst.py"));
    assert(secondHopPaths.includes("astropy/io/ascii/rst_reader.py"));
    assert(secondHopPaths.includes("astropy/io/ascii/tests/test_rst.py"));
    assert(secondHopPaths.includes("astropy/io/ascii/qdp.py"));
    assert(secondHopPaths.includes("django/templatetags/static.py"));
    assert(secondHopPaths.includes("django/core/checks/tests/test_model_checks.py"));
    assert(
      result.semanticSecondHopMatches?.some((match) =>
        match.reasons.some((reason) => reason.includes("semantic second-hop")),
      ),
    );
    assertSecondHopReason(
      result,
      "astropy/io/ascii/rst.py",
      "definition for symbol",
    );
    assertSecondHopReason(
      result,
      "astropy/io/ascii/tests/test_rst.py",
      "test oracle path",
    );
    assertSecondHopReason(
      result,
      "astropy/io/ascii/rst_reader.py",
      "same-module consumer",
    );
    assertSecondHopReason(
      result,
      "astropy/io/ascii/core.py",
      "dependency neighbor",
    );
    assertSecondHopReason(
      result,
      "django/templatetags/static.py",
      "reference consumer",
    );
    assertSecondHopReason(
      result,
      "django/core/checks/tests/test_model_checks.py",
      "nearby assertion file",
    );
    assertSecondHopReason(
      result,
      "astropy/io/ascii/qdp.py",
      "downstream consumer",
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function semanticSecondHopInfersImplementationPeerFromOracleAndFormatAlias(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-retrieval-oracle-peer-"));
  try {
    const files = [
      "astropy/io/ascii/rst.py",
      "astropy/io/ascii/basic.py",
      "astropy/io/ascii/core.py",
      "astropy/io/ascii/tests/test_rst.py",
      "astropy/io/ascii/tests/test_write.py",
      "docs/rst.py",
    ];
    for (const file of files) {
      await writeWorkspaceFile(workspaceRoot, file, `${file}\n`);
    }

    const summary = createSecondHopSummaryWithoutRstSymbol(workspaceRoot, files);
    const result = await retrieveRelevantFiles({
      workspaceRoot,
      summary,
      query: "Please support header rows in RestructuredText output ascii.rst header_rows",
      semanticInspectionHints: {
        entryPaths: [
          "astropy/table/connect.py",
          "astropy/io/registry/core.py",
          "astropy/io/ascii/connect.py",
          "astropy/io/ascii/ui.py",
          "astropy/io/ascii/core.py",
        ],
        testOraclePaths: ["astropy/io/ascii/tests/test_rst.py"],
        oracleNames: ["test_rst_with_header_rows"],
        symbolLikeNames: [
          "RestructuredText",
          "QTable",
          "tbl.write",
          "sys.stdout",
          "ascii.rst",
        ],
        constants: [
          "wave",
          "response",
          "ascii.rst",
          "ascii.fixed_width",
          "name",
          "unit",
          "header_rows",
          "RST",
        ],
        downstreamTargets: [
          "parser/value-conversion path",
          "downstream layout/state consumer",
          "nearby test assertion neighborhood",
          "sibling API entry points",
        ],
      },
      limit: 8,
    });

    const secondHopPaths =
      result.semanticSecondHopMatches?.map((match) => match.path) ?? [];
    assert(secondHopPaths.includes("astropy/io/ascii/rst.py"));
    assert(!secondHopPaths.includes("docs/rst.py"));
    assertSecondHopReason(
      result,
      "astropy/io/ascii/rst.py",
      "oracle implementation peer",
    );
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

function assertSecondHopReason(
  result: Awaited<ReturnType<typeof retrieveRelevantFiles>>,
  path: string,
  reason: string,
): void {
  const match = result.semanticSecondHopMatches?.find((item) => item.path === path);
  assert(match, `expected semantic second-hop match for ${path}`);
  assert(
    match.reasons.some((item) => item.includes(`semantic second-hop ${reason}`)),
    `expected ${path} to include semantic second-hop reason ${reason}`,
  );
}

function ripgrepArgsProtectLeadingDashTerms(): void {
  const args = buildRipgrepSearchArgs({
    workspaceRoot: "C:/repo",
    term: "--settings",
  });
  const separatorIndex = args.indexOf("--");

  assert(separatorIndex >= 0);
  assert.equal(args[separatorIndex + 1], "--settings");
  assert.equal(args[separatorIndex + 2], "C:/repo");
}

function createSummary(workspaceRoot: string): RepoSummary {
  const scannedAt = new Date(0).toISOString();
  return {
    workspaceRoot,
    scannedAt,
    semanticSchemaVersion: 1,
    totalFiles: 2,
    codeFiles: 2,
    directories: ["src"],
    topExtensions: [{ extension: ".ts", count: 2 }],
    files: [
      fileEntry(workspaceRoot, "src/ref.ts", scannedAt),
      fileEntry(workspaceRoot, "src/def.ts", scannedAt),
    ],
    edges: [],
    externalDependencies: [],
    externalDependencyReferences: [],
    semanticDocuments: [],
    symbolDefinitions: [
      {
        name: "foo",
        kind: "function",
        path: "src/def.ts",
        line: 1,
        family: "js-ts",
        root: ".",
        signature: "function foo()",
      },
    ],
    symbolReferenceEdges: [
      {
        definitionName: "foo",
        definitionKind: "function",
        definitionPath: "src/def.ts",
        definitionLine: 1,
        referencePath: "src/ref.ts",
        referenceLine: 1,
        referenceColumn: 9,
        usageKind: "read",
        family: "js-ts",
        root: ".",
        source: "semantic",
        resolutionKind: "qualified",
        resolutionDetail: null,
      },
    ],
    projects: [
      {
        root: ".",
        family: "js-ts",
        evidence: [],
        rootSource: "synthetic-source-markers",
        factSources: ["synthetic-source-markers"],
        name: null,
        fileCount: 2,
        codeFileCount: 2,
        topExtensions: [{ extension: ".ts", count: 2 }],
        topDirectories: ["src"],
        directoryRoles: {
          sourceDirectories: ["src"],
          testDirectories: [],
          configDirectories: [],
          scriptDirectories: [],
        },
      },
    ],
  };
}

function createSecondHopSummary(
  workspaceRoot: string,
  files: readonly string[],
): RepoSummary {
  const scannedAt = new Date(0).toISOString();
  return {
    workspaceRoot,
    scannedAt,
    semanticSchemaVersion: 1,
    totalFiles: files.length,
    codeFiles: files.length - 1,
    directories: [
      "astropy/io/ascii",
      "astropy/io/ascii/tests",
      "django/conf",
      "django/templatetags",
      "django/core/checks",
    ],
    topExtensions: [
      { extension: ".py", count: files.length - 1 },
      { extension: ".md", count: 1 },
    ],
    files: files.map((path) => fileEntry(workspaceRoot, path, scannedAt)),
    edges: [
      { from: "astropy/io/ascii/rst.py", to: "astropy/io/ascii/core.py", kind: "local" },
      { from: "astropy/io/ascii/tests/test_rst.py", to: "astropy/io/ascii/rst.py", kind: "local" },
      { from: "django/conf/__init__.py", to: "django/templatetags/static.py", kind: "local" },
      { from: "django/core/checks/tests/test_model_checks.py", to: "django/core/checks/model_checks.py", kind: "local" },
    ],
    externalDependencies: [],
    externalDependencyReferences: [],
    semanticDocuments: [],
    symbolDefinitions: [
      {
        name: "RST",
        kind: "class",
        path: "astropy/io/ascii/rst.py",
        line: 1,
        family: "python",
        root: ".",
        signature: "class RST",
      },
      {
        name: "STATIC_URL",
        kind: "variable",
        path: "django/conf/__init__.py",
        line: 1,
        family: "python",
        root: ".",
        signature: "STATIC_URL",
      },
      {
        name: "ModelCheck",
        kind: "class",
        path: "django/core/checks/model_checks.py",
        line: 1,
        family: "python",
        root: ".",
        signature: "class ModelCheck",
      },
    ],
    symbolReferenceEdges: [
      {
        definitionName: "STATIC_URL",
        definitionKind: "variable",
        definitionPath: "django/conf/__init__.py",
        definitionLine: 1,
        referencePath: "django/templatetags/static.py",
        referenceLine: 3,
        referenceColumn: 8,
        usageKind: "read",
        family: "python",
        root: ".",
        source: "text",
        resolutionKind: "qualified",
        resolutionDetail: null,
      },
      {
        definitionName: "ModelCheck",
        definitionKind: "class",
        definitionPath: "django/core/checks/model_checks.py",
        definitionLine: 1,
        referencePath: "django/core/checks/tests/test_model_checks.py",
        referenceLine: 3,
        referenceColumn: 8,
        usageKind: "call",
        family: "python",
        root: ".",
        source: "text",
        resolutionKind: "qualified",
        resolutionDetail: null,
      },
    ],
    projects: [
      {
        root: ".",
        family: "python",
        evidence: [],
        rootSource: "synthetic-source-markers",
        factSources: ["synthetic-source-markers"],
        name: null,
        fileCount: files.length,
        codeFileCount: files.length - 1,
        topExtensions: [{ extension: ".py", count: files.length - 1 }],
        topDirectories: ["astropy/io/ascii", "django"],
        directoryRoles: {
          sourceDirectories: ["astropy", "django"],
          testDirectories: ["astropy/io/ascii/tests", "django/core/checks/tests"],
          configDirectories: [],
          scriptDirectories: [],
        },
      },
    ],
  };
}

function createSecondHopSummaryWithoutRstSymbol(
  workspaceRoot: string,
  files: readonly string[],
): RepoSummary {
  const scannedAt = new Date(0).toISOString();
  return {
    workspaceRoot,
    scannedAt,
    semanticSchemaVersion: 1,
    totalFiles: files.length,
    codeFiles: files.length - 1,
    directories: [
      "astropy/io/ascii",
      "astropy/io/ascii/tests",
      "docs",
    ],
    topExtensions: [
      { extension: ".py", count: files.length - 1 },
      { extension: ".md", count: 1 },
    ],
    files: files.map((path) => fileEntry(workspaceRoot, path, scannedAt)),
    edges: [],
    externalDependencies: [],
    externalDependencyReferences: [],
    semanticDocuments: [],
    symbolDefinitions: [],
    symbolReferenceEdges: [],
    projects: [
      {
        root: ".",
        family: "python",
        evidence: [],
        rootSource: "synthetic-source-markers",
        factSources: ["synthetic-source-markers"],
        name: null,
        fileCount: files.length,
        codeFileCount: files.length - 1,
        topExtensions: [{ extension: ".py", count: files.length - 1 }],
        topDirectories: ["astropy/io/ascii", "docs"],
        directoryRoles: {
          sourceDirectories: ["astropy", "docs"],
          testDirectories: ["astropy/io/ascii/tests"],
          configDirectories: [],
          scriptDirectories: [],
        },
      },
    ],
  };
}

function fileEntry(
  workspaceRoot: string,
  path: string,
  modifiedAt: string,
): RepoSummary["files"][number] {
  return {
    path,
    absolutePath: join(workspaceRoot, path),
    extension: path.includes(".") ? `.${path.split(".").at(-1)}` : "",
    size: 1,
    modifiedAt,
  };
}

async function writeWorkspaceFile(
  workspaceRoot: string,
  path: string,
  content: string,
): Promise<void> {
  const filePath = join(workspaceRoot, path);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content, "utf8");
}

void main();
