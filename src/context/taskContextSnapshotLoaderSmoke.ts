import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { composeTaskContextFromSnapshot } from "./taskContextComposer.js";
import {
  extractSemanticInspectionHints,
  loadTaskContextSnapshot,
  resolveTaskRetrievalQuery,
} from "./taskContextSnapshotLoader.js";
import { limitSemanticInspectionNeighborhoodItems } from "./semanticInspectionNeighborhoodBudget.js";
import { renderTaskContextSurfaceSummaryText } from "./taskContextSurfaceSummary.js";
import type { TaskContextSemanticInspectionNeighborhoodItem } from "./taskContextSnapshot.js";
import type { RepositoryContextReader } from "../repo/repositoryContextReader.js";
import type { RepoSummary } from "../repo/types.js";
import { isUsefulContentSearchTerm } from "../retrieval/repositoryContentSearch.js";
import { normalizeRetrievalQuery } from "../retrieval/repositoryRetrievalQueryTerms.js";

async function main(): Promise<void> {
  extractsTaskSectionUntilRequirements();
  extractsTaskSectionWhenRequirementsAreMissing();
  filtersAdditionalHintsFromCleanQuery();
  filtersStructuredSemanticChecklistFromCleanQuery();
  preservesProblemStatementHeadingsBeforeWrapperRequirements();
  fallsBackToFullTaskWhenNoTaskSectionExists();
  fallsBackToFullTaskWhenCleanQueryIsEmpty();
  retrievalTermsKeepDottedHintsOutOfContentSearch();
  extractsSemanticInspectionHintsFromVerifierPatchAndOracles();
  semanticInspectionHintsIgnoreWrapperBoilerplate();
  semanticNeighborhoodBudgetKeepsRealActiveWhenErrorsSaturate();
  await loaderPromotesTracebackAndUnittestHintsToPriorityPaths();
  await loaderPreservesLineInitialFilePathMentions();
  await loaderKeepsRepoRelativeSitePackagesPaths();
  await loaderDoesNotTreatProseParenthesesAsUnittestHints();
  await loaderUsesCleanQueryAndPersistsSurfaceObservability();
  await loaderPassesSemanticHintsAndPersistsNeighborhood();
  await loaderSurfacesOracleImplementationPeerNeighborhood();
  await loaderBuildsActiveRepositoryContextNeighborhood();
  await loaderPrioritizesDirectEntryAndOraclePathSeedsForActiveRepositoryContext();
  await loaderRetainsActiveAndRetrievalSecondHopNeighborhoodSources();
  await loaderSurfacesActiveRepositoryContextReaderFailures();
  await loaderCanDisableFocusProjectBias();
  await loaderCanDisableDependencySymbolContext();
  console.log("Task context snapshot loader smoke passed.");
}

function semanticInspectionHintsIgnoreWrapperBoilerplate(): void {
  const task = [
    "You are working in a real repository checkout for one SWE-bench instance.",
    "",
    "Task:",
    "Fix widget lookup when the cache key is missing.",
    "",
    "Requirements:",
    "- Fix the issue in the current repository.",
    "- For parser/formatter/regex/settings URL/migration/system-check fixes, read the likely implementation entry point and at least one downstream consumer, value-conversion path, or error-construction path before editing; do not patch only the first matching line.",
    "- If a large file or tool output is truncated, use `grep`, `read_file`, its `symbol` argument, and `replace_range` before editing a `def` or `class`.",
    "- For a layout-affecting option or kwarg change, inspect row/column offsets, ordering, and emitted shape before editing.",
    "",
    "Structured semantic inspection checklist:",
    "- downstream check: parser/value-conversion path",
    "- downstream check: downstream settings/prefix consumer",
  ].join("\n");

  const hints = extractSemanticInspectionHints({
    task,
    priorityPaths: ["src/widgets.py"],
  });

  assert.deepEqual(hints.downstreamTargets, []);
  assert(!hints.symbolLikeNames.includes("grep"));
  assert(!hints.symbolLikeNames.includes("read_file"));
  assert(!hints.symbolLikeNames.includes("replace_range"));
  assert(!hints.symbolLikeNames.includes("def"));
  assert(!hints.symbolLikeNames.includes("class"));
}

function semanticNeighborhoodBudgetKeepsRealActiveWhenErrorsSaturate(): void {
  const items: TaskContextSemanticInspectionNeighborhoodItem[] = [
    ...Array.from({ length: 5 }, (_, index) => ({
      sourceHint: `repository_context:getSymbolGraph:Broken${index}`,
      resolvedPath: `src/error_${index}.py`,
      reason: "downstream consumer" as const,
      source: "repository_context_error" as const,
      detail: "failed:getSymbolGraph",
    })),
    {
      sourceHint: "symbol:ParserEntry",
      resolvedPath: "src/parser.py",
      reason: "definition for symbol",
      source: "repository_symbol_graph",
    },
    {
      sourceHint: "test_parser",
      resolvedPath: "tests/test_parser.py",
      reason: "nearby assertion file",
      source: "retrieval_second_hop",
    },
  ];

  const limited = limitSemanticInspectionNeighborhoodItems(items, 6);

  assert.equal(limited.length, 6);
  assert(
    limited.some((item) =>
      item.source === "retrieval_second_hop" &&
      item.resolvedPath === "tests/test_parser.py"
    ),
  );
  assert(
    limited.some((item) =>
      item.source === "repository_symbol_graph" &&
      item.resolvedPath === "src/parser.py"
    ),
  );
  assert.equal(
    limited.filter((item) => item.source === "repository_context_error").length,
    4,
  );
}

function extractsSemanticInspectionHintsFromVerifierPatchAndOracles(): void {
  const task = [
    "Task:",
    "Fix ascii.qdp so lowercase commands and sentinel values roundtrip, and preserve STATIC_URL, MEDIA_URL, and SCRIPT_NAME prefixes.",
    "",
    "Fail-to-pass test hints:",
    "- astropy/io/ascii/tests/test_qdp.py::test_roundtrip[True]",
    "- test_static_media_prefix (django_tests.test_settings.SettingsTests)",
    "",
    "Verifier-added fail-to-pass test patch context:",
    "```diff",
    "diff --git a/astropy/io/ascii/tests/test_qdp.py b/astropy/io/ascii/tests/test_qdp.py",
    "--- a/astropy/io/ascii/tests/test_qdp.py",
    "+++ b/astropy/io/ascii/tests/test_qdp.py",
    "@@ -1,2 +1,3 @@",
    "+    assert value == \"NO\"",
    "+    assert lower == \"no\"",
    "```",
    "",
    "Additional hints:",
    "This historical note should not drive semantic inspection hints.",
  ].join("\n");

  const hints = extractSemanticInspectionHints({
    task,
    priorityPaths: [
      "astropy/io/ascii/qdp.py",
      "astropy/io/ascii/tests/test_qdp.py",
      "django/conf/__init__.py",
    ],
  });

  assert(hints.entryPaths.includes("astropy/io/ascii/qdp.py"));
  assert(hints.entryPaths.includes("django/conf/__init__.py"));
  assert(hints.testOraclePaths.includes("astropy/io/ascii/tests/test_qdp.py"));
  assert(hints.oracleNames.includes("test_roundtrip"));
  assert(hints.oracleNames.includes("test_static_media_prefix"));
  assert(hints.symbolLikeNames.includes("STATIC_URL"));
  assert(hints.symbolLikeNames.includes("MEDIA_URL"));
  assert(hints.constants.includes("NO"));
  assert(hints.constants.includes("no"));
  assert(hints.downstreamTargets.includes("parser/value-conversion path"));
  assert(hints.downstreamTargets.includes("downstream settings/prefix consumer"));
  assert(hints.downstreamTargets.includes("expected-value normalization path"));
  assert.equal(hints.verifierPatchContextPresent, true);
}

