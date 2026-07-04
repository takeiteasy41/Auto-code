import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { RepositoryContextReader } from "../repo/repositoryContextReader.js";
import type { TaskPlan, VerificationCommand, VerificationPlan, VerifyMode } from "./taskRunOutput.js";
import { extractWorkspacePathCandidatesFromText } from "./taskRunOutput.js";

export type BuildVerificationPlanRequest = {
  workspaceRoot: string;
  task: string;
  verifyMode: VerifyMode;
  focusPath?: string;
  taskPlan?: TaskPlan | null;
  repositoryContext: RepositoryContextReader;
};

export async function buildVerificationPlan(
  request: BuildVerificationPlanRequest,
): Promise<VerificationPlan> {
  if (request.verifyMode === "off") {
    return {
      mode: "off",
      blocking: false,
      summary: "Verification is disabled for this run.",
      targetFiles: [],
      selectedCommand: null,
      commands: [],
    };
  }

  const sweBenchTestHintCommands = buildSweBenchTestHintVerificationCommands(
    request.task,
  );
  if (sweBenchTestHintCommands.length > 0) {
    return createVerificationPlanFromCommands({
      mode: request.verifyMode,
      commands: sweBenchTestHintCommands,
      summary:
        "Using focused SWE-bench test hints inferred from the task text.",
    });
  }

  const explicitCommand = extractExplicitVerificationCommand(request.task);
  if (explicitCommand) {
    const explicitCommandTargetFiles = await resolveExistingWorkspaceTargetFiles(
      request.workspaceRoot,
      request.task,
    );
    return createVerificationPlan({
      mode: request.verifyMode,
      command: {
        ...explicitCommand,
        targetFiles: explicitCommandTargetFiles,
      },
      summary: `Using the explicit verification command from the task: ${explicitCommand.command}`,
    });
  }

  const explicitTargetCommand = await buildExplicitTargetVerificationCommand({
    workspaceRoot: request.workspaceRoot,
    task: request.task,
  });
  if (explicitTargetCommand) {
    return createVerificationPlan({
      mode: request.verifyMode,
      command: explicitTargetCommand,
      summary:
        "Using an explicit verification target inferred from the task text.",
    });
  }

  const projectScriptCommand = await buildProjectScriptVerificationCommand({
    workspaceRoot: request.workspaceRoot,
    focusPath: request.focusPath,
    taskPlan: request.taskPlan ?? null,
    repositoryContext: request.repositoryContext,
  });
  if (projectScriptCommand) {
    return createVerificationPlan({
      mode: request.verifyMode,
      command: projectScriptCommand,
      summary:
        "Using the smallest project-level verification command inferred from repository context.",
    });
  }

  const fallbackCommand = await buildFallbackVerificationCommand(
    request.workspaceRoot,
  );
  if (fallbackCommand) {
    return createVerificationPlan({
      mode: request.verifyMode,
      command: fallbackCommand,
      summary: "Using a minimal fallback verification command.",
    });
  }

  return {
    mode: request.verifyMode,
    blocking: request.verifyMode === "required",
    summary:
      request.verifyMode === "required"
        ? "Verification is required, but no executable verification target was found."
        : "No executable verification target was found for this run.",
    targetFiles: request.taskPlan?.verificationTargets ?? [],
    selectedCommand: null,
    commands: [],
  };
}

export function formatVerificationPlanForPrompt(
  plan: VerificationPlan | null | undefined,
): string {
  if (!plan) {
    return "(none)";
  }

  if (plan.mode === "off") {
    return "Verification mode is off.";
  }

  const commandLines =
    plan.commands.length > 0
      ? plan.commands.map((command) =>
          `- ${command.command} | ${command.source} | ${command.reason}`
        )
      : ["- No command available."];

  return [
    `Mode: ${plan.mode}`,
    `Blocking: ${plan.blocking ? "yes" : "no"}`,
    `Summary: ${plan.summary}`,
    `Target files: ${plan.targetFiles.join(", ") || "(none)"}`,
    "Candidate commands:",
    ...commandLines,
  ].join("\n");
}

function createVerificationPlan(params: {
  mode: VerifyMode;
  command: VerificationCommand;
  summary: string;
}): VerificationPlan {
  return {
    mode: params.mode,
    blocking: params.mode === "required",
    summary: params.summary,
    targetFiles: params.command.targetFiles,
    selectedCommand: params.command,
    commands: [params.command],
  };
}

