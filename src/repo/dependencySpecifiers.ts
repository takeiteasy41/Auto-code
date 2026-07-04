import type {
  ExtractDependencySpecifiersRequest,
  NormalizeDependencyPackageNameRequest,
} from "./repositoryDependencyTypes.js";

export function extractDependencySpecifiers(
  params: ExtractDependencySpecifiersRequest,
): string[] {
  if (params.extension === ".py") {
    return [
      ...extractPythonFromImportModuleSpecifiers(params.content),
      ...extractPythonBareRelativeImportSpecifiers(params.content),
      ...extractPythonImportSpecifiers(params.content),
    ];
  }

  return extractJsTsDependencySpecifiers(params.content);
}

export function normalizeDependencyPackageName(
  params: NormalizeDependencyPackageNameRequest,
): string {
  if (params.extension === ".py" && !params.specifier.startsWith(".")) {
    return params.specifier.split(".")[0] ?? params.specifier;
  }

  if (params.specifier.startsWith("@")) {
    const [scope, name] = params.specifier.split("/");
    return name ? `${scope}/${name}` : params.specifier;
  }

  return params.specifier.split("/")[0] ?? params.specifier;
}

function extractPythonImportSpecifiers(
  content: string,
): string[] {
  const specifiers: string[] = [];

  for (const match of content.matchAll(/^\s*import\s+(.+)$/gm)) {
    const rawImportClause = stripPythonInlineComment(match[1] ?? "");
    for (const rawSpecifier of rawImportClause.split(",")) {
      const normalizedSpecifier = rawSpecifier
        .trim()
        .replace(/\s+as\s+.+$/i, "")
        .trim();
      if (!normalizedSpecifier) {
        continue;
      }

      specifiers.push(normalizedSpecifier);
    }
  }

  return specifiers;
}

function extractPythonFromImportModuleSpecifiers(content: string): string[] {
  return [...content.matchAll(
    /^\s*from\s+([\.]*[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)*)\s+import\s+/gm,
  )]
    .map((match) => match[1] ?? "")
    .filter(Boolean);
}

function extractPythonBareRelativeImportSpecifiers(content: string): string[] {
  const specifiers: string[] = [];

  for (const match of content.matchAll(/^\s*from\s+(\.+)\s+import\s+(.+)$/gm)) {
    const relativePrefix = match[1] ?? "";
    const rawImportClause = stripPythonInlineComment(match[2] ?? "");

    for (const rawSpecifier of rawImportClause.split(",")) {
      const normalizedSpecifier = rawSpecifier
        .trim()
        .replace(/\s+as\s+.+$/i, "")
        .trim();
      if (!normalizedSpecifier) {
        continue;
      }

      if (normalizedSpecifier === "*") {
        specifiers.push(relativePrefix);
        continue;
      }

      specifiers.push(`${relativePrefix}${normalizedSpecifier}`);
    }
  }

  return specifiers;
}

function stripPythonInlineComment(value: string): string {
  const commentIndex = value.indexOf("#");
  return commentIndex >= 0 ? value.slice(0, commentIndex) : value;
}

function extractJsTsDependencySpecifiers(content: string): string[] {
  const imports = [
    ...content.matchAll(
      /\bimport\s+(?:type\s+)?(?:[^'"]+?\s+from\s+)?["']([^"']+)["']/g,
    ),
    ...content.matchAll(
      /\bexport\s+(?:type\s+)?(?:[^'"]+?\s+from\s+)?["']([^"']+)["']/g,
    ),
    ...content.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
    ...content.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g),
  ];

  return imports.map((match) => match[1] ?? "").filter(Boolean);
}