function retrievalTermsKeepDottedHintsOutOfContentSearch(): void {
  const terms = normalizeRetrievalQuery({
    query:
      "Fix django.contrib.auth.validators.py on Python 3.11 while preserving UsernameValidator",
  });

  assert(terms.includes("django.contrib.auth.validators.py"));
  assert(terms.includes("UsernameValidator"));
  assert.equal(isUsefulContentSearchTerm("django.contrib.auth.validators.py"), false);
  assert.equal(isUsefulContentSearchTerm("3.11"), false);
  assert.equal(isUsefulContentSearchTerm("UsernameValidator"), true);
}

function extractsTaskSectionUntilRequirements(): void {
  const task = [
    "You are working in a real repository checkout for one SWE-bench instance.",
    "",
    "Task:",
    "Fix widget lookup when the cache key is missing.",
    "",
    "Requirements:",
    "- Keep edits minimal.",
    "",
    "Additional hints:",
    "This discussion should not drive retrieval.",
  ].join("\n");

  const query = resolveTaskRetrievalQuery(task);

  assert.equal(query.mode, "clean_query");
  assert.equal(query.query, "Fix widget lookup when the cache key is missing.");
  assert.deepEqual(query.excludedSections, [
    "Requirements",
    "Additional hints",
  ]);
}

function extractsTaskSectionWhenRequirementsAreMissing(): void {
  const task = [
    "Task:",
    "Fix serializer validation for empty input.",
    "",
    "Fail-to-pass test hints:",
    "- tests/test_serializer.py::test_empty_input",
  ].join("\n");

  const query = resolveTaskRetrievalQuery(task);

  assert.equal(query.mode, "clean_query");
  assert.equal(query.query, "Fix serializer validation for empty input.");
  assert.deepEqual(query.excludedSections, ["Fail-to-pass test hints"]);
}

function filtersAdditionalHintsFromCleanQuery(): void {
  const task = [
    "Task:",
    "Fix the parser crash.",
    "",
    "Additional hints:",
    "A noisy historical thread mentions unrelated docs and release tooling.",
  ].join("\n");

  const query = resolveTaskRetrievalQuery(task);

  assert.equal(query.mode, "clean_query");
  assert.equal(query.query, "Fix the parser crash.");
  assert(!query.query.includes("historical thread"));
  assert.deepEqual(query.excludedSections, ["Additional hints"]);
}

function filtersStructuredSemanticChecklistFromCleanQuery(): void {
  const task = [
    "Task:",
    "Fix qdp lowercase parsing.",
    "",
    "Structured semantic inspection checklist:",
    "- entry path: astropy/io/ascii/qdp.py",
    "- semantic neighbor: astropy/io/ascii/tests/test_qdp.py",
    "",
    "Fail-to-pass test hints:",
    "- astropy/io/ascii/tests/test_qdp.py::test_roundtrip",
  ].join("\n");

  const query = resolveTaskRetrievalQuery(task);

  assert.equal(query.mode, "clean_query");
  assert.equal(query.query, "Fix qdp lowercase parsing.");
  assert(!query.query.includes("semantic neighbor"));
  assert.deepEqual(query.excludedSections, [
    "Structured semantic inspection checklist",
    "Fail-to-pass test hints",
  ]);
}

function preservesProblemStatementHeadingsBeforeWrapperRequirements(): void {
  const task = [
    "You are working in a real repository checkout for one SWE-bench instance.",
    "",
    "Task:",
    "Fix parser behavior described below.",
    "",
    "Requirements:",
    "The problem statement itself uses a Requirements heading.",
    "",
    "Additional hints:",
    "This heading is also part of the problem statement.",
    "",
    "Requirements:",
    "- Fix the issue in the current repository.",
    "- Keep edits minimal and repository-local.",
    "",
    "Additional hints:",
    "This wrapper hint should not drive retrieval.",
  ].join("\n");

  const query = resolveTaskRetrievalQuery(task);

  assert.equal(query.mode, "clean_query");
  assert.match(query.query, /The problem statement itself uses a Requirements heading/);
  assert.match(query.query, /This heading is also part of the problem statement/);
  assert.doesNotMatch(query.query, /This wrapper hint should not drive retrieval/);
  assert.deepEqual(query.excludedSections, [
    "Requirements",
    "Additional hints",
  ]);
}

function fallsBackToFullTaskWhenNoTaskSectionExists(): void {
  const task = "Fix the repo without a wrapper prompt section.";
  const query = resolveTaskRetrievalQuery(task);

  assert.equal(query.mode, "full_task_fallback");
  assert.equal(query.query, task);
  assert.deepEqual(query.excludedSections, []);
}

function fallsBackToFullTaskWhenCleanQueryIsEmpty(): void {
  const task = [
    "Task:",
    "",
    "Requirements:",
    "- Fix the issue in the current repository.",
    "- Keep edits minimal and repository-local.",
  ].join("\n");
  const query = resolveTaskRetrievalQuery(task);

  assert.equal(query.mode, "full_task_fallback");
  assert.equal(query.query, task);
  assert.deepEqual(query.excludedSections, []);
}

