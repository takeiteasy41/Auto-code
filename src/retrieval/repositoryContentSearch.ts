import { searchRepositoryContentPaths } from "./repositoryRipgrepSearch.js";
import type {
  RepositoryContentSearchRequest,
  RetrievalScoreEntry,
  RetrievalScoreMatch,
} from "./types.js";

export async function searchRepositoryContent(
  params: RepositoryContentSearchRequest,
): Promise<RetrievalScoreMatch[]> {
  const results = new Map<string, RetrievalScoreEntry>();
  const contentTerms = params.queryTerms
    .filter(isUsefulContentSearchTerm)
    .slice(0, 6);

  for (const term of contentTerms) {
    if (term.length < 2) {
      continue;
    }

    const paths = params.searchContentPaths
      ? await params.searchContentPaths(term)
      : await searchRepositoryContentPaths({
          workspaceRoot: params.workspaceRoot,
          term,
        });
    if (paths === null) {
      break;
    }

    for (const path of paths) {
      const entry = results.get(path) ?? { score: 0, reasons: [] };
      entry.score += 3;
      entry.reasons.push(`content matches "${term}"`);
      results.set(path, entry);
    }
  }

  return [...results.entries()].map(([path, value]) => ({
    path,
    score: value.score,
    reasons: dedupe(value.reasons),
  }));
}

export function isUsefulContentSearchTerm(term: string): boolean {
  if (term.length < 2 || term.length > 80) {
    return false;
  }
  if (term.includes("/")) {
    return false;
  }
  if (looksLikePathOrDottedModuleTerm(term)) {
    return false;
  }
  return true;
}

function looksLikePathOrDottedModuleTerm(term: string): boolean {
  if (/\.(?:py|js|jsx|ts|tsx|go|rs|java|c|cc|cpp|h|hpp|md|txt|json|ya?ml|toml|sh|ps1)$/i.test(term)) {
    return true;
  }
  if (/^\d+(?:\.\d+){1,}[a-z0-9.-]*$/i.test(term)) {
    return true;
  }
  return /^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)+$/i.test(term);
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}
