import { basename } from "node:path";
import type { FileEntry } from "./types.js";

const GO_MODULE_PATH_LOCAL_PACKAGE_MARKERS = new Set(["cmd", "internal", "pkg"]);

export async function loadGoModulePathForRoot(params: {
  root: string;
  files: readonly FileEntry[];
  loadContent: (file: FileEntry) => Promise<string | null>;
  cache: Map<string, Promise<string | null>>;
}): Promise<string | null> {
  const cached = params.cache.get(params.root);
  if (cached) {
    return cached;
  }

  const modulePathPromise = inferGoModulePathForRoot(params);
  params.cache.set(params.root, modulePathPromise);
  return modulePathPromise;
}

async function inferGoModulePathForRoot(params: {
  root: string;
  files: readonly FileEntry[];
  loadContent: (file: FileEntry) => Promise<string | null>;
}): Promise<string | null> {
  const goFiles = params.files.filter(
    (file) => file.path.endsWith(".go") && isFileWithinGoRoot(file.path, params.root),
  );
  if (goFiles.length === 0) {
    return null;
  }

  const goModPath = params.root === "." ? "go.mod" : `${params.root}/go.mod`;
  const goModFile = params.files.find((file) => file.path === goModPath) ?? null;
  if (goModFile) {
    const goModContent = await params.loadContent(goModFile);
    const declaredModulePath = parseGoModulePath(goModContent);
    if (declaredModulePath) {
      return declaredModulePath;
    }
  }

  const goFilePaths = new Set(goFiles.map((file) => file.path));
  const candidateScores = new Map<string, number>();
  for (const file of goFiles) {
    const content = await params.loadContent(file);
    if (!content) {
      continue;
    }

    for (const importSpecifier of collectGoImportSpecifiers(content)) {
      if (looksLikeLocalGoImportSpecifier(importSpecifier)) {
        continue;
      }

      for (const localTargetCandidate of collectGoImportTargetCandidatesForRoot(
        params.root,
        importSpecifier,
      )) {
        if (!hasGoImportTargetUnderRoot(params.root, localTargetCandidate, goFilePaths)) {
          continue;
        }

        const modulePathCandidate = deriveGoModulePathCandidate(
          importSpecifier,
          localTargetCandidate,
        );
        if (
          !modulePathCandidate ||
          looksLikeLocalGoImportSpecifier(modulePathCandidate)
        ) {
          continue;
        }

        candidateScores.set(
          modulePathCandidate,
          (candidateScores.get(modulePathCandidate) ?? 0) + 1,
        );
      }
    }
  }

  const rankedCandidates = [...candidateScores.entries()].sort((left, right) => {
    const scoreDifference = right[1] - left[1];
    if (scoreDifference !== 0) {
      return scoreDifference;
    }

    const lengthDifference = right[0].length - left[0].length;
    if (lengthDifference !== 0) {
      return lengthDifference;
    }

    return left[0].localeCompare(right[0]);
  });
  return rankedCandidates[0]?.[0] ?? null;
}

function parseGoModulePath(content: string | null): string | null {
  return content?.match(/^\s*module\s+(\S+)\s*$/m)?.[1] ?? null;
}

function isFileWithinGoRoot(path: string, root: string): boolean {
  if (root === ".") {
    return true;
  }

  return path === root || path.startsWith(`${root}/`);
}

function collectGoImportSpecifiers(content: string): readonly string[] {
  const imports: string[] = [];
  let inImportBlock = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    if (/^import\s*\($/.test(line)) {
      inImportBlock = true;
      continue;
    }

    if (inImportBlock) {
      if (line === ")") {
        inImportBlock = false;
        continue;
      }

      const blockMatch = line.match(/^(?:[._A-Za-z][\w]*\s+)?\"([^\"]+)\"$/);
      if (blockMatch?.[1]) {
        imports.push(blockMatch[1]);
      }
      continue;
    }

    const singleLineMatch = line.match(
      /^import\s+(?:[._A-Za-z][\w]*\s+)?\"([^\"]+)\"$/,
    );
    if (singleLineMatch?.[1]) {
      imports.push(singleLineMatch[1]);
    }
  }

  return Object.freeze(imports);
}

function looksLikeLocalGoImportSpecifier(specifier: string): boolean {
  return !specifier.includes(".");
}

function collectGoImportTargetCandidatesForRoot(
  root: string,
  importSpecifier: string,
): readonly string[] {
  return Object.freeze(
    collectGoModulePathLocalSuffixCandidates(root, importSpecifier).map(
      (candidate) => candidate.replace(/^\/+|\/+$/g, ""),
    ),
  );
}

function collectGoModulePathLocalSuffixCandidates(
  root: string,
  importSpecifier: string,
): readonly string[] {
  if (looksLikeLocalGoImportSpecifier(importSpecifier)) {
    return [];
  }

  const segments = importSpecifier.split("/").filter(Boolean);
  const candidates = new Set<string>();
  const rootBaseName = root === "." ? null : basename(root).toLowerCase();

  if (rootBaseName) {
    for (let index = 0; index < segments.length - 1; index += 1) {
      if (segments[index]?.toLowerCase() === rootBaseName) {
        candidates.add(segments.slice(index + 1).join("/"));
      }
    }
  }

  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index]?.toLowerCase() ?? "";
    if (GO_MODULE_PATH_LOCAL_PACKAGE_MARKERS.has(segment)) {
      candidates.add(segments.slice(index).join("/"));
    }
  }

  return Object.freeze([...candidates]);
}

function hasGoImportTargetUnderRoot(
  root: string,
  importTarget: string,
  goFilePaths: ReadonlySet<string>,
): boolean {
  const normalizedRoot = root === "." ? "" : `${root}/`;
  const expectedDirectory = `${normalizedRoot}${importTarget}`;
  for (const filePath of goFilePaths) {
    if (
      filePath.startsWith(`${expectedDirectory}/`) &&
      filePath.endsWith(".go")
    ) {
      return true;
    }
  }

  return false;
}

function deriveGoModulePathCandidate(
  importSpecifier: string,
  localTarget: string,
): string | null {
  const normalizedLocalTarget = localTarget.replace(/^\/+|\/+$/g, "");
  if (!normalizedLocalTarget) {
    return null;
  }

  if (importSpecifier === normalizedLocalTarget) {
    return null;
  }

  const suffix = `/${normalizedLocalTarget}`;
  if (!importSpecifier.endsWith(suffix)) {
    return null;
  }

  const modulePath = importSpecifier.slice(0, importSpecifier.length - suffix.length);
  return modulePath.replace(/\/+$/g, "") || null;
}
