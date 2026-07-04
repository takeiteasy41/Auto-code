import type { RepositoryRetrievalQueryTermsRequest } from "./types.js";

const LOW_SIGNAL_RETRIEVAL_TERMS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "but",
  "by",
  "can",
  "do",
  "does",
  "for",
  "from",
  "has",
  "have",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "of",
  "on",
  "or",
  "should",
  "so",
  "that",
  "the",
  "this",
  "to",
  "was",
  "when",
  "with",
]);

type QueryTermCandidate = {
  term: string;
  normalized: string;
  original: string;
  index: number;
  score: number;
};

export function tokenizeRetrievalQuery(
  params: RepositoryRetrievalQueryTermsRequest,
): string[] {
  return splitRetrievalQueryTerms(params.query)
    .map((candidate) => candidate.original.toLowerCase())
    .filter((term) => term.length > 0);
}

export function normalizeRetrievalQuery(
  params: RepositoryRetrievalQueryTermsRequest,
): string[] {
  const candidates = splitRetrievalQueryTerms(params.query)
    .filter((candidate) => candidate.original.length >= 2)
    .map((candidate) => {
      const term = candidate.original.toLowerCase();
      return {
        term: candidate.original,
        normalized: term,
        original: candidate.original,
        index: candidate.index,
        score: scoreRetrievalQueryTerm(candidate.original, term),
      };
    })
    .filter((candidate) => candidate.score > 0);

  return dedupeCandidates(candidates)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map((candidate) => candidate.term);
}

function splitRetrievalQueryTerms(query: string): Array<{
  original: string;
  index: number;
}> {
  return query
    .split(/[^A-Za-z0-9_./-]+/)
    .map((term, index) => ({
      original: term.trim(),
      index,
    }))
    .filter((candidate) => candidate.original.length > 0);
}

function scoreRetrievalQueryTerm(original: string, term: string): number {
  if (!term) {
    return 0;
  }

  const uppercaseSignal =
    /^[A-Z][A-Z0-9_]{1,}$/.test(original) && /[A-Z]/.test(original);
  if (LOW_SIGNAL_RETRIEVAL_TERMS.has(term) && !uppercaseSignal) {
    return 0;
  }

  let score = 1;
  if (term.includes("/") || /\.(?:py|js|jsx|ts|tsx|go|rs|java|c|cc|cpp|h|hpp)$/.test(term)) {
    score += 80;
  }
  if (term.includes("_")) {
    score += 35;
  }
  if (term.includes(".")) {
    score += 25;
  }
  if (uppercaseSignal) {
    score += 45;
  }
  if (/^(?:test_|[a-z]+_tests?|[a-z]+errors?)\b/.test(term)) {
    score += 25;
  }
  if (/^[a-z_][a-z0-9_]*\.(?:e|w)\d+$/i.test(original)) {
    score += 35;
  }
  if (term.length >= 4) {
    score += Math.min(term.length, 24);
  } else if (!uppercaseSignal) {
    score -= 10;
  }

  return score;
}

function dedupeCandidates(
  values: readonly QueryTermCandidate[],
): QueryTermCandidate[] {
  const byTerm = new Map<string, QueryTermCandidate>();
  for (const value of values) {
    const existing = byTerm.get(value.normalized);
    if (
      !existing ||
      value.score > existing.score ||
      (value.score === existing.score && value.index < existing.index)
    ) {
      byTerm.set(value.normalized, value);
    }
  }
  return [...byTerm.values()];
}