function createVerificationPlanFromCommands(params: {
  mode: VerifyMode;
  commands: readonly VerificationCommand[];
  summary: string;
}): VerificationPlan {
  return {
    mode: params.mode,
    blocking: params.mode === "required",
    summary: params.summary,
    targetFiles: dedupeStrings(
      params.commands.flatMap((command) => command.targetFiles),
    ),
    selectedCommand: params.commands[0] ?? null,
    commands: dedupeVerificationCommands(params.commands),
  };
}

function extractExplicitVerificationCommand(
  task: string,
): VerificationCommand | null {
  const pytestArgPattern =
    String.raw`(?:--[\w-]+(?:=(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"';,]+))?|-[A-Za-z0-9][\w-]*(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"';,]+))?|(?:[\w.-]+[\\/])+[\w.-]+(?:\.py)?(?:::[\w.\-\[\]=]+)*|[\w.-]+\.py(?:::[\w.\-\[\]=]+)*|[\w.-]+::[\w.\-\[\]=]+|tests?(?:[\\/][\w.-]+)*(?:::[\w.\-\[\]=]+)*)`;
  const patterns = [
    /\b(npm\.cmd\s+test(?:\s+--\s+.+)?)/i,
    /\b(npm\s+test(?:\s+--\s+.+)?)/i,
    /\b(npm\.cmd\s+run\s+[A-Za-z0-9:_-]+)/i,
    /\b(npm\s+run\s+[A-Za-z0-9:_-]+)/i,
    /\b(pnpm\s+test(?:\s+--\s+.+)?)/i,
    /\b(pnpm\s+run\s+[A-Za-z0-9:_-]+)/i,
    /\b(yarn\s+test(?:\s+.+)?)/i,
    /\b(yarn\s+[A-Za-z0-9:_-]+)/i,
    /\b(node\s+--test(?:\s+\S.+)?)/i,
    new RegExp(
      String.raw`\b((?:python(?:\.exe)?|py)\s+-m\s+pytest(?:\s+${pytestArgPattern})*)(?=$|[\r\n.;,])`,
      "i",
    ),
    new RegExp(
      String.raw`\b(pytest(?:\s+${pytestArgPattern})*)(?=$|[\r\n.;,])`,
      "i",
    ),
    /\b(cargo\s+test(?:\s+\S.+)?)/i,
    /\b(go\s+test(?:\s+\S.+)?)/i,
    /\b(mvn\s+test(?:\s+\S.+)?)/i,
    /\b(gradle\s+test(?:\s+\S.+)?)/i,
  ] as const;

  for (const pattern of patterns) {
    const match = task.match(pattern);
    if (!match?.[1]) {
      continue;
    }

    return {
      command: match[1].trim(),
      reason: "The user explicitly named this verification command in the task.",
      source: "explicit-command",
      targetFiles: extractWorkspacePathCandidatesFromText(task),
    };
  }

  return null;
}

function buildSweBenchTestHintVerificationCommands(
  task: string,
): readonly VerificationCommand[] {
  const hintGroups = extractSweBenchTestHints(task);
  const failCommands = buildPytestCommandsFromHints({
    hints: hintGroups.failToPass.length > 0
      ? hintGroups.failToPass
      : hintGroups.unscoped,
    reason:
      "The task includes SWE-bench fail-to-pass test hints, so run these focused target tests first.",
  });
  const passCommands = buildPytestCommandsFromHints({
    hints: hintGroups.passToPass,
    reason:
      "The task includes SWE-bench pass-to-pass regression hints; run these after target tests when practical.",
  });

  return dedupeVerificationCommands([...failCommands, ...passCommands]);
}

type SweBenchHintGroup = "fail-to-pass" | "pass-to-pass" | "unscoped";

function extractSweBenchTestHints(task: string): {
  failToPass: readonly string[];
  passToPass: readonly string[];
  unscoped: readonly string[];
} {
  const failToPass: string[] = [];
  const passToPass: string[] = [];
  const unscoped: string[] = [];
  let activeGroup: SweBenchHintGroup = "unscoped";

  for (const line of task.split(/\r?\n/)) {
    const normalizedLine = line.trim();
    if (!normalizedLine) {
      continue;
    }

    const lineGroup = classifySweBenchHintSection(normalizedLine);
    if (lineGroup) {
      activeGroup = lineGroup;
    }

    const hints = extractTestHintsFromLine(normalizedLine);
    if (hints.length === 0) {
      continue;
    }

    switch (lineGroup ?? activeGroup) {
      case "fail-to-pass":
        failToPass.push(...hints);
        break;
      case "pass-to-pass":
        passToPass.push(...hints);
        break;
      case "unscoped":
        unscoped.push(...hints);
        break;
    }
  }

  return {
    failToPass: dedupeStrings(failToPass),
    passToPass: dedupeStrings(passToPass),
    unscoped: dedupeStrings(unscoped),
  };
}

