import assert from "node:assert/strict";
import type { TaskContextProvider } from "../context/taskContextProvider.js";
import { buildVerificationPlan } from "./verificationPlan.js";

const workspaceRoot = process.cwd();
const contextProvider = createUnusedContextProvider();

async function main(): Promise<void> {
  const pytestNodePlan = await planFor(
    "FAIL_TO_PASS: foo/tests/test_bar.py::test_x",
  );
  assert.equal(
    pytestNodePlan.selectedCommand?.command,
    "python -m pytest -xvs foo/tests/test_bar.py::test_x",
  );
  assert.equal(pytestNodePlan.selectedCommand?.source, "test-hint");

  const naturalLanguagePytestPlan = await planFor(
    [
      "Run pytest after the fix.",
      "FAIL_TO_PASS: foo/tests/test_bar.py::test_x",
    ].join("\n"),
  );
  assert.equal(
    naturalLanguagePytestPlan.selectedCommand?.command,
    "python -m pytest -xvs foo/tests/test_bar.py::test_x",
    "SWE-bench target hints should take priority over broad natural-language pytest mentions",
  );
  assert.equal(naturalLanguagePytestPlan.selectedCommand?.source, "test-hint");

  const explicitPytestLongOptionPlan = await planFor(
    "Run python -m pytest --maxfail=1 tests/test_widget.py",
  );
  assert.equal(
    explicitPytestLongOptionPlan.selectedCommand?.command,
    "python -m pytest --maxfail=1 tests/test_widget.py",
    "explicit pytest commands with long options should not fall back to project-level commands",
  );
  assert.equal(explicitPytestLongOptionPlan.selectedCommand?.source, "explicit-command");

  const explicitPytestQuotedKeywordPlan = await planFor(
    'Run python -m pytest tests/test_widget.py -k "foo and bar"',
  );
  assert.equal(
    explicitPytestQuotedKeywordPlan.selectedCommand?.command,
    'python -m pytest tests/test_widget.py -k "foo and bar"',
  );
  assert.equal(explicitPytestQuotedKeywordPlan.selectedCommand?.source, "explicit-command");

  const unittestPlan = await planFor(
    "FAIL_TO_PASS: test_x (pkg.tests.mod.Case)",
  );
  assert.equal(
    unittestPlan.selectedCommand?.command,
    'python -m pytest -xvs tests/pkg/tests/mod.py -k "test_x"',
  );

  const multipleTargetPlan = await planFor([
    "Fail-to-pass test hints:",
    "- foo/tests/test_bar.py::test_x",
    "- foo/tests/test_baz.py::test_y",
  ].join("\n"));
  assert.deepEqual(
    multipleTargetPlan.commands.map((command) => command.command),
    [
      "python -m pytest -xvs foo/tests/test_bar.py::test_x foo/tests/test_baz.py::test_y",
    ],
  );

  const targetAndRegressionPlan = await planFor([
    "Fail-to-pass test hints:",
    "- astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows",
    "",
    "Pass-to-pass regression hints:",
    "- astropy/io/ascii/tests/test_rst.py::test_read_normal_rst",
  ].join("\n"));
  assert.deepEqual(
    targetAndRegressionPlan.commands.map((command) => command.command),
    [
      "python -m pytest -xvs astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows",
      "python -m pytest -xvs astropy/io/ascii/tests/test_rst.py::test_read_normal_rst",
    ],
    "fail-to-pass commands should remain ahead of pass-to-pass regression commands",
  );

  const lite25Snapshots = await Promise.all([
    planFor([
      "SWE-bench instance astropy__astropy-14182.",
      "Fail-to-pass test hints:",
      "- astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows",
    ].join("\n")),
    planFor([
      "SWE-bench instance django__django-11422.",
      "Fail-to-pass test hints:",
      "- test_exact_query_rhs_with_selected_columns (lookup.tests.LookupTests)",
    ].join("\n")),
    planFor([
      "SWE-bench instance django__django-11848.",
      "Fail-to-pass test hints:",
      "- test_year_lookup_bounds (model_fields.test_datetimefield.DateTimeFieldTests)",
    ].join("\n")),
    planFor([
      "SWE-bench instance astropy__astropy-12907.",
      "Fail-to-pass test hints:",
      "- astropy/modeling/tests/test_separable.py::test_nested_compound_models",
    ].join("\n")),
  ]);
  assert.deepEqual(
    lite25Snapshots.map((entry) => entry.selectedCommand?.command),
    [
      "python -m pytest -xvs astropy/io/ascii/tests/test_rst.py::test_rst_with_header_rows",
      'python -m pytest -xvs tests/lookup/tests.py -k "test_exact_query_rhs_with_selected_columns"',
      'python -m pytest -xvs tests/model_fields/test_datetimefield.py -k "test_year_lookup_bounds"',
      "python -m pytest -xvs astropy/modeling/tests/test_separable.py::test_nested_compound_models",
    ],
  );

  console.log("SWE-bench verification plan smoke passed.");
}

async function planFor(task: string) {
  return buildVerificationPlan({
    workspaceRoot,
    task,
    verifyMode: "auto",
    taskPlan: null,
    repositoryContext: contextProvider,
  });
}

function createUnusedContextProvider(): TaskContextProvider {
  const fail = async (): Promise<never> => {
    throw new Error("context provider should not be used in this smoke");
  };

  return {
    getSummary: fail,
    retrieve: fail,
    getDependencyPath: fail,
    getDependencyNeighborhood: fail,
    getProjectSignals: fail,
    getExternalDependencyReferences: fail,
    getImpactReport: fail,
    getSymbolDefinitions: fail,
    getSymbolGraph: fail,
    getSymbolReferences: fail,
    buildTaskContext: fail,
  } as unknown as TaskContextProvider;
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
