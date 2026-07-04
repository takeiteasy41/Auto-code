import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { createWorkspaceRepositoryContext } from "./workspaceRepositoryContext.js";
import { InMemoryRepositoryKnowledgeStore } from "./inMemoryRepositoryKnowledgeStore.js";
import type {
  PersistRepositoryKnowledgeRequest,
  RepositoryKnowledgeSnapshot,
} from "./repositoryKnowledgeTypes.js";
import type {
  RepoSummary,
  RepositoryProjectFactSource,
  RepositoryProjectFamily,
  RepositoryProjectModel,
} from "./types.js";

type ExpectedWorkspaceProject = {
  family: RepositoryProjectFamily;
  root: string;
  rootSource: RepositoryProjectFactSource;
  factSources: readonly RepositoryProjectFactSource[];
  minFileCount: number;
};

type WorkspaceFocusPathAssertion = {
  path: string;
  expectedRoot: string;
  expectedFamily: RepositoryProjectFamily;
  expectedRootSource: RepositoryProjectFactSource;
};

type RealWorkspaceSmokeCase = {
  id: string;
  workspaceRoot: string;
  expectedProject: ExpectedWorkspaceProject;
  focusPaths: readonly WorkspaceFocusPathAssertion[];
  minTotalFiles: number;
  optional?: boolean;
};

async function main(): Promise<void> {
  const optionalReferenceWorkspaceRoot =
    process.env.AUTO_CODE_OPTIONAL_REAL_WORKSPACE ??
    resolve(process.cwd(), "..", "external-reference-workspace");

  const smokeCases: RealWorkspaceSmokeCase[] = [
    {
      id: "current-auto-code-workspace",
      workspaceRoot: process.cwd(),
      expectedProject: {
        family: "js-ts",
        root: ".",
        rootSource: "manifest",
        factSources: ["manifest", "config", "lockfile"],
        minFileCount: 150,
      },
      focusPaths: [
        {
          path: "package.json",
          expectedRoot: ".",
          expectedFamily: "js-ts",
          expectedRootSource: "manifest",
        },
        {
          path: "src/index.ts",
          expectedRoot: ".",
          expectedFamily: "js-ts",
          expectedRootSource: "manifest",
        },
        {
          path: "src/repo/repositoryProjectDetection.ts",
          expectedRoot: ".",
          expectedFamily: "js-ts",
          expectedRootSource: "manifest",
        },
      ],
      minTotalFiles: 150,
    },
    {
      id: "local-reference-rootless-js-ts-workspace",
      workspaceRoot: optionalReferenceWorkspaceRoot,
      expectedProject: {
        family: "js-ts",
        root: ".",
        rootSource: "synthetic-source-markers",
        factSources: ["synthetic-source-markers"],
        minFileCount: 1000,
      },
      focusPaths: [
        {
          path: "src/Tool.ts",
          expectedRoot: ".",
          expectedFamily: "js-ts",
          expectedRootSource: "synthetic-source-markers",
        },
        {
          path: "src/tasks.ts",
          expectedRoot: ".",
          expectedFamily: "js-ts",
          expectedRootSource: "synthetic-source-markers",
        },
        {
          path: "src/screens/REPL.tsx",
          expectedRoot: ".",
          expectedFamily: "js-ts",
          expectedRootSource: "synthetic-source-markers",
        },
      ],
      minTotalFiles: 1000,
      optional: true,
    },
  ];

  let executedCount = 0;
  for (const smokeCase of smokeCases) {
    if (smokeCase.optional && !(await pathExists(smokeCase.workspaceRoot))) {
      console.log(`${smokeCase.id}: skipped | workspace not found`);
      continue;
    }

    await runRealWorkspaceSmokeCase(smokeCase);
    executedCount += 1;
  }

  assert(executedCount > 0, "no real workspace smoke cases executed");
  console.log(`P3-H1 real-workspace project-model smoke passed for ${executedCount} workspaces.`);
}

async function runRealWorkspaceSmokeCase(
  smokeCase: RealWorkspaceSmokeCase,
): Promise<void> {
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

  assert(
    cachedSummary.totalFiles >= smokeCase.minTotalFiles,
    `${smokeCase.id}: expected at least ${smokeCase.minTotalFiles} files, got ${cachedSummary.totalFiles}`,
  );
  assertProjectIdentityListEqual(refreshedSummary, cachedSummary, smokeCase.id);

  const project = assertWorkspaceProject(
    cachedSummary,
    smokeCase.expectedProject,
    smokeCase.id,
  );
  for (const focusPath of smokeCase.focusPaths) {
    await assertFocusPathProject(cachedContext, focusPath, smokeCase.id);
  }

  assertEqual(
    knowledgeStore.writeCount,
    1,
    `${smokeCase.id}: project-model smoke should not force extra knowledge snapshot writes`,
  );
  assert(
    knowledgeStore.readCount >= 1,
    `${smokeCase.id}: cached project-model smoke did not read the in-memory snapshot`,
  );

  console.log(
    [
      `${smokeCase.id}: ok`,
      `totalFiles=${cachedSummary.totalFiles}`,
      `projects=${cachedSummary.projects.length}`,
      `primary=${project.family}:${project.root}:${project.rootSource}`,
      `focusPaths=${smokeCase.focusPaths.length}`,
      `snapshotWrites=${knowledgeStore.writeCount}`,
    ].join(" | "),
  );
}

function assertWorkspaceProject(
  summary: RepoSummary,
  expectedProject: ExpectedWorkspaceProject,
  label: string,
): RepositoryProjectModel {
  const project = summary.projects.find(
    (candidate) =>
      candidate.family === expectedProject.family &&
      candidate.root === expectedProject.root,
  );
  assert(project, `${label}: missing expected project`);
  assertEqual(project.rootSource, expectedProject.rootSource, `${label}: rootSource`);
  assert(
    project.fileCount >= expectedProject.minFileCount,
    `${label}: expected project fileCount >= ${expectedProject.minFileCount}, got ${project.fileCount}`,
  );
  for (const factSource of expectedProject.factSources) {
    assert(
      project.factSources.includes(factSource),
      `${label}: missing fact source ${factSource}`,
    );
  }
  return project;
}

async function assertFocusPathProject(
  context: ReturnType<typeof createWorkspaceRepositoryContext>,
  focusPath: WorkspaceFocusPathAssertion,
  label: string,
): Promise<void> {
  const projectSignals = await context.getProjectSignals({
    path: focusPath.path,
    primaryOnly: true,
  });
  assertEqual(
    projectSignals.primaryProject?.root ?? null,
    focusPath.expectedRoot,
    `${label}: primary root for ${focusPath.path}`,
  );
  assertEqual(
    projectSignals.primaryProject?.family ?? null,
    focusPath.expectedFamily,
    `${label}: primary family for ${focusPath.path}`,
  );
  assertEqual(
    projectSignals.primaryProject?.rootSource ?? null,
    focusPath.expectedRootSource,
    `${label}: primary rootSource for ${focusPath.path}`,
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

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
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
