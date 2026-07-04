import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { applyPatchTool } from "./applyPatch.js";
import { replaceRangeTool } from "./replaceRange.js";
import { writeFileTool } from "./writeFile.js";

async function main(): Promise<void> {
  const workspaceRoot = join(
    process.cwd(),
    ".auto-code",
    ".tmp-python-edit-safety-smoke",
  );
  await rm(workspaceRoot, { recursive: true, force: true });
  await mkdir(join(workspaceRoot, "astropy", "modeling"), { recursive: true });
  await mkdir(join(workspaceRoot, "astropy", "wcs"), { recursive: true });

  const sourcePath = join(workspaceRoot, "astropy", "modeling", "separable.py");
  const source = [
    "import numpy as np",
    "",
    "class Mapping:",
    "    pass",
    "",
    "def _coord_matrix(model, pos, noutp):",
    "    if isinstance(model, Mapping):",
    "        axes = []",
    "        for i in model.mapping:",
    "            axis = np.zeros((model.n_inputs,))",
    "            axis[i] = 1",
    "            axes.append(axis)",
    "        m = np.vstack(axes)",
    "        mat = np.zeros((noutp, model.n_inputs))",
    "        if pos == 'left':",
    "            mat[: model.n_outputs, :model.n_inputs] = m",
    "        else:",
    "            mat[-model.n_outputs:, -model.n_inputs:] = m",
    "        return mat",
    "    return None",
    "",
  ].join("\n");
  await writeFile(sourcePath, source, "utf8");

  const badReplacement = [
    "    else:",
    "        cright = right",
    "        if isinstance(right, Model):",
    "            cright = _coord_matrix(right, 'right', noutp)",
    "        else:",
    "            cright = np.zeros((noutp, right.shape[1]))",
    "            cright[-right.shape[0]:, -right.shape[1]:] = right",
    "",
    "    return np.hstack([cleft, cright])",
    "",
  ].join("\n");

  const replaceRangeFailure = await replaceRangeTool.run(
    {
      path: "astropy/modeling/separable.py",
      startLine: 11,
      endLine: 19,
      content: badReplacement,
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(replaceRangeFailure.ok, false);
  assert.match(replaceRangeFailure.content, /Python boundary safety check failed/i);
  assert.match(replaceRangeFailure.content, /current function scope|local assignment/i);
  assert.equal(
    replaceRangeFailure.diagnostics?.[0]?.kind,
    "python_edit_safety_violation",
  );
  assert.match(
    String(replaceRangeFailure.diagnostics?.[0]?.reason ?? ""),
    /unresolved_replacement_names|removed_local_assignment_with_later_use|rewrote_local_assignment_cluster/,
  );

  const applyPatchFailure = await applyPatchTool.run(
    {
      path: "astropy/modeling/separable.py",
      search: [
        "            axis[i] = 1",
        "            axes.append(axis)",
        "        m = np.vstack(axes)",
        "        mat = np.zeros((noutp, model.n_inputs))",
        "        if pos == 'left':",
        "            mat[: model.n_outputs, :model.n_inputs] = m",
        "        else:",
        "            mat[-model.n_outputs:, -model.n_inputs:] = m",
        "        return mat",
      ].join("\n"),
      replace: badReplacement,
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(applyPatchFailure.ok, false);
  assert.match(applyPatchFailure.content, /Python boundary safety check failed/i);

  const safeReplaceRange = await replaceRangeTool.run(
    {
      path: "astropy/modeling/separable.py",
      startLine: 17,
      endLine: 18,
      content: [
        "        else:",
        "            mat[-model.n_outputs:, -model.n_inputs:] = m.copy()",
      ].join("\n"),
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(safeReplaceRange.ok, true);
  const next = await readFile(sourcePath, "utf8");
  assert.match(next, /m\.copy\(\)/);

  await mkdir(join(workspaceRoot, "astropy", "io", "ascii"), { recursive: true });
  const rstLikePath = join(workspaceRoot, "astropy", "io", "ascii", "rst_like.py");
  await writeFile(
    rstLikePath,
    [
      "class RST:",
      "    def __init__(self):",
      "        super().__init__(delimiter_pad=None, bookend=False)",
      "",
    ].join("\n"),
    "utf8",
  );
  const rstSignatureEdit = await replaceRangeTool.run(
    {
      path: "astropy/io/ascii/rst_like.py",
      startLine: 2,
      endLine: 3,
      content: [
        "    def __init__(self, header_rows=None):",
        "        super().__init__(delimiter_pad=None, bookend=False,",
        "                         header_rows=header_rows)",
      ].join("\n"),
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(
    rstSignatureEdit.ok,
    true,
    "adding a new function parameter and forwarding keyword arguments should not trip unresolved-name safety checks",
  );
  const rstLikeNext = await readFile(rstLikePath, "utf8");
  assert.match(rstLikeNext, /header_rows=header_rows/);

  const relativeImportPath = join(workspaceRoot, "astropy", "modeling", "relative_import.py");
  await writeFile(
    relativeImportPath,
    [
      "from .core import Model",
      "",
      "def uses_model(x):",
      "    return isinstance(x, Model)",
      "",
    ].join("\n"),
    "utf8",
  );
  const relativeImportNoOp = await replaceRangeTool.run(
    {
      path: "astropy/modeling/relative_import.py",
      startLine: 4,
      endLine: 4,
      content: "    return isinstance(x, Model)",
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(relativeImportNoOp.ok, true);

  const stringLiteralPath = join(workspaceRoot, "astropy", "modeling", "string_literal.py");
  await writeFile(
    stringLiteralPath,
    [
      "def explode():",
      "    raise ValueError(\"bad field\")",
      "",
    ].join("\n"),
    "utf8",
  );
  const stringLiteralEdit = await replaceRangeTool.run(
    {
      path: "astropy/modeling/string_literal.py",
      startLine: 2,
      endLine: 2,
      content: "    raise ValueError(\"bad data\")",
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(stringLiteralEdit.ok, true);
  const applyPatchInlineStringEdit = await applyPatchTool.run(
    {
      path: "astropy/modeling/string_literal.py",
      search: "bad data",
      replace: "good data",
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(applyPatchInlineStringEdit.ok, true);
  const stringLiteralNext = await readFile(stringLiteralPath, "utf8");
  assert.match(stringLiteralNext, /good data/);

  const prefixedStringPath = join(workspaceRoot, "astropy", "modeling", "prefixed_string.py");
  await writeFile(
    prefixedStringPath,
    [
      "def render(flag):",
      "    return flag",
      "",
    ].join("\n"),
    "utf8",
  );
  for (const content of [
    '    return f"bad field"',
    '    return r"bad field"',
    '    return b"bad field"',
  ]) {
    const prefixedStringEdit = await replaceRangeTool.run(
      {
        path: "astropy/modeling/prefixed_string.py",
        startLine: 2,
        endLine: 2,
        content,
      },
      createToolContext(workspaceRoot),
    );
    assert.equal(prefixedStringEdit.ok, true);
  }
  const fStringFailure = await replaceRangeTool.run(
    {
      path: "astropy/modeling/prefixed_string.py",
      startLine: 2,
      endLine: 2,
      content: '    return f"{missing_name}"',
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(fStringFailure.ok, false);
  assert.match(fStringFailure.content, /missing_name/);
  const fStringHashFailure = await replaceRangeTool.run(
    {
      path: "astropy/modeling/prefixed_string.py",
      startLine: 2,
      endLine: 2,
      content: '    return f"#{missing_hash}"',
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(fStringHashFailure.ok, false);
  assert.match(fStringHashFailure.content, /missing_hash/);
  for (const content of [
    '    return f"{flag!r}"',
    '    return f"{flag!s}"',
    '    return f"{flag!a}"',
  ]) {
    const fStringConversionEdit = await replaceRangeTool.run(
      {
        path: "astropy/modeling/prefixed_string.py",
        startLine: 2,
        endLine: 2,
        content,
      },
      createToolContext(workspaceRoot),
    );
    assert.equal(fStringConversionEdit.ok, true);
  }

  const multilineImportPath = join(workspaceRoot, "astropy", "modeling", "multiline_import.py");
  await writeFile(
    multilineImportPath,
    [
      "from .core import (",
      "    Model,",
      ")",
      "",
      "def uses_model(x):",
      "    return isinstance(x, Model)",
      "",
    ].join("\n"),
    "utf8",
  );
  const multilineImportNoOp = await replaceRangeTool.run(
    {
      path: "astropy/modeling/multiline_import.py",
      startLine: 6,
      endLine: 6,
      content: "    return isinstance(x, Model)",
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(multilineImportNoOp.ok, true);

  const docstringPath = join(workspaceRoot, "astropy", "modeling", "docstring_result.py");
  await writeFile(
    docstringPath,
    [
      "def build_result(x):",
      '    """',
      "    Returns",
      "    -------",
      "    result : ndarray",
      '    """',
      "    result = x + 1",
      "    result += 1",
      "    return result",
      "",
    ].join("\n"),
    "utf8",
  );
  const docstringSafeEdit = await replaceRangeTool.run(
    {
      path: "astropy/modeling/docstring_result.py",
      startLine: 7,
      endLine: 8,
      content: [
        "    result = x + 2",
        "    result += 1",
      ].join("\n"),
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(docstringSafeEdit.ok, true);

  const nestedFunctionPath = join(workspaceRoot, "astropy", "modeling", "nested_function.py");
  await writeFile(
    nestedFunctionPath,
    [
      "import numpy as np",
      "",
      "def outer(run):",
      "    def inner(values, origin):",
      "        data = np.asarray(values)",
      "        result = run(data, origin)",
      "        return result",
      "",
      "    return inner([1], 0)",
      "",
    ].join("\n"),
    "utf8",
  );
  const nestedFunctionEdit = await replaceRangeTool.run(
    {
      path: "astropy/modeling/nested_function.py",
      startLine: 5,
      endLine: 6,
      content: [
        "        data = np.asarray(values)",
        "        if data.shape[0] == 0:",
        "            result = np.zeros((0, 2))",
        "        else:",
        "            result = run(data, origin)",
      ].join("\n"),
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(nestedFunctionEdit.ok, true);
  const nestedFunctionNext = await readFile(nestedFunctionPath, "utf8");
  assert.match(nestedFunctionNext, /run\(data, origin\)/);

  const nestedComprehensionEdit = await replaceRangeTool.run(
    {
      path: "astropy/modeling/nested_function.py",
      startLine: 5,
      endLine: 9,
      content: [
        "        columns = [item.reshape((item.size, 1)) for item in values]",
        "        data = np.hstack(columns)",
        "        result = run(data, origin)",
        "        return result",
      ].join("\n"),
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(nestedComprehensionEdit.ok, true);
  const nestedComprehensionNext = await readFile(nestedFunctionPath, "utf8");
  assert.match(nestedComprehensionNext, /for item in values/);

  const shapeMatrixPath = join(workspaceRoot, "astropy", "wcs", "wcs_like.py");
  await writeFile(
    shapeMatrixPath,
    [
      "import numpy as np",
      "",
      "def _return_list_of_arrays(func, axes, origin):",
      "    axes = [np.asarray(x) for x in axes]",
      "    try:",
      "        axes = np.broadcast_arrays(*axes)",
      "    except ValueError:",
      "        raise ValueError('bad input')",
      "    xy = np.hstack([x.reshape((x.size, 1)) for x in axes])",
      "    output = func(xy, origin)",
      "    return [output[:, i] for i in range(output.shape[1])]",
      "",
    ].join("\n"),
    "utf8",
  );
  const shapeMatrixEarlyReturnFailure = await replaceRangeTool.run(
    {
      path: "astropy/wcs/wcs_like.py",
      startLine: 4,
      endLine: 4,
      content: [
        "    axes = [np.asarray(x) for x in axes]",
        "    if any(x.size == 0 for x in axes):",
        "        return [x.copy() for x in axes]",
      ].join("\n"),
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(shapeMatrixEarlyReturnFailure.ok, false);
  assert.match(shapeMatrixEarlyReturnFailure.content, /broadcast|reshape|post-processing/i);
  assert.equal(
    shapeMatrixEarlyReturnFailure.diagnostics?.[0]?.reason,
    "shape_matrix_early_return_before_postprocessing",
  );

  const shapeMatrixPostProcessingEdit = await replaceRangeTool.run(
    {
      path: "astropy/wcs/wcs_like.py",
      startLine: 10,
      endLine: 10,
      content: [
        "    if xy.shape[0] == 0:",
        "        output = np.empty((0, len(axes)))",
        "    else:",
        "        output = func(xy, origin)",
      ].join("\n"),
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(shapeMatrixPostProcessingEdit.ok, true);
  const shapeMatrixNext = await readFile(shapeMatrixPath, "utf8");
  assert.match(shapeMatrixNext, /return \[output\[:, i\]/);

  const shapeMatrixOutputPath = join(workspaceRoot, "astropy", "wcs", "wcs_output_like.py");
  await writeFile(
    shapeMatrixOutputPath,
    [
      "import numpy as np",
      "",
      "def _return_list_of_arrays(func, axes, origin):",
      "    try:",
      "        axes = np.broadcast_arrays(*axes)",
      "    except ValueError:",
      "        raise ValueError('bad input')",
      "    xy = np.hstack([x.reshape((x.size, 1)) for x in axes])",
      "    output = func(xy, origin)",
      "    return [output[:, i] for i in range(output.shape[1])]",
      "",
    ].join("\n"),
    "utf8",
  );
  const shapeMatrixOutputEarlyReturnFailure = await replaceRangeTool.run(
    {
      path: "astropy/wcs/wcs_output_like.py",
      startLine: 9,
      endLine: 9,
      content: [
        "    if xy.shape[0] == 0:",
        "        return np.zeros((0, len(axes)))",
        "    output = func(xy, origin)",
      ].join("\n"),
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(shapeMatrixOutputEarlyReturnFailure.ok, false);
  assert.match(shapeMatrixOutputEarlyReturnFailure.content, /output|post-processing/i);
  assert.equal(
    shapeMatrixOutputEarlyReturnFailure.diagnostics?.[0]?.reason,
    "shape_matrix_early_return_before_postprocessing",
  );

  const shapeMatrixHeaderPath = join(workspaceRoot, "astropy", "wcs", "wcs_header_like.py");
  await writeFile(
    shapeMatrixHeaderPath,
    [
      "import numpy as np",
      "",
      "def _return_list_of_arrays(func, axes, origin):",
      "    try:",
      "        axes = np.broadcast_arrays(*axes)",
      "    except ValueError:",
      "        raise ValueError('bad input')",
      "    xy = np.hstack([x.reshape((x.size, 1)) for x in axes])",
      "    if origin:",
      "        xy = xy.copy()",
      "    output = func(xy, origin)",
      "    if origin:",
      "        output = output.copy()",
      "    return [output[:, i] for i in range(output.shape[1])]",
      "",
    ].join("\n"),
    "utf8",
  );
  const shapeMatrixHeaderEarlyReturnFailure = await replaceRangeTool.run(
    {
      path: "astropy/wcs/wcs_header_like.py",
      startLine: 3,
      endLine: 14,
      content: [
        "def _return_list_of_arrays(func, axes, origin):",
        "    if any(x.size == 0 for x in axes):",
        "        return [x.copy() for x in axes]",
        "    try:",
        "        axes = np.broadcast_arrays(*axes)",
        "    except ValueError:",
        "        raise ValueError('bad input')",
        "    xy = np.hstack([x.reshape((x.size, 1)) for x in axes])",
        "    if origin:",
        "        xy = xy.copy()",
        "    output = func(xy, origin)",
        "    if origin:",
        "        output = output.copy()",
        "    return [output[:, i] for i in range(output.shape[1])]",
      ].join("\n"),
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(shapeMatrixHeaderEarlyReturnFailure.ok, false);
  assert.equal(
    shapeMatrixHeaderEarlyReturnFailure.diagnostics?.[0]?.reason,
    "shape_matrix_early_return_before_postprocessing",
    "an unchanged helper header should not hide the shape-matrix early-return diagnostic behind a broad-hunk boundary error",
  );

  const shapeMatrixHeaderPostProcessingEdit = await replaceRangeTool.run(
    {
      path: "astropy/wcs/wcs_header_like.py",
      startLine: 3,
      endLine: 14,
      content: [
        "def _return_list_of_arrays(func, axes, origin):",
        "    try:",
        "        axes = np.broadcast_arrays(*axes)",
        "    except ValueError:",
        "        raise ValueError('bad input')",
        "    xy = np.hstack([x.reshape((x.size, 1)) for x in axes])",
        "    if origin:",
        "        xy = xy.copy()",
        "    if xy.shape[0] == 0:",
        "        output = np.empty((0, len(axes)))",
        "    else:",
        "        output = func(xy, origin)",
        "    if origin:",
        "        output = output.copy()",
        "    return [output[:, i] for i in range(output.shape[1])]",
      ].join("\n"),
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(
    shapeMatrixHeaderPostProcessingEdit.ok,
    true,
    "an unchanged helper header should be allowed when the replacement preserves the output post-processing path and does not cross sibling definitions",
  );

  const stringUsePath = join(workspaceRoot, "astropy", "modeling", "string_use.py");
  await writeFile(
    stringUsePath,
    [
      "def format_value():",
      "    result = 1",
      '    return "result"',
      "",
    ].join("\n"),
    "utf8",
  );
  const stringUseEdit = await replaceRangeTool.run(
    {
      path: "astropy/modeling/string_use.py",
      startLine: 2,
      endLine: 3,
      content: '    return "result"',
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(stringUseEdit.ok, true);

  const controlFlowPath = join(workspaceRoot, "astropy", "modeling", "control_flow.py");
  await writeFile(
    controlFlowPath,
    [
      "def render(flag, value):",
      "    if flag:",
      "        return value",
      "    else:",
      "        return value + 1",
      "",
    ].join("\n"),
    "utf8",
  );
  const controlFlowFailure = await replaceRangeTool.run(
    {
      path: "astropy/modeling/control_flow.py",
      startLine: 2,
      endLine: 3,
      content: [
        "    else:",
        "        return value + 2",
      ].join("\n"),
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(controlFlowFailure.ok, false);
  assert.match(controlFlowFailure.content, /Python boundary safety check failed/i);
  assert.match(controlFlowFailure.content, /syntax|control-flow|indent/i);
  assert.equal(
    controlFlowFailure.diagnostics?.[0]?.kind,
    "python_edit_safety_violation",
  );
  assert.equal(
    controlFlowFailure.diagnostics?.[0]?.reason,
    "introduced_python_syntax_error",
  );

  const writeFileNewPath = join(workspaceRoot, "astropy", "modeling", "new_impl.py");
  const writeFileNewFailure = await writeFileTool.run(
    {
      path: "astropy/modeling/new_impl.py",
      content: [
        "def render(flag):",
        "    else:",
        "        return flag",
        "",
      ].join("\n"),
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(writeFileNewFailure.ok, false);
  assert.match(writeFileNewFailure.content, /syntax preflight|syntax error/i);
  assert.equal(
    writeFileNewFailure.diagnostics?.[0]?.reason,
    "introduced_python_syntax_error",
  );
  const writeFileNewExists = await readFile(writeFileNewPath, "utf8").catch(() => null);
  assert.equal(writeFileNewExists, null);

  const writeFileOverwritePath = join(workspaceRoot, "astropy", "modeling", "overwrite_impl.py");
  await writeFile(
    writeFileOverwritePath,
    [
      "def existing(value):",
      "    return value",
      "",
    ].join("\n"),
    "utf8",
  );
  const writeFileOverwriteFailure = await writeFileTool.run(
    {
      path: "astropy/modeling/overwrite_impl.py",
      content: [
        "def existing(value):",
        "    return value + 1",
        "",
      ].join("\n"),
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(writeFileOverwriteFailure.ok, false);
  assert.match(writeFileOverwriteFailure.content, /write_file is unsafe|replace_range|apply_patch/i);
  assert.equal(
    writeFileOverwriteFailure.diagnostics?.[0]?.reason,
    "unsafe_existing_python_full_write",
  );

  const replaceAllPath = join(workspaceRoot, "astropy", "modeling", "replace_all.py");
  await writeFile(
    replaceAllPath,
    [
      "# MARK",
      "from .core import Model",
      "",
      "def render():",
      "    # MARK",
      "    return 1",
      "",
    ].join("\n"),
    "utf8",
  );
  const replaceAllFailure = await applyPatchTool.run(
    {
      path: "astropy/modeling/replace_all.py",
      search: "# MARK",
      replace: "cright = right",
      replaceAll: true,
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(replaceAllFailure.ok, false);
  assert.match(replaceAllFailure.content, /Python boundary safety check failed/i);

  await mkdir(join(workspaceRoot, "astropy", "modeling", "tests"), { recursive: true });
  const testFilePath = join(workspaceRoot, "astropy", "modeling", "tests", "test_guard.py");
  await writeFile(
    testFilePath,
    [
      "def test_guard():",
      "    assert True",
      "",
    ].join("\n"),
    "utf8",
  );
  const testReplaceRangeSyntaxFailure = await replaceRangeTool.run(
    {
      path: "astropy/modeling/tests/test_guard.py",
      startLine: 2,
      endLine: 2,
      content: "    else:",
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(testReplaceRangeSyntaxFailure.ok, false);
  assert.equal(
    testReplaceRangeSyntaxFailure.diagnostics?.[0]?.reason,
    "introduced_python_syntax_error",
  );

  const testApplyPatchSyntaxFailure = await applyPatchTool.run(
    {
      path: "astropy/modeling/tests/test_guard.py",
      search: "assert True",
      replace: "else:",
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(testApplyPatchSyntaxFailure.ok, false);
  assert.equal(
    testApplyPatchSyntaxFailure.diagnostics?.[0]?.reason,
    "introduced_python_syntax_error",
  );

  const testWriteFileOverwriteSyntaxFailure = await writeFileTool.run(
    {
      path: "astropy/modeling/tests/test_guard.py",
      content: [
        "def test_guard():",
        "    else:",
        "",
      ].join("\n"),
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(testWriteFileOverwriteSyntaxFailure.ok, false);
  assert.equal(
    testWriteFileOverwriteSyntaxFailure.diagnostics?.[0]?.reason,
    "introduced_python_syntax_error",
  );

  const newTestWriteSyntaxFailure = await writeFileTool.run(
    {
      path: "astropy/modeling/tests/test_new_guard.py",
      content: [
        "def test_new_guard():",
        "    else:",
        "",
      ].join("\n"),
    },
    createToolContext(workspaceRoot),
  );
  assert.equal(newTestWriteSyntaxFailure.ok, false);
  assert.equal(
    newTestWriteSyntaxFailure.diagnostics?.[0]?.reason,
    "introduced_python_syntax_error",
  );

  await rm(workspaceRoot, { recursive: true, force: true });
  console.log("Python edit safety smoke passed.");
}

function createToolContext(workspaceRoot: string) {
  const fail = async (): Promise<never> => {
    throw new Error("repository context should not be used in this smoke");
  };

  return {
    workspaceRoot,
    approvalMode: "always" as const,
    role: "single-agent" as const,
    runId: "python-edit-safety-smoke",
    repositoryContext: {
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
    },
  };
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
