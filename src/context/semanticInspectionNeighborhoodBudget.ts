import type {
  TaskContextSemanticInspectionNeighborhoodItem,
} from "./taskContextSnapshot.js";

const ACTIVE_REPOSITORY_CONTEXT_SOURCES = new Set([
  "repository_impact_report",
  "repository_symbol_graph",
  "repository_symbol_references",
]);
const OBSERVABILITY_ONLY_SOURCES = new Set([
  "repository_context_error",
]);

export function limitSemanticInspectionNeighborhoodItems(
  items: readonly TaskContextSemanticInspectionNeighborhoodItem[],
  limit: number,
): readonly TaskContextSemanticInspectionNeighborhoodItem[] {
  if (limit <= 0 || items.length === 0) {
    return [];
  }

  const result: TaskContextSemanticInspectionNeighborhoodItem[] = [];
  const seen = new Set<string>();
  const retrievalSecondHopItems = items.filter(isRetrievalSecondHopItem);
  const activeRepositoryContextItems = items.filter(isActiveRepositoryContextItem);
  const observabilityOnlyItems = items.filter(isObservabilityOnlyItem);
  const otherItems = items.filter(
    (item) =>
      !isRetrievalSecondHopItem(item) &&
      !isActiveRepositoryContextItem(item) &&
      !isObservabilityOnlyItem(item),
  );

  if (limit >= 2) {
    addFirstAvailable(result, seen, retrievalSecondHopItems);
    addFirstAvailable(result, seen, activeRepositoryContextItems);
  }
  if (limit >= 3) {
    addFirstAvailable(result, seen, observabilityOnlyItems);
  }

  for (const group of [
    activeRepositoryContextItems,
    retrievalSecondHopItems,
    otherItems,
    observabilityOnlyItems,
  ]) {
    for (const item of group) {
      addLimited(result, seen, item, limit);
      if (result.length >= limit) {
        return result;
      }
    }
  }

  return result;
}

function addFirstAvailable(
  result: TaskContextSemanticInspectionNeighborhoodItem[],
  seen: Set<string>,
  items: readonly TaskContextSemanticInspectionNeighborhoodItem[],
): void {
  for (const item of items) {
    if (addDeduped(result, seen, item)) {
      return;
    }
  }
}

function addLimited(
  result: TaskContextSemanticInspectionNeighborhoodItem[],
  seen: Set<string>,
  item: TaskContextSemanticInspectionNeighborhoodItem,
  limit: number,
): void {
  if (result.length >= limit) {
    return;
  }
  addDeduped(result, seen, item);
}

function addDeduped(
  result: TaskContextSemanticInspectionNeighborhoodItem[],
  seen: Set<string>,
  item: TaskContextSemanticInspectionNeighborhoodItem,
): boolean {
  const key = [
    item.resolvedPath,
    item.reason,
    item.source ?? "",
  ].join("\n");
  if (seen.has(key)) {
    return false;
  }

  seen.add(key);
  result.push(item);
  return true;
}

function isRetrievalSecondHopItem(
  item: TaskContextSemanticInspectionNeighborhoodItem,
): boolean {
  return (item.source ?? "retrieval_second_hop") === "retrieval_second_hop";
}

function isActiveRepositoryContextItem(
  item: TaskContextSemanticInspectionNeighborhoodItem,
): boolean {
  return ACTIVE_REPOSITORY_CONTEXT_SOURCES.has(item.source ?? "");
}

function isObservabilityOnlyItem(
  item: TaskContextSemanticInspectionNeighborhoodItem,
): boolean {
  return OBSERVABILITY_ONLY_SOURCES.has(item.source ?? "");
}
