import type { RepositoryRetrievalScoringRequest } from "./types.js";

export function mergeContentScoreMatches(
  params: RepositoryRetrievalScoringRequest,
): void {
  for (const match of params.contentMatches) {
    const existing =
      params.scores.get(match.path) ?? { score: 0, reasons: [] as string[] };
    existing.score += match.score;
    existing.reasons.push(...match.reasons);
    params.scores.set(match.path, existing);
  }
}