function classifySweBenchHintSection(
  line: string,
): SweBenchHintGroup | null {
  if (/\b(?:fail[-_\s]?to[-_\s]?pass|FAIL_TO_PASS)\b/i.test(line)) {
    return "fail-to-pass";
  }

  if (/\b(?:pass[-_\s]?to[-_\s]?pass|PASS_TO_PASS|regression hints?)\b/i
    .test(line)) {
    return "pass-to-pass";
  }

  return null;
}

function extractTestHintsFromLine(line: string): readonly string[] {
  return dedupeStrings([
    ...extractPytestNodeIdHints(line),
    ...extractUnittestStyleHints(line),
  ]);
}

function extractPytestNodeIdHints(line: string): readonly string[] {
  const hints: string[] = [];
  const pattern =
    /(?:^|[\s"'`-])((?:[\w.-]+\/)*[\w.-]+\.py(?:::[A-Za-z_][\w]*(?:\[[^\]\r\n]+\])?)+)(?=$|[\s"'`,;])/g;
  for (const match of line.matchAll(pattern)) {
    if (match[1]) {
      hints.push(match[1].replace(/\\/g, "/"));
    }
  }

  return hints;
}

function extractUnittestStyleHints(line: string): readonly string[] {
  const hints: string[] = [];
  const pattern =
    /\b(test[\w_]+)\s+\(([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+)\)/g;
  for (const match of line.matchAll(pattern)) {
    if (match[1] && match[2]) {
      hints.push(`${match[1]} (${match[2]})`);
    }
  }

  return hints;
}

function buildPytestCommandsFromHints(params: {
  hints: readonly string[];
  reason: string;
}): readonly VerificationCommand[] {
  if (params.hints.length === 0) {
    return [];
  }

  const nodeIds: string[] = [];
  const fileKeywordMap = new Map<string, string[]>();

  for (const hint of params.hints) {
    const normalized = normalizeTestHint(hint);
    if (!normalized) {
      continue;
    }

    if (normalized.kind === "nodeid") {
      nodeIds.push(normalized.nodeId);
      continue;
    }

    const existingNames = fileKeywordMap.get(normalized.filePath) ?? [];
    if (!existingNames.includes(normalized.testName)) {
      existingNames.push(normalized.testName);
    }
    fileKeywordMap.set(normalized.filePath, existingNames);
  }

  const commands: VerificationCommand[] = [];
  if (nodeIds.length > 0) {
    const dedupedNodeIds = dedupeStrings(nodeIds);
    commands.push({
      command: `python -m pytest -xvs ${dedupedNodeIds.join(" ")}`,
      reason: params.reason,
      source: "test-hint",
      targetFiles: dedupeStrings(dedupedNodeIds.map(extractPytestNodeIdFilePath)),
    });
  }

  for (const [filePath, testNames] of fileKeywordMap.entries()) {
    commands.push({
      command:
        `python -m pytest -xvs ${filePath} -k "${testNames.join(" or ")}"`,
      reason: params.reason,
      source: "test-hint",
      targetFiles: [filePath],
    });
  }

  return dedupeVerificationCommands(commands);
}

type NormalizedTestHint =
  | { kind: "nodeid"; nodeId: string }
  | { kind: "file-keyword"; filePath: string; testName: string };

function normalizeTestHint(hint: string): NormalizedTestHint | null {
  const text = hint.trim().replace(/\\/g, "/");
  if (!text) {
    return null;
  }

  if (/\.py::/.test(text)) {
    return {
      kind: "nodeid",
      nodeId: text,
    };
  }

  const unittestMatch =
    text.match(/^(test[\w_]+)\s+\(([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+)\)$/);
  if (!unittestMatch?.[1] || !unittestMatch[2]) {
    return null;
  }

  const modulePathParts = unittestMatch[2].split(".");
  modulePathParts.pop();
  const filePath = `tests/${modulePathParts.join("/")}.py`;
  return {
    kind: "file-keyword",
    filePath,
    testName: unittestMatch[1],
  };
}

function extractPytestNodeIdFilePath(nodeId: string): string {
  return nodeId.split("::")[0] ?? nodeId;
}

function dedupeVerificationCommands(
  commands: readonly VerificationCommand[],
): readonly VerificationCommand[] {
  const seen = new Set<string>();
  const deduped: VerificationCommand[] = [];

  for (const command of commands) {
    const key = command.command.trim();
    if (!key || seen.has(key)) {
      continue;
    }

    seen.add(key);
    deduped.push(command);
  }

  return deduped;
}

async function buildExplicitTargetVerificationCommand(params: {
  workspaceRoot: string;
  task: string;
}): Promise<VerificationCommand | null> {
  const existingCandidatePaths: string[] = [];

  for (const candidatePath of extractWorkspacePathCandidatesFromText(params.task)) {
    if (!await workspaceFileExists(params.workspaceRoot, candidatePath)) {
      continue;
    }

    existingCandidatePaths.push(candidatePath);
  }

  const pythonHelpTargets = existingCandidatePaths.filter((candidatePath) =>
    /\.py$/i.test(candidatePath),
  );
  if (pythonHelpTargets.length > 0 && taskMentionsHelpFlag(params.task)) {
    return {
      command: buildPythonHelpVerificationCommand(pythonHelpTargets),
      reason:
        "The task explicitly targets Python scripts and names --help behavior, so verify the scripts through their help entrypoints first.",
      source: "explicit-target",
      targetFiles: pythonHelpTargets,
    };
  }

  for (const candidatePath of existingCandidatePaths) {
    if (!isLikelyVerificationTargetPath(candidatePath)) {
      continue;
    }

    if (/\.(?:test|spec)\.(?:js|cjs|mjs)$/i.test(candidatePath)) {
      return {
        command: `node --test ${candidatePath}`,
        reason:
          "The task explicitly referenced a JavaScript test file, so verify against that file first.",
        source: "explicit-target",
        targetFiles: [candidatePath],
      };
    }
  }

  return null;
}

function taskMentionsHelpFlag(task: string): boolean {
  return /(^|\s)--help\b|(^|\s)-h\b/i.test(task);
}

function buildPythonHelpVerificationCommand(
  targetFiles: readonly string[],
): string {
  if (targetFiles.length === 1) {
    return `python ${quotePowerShellArg(targetFiles[0])} --help`;
  }

  const script = targetFiles
    .map((targetFile, index) => {
      const command = `python ${quotePowerShellArg(targetFile)} --help`;
      return index < targetFiles.length - 1
        ? `${command}; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }`
        : `${command}; exit $LASTEXITCODE`;
    })
    .join("; ");

  return `powershell -Command "${script}"`;
}

function quotePowerShellArg(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

async function buildProjectScriptVerificationCommand(params: {
  workspaceRoot: string;
  focusPath?: string;
  taskPlan: TaskPlan | null;
  repositoryContext: RepositoryContextReader;
}): Promise<VerificationCommand | null> {
  const candidateRoots = await collectCandidateProjectRoots(params);

  for (const root of candidateRoots) {
    const command = await loadProjectRootVerificationCommand(
      params.workspaceRoot,
      root,
    );
    if (command) {
      return command;
    }
  }

  return null;
}

async function collectCandidateProjectRoots(params: {
  workspaceRoot: string;
  focusPath?: string;
  taskPlan: TaskPlan | null;
  repositoryContext: RepositoryContextReader;
}): Promise<readonly string[]> {
  const roots = new Set<string>();
  const taskPaths = [
    ...(params.taskPlan?.targetFiles ?? []),
    ...(params.taskPlan?.verificationTargets ?? []),
  ];

  for (const path of taskPaths) {
    const projectSignals = await params.repositoryContext.getProjectSignals({
      path,
      primaryOnly: true,
    });
    if (projectSignals.primaryProject?.root) {
      roots.add(projectSignals.primaryProject.root);
    }
  }

  if (params.focusPath) {
    const focusProjectSignals = await params.repositoryContext.getProjectSignals({
      path: params.focusPath,
      primaryOnly: true,
    });
    if (focusProjectSignals.primaryProject?.root) {
      roots.add(focusProjectSignals.primaryProject.root);
    }

    const impactReport = await params.repositoryContext.getImpactReport({
      path: params.focusPath,
      projectLimit: 4,
      limit: 6,
    });
    for (const project of impactReport.projects) {
      roots.add(project.root);
    }
  }

  roots.add(".");
  return [...roots];
}

async function loadProjectRootVerificationCommand(
  workspaceRoot: string,
  root: string,
): Promise<VerificationCommand | null> {
  const projectRoot = root === "." ? workspaceRoot : join(workspaceRoot, root);
  const packageJsonPath = join(projectRoot, "package.json");
  const packageJson = await loadJsonFile(packageJsonPath);
  if (packageJson && typeof packageJson === "object") {
    const scripts = (packageJson as { scripts?: Record<string, unknown> }).scripts;
    if (scripts && typeof scripts === "object") {
      if (typeof scripts.test === "string") {
        return {
          command:
            root === "."
              ? "npm.cmd test"
              : `npm.cmd --prefix ${root} test`,
          reason: `Detected a test script in ${root === "." ? "workspace" : root}/package.json.`,
          source: "project-script",
          targetFiles: [],
        };
      }
      if (typeof scripts.check === "string") {
        return {
          command:
            root === "."
              ? "npm.cmd run check"
              : `npm.cmd --prefix ${root} run check`,
          reason: `Detected a check script in ${root === "." ? "workspace" : root}/package.json.`,
          source: "project-script",
          targetFiles: [],
        };
      }
      if (typeof scripts.build === "string") {
        return {
          command:
            root === "."
              ? "npm.cmd run build"
              : `npm.cmd --prefix ${root} run build`,
          reason: `Detected a build script in ${root === "." ? "workspace" : root}/package.json.`,
          source: "project-script",
          targetFiles: [],
        };
      }
    }
  }

  if (await fileExists(join(projectRoot, "Cargo.toml"))) {
    return {
      command: root === "." ? "cargo test" : `cargo test --manifest-path ${root}/Cargo.toml`,
      reason: "Detected a Cargo workspace or package manifest.",
      source: "project-script",
      targetFiles: [],
    };
  }

  if (await fileExists(join(projectRoot, "go.mod"))) {
    return {
      command: root === "." ? "go test ./..." : `go test ./${root}/...`,
      reason: "Detected a Go module manifest.",
      source: "project-script",
      targetFiles: [],
    };
  }

  if (await fileExists(join(projectRoot, "pom.xml"))) {
    return {
      command: root === "." ? "mvn test" : `mvn -f ${root}/pom.xml test`,
      reason: "Detected a Maven project manifest.",
      source: "project-script",
      targetFiles: [],
    };
  }

  if (
    await fileExists(join(projectRoot, "build.gradle")) ||
    await fileExists(join(projectRoot, "build.gradle.kts"))
  ) {
    return {
      command: root === "." ? "gradle test" : `gradle -p ${root} test`,
      reason: "Detected a Gradle project manifest.",
      source: "project-script",
      targetFiles: [],
    };
  }

  if (
    await fileExists(join(projectRoot, "pyproject.toml")) ||
    await fileExists(join(projectRoot, "pytest.ini"))
  ) {
    return {
      command: root === "." ? "python -m pytest" : `python -m pytest ${root}`,
      reason: "Detected a Python project or pytest configuration.",
      source: "project-script",
      targetFiles: [],
    };
  }

  return null;
}

async function buildFallbackVerificationCommand(
  workspaceRoot: string,
): Promise<VerificationCommand | null> {
  const workspacePackageJson = await loadJsonFile(join(workspaceRoot, "package.json"));
  if (workspacePackageJson && typeof workspacePackageJson === "object") {
    const scripts = (workspacePackageJson as { scripts?: Record<string, unknown> }).scripts;
    if (scripts && typeof scripts.test === "string") {
      return {
        command: "npm.cmd test",
        reason: "Fallback to the workspace test script.",
        source: "fallback",
        targetFiles: [],
      };
    }
  }

  return null;
}

async function resolveExistingWorkspaceTargetFiles(
  workspaceRoot: string,
  task: string,
): Promise<readonly string[]> {
  const existingPaths: string[] = [];

  for (const candidatePath of extractWorkspacePathCandidatesFromText(task)) {
    const normalizedPath = candidatePath.replace(/\\/g, "/");
    if (!await workspaceFileExists(workspaceRoot, normalizedPath)) {
      continue;
    }

    existingPaths.push(normalizedPath);
  }

  return preferVerificationTargetFiles(existingPaths);
}

function preferVerificationTargetFiles(
  paths: readonly string[],
): readonly string[] {
  const verificationTargetFiles = paths.filter(isLikelyVerificationTargetPath);
  return verificationTargetFiles.length > 0
    ? dedupeStrings(verificationTargetFiles)
    : dedupeStrings(paths);
}

async function loadJsonFile(path: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return null;
    }

    return null;
  }
}

async function workspaceFileExists(
  workspaceRoot: string,
  relativePath: string,
): Promise<boolean> {
  return fileExists(join(workspaceRoot, relativePath));
}

async function fileExists(path: string): Promise<boolean> {
  try {
    const stats = await stat(path);
    return stats.isFile();
  } catch {
    return false;
  }
}

function isLikelyVerificationTargetPath(path: string): boolean {
  return /(?:^|\/)(?:test|tests|spec|specs)\b|(?:^|\/).+\.(?:test|spec)\.[^.]+$/i
    .test(path);
}

function dedupeStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}
