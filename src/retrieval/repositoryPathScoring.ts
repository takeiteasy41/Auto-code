import type {
  RepositoryPathScoringRequest,
  RetrievalScoreEntry,
} from "./types.js";

export function createPathScoreMap(
  params: RepositoryPathScoringRequest,
): Map<string, RetrievalScoreEntry> {
  const scores = new Map<string, RetrievalScoreEntry>();

  for (const file of params.files) {
    const entry = { score: 0, reasons: [] as string[] };
    const lowerPath = file.path.toLowerCase();
    const basename = file.path.split(/[\\/]/).at(-1)?.toLowerCase() ?? "";

    for (const term of params.queryTerms) {
      const lowerTerm = term.toLowerCase();
      if (lowerPath.includes(lowerTerm)) {
        entry.score += 5;
        entry.reasons.push(`path matches "${term}"`);
      }
      if (basename.includes(lowerTerm)) {
        entry.score += 4;
        entry.reasons.push(`filename matches "${term}"`);
      }
    }

    if (entry.score > 0) {
      scores.set(file.path, entry);
    }
  }

  return scores;
}