async function loaderPromotesTracebackAndUnittestHintsToPriorityPaths(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-context-loader-hints-"));
  const previousUserHome = process.env.AUTO_CODE_USER_HOME;
  process.env.AUTO_CODE_USER_HOME = workspaceRoot;
  const retrievedQueries: string[] = [];
  const task = [
    "Task:",
    "Traceback (most recent call last):",
    '  File "/usr/lib/python3.11/site-packages/astropy/io/ascii/rst.py", line 42, in write',
    "    raise TypeError",
    "",
    "Fail-to-pass test hints:",
    "- astropy/io/ascii/tests/test_rst.py::test_header_rows",
    "- test_unicode_username (auth_tests.test_validators.UsernameValidatorsTests)",
  ].join("\n");

  try {
    await writeWorkspaceFile(workspaceRoot, "astropy/io/ascii/rst.py", "class RST:\n    pass\n");
    await writeWorkspaceFile(
      workspaceRoot,
      "astropy/io/ascii/tests/test_rst.py",
      "def test_header_rows():\n    pass\n",
    );
    await writeWorkspaceFile(
      workspaceRoot,
      "tests/auth_tests/test_validators.py",
      "class UsernameValidatorsTests:\n    pass\n",
    );

    const snapshot = await loadTaskContextSnapshot({
      repositoryContext: createRepositoryContextReader({
        workspaceRoot,
        retrievedQueries,
      }),
      task,
    });

    assert.deepEqual(snapshot.priorityPaths.slice(0, 3), [
      "astropy/io/ascii/rst.py",
      "astropy/io/ascii/tests/test_rst.py",
      "tests/auth_tests/test_validators.py",
    ]);
    assert.deepEqual(snapshot.referencedFiles.map((file) => file.path), [
      "astropy/io/ascii/rst.py",
      "astropy/io/ascii/tests/test_rst.py",
      "tests/auth_tests/test_validators.py",
    ]);
    assert.doesNotMatch(snapshot.priorityPaths.join("\n"), /usr\/lib\/python/);
  } finally {
    if (previousUserHome === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = previousUserHome;
    }
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function loaderPreservesLineInitialFilePathMentions(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-context-loader-file-mention-"));
  const previousUserHome = process.env.AUTO_CODE_USER_HOME;
  process.env.AUTO_CODE_USER_HOME = workspaceRoot;
  const task = [
    "Task:",
    'File "src/foo.py" should be updated.',
  ].join("\n");

  try {
    await writeWorkspaceFile(workspaceRoot, "src/foo.py", "VALUE = 1\n");

    const snapshot = await loadTaskContextSnapshot({
      repositoryContext: createRepositoryContextReader({
        workspaceRoot,
        retrievedQueries: [],
      }),
      task,
    });

    assert(snapshot.priorityPaths.includes("src/foo.py"));
    assert(snapshot.referencedFiles.some((file) => file.path === "src/foo.py"));
  } finally {
    if (previousUserHome === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = previousUserHome;
    }
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function loaderKeepsRepoRelativeSitePackagesPaths(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-context-loader-runtime-"));
  const previousUserHome = process.env.AUTO_CODE_USER_HOME;
  process.env.AUTO_CODE_USER_HOME = workspaceRoot;
  const task = [
    "Task:",
    "Inspect src/site-packages/project/module.py and testbed/project/case.py.",
    '  File "/usr/lib/python3.11/site-packages/astropy/io/ascii/rst.py", line 42, in write',
    '  File "/testbed/django/conf/__init__.py", line 88, in configure',
    '  File "C:/Users/example/venv/Lib/site-packages/django/core/checks/model_checks.py", line 31, in check_all_models',
    "Copied runtime tail Users/example/venv/Lib/site-packages/django/core/checks/model_checks.py should not become a priority path.",
  ].join("\n");

  try {
    await writeWorkspaceFile(
      workspaceRoot,
      "src/site-packages/project/module.py",
      "export const value = 1;\n",
    );
    await writeWorkspaceFile(
      workspaceRoot,
      "astropy/io/ascii/rst.py",
      "class RST:\n    pass\n",
    );
    await writeWorkspaceFile(
      workspaceRoot,
      "testbed/project/case.py",
      "VALUE = 1\n",
    );
    await writeWorkspaceFile(
      workspaceRoot,
      "django/conf/__init__.py",
      "class Settings:\n    pass\n",
    );
    await writeWorkspaceFile(
      workspaceRoot,
      "django/core/checks/model_checks.py",
      "def check_all_models():\n    pass\n",
    );

    const snapshot = await loadTaskContextSnapshot({
      repositoryContext: createRepositoryContextReader({
        workspaceRoot,
        retrievedQueries: [],
      }),
      task,
    });

    assert(snapshot.priorityPaths.includes("src/site-packages/project/module.py"));
    assert(snapshot.priorityPaths.includes("testbed/project/case.py"));
    assert(snapshot.priorityPaths.includes("astropy/io/ascii/rst.py"));
    assert(snapshot.priorityPaths.includes("django/conf/__init__.py"));
    assert(snapshot.priorityPaths.includes("django/core/checks/model_checks.py"));
    assert(!snapshot.priorityPaths.includes("project/module.py"));
    assert(!snapshot.priorityPaths.some((path) =>
      path.includes("Users/example/venv/Lib/site-packages")
    ));
  } finally {
    if (previousUserHome === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = previousUserHome;
    }
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function loaderDoesNotTreatProseParenthesesAsUnittestHints(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-context-loader-prose-"));
  const previousUserHome = process.env.AUTO_CODE_USER_HOME;
  process.env.AUTO_CODE_USER_HOME = workspaceRoot;
  const task = [
    "Task:",
    "The parser (django.test.Client) mentions pytest behavior in prose, not a unittest result.",
  ].join("\n");

  try {
    const snapshot = await loadTaskContextSnapshot({
      repositoryContext: createRepositoryContextReader({
        workspaceRoot,
        retrievedQueries: [],
      }),
      task,
    });

    assert(!snapshot.priorityPaths.includes("tests/django/test.py"));
    assert(!snapshot.priorityPaths.includes("django/test.py"));
  } finally {
    if (previousUserHome === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = previousUserHome;
    }
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function loaderUsesCleanQueryAndPersistsSurfaceObservability(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-context-loader-"));
  const previousUserHome = process.env.AUTO_CODE_USER_HOME;
  process.env.AUTO_CODE_USER_HOME = workspaceRoot;
  const retrievedQueries: string[] = [];
  const task = [
    "Task:",
    "Fix widget lookup when the cache key is missing.",
    "",
    "Requirements:",
    "- Keep edits minimal.",
    "",
    "Additional hints:",
    "Do not include this hint in retrieval.",
  ].join("\n");

  try {
    const snapshot = await loadTaskContextSnapshot({
      repositoryContext: createRepositoryContextReader({
        workspaceRoot,
        retrievedQueries,
      }),
      task,
    });
    const taskContext = composeTaskContextFromSnapshot({ snapshot });
    const renderedSummary = renderTaskContextSurfaceSummaryText({
      summary: taskContext.surfaceSummary,
    });

    assert.deepEqual(retrievedQueries, [
      "Fix widget lookup when the cache key is missing.",
    ]);
    assert.equal(snapshot.retrievalQuery.mode, "clean_query");
    assert.deepEqual(taskContext.surfaceSummary.retrievalQuery?.excludedSections, [
      "Requirements",
      "Additional hints",
    ]);
    assert.match(renderedSummary, /Retrieval query mode: clean_query/);
    assert.match(
      renderedSummary,
      /excluded sections: Requirements \| Additional hints/,
    );
    assert.match(renderedSummary, /Semantic inspection hints: \d+/);
  } finally {
    if (previousUserHome === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = previousUserHome;
    }
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function loaderPassesSemanticHintsAndPersistsNeighborhood(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-context-loader-neighborhood-"));
  const previousUserHome = process.env.AUTO_CODE_USER_HOME;
  process.env.AUTO_CODE_USER_HOME = workspaceRoot;
  const retrievedQueries: string[] = [];
  const retrievalRequests: Array<{
    query: string;
    focusPath?: string;
    disableDependencySymbolContext?: boolean;
    semanticInspectionHints?: unknown;
  }> = [];
  const task = [
    "Task:",
    "Fix header_rows and parser roundtrip so NO/no values and SCRIPT_NAME prefixes are preserved.",
    "",
    "Fail-to-pass test hints:",
    "- astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows",
    "- astropy/io/ascii/tests/test_qdp.py::test_roundtrip[True]",
    "",
    "Verifier-added fail-to-pass test patch context:",
    "```diff",
    "diff --git a/astropy/io/ascii/tests/test_qdp.py b/astropy/io/ascii/tests/test_qdp.py",
    "--- a/astropy/io/ascii/tests/test_qdp.py",
    "+++ b/astropy/io/ascii/tests/test_qdp.py",
    "@@ -1,1 +1,2 @@",
    "+assert value == \"no\"",
    "```",
  ].join("\n");

  try {
    await writeWorkspaceFile(workspaceRoot, "astropy/io/ascii/rst.py", "class RST:\n    pass\n");
    await writeWorkspaceFile(workspaceRoot, "astropy/io/ascii/core.py", "class BaseReader:\n    pass\n");
    await writeWorkspaceFile(workspaceRoot, "astropy/io/ascii/tests/test_rst.py", "def test_rst_with_header_rows():\n    pass\n");
    await writeWorkspaceFile(workspaceRoot, "astropy/io/ascii/tests/test_qdp.py", "def test_roundtrip():\n    pass\n");

    const snapshot = await loadTaskContextSnapshot({
      repositoryContext: createRepositoryContextReader({
        workspaceRoot,
        retrievedQueries,
        retrievalRequests,
        summary: createSemanticNeighborhoodRepoSummary(workspaceRoot),
      }),
      task,
      focusPath: "astropy/io/ascii/rst.py",
    });
    const taskContext = composeTaskContextFromSnapshot({ snapshot });
    const renderedSummary = renderTaskContextSurfaceSummaryText({
      summary: taskContext.surfaceSummary,
    });

    assert.equal(retrievalRequests.length, 1);
    const constants =
      (retrievalRequests[0]?.semanticInspectionHints as { constants?: string[] }).constants ?? [];
    assert(constants.includes("NO"));
    assert(constants.includes("no"));
    assert(constants.includes("SCRIPT_NAME"));
    assert(
      snapshot.semanticInspectionNeighborhood.some((item) =>
        item.resolvedPath === "astropy/io/ascii/core.py" &&
        item.reason === "dependency neighbor"
      ),
    );
    assert(
      snapshot.semanticInspectionNeighborhood.some((item) =>
        item.resolvedPath === "astropy/io/ascii/tests/test_rst.py" &&
        item.reason === "test oracle path"
      ),
    );
    assert.match(
      taskContext.prompt,
      /Semantic inspection neighborhood \(inspect before editing or explicitly rule out\):/,
    );
    assert.match(renderedSummary, /Semantic inspection neighborhood: \d+/);
  } finally {
    if (previousUserHome === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = previousUserHome;
    }
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function loaderSurfacesOracleImplementationPeerNeighborhood(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-context-loader-oracle-peer-"));
  const previousUserHome = process.env.AUTO_CODE_USER_HOME;
  process.env.AUTO_CODE_USER_HOME = workspaceRoot;
  const task = [
    "Task:",
    "Please support header rows in RestructuredText output.",
    "tbl.write(sys.stdout, format=\"ascii.rst\", header_rows=[\"name\", \"unit\"])",
    "TypeError: RST.__init__() got an unexpected keyword argument 'header_rows'",
    "",
    "Fail-to-pass test hints:",
    "- astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows",
  ].join("\n");

  try {
    await writeWorkspaceFile(workspaceRoot, "astropy/io/ascii/rst.py", "class RST:\n    pass\n");
    await writeWorkspaceFile(workspaceRoot, "astropy/io/ascii/basic.py", "class Basic:\n    pass\n");
    await writeWorkspaceFile(workspaceRoot, "astropy/io/ascii/core.py", "class BaseReader:\n    pass\n");
    await writeWorkspaceFile(workspaceRoot, "astropy/io/ascii/tests/test_rst.py", "def test_rst_with_header_rows():\n    pass\n");
    await writeWorkspaceFile(workspaceRoot, "docs/rst.py", "VALUE = 1\n");

    const snapshot = await loadTaskContextSnapshot({
      repositoryContext: createRepositoryContextReader({
        workspaceRoot,
        retrievedQueries: [],
        summary: createOracleImplementationPeerRepoSummary(workspaceRoot),
      }),
      task,
      priorityPaths: [
        "astropy/table/connect.py",
        "astropy/io/registry/core.py",
        "astropy/io/ascii/connect.py",
        "astropy/io/ascii/ui.py",
        "astropy/io/ascii/core.py",
        "astropy/io/ascii/tests/test_rst.py",
      ],
    });
    const taskContext = composeTaskContextFromSnapshot({ snapshot });

    assert(
      snapshot.semanticInspectionNeighborhood.some((item) =>
        item.resolvedPath === "astropy/io/ascii/rst.py" &&
        item.reason === "oracle implementation peer" &&
        item.source === "retrieval_second_hop"
      ),
    );
    assert(
      !snapshot.semanticInspectionNeighborhood.some((item) =>
        item.resolvedPath === "docs/rst.py"
      ),
    );
    assert.match(
      taskContext.prompt,
      /astropy\/io\/ascii\/rst\.py \| reason=oracle implementation peer/,
    );
    assert.match(taskContext.prompt, /origin=retrieval_second_hop/);
  } finally {
    if (previousUserHome === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = previousUserHome;
    }
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function loaderBuildsActiveRepositoryContextNeighborhood(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-context-loader-active-repo-"));
  const previousUserHome = process.env.AUTO_CODE_USER_HOME;
  process.env.AUTO_CODE_USER_HOME = workspaceRoot;
  const counters = {
    symbolGraph: 0,
    symbolReferences: 0,
    impactReport: 0,
  };
  const task = [
    "Task:",
    "Fix ParserEntry so downstream conversion consumers and test_parser_assertion pass.",
    "",
    "Fail-to-pass test hints:",
    "- tests/test_parser.py::test_parser_assertion",
  ].join("\n");

  try {
    await writeWorkspaceFile(workspaceRoot, "src/parser.py", "class ParserEntry:\n    pass\n");
    await writeWorkspaceFile(workspaceRoot, "src/value_parser.py", "def consume():\n    pass\n");
    await writeWorkspaceFile(workspaceRoot, "tests/test_parser.py", "def test_parser_assertion():\n    pass\n");

    const snapshot = await loadTaskContextSnapshot({
      repositoryContext: createRepositoryContextReader({
        workspaceRoot,
        retrievedQueries: [],
        counters,
        summary: createActiveRepositoryContextSummary(workspaceRoot),
      }),
      task,
      focusPath: "src/parser.py",
    });
    const taskContext = composeTaskContextFromSnapshot({ snapshot });
    const renderedSummary = renderTaskContextSurfaceSummaryText({
      summary: taskContext.surfaceSummary,
    });

    assert(counters.impactReport > 0);
    assert(counters.symbolGraph > 0);
    assert(counters.symbolReferences > 0);
    assert(
      snapshot.semanticInspectionNeighborhood.some((item) =>
        item.resolvedPath === "src/value_parser.py" &&
        item.source === "repository_impact_report"
      ),
    );
    assert(
      snapshot.semanticInspectionNeighborhood.some((item) =>
        item.resolvedPath === "tests/test_parser.py" &&
        item.source === "repository_symbol_graph"
      ),
    );
    assert.match(taskContext.prompt, /origin=repository_impact_report/);
    assert.match(taskContext.prompt, /origin=repository_symbol_graph/);
    assert.match(renderedSummary, /active repo context=\d+/);
    assert(
      taskContext.surfaceSummary.semanticInspectionNeighborhood
        .repositorySymbolGraphSourceCount > 0,
    );
  } finally {
    if (previousUserHome === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = previousUserHome;
    }
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function loaderPrioritizesDirectEntryAndOraclePathSeedsForActiveRepositoryContext(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-context-loader-active-seeds-"));
  const previousUserHome = process.env.AUTO_CODE_USER_HOME;
  process.env.AUTO_CODE_USER_HOME = workspaceRoot;
  const counters = {
    symbolGraph: 0,
    symbolReferences: 0,
    impactReport: 0,
  };
  const task = [
    "Task:",
    "Fix parser output after the registry and connector dispatch path reaches ParserEntry.",
    "",
    "Fail-to-pass test hints:",
    "- tests/test_parser.py::test_parser_assertion",
  ].join("\n");
  const priorityPaths = [
    "pkg/registry.py",
    "pkg/connect.py",
    "pkg/dispatch.py",
    "pkg/table.py",
    "src/parser.py",
    "tests/test_parser.py",
  ];

  try {
    for (const path of priorityPaths) {
      await writeWorkspaceFile(workspaceRoot, path, "VALUE = 1\n");
    }
    await writeWorkspaceFile(workspaceRoot, "src/value_parser.py", "def consume():\n    pass\n");

    const snapshot = await loadTaskContextSnapshot({
      repositoryContext: createRepositoryContextReader({
        workspaceRoot,
        retrievedQueries: [],
        counters,
        summary: createCrowdedActiveRepositoryContextSummary(workspaceRoot),
      }),
      task,
      priorityPaths,
    });
    const taskContext = composeTaskContextFromSnapshot({ snapshot });

    assert(counters.impactReport > 0);
    assert(
      snapshot.semanticInspectionNeighborhood.some((item) =>
        item.resolvedPath === "src/value_parser.py" &&
        item.sourceHint === "impact:src/parser.py" &&
        item.source === "repository_impact_report"
      ),
    );
    assert.match(taskContext.prompt, /source=impact:src\/parser\.py \| origin=repository_impact_report/);
  } finally {
    if (previousUserHome === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = previousUserHome;
    }
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function loaderRetainsActiveAndRetrievalSecondHopNeighborhoodSources(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-context-loader-source-retention-"));
  const previousUserHome = process.env.AUTO_CODE_USER_HOME;
  process.env.AUTO_CODE_USER_HOME = workspaceRoot;
  const counters = {
    symbolGraph: 0,
    symbolReferences: 0,
    impactReport: 0,
  };
  const task = [
    "Task:",
    "Fix ParserEntry and preserve helper consumers around helper_0.",
    "",
    "Fail-to-pass test hints:",
    "- tests/test_parser.py::test_parser_assertion",
  ].join("\n");

  try {
    for (const path of createSaturatedNeighborhoodPaths()) {
      await writeWorkspaceFile(workspaceRoot, path, "VALUE = 1\n");
    }

    const snapshot = await loadTaskContextSnapshot({
      repositoryContext: createRepositoryContextReader({
        workspaceRoot,
        retrievedQueries: [],
        counters,
        summary: createSaturatedNeighborhoodSummary(workspaceRoot),
      }),
      task,
      focusPath: "src/parser.py",
    });
    const taskContext = composeTaskContextFromSnapshot({ snapshot });

    assert(
      snapshot.semanticInspectionNeighborhood.some((item) =>
        item.source === "repository_impact_report"
      ),
    );
    assert(
      snapshot.semanticInspectionNeighborhood.some((item) =>
        item.source === "retrieval_second_hop"
      ),
    );
    assert(
      taskContext.promptSnapshot.semanticInspectionNeighborhood.some((item) =>
        item.source === "repository_impact_report"
      ),
    );
    assert(
      taskContext.promptSnapshot.semanticInspectionNeighborhood.some((item) =>
        item.source === "retrieval_second_hop"
      ),
    );
    assert.equal(
      taskContext.surfaceSummary.semanticInspectionNeighborhood.originalCount,
      snapshot.semanticInspectionNeighborhood.length,
    );
    assert.equal(
      taskContext.surfaceSummary.semanticInspectionNeighborhood.promptVisibleCount,
      taskContext.promptSnapshot.semanticInspectionNeighborhood.length,
    );
    assert.equal(
      taskContext.surfaceSummary.semanticInspectionNeighborhood.items.length,
      taskContext.promptSnapshot.semanticInspectionNeighborhood.length,
    );
    assert(taskContext.surfaceSummary.semanticInspectionNeighborhood.truncated);
  } finally {
    if (previousUserHome === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = previousUserHome;
    }
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function loaderSurfacesActiveRepositoryContextReaderFailures(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-context-loader-active-errors-"));
  const previousUserHome = process.env.AUTO_CODE_USER_HOME;
  process.env.AUTO_CODE_USER_HOME = workspaceRoot;
  const task = [
    "Task:",
    "Fix ParserEntry after repository context is stale.",
    "",
    "Fail-to-pass test hints:",
    "- tests/test_parser.py::test_parser_assertion",
  ].join("\n");

  try {
    await writeWorkspaceFile(workspaceRoot, "src/parser.py", "class ParserEntry:\n    pass\n");
    await writeWorkspaceFile(workspaceRoot, "tests/test_parser.py", "def test_parser_assertion():\n    pass\n");

    const snapshot = await loadTaskContextSnapshot({
      repositoryContext: createRepositoryContextReader({
        workspaceRoot,
        retrievedQueries: [],
        summary: createActiveRepositoryContextSummary(workspaceRoot),
        throwActiveRepositoryContext: true,
      }),
      task,
      focusPath: "src/parser.py",
    });
    const taskContext = composeTaskContextFromSnapshot({ snapshot });

    assert(
      snapshot.semanticInspectionNeighborhood.some((item) =>
        item.source === "repository_context_error" &&
        item.detail?.includes("failed:getImpactReport")
      ),
    );
    assert.match(taskContext.prompt, /origin=repository_context_error/);
    assert(
      taskContext.surfaceSummary.semanticInspectionNeighborhood
        .repositoryContextErrorSourceCount > 0,
    );
  } finally {
    if (previousUserHome === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = previousUserHome;
    }
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function loaderCanDisableFocusProjectBias(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-context-loader-focus-bias-"));
  const previousUserHome = process.env.AUTO_CODE_USER_HOME;
  process.env.AUTO_CODE_USER_HOME = workspaceRoot;
  const retrievedQueries: string[] = [];
  const retrievalRequests: Array<{ query: string; focusPath?: string }> = [];
  const focusSnapshotCounters = {
    projectSignals: 0,
    dependencyNeighborhood: 0,
    dependencyPath: 0,
    impactReport: 0,
  };
  const task = [
    "Task:",
    "Fix widget lookup when the cache key is missing.",
    "",
    "Requirements:",
    "- Keep edits minimal.",
  ].join("\n");

  try {
    const snapshot = await loadTaskContextSnapshot({
      repositoryContext: createRepositoryContextReader({
        workspaceRoot,
        retrievedQueries,
        retrievalRequests,
        focusSnapshotCounters,
      }),
      task,
      focusPath: "src/focus.ts",
      disableFocusProjectBias: true,
    });

    assert.deepEqual(retrievedQueries, [
      "Fix widget lookup when the cache key is missing.",
    ]);
    assert.equal(retrievalRequests.length, 1);
    assert.equal(retrievalRequests[0]?.focusPath, undefined);
    assert.deepEqual(snapshot.priorityPaths, []);
    assert.equal(snapshot.focusProjects, null);
    assert.equal(snapshot.focusNeighborhood, null);
    assert.equal(snapshot.focusDependencyPath, null);
    assert.equal(snapshot.focusImpact, null);
    assert.deepEqual(focusSnapshotCounters, {
      projectSignals: 0,
      dependencyNeighborhood: 0,
      dependencyPath: 0,
      impactReport: 0,
    });
  } finally {
    if (previousUserHome === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = previousUserHome;
    }
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function loaderCanDisableDependencySymbolContext(): Promise<void> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "auto-code-context-loader-deps-symbol-"));
  const previousUserHome = process.env.AUTO_CODE_USER_HOME;
  process.env.AUTO_CODE_USER_HOME = workspaceRoot;
  const retrievedQueries: string[] = [];
  const retrievalRequests: Array<{
    query: string;
    focusPath?: string;
    disableDependencySymbolContext?: boolean;
  }> = [];
  const focusSnapshotCounters = {
    projectSignals: 0,
    dependencyNeighborhood: 0,
    dependencyPath: 0,
    impactReport: 0,
  };
  const task = [
    "Task:",
    "Fix RST widget lookup when the cache key is missing.",
    "",
    "Fail-to-pass test hints:",
    "- astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows",
    "",
    "Requirements:",
    "- Keep edits minimal.",
  ].join("\n");

  try {
    const snapshot = await loadTaskContextSnapshot({
      repositoryContext: createRepositoryContextReader({
        workspaceRoot,
        retrievedQueries,
        retrievalRequests,
        focusSnapshotCounters,
        summary: createSemanticNeighborhoodRepoSummary(workspaceRoot),
        projectSignalsResult: {
          workspaceRoot,
          family: null,
          root: null,
          path: "src/focus.ts",
          primaryOnly: true,
          totalProjectCount: 0,
          matchedProjectCount: 0,
          hiddenMatchedProjectCount: 0,
          primaryProject: null,
          projects: [],
        },
      }),
      task,
      focusPath: "src/focus.ts",
      disableDependencySymbolContext: true,
    });

    assert.deepEqual(retrievedQueries, [
      "Fix RST widget lookup when the cache key is missing.",
    ]);
    assert.equal(retrievalRequests.length, 1);
    assert.equal(retrievalRequests[0]?.focusPath, "src/focus.ts");
    assert.equal(
      retrievalRequests[0]?.disableDependencySymbolContext,
      true,
    );
    assert.equal(snapshot.focusProjects?.path ?? null, "src/focus.ts");
    assert.equal(snapshot.focusNeighborhood, null);
    assert.equal(snapshot.focusDependencyPath, null);
    assert.equal(snapshot.focusImpact, null);
    assert.deepEqual(snapshot.semanticInspectionNeighborhood, []);
    assert(snapshot.repositoryKnowledgeMemory);
    assert(!snapshot.repositoryKnowledgeMemory.includes("Hot local files"));
    assert(!snapshot.repositoryKnowledgeMemory.includes("High-signal symbols"));
    assert(!snapshot.repositoryKnowledgeMemory.includes("reference edges="));
    const taskContext = composeTaskContextFromSnapshot({ snapshot });
    assert(!taskContext.prompt.includes("Hot local files"));
    assert(!taskContext.prompt.includes("High-signal symbols"));
    assert(!taskContext.prompt.includes("reference edges="));
    assert(!taskContext.prompt.includes("Semantic inspection neighborhood"));
    assert.deepEqual(focusSnapshotCounters, {
      projectSignals: 1,
      dependencyNeighborhood: 0,
      dependencyPath: 0,
      impactReport: 0,
    });
  } finally {
    if (previousUserHome === undefined) {
      delete process.env.AUTO_CODE_USER_HOME;
    } else {
      process.env.AUTO_CODE_USER_HOME = previousUserHome;
    }
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function writeWorkspaceFile(
  workspaceRoot: string,
  relativePath: string,
  content: string,
): Promise<void> {
  const filePath = join(workspaceRoot, ...relativePath.split("/"));
  await mkdir(dirname(filePath), {
    recursive: true,
  });
  await writeFile(filePath, content, "utf8");
}

function createRepositoryContextReader(params: {
  workspaceRoot: string;
  retrievedQueries: string[];
  retrievalRequests?: Array<{
    query: string;
    focusPath?: string;
    disableDependencySymbolContext?: boolean;
    semanticInspectionHints?: unknown;
  }>;
  focusSnapshotCounters?: {
    projectSignals: number;
    dependencyNeighborhood: number;
    dependencyPath: number;
    impactReport: number;
  };
  counters?: {
    symbolGraph: number;
    symbolReferences: number;
    impactReport: number;
  };
  throwActiveRepositoryContext?: boolean;
  projectSignalsResult?: unknown;
  summary?: RepoSummary;
}): RepositoryContextReader {
  const summary = params.summary ?? createRepoSummary(params.workspaceRoot);
  const fail = async (): Promise<never> => {
    throw new Error("not used in this smoke");
  };

  return {
    getSummary: async () => summary,
    retrieve: async (request) => {
      params.retrievedQueries.push(request.query);
      params.retrievalRequests?.push({
        query: request.query,
        focusPath: request.focusPath,
        disableDependencySymbolContext:
          request.disableDependencySymbolContext,
        semanticInspectionHints: request.semanticInspectionHints,
      });
      return {
        query: request.query,
        matches: [],
      };
    },
    getProjectSignals: async () => {
      params.focusSnapshotCounters && (
        params.focusSnapshotCounters.projectSignals += 1
      );
      if (params.projectSignalsResult !== undefined) {
        return params.projectSignalsResult as never;
      }
      return {
        workspaceRoot: params.workspaceRoot,
        family: null,
        root: null,
        path: null,
        primaryOnly: true,
        totalProjectCount: summary.projects.length,
        matchedProjectCount: 0,
        hiddenMatchedProjectCount: 0,
        primaryProject: null,
        projects: [],
      };
    },
    getDependencyPath: async () => {
      params.focusSnapshotCounters && (
        params.focusSnapshotCounters.dependencyPath += 1
      );
      return {
        fromPath: "",
        toPath: "",
        direction: "both",
        maxDepth: null,
        found: false,
        edgeCount: 0,
        path: [],
        steps: [],
      };
    },
    getDependencyNeighborhood: async () => {
      params.focusSnapshotCounters && (
        params.focusSnapshotCounters.dependencyNeighborhood += 1
      );
      return {
        path: "",
        direction: "both",
        depth: 1,
        shared: [],
        incoming: [],
        outgoing: [],
      };
    },
    getImpactReport: async (request) => {
      params.focusSnapshotCounters && (
        params.focusSnapshotCounters.impactReport += 1
      );
      params.counters && (
        params.counters.impactReport += 1
      );
      if (
        params.throwActiveRepositoryContext &&
        request.maxDepth === 2 &&
        request.limit === 4 &&
        request.projectLimit === 1
      ) {
        throw new Error("stale repository impact index");
      }
      if (request.path === "src/parser.py") {
        return {
          path: request.path,
          maxDepth: request.maxDepth ?? null,
          limit: request.limit ?? null,
          projectLimit: request.projectLimit ?? null,
          found: true,
          impactedFileCount: 2,
          hiddenFileCount: 0,
          impactedProjectCount: 1,
          hiddenProjectCount: 0,
          projects: [
            {
              root: ".",
              families: ["python"],
              impactedFileCount: 2,
              nearestDepth: 1,
            },
          ],
          files: [
            {
              path: "src/value_parser.py",
              depth: 1,
            },
            {
              path: "tests/test_parser.py",
              depth: 1,
            },
          ],
        };
      }
      return {
        path: request.path,
        maxDepth: request.maxDepth ?? null,
        limit: request.limit ?? null,
        projectLimit: request.projectLimit ?? null,
        found: false,
        impactedFileCount: 0,
        hiddenFileCount: 0,
        impactedProjectCount: 0,
        hiddenProjectCount: 0,
        projects: [],
        files: [],
      };
    },
    getExternalDependencyReferences: fail,
    getSymbolDefinitions: fail,
    getSymbolGraph: async (request) => {
      params.counters && (
        params.counters.symbolGraph += 1
      );
      if (params.throwActiveRepositoryContext) {
        throw new Error("stale symbol graph index");
      }
      return {
        requestedName: request.name,
        kind: null,
        family: null,
        root: null,
        path: null,
        definitionPath: null,
        definitionLine: null,
        usageKind: null,
        resolutionKind: null,
        resolutionDetail: null,
        referenceLine: null,
        referenceColumn: null,
        projectLimit: null,
        edgeLimit: request.edgeLimit ?? 20,
        found: true,
        semanticGraphAvailable: true,
        semanticCoverage: "partial",
        matchedDefinitionCount: 1,
        hiddenDefinitionCount: 0,
        matchedFileCount: 1,
        hiddenFileCount: 0,
        matchedProjectCount: 1,
        hiddenProjectCount: 0,
        totalReferenceCount: 1,
        matchedEdgeCount: 1,
        matchedSemanticEdgeCount: 1,
        matchedTextEdgeCount: 0,
        visibleSemanticEdgeCount: 1,
        visibleTextEdgeCount: 0,
        hiddenEdgeCount: 0,
        aggregationMode: "single-definition",
        narrowingFilters: [],
        definitions: [
          {
            name: "ParserEntry",
            kind: "class",
            path: "src/parser.py",
            line: 1,
            family: "python",
            root: ".",
            signature: "class ParserEntry",
            matchedFileCount: 1,
            totalReferenceCount: 1,
          },
        ],
        projects: [],
        files: [
          {
            path: "tests/test_parser.py",
            count: 1,
            lines: [1],
            snippets: ["1: def test_parser_assertion(): pass"],
            usageKinds: ["call"],
            hiddenLineCount: 0,
            definitionLines: [],
            hiddenDefinitionLineCount: 0,
          },
        ],
        edges: [
          {
            definitionName: "ParserEntry",
            definitionKind: "class",
            definitionPath: "src/parser.py",
            definitionLine: 1,
            referencePath: "tests/test_parser.py",
            referenceLine: 1,
            referenceColumn: 1,
            usageKind: "call",
            snippet: "1: def test_parser_assertion(): pass",
            source: "semantic",
            resolutionKind: "qualified",
            resolutionDetail: null,
          },
        ],
      };
    },
    getSymbolReferences: async (request) => {
      params.counters && (
        params.counters.symbolReferences += 1
      );
      if (params.throwActiveRepositoryContext) {
        throw new Error("stale symbol reference index");
      }
      return {
        requestedName: request.name,
        kind: null,
        family: null,
        root: null,
        path: null,
        definitionPath: null,
        definitionLine: null,
        usageKind: null,
        resolutionKind: null,
        resolutionDetail: null,
        referenceLine: null,
        referenceColumn: null,
        projectLimit: null,
        found: true,
        matchedDefinitionCount: 1,
        hiddenDefinitionCount: 0,
        matchedFileCount: 1,
        hiddenFileCount: 0,
        matchedProjectCount: 1,
        hiddenProjectCount: 0,
        totalReferenceCount: 1,
        aggregationMode: "single-definition",
        narrowingFilters: [],
        definitions: [
          {
            name: "ParserEntry",
            kind: "class",
            path: "src/parser.py",
            line: 1,
            family: "python",
            root: ".",
            signature: "class ParserEntry",
          },
        ],
        projects: [],
        files: [
          {
            path: "tests/test_parser.py",
            count: 1,
            lines: [1],
            snippets: ["1: def test_parser_assertion(): pass"],
            usageKinds: ["call"],
            hiddenLineCount: 0,
            definitionLines: [],
            hiddenDefinitionLineCount: 0,
          },
        ],
      };
    },
  };
}

function createRepoSummary(workspaceRoot: string): RepoSummary {
  return {
    workspaceRoot,
    scannedAt: new Date(0).toISOString(),
    semanticSchemaVersion: 1,
    totalFiles: 0,
    codeFiles: 0,
    directories: [],
    topExtensions: [],
    externalDependencies: [],
    externalDependencyReferences: [],
    files: [],
    edges: [],
    projects: [],
    symbolDefinitions: [],
    symbolReferenceEdges: [],
    semanticDocuments: [],
  };
}

function createSemanticNeighborhoodRepoSummary(workspaceRoot: string): RepoSummary {
  const scannedAt = new Date(0).toISOString();
  const paths = [
    "astropy/io/ascii/rst.py",
    "astropy/io/ascii/core.py",
    "astropy/io/ascii/tests/test_rst.py",
    "astropy/io/ascii/tests/test_qdp.py",
  ];
  return {
    workspaceRoot,
    scannedAt,
    semanticSchemaVersion: 1,
    totalFiles: paths.length,
    codeFiles: paths.length,
    directories: ["astropy/io/ascii", "astropy/io/ascii/tests"],
    topExtensions: [{ extension: ".py", count: paths.length }],
    externalDependencies: [],
    externalDependencyReferences: [],
    files: paths.map((path) => ({
      path,
      absolutePath: join(workspaceRoot, ...path.split("/")),
      extension: ".py",
      size: 1,
      modifiedAt: scannedAt,
    })),
    edges: [
      { from: "astropy/io/ascii/rst.py", to: "astropy/io/ascii/core.py", kind: "local" },
      { from: "astropy/io/ascii/tests/test_rst.py", to: "astropy/io/ascii/rst.py", kind: "local" },
    ],
    projects: [
      {
        root: ".",
        family: "python",
        evidence: [],
        rootSource: "synthetic-source-markers",
        factSources: ["synthetic-source-markers"],
        name: null,
        fileCount: paths.length,
        codeFileCount: paths.length,
        topExtensions: [{ extension: ".py", count: paths.length }],
        topDirectories: ["astropy/io/ascii"],
        directoryRoles: {
          sourceDirectories: ["astropy/io/ascii"],
          testDirectories: ["astropy/io/ascii/tests"],
          configDirectories: [],
          scriptDirectories: [],
        },
      },
    ],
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
    ],
    symbolReferenceEdges: [
      {
        definitionName: "RST",
        definitionKind: "class",
        definitionPath: "astropy/io/ascii/rst.py",
        definitionLine: 1,
        referencePath: "astropy/io/ascii/tests/test_rst.py",
        referenceLine: 1,
        referenceColumn: 1,
        usageKind: "call",
        family: "python",
        root: ".",
        source: "text",
        resolutionKind: "qualified",
        resolutionDetail: null,
      },
    ],
    semanticDocuments: [],
  };
}

function createOracleImplementationPeerRepoSummary(workspaceRoot: string): RepoSummary {
  const scannedAt = new Date(0).toISOString();
  const paths = [
    "astropy/io/ascii/rst.py",
    "astropy/io/ascii/basic.py",
    "astropy/io/ascii/core.py",
    "astropy/io/ascii/tests/test_rst.py",
    "docs/rst.py",
  ];
  return {
    workspaceRoot,
    scannedAt,
    semanticSchemaVersion: 1,
    totalFiles: paths.length,
    codeFiles: paths.length,
    directories: ["astropy/io/ascii", "astropy/io/ascii/tests", "docs"],
    topExtensions: [{ extension: ".py", count: paths.length }],
    externalDependencies: [],
    externalDependencyReferences: [],
    files: paths.map((path) => ({
      path,
      absolutePath: join(workspaceRoot, ...path.split("/")),
      extension: ".py",
      size: 1,
      modifiedAt: scannedAt,
    })),
    edges: [],
    projects: [
      {
        root: ".",
        family: "python",
        evidence: [],
        rootSource: "synthetic-source-markers",
        factSources: ["synthetic-source-markers"],
        name: null,
        fileCount: paths.length,
        codeFileCount: paths.length,
        topExtensions: [{ extension: ".py", count: paths.length }],
        topDirectories: ["astropy/io/ascii", "docs"],
        directoryRoles: {
          sourceDirectories: ["astropy/io/ascii", "docs"],
          testDirectories: ["astropy/io/ascii/tests"],
          configDirectories: [],
          scriptDirectories: [],
        },
      },
    ],
    symbolDefinitions: [],
    symbolReferenceEdges: [],
    semanticDocuments: [],
  };
}

function createActiveRepositoryContextSummary(workspaceRoot: string): RepoSummary {
  const scannedAt = new Date(0).toISOString();
  const paths = [
    "src/parser.py",
    "src/value_parser.py",
    "tests/test_parser.py",
  ];
  return {
    workspaceRoot,
    scannedAt,
    semanticSchemaVersion: 1,
    totalFiles: paths.length,
    codeFiles: paths.length,
    directories: ["src", "tests"],
    topExtensions: [{ extension: ".py", count: paths.length }],
    externalDependencies: [],
    externalDependencyReferences: [],
    files: paths.map((path) => ({
      path,
      absolutePath: join(workspaceRoot, ...path.split("/")),
      extension: ".py",
      size: 1,
      modifiedAt: scannedAt,
    })),
    edges: [
      { from: "tests/test_parser.py", to: "src/parser.py", kind: "local" },
      { from: "src/value_parser.py", to: "src/parser.py", kind: "local" },
    ],
    projects: [
      {
        root: ".",
        family: "python",
        evidence: [],
        rootSource: "synthetic-source-markers",
        factSources: ["synthetic-source-markers"],
        name: null,
        fileCount: paths.length,
        codeFileCount: paths.length,
        topExtensions: [{ extension: ".py", count: paths.length }],
        topDirectories: ["src", "tests"],
        directoryRoles: {
          sourceDirectories: ["src"],
          testDirectories: ["tests"],
          configDirectories: [],
          scriptDirectories: [],
        },
      },
    ],
    symbolDefinitions: [
      {
        name: "ParserEntry",
        kind: "class",
        path: "src/parser.py",
        line: 1,
        family: "python",
        root: ".",
        signature: "class ParserEntry",
      },
    ],
    symbolReferenceEdges: [
      {
        definitionName: "ParserEntry",
        definitionKind: "class",
        definitionPath: "src/parser.py",
        definitionLine: 1,
        referencePath: "tests/test_parser.py",
        referenceLine: 1,
        referenceColumn: 1,
        usageKind: "call",
        family: "python",
        root: ".",
        source: "semantic",
        resolutionKind: "qualified",
        resolutionDetail: null,
      },
    ],
    semanticDocuments: [],
  };
}

function createCrowdedActiveRepositoryContextSummary(workspaceRoot: string): RepoSummary {
  const scannedAt = new Date(0).toISOString();
  const paths = [
    "pkg/registry.py",
    "pkg/connect.py",
    "pkg/dispatch.py",
    "pkg/table.py",
    "src/parser.py",
    "src/value_parser.py",
    "tests/test_parser.py",
  ];
  return {
    workspaceRoot,
    scannedAt,
    semanticSchemaVersion: 1,
    totalFiles: paths.length,
    codeFiles: paths.length,
    directories: ["pkg", "src", "tests"],
    topExtensions: [{ extension: ".py", count: paths.length }],
    externalDependencies: [],
    externalDependencyReferences: [],
    files: paths.map((path) => ({
      path,
      absolutePath: join(workspaceRoot, ...path.split("/")),
      extension: ".py",
      size: 1,
      modifiedAt: scannedAt,
    })),
    edges: [
      { from: "pkg/connect.py", to: "pkg/registry.py", kind: "local" },
      { from: "pkg/dispatch.py", to: "pkg/connect.py", kind: "local" },
      { from: "pkg/table.py", to: "pkg/dispatch.py", kind: "local" },
      { from: "src/parser.py", to: "pkg/table.py", kind: "local" },
      { from: "src/value_parser.py", to: "src/parser.py", kind: "local" },
      { from: "tests/test_parser.py", to: "src/parser.py", kind: "local" },
    ],
    projects: [
      {
        root: ".",
        family: "python",
        evidence: [],
        rootSource: "synthetic-source-markers",
        factSources: ["synthetic-source-markers"],
        name: null,
        fileCount: paths.length,
        codeFileCount: paths.length,
        topExtensions: [{ extension: ".py", count: paths.length }],
        topDirectories: ["pkg", "src", "tests"],
        directoryRoles: {
          sourceDirectories: ["pkg", "src"],
          testDirectories: ["tests"],
          configDirectories: [],
          scriptDirectories: [],
        },
      },
    ],
    symbolDefinitions: [
      {
        name: "ParserEntry",
        kind: "class",
        path: "src/parser.py",
        line: 1,
        family: "python",
        root: ".",
        signature: "class ParserEntry",
      },
    ],
    symbolReferenceEdges: [
      {
        definitionName: "ParserEntry",
        definitionKind: "class",
        definitionPath: "src/parser.py",
        definitionLine: 1,
        referencePath: "tests/test_parser.py",
        referenceLine: 1,
        referenceColumn: 1,
        usageKind: "call",
        family: "python",
        root: ".",
        source: "semantic",
        resolutionKind: "qualified",
        resolutionDetail: null,
      },
    ],
    semanticDocuments: [],
  };
}

function createSaturatedNeighborhoodPaths(): string[] {
  return [
    "src/parser.py",
    "tests/test_parser.py",
    ...Array.from({ length: 14 }, (_, index) => `src/active_${index}.py`),
    ...Array.from({ length: 4 }, (_, index) => `src/helper_${index}.py`),
  ];
}

function createSaturatedNeighborhoodSummary(workspaceRoot: string): RepoSummary {
  const scannedAt = new Date(0).toISOString();
  const paths = createSaturatedNeighborhoodPaths();
  const helperDefinitions = Array.from({ length: 4 }, (_, index) => ({
    name: `helper_${index}`,
    kind: "function" as const,
    path: `src/helper_${index}.py`,
    line: 1,
    family: "python" as const,
    root: ".",
    signature: `def helper_${index}()`,
  }));
  return {
    workspaceRoot,
    scannedAt,
    semanticSchemaVersion: 1,
    totalFiles: paths.length,
    codeFiles: paths.length,
    directories: ["src", "tests"],
    topExtensions: [{ extension: ".py", count: paths.length }],
    externalDependencies: [],
    externalDependencyReferences: [],
    files: paths.map((path) => ({
      path,
      absolutePath: join(workspaceRoot, ...path.split("/")),
      extension: ".py",
      size: 1,
      modifiedAt: scannedAt,
    })),
    edges: [
      ...Array.from({ length: 14 }, (_, index) => ({
        from: `src/active_${index}.py`,
        to: "src/parser.py",
        kind: "local" as const,
      })),
      { from: "tests/test_parser.py", to: "src/parser.py", kind: "local" as const },
    ],
    projects: [
      {
        root: ".",
        family: "python",
        evidence: [],
        rootSource: "synthetic-source-markers",
        factSources: ["synthetic-source-markers"],
        name: null,
        fileCount: paths.length,
        codeFileCount: paths.length,
        topExtensions: [{ extension: ".py", count: paths.length }],
        topDirectories: ["src", "tests"],
        directoryRoles: {
          sourceDirectories: ["src"],
          testDirectories: ["tests"],
          configDirectories: [],
          scriptDirectories: [],
        },
      },
    ],
    symbolDefinitions: [
      {
        name: "ParserEntry",
        kind: "class",
        path: "src/parser.py",
        line: 1,
        family: "python",
        root: ".",
        signature: "class ParserEntry",
      },
      ...helperDefinitions,
    ],
    symbolReferenceEdges: helperDefinitions.map((definition) => ({
      definitionName: definition.name,
      definitionKind: definition.kind,
      definitionPath: definition.path,
      definitionLine: definition.line,
      referencePath: "tests/test_parser.py",
      referenceLine: 1,
      referenceColumn: 1,
      usageKind: "call" as const,
      family: "python" as const,
      root: ".",
      source: "semantic" as const,
      resolutionKind: "qualified" as const,
      resolutionDetail: null,
    })),
    semanticDocuments: [],
  };
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
