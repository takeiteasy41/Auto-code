const VERIFICATION_LIKE_COMMAND_PATTERNS = [
  /^(?:python(?:\.exe)?|py)\s+-m\s+pytest(?:\s|$)/i,
  /^pytest(?:\s|$)/i,
  /^(?:python(?:\.exe)?|py)\s+-m\s+unittest(?:\s|$)/i,
  /^(?:python(?:\.exe)?|py)\s+-m\s+compileall(?:\s|$)/i,
  /^(?:python(?:\.exe)?|py)\s+-m\s+py_compile(?:\s|$)/i,
  /^tox(?:\s|$)/i,
  /^npm(?:\.cmd)?\s+(?:test|run\s+(?:test|check|build|lint|typecheck|verify:[^\s]+))(?:\s|$)/i,
  /^pnpm\s+(?:test|verify:[^\s]+|run\s+(?:test|check|build|lint|typecheck|verify:[^\s]+))(?:\s|$)/i,
  /^yarn\s+(?:test|(?:run\s+)?(?:test|check|build|lint|typecheck|verify:[^\s]+))(?:\s|$)/i,
  /^node\s+--test(?:\s|$)/i,
  /^(?:node|tsx)\s+\S*Smoke\.(?:[cm]?js|ts)(?:\s|$)/i,
  /^cargo\s+(?:test|check)(?:\s|$)/i,
  /^go\s+test(?:\s|$)/i,
  /^mvn\s+(?:test|verify)(?:\s|$)/i,
  /^gradle\s+(?:test|check|build)(?:\s|$)/i,
] as const;

export function isVerificationLikeShellCommand(command: string): boolean {
  return findVerificationLikeShellCommandUnit(command) !== null;
}

export function isSuspiciousVerificationShellCommandBeforeDiff(
  command: string,
): boolean {
  const normalized = command.trim();
  if (!normalized) {
    return false;
  }

  return collectSuspiciousVerificationCandidates(normalized).some(
    (candidate) => hasVerificationLikeExecutableAnchor(candidate),
  );
}

export function findVerificationLikeShellCommandUnit(
  command: string,
): string | null {
  const normalized = unwrapShellCommand(command.trim());
  if (!normalized) {
    return null;
  }

  const candidates = collectVerificationLikeCommandCandidates(normalized);
  if (candidates.length === 0) {
    return null;
  }

  for (const segment of candidates) {
    if (VERIFICATION_LIKE_COMMAND_PATTERNS.some((pattern) => pattern.test(segment))) {
      return segment;
    }
  }

  return null;
}

export function extractStrictVerificationCommandUnit(
  command: string,
): string | null {
  const normalized = unwrapShellCommand(command.trim());
  if (!normalized) {
    return null;
  }
  if (hasUnsafeFallbackVerificationControlOperator(normalized)) {
    return null;
  }

  const executableSegments = splitShellCommandSegments(normalized)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
    .filter((segment) => !isShellSetupSegment(segment))
    .map((segment) => stripLeadingEnvironmentAssignments(segment))
    .filter((segment) => segment.length > 0);
  if (executableSegments.length !== 1) {
    return null;
  }

  return VERIFICATION_LIKE_COMMAND_PATTERNS.some((pattern) =>
    pattern.test(executableSegments[0]!)
  )
    ? executableSegments[0]!
    : null;
}

export function isNarrowDiagnosticShellCommandBeforeDiff(
  command: string,
): boolean {
  const normalized = command.trim();
  if (
    !normalized ||
    hasUnsafeFallbackVerificationControlOperator(normalized) ||
    hasShellExpansionSyntax(normalized)
  ) {
    return false;
  }

  const executableSegments = splitShellCommandSegments(normalized)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
    .filter((segment) => segment.length > 0);
  if (executableSegments.length !== 1) {
    return false;
  }

  return isNarrowPytestDiagnosticCommand(executableSegments[0]!);
}

export function unwrapShellCommand(command: string): string {
  const wrapperMatch = command.match(
    /^(?:powershell(?:\.exe)?|pwsh(?:\.exe)?|cmd(?:\.exe)?|bash|sh)\b[\s\S]*?(?:-(?:command|c)\b|\/[cs]\b|-lc\b)\s+([\s\S]+)$/i,
  );
  if (!wrapperMatch?.[1]) {
    return command;
  }

  return stripSurroundingQuotes(wrapperMatch[1].trim());
}

export function splitShellCommandSegments(command: string): readonly string[] {
  const segments: string[] = [];
  let start = 0;
  let quote: "\"" | "'" | null = null;
  let escaped = false;

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    const next = command[index + 1];

    if (escaped) {
      escaped = false;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      continue;
    }

    if (quote) {
      if (char === quote) {
        quote = null;
      }
      continue;
    }

    if (char === "\"" || char === "'") {
      quote = char;
      continue;
    }

    if (
      char === ";" ||
      (char === "&" && next === "&") ||
      (char === "|" && next === "|") ||
      (char === "|" && next !== "|") ||
      (char === "&" && next !== "&")
    ) {
      segments.push(command.slice(start, index));
      if (
        (char === "&" && next === "&") ||
        (char === "|" && next === "|")
      ) {
        index += 1;
      }
      start = index + 1;
    }
  }

  segments.push(command.slice(start));
  return segments;
}

export function normalizeShellExecutableSegment(segment: string): string {
  if (isShellSetupSegment(segment)) {
    return "";
  }

  return stripLeadingEnvironmentAssignments(segment);
}

function collectVerificationLikeCommandCandidates(
  command: string,
  depth = 0,
): readonly string[] {
  const candidates: string[] = [];

  for (const segment of splitShellCommandSegments(command)) {
    const trimmed = segment.trim();
    if (!trimmed) {
      continue;
    }

    const normalized = normalizeShellExecutableSegment(trimmed);
    if (normalized) {
      candidates.push(normalized);
    }

    for (const shellWrapperCandidate of [trimmed, normalized]) {
      const unwrappedShellCommand = unwrapShellCommand(shellWrapperCandidate);
      if (
        !unwrappedShellCommand ||
        unwrappedShellCommand === shellWrapperCandidate
      ) {
        continue;
      }

      const unwrappedShellNormalized =
        normalizeShellExecutableSegment(unwrappedShellCommand);
      if (unwrappedShellNormalized) {
        candidates.push(unwrappedShellNormalized);
      }

      if (depth < 3) {
        candidates.push(
          ...collectVerificationLikeCommandCandidates(
            unwrappedShellCommand,
            depth + 1,
          ),
        );
      }
    }

    for (const wrapperCandidate of [trimmed, normalized]) {
      const wrappedCommand = extractWrappedExecutableCommand(wrapperCandidate);
      if (!wrappedCommand) {
        continue;
      }

      const wrappedNormalized = normalizeShellExecutableSegment(wrappedCommand);
      if (wrappedNormalized) {
        candidates.push(wrappedNormalized);
      }

      if (depth < 3) {
        candidates.push(
          ...collectVerificationLikeCommandCandidates(
            wrappedCommand,
            depth + 1,
          ),
        );
      }
    }

    const leadingQuotedCommand = extractLeadingQuotedValue(trimmed);
    if (leadingQuotedCommand) {
      const leadingQuotedNormalized =
        normalizeShellExecutableSegment(leadingQuotedCommand);
      if (leadingQuotedNormalized) {
        candidates.push(leadingQuotedNormalized);
      }

      if (depth < 3) {
        candidates.push(
          ...collectVerificationLikeCommandCandidates(
            leadingQuotedCommand,
            depth + 1,
          ),
        );
      }
    }

    const stripped = stripSurroundingQuotes(trimmed);
    if (stripped === trimmed) {
      continue;
    }

    const strippedNormalized = normalizeShellExecutableSegment(stripped);
    if (strippedNormalized) {
      candidates.push(strippedNormalized);
    }

    if (depth < 3) {
      candidates.push(
        ...collectVerificationLikeCommandCandidates(stripped, depth + 1),
      );
    }
  }

  return candidates;
}

function collectSuspiciousVerificationCandidates(
  command: string,
): readonly string[] {
  return [
    command,
    unwrapShellCommand(command),
    ...collectVerificationLikeCommandCandidates(command),
    ...splitShellCommandSegments(command).flatMap((segment) => {
      const trimmed = segment.trim();
      if (!trimmed) {
        return [];
      }

      return [
        trimmed,
        unwrapShellCommand(trimmed),
        normalizeShellExecutableSegment(trimmed),
        stripSurroundingQuotes(trimmed),
        extractLeadingQuotedValue(trimmed) ?? "",
        extractWrappedExecutableCommand(trimmed) ?? "",
        ...collectExecutableAnchorSuffixes(tokenizeShellCommandUnit(trimmed)),
      ];
    }),
  ].filter((candidate, index, candidates): candidate is string =>
    candidate.length > 0 && candidates.indexOf(candidate) === index
  );
}

function collectExecutableAnchorSuffixes(tokens: readonly string[]): readonly string[] {
  const candidates: string[] = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const suffix = joinShellTokens(tokens, index);
    if (!suffix || !hasVerificationLikeExecutableAnchor(suffix)) {
      continue;
    }

    if (index === 0 || isVerificationWrapperPrefix(tokens.slice(0, index))) {
      candidates.push(suffix);
    }
  }

  return candidates;
}

function isVerificationWrapperPrefix(tokens: readonly string[]): boolean {
  if (tokens.length === 0) {
    return true;
  }

  const executable = normalizeExecutableName(tokens[0]!);
  if (
    executable === "env" ||
    executable === "timeout" ||
    executable === "time" ||
    executable === "command" ||
    executable === "exec" ||
    executable === "nice" ||
    executable === "nohup" ||
    executable === "stdbuf" ||
    executable === "xvfb-run" ||
    executable === "poetry" ||
    executable === "uv" ||
    executable === "pipenv"
  ) {
    return true;
  }

  return tokens.every((token) =>
    token === "--" ||
    token.startsWith("-") ||
    isShellEnvironmentAssignment(token)
  );
}

function hasVerificationLikeExecutableAnchor(command: string): boolean {
  const normalized = command.trim();
  if (!normalized) {
    return false;
  }

  if (VERIFICATION_LIKE_COMMAND_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return true;
  }

  const tokens = tokenizeShellCommandUnit(normalized);
  const first = normalizeExecutableName(tokens[0] ?? "");
  const second = tokens[1]?.toLowerCase();
  const third = normalizeExecutableName(tokens[2] ?? "");

  if ((first === "python" || first === "py") && second === "-m" && third === "pytest") {
    return true;
  }

  if (first === "pytest") {
    return true;
  }

  if (first === "node" && tokens[1] === "--test") {
    return true;
  }

  if (
    (first === "node" || first === "tsx") &&
    typeof tokens[1] === "string" &&
    /Smoke\.(?:[cm]?js|ts)$/i.test(tokens[1])
  ) {
    return true;
  }

  return false;
}

function extractWrappedExecutableCommand(command: string): string | null {
  const tokens = tokenizeShellCommandUnit(command);
  if (tokens.length < 2) {
    return null;
  }

  const executable = normalizeExecutableName(tokens[0]!);
  if (executable === "env") {
    return extractEnvWrappedCommand(tokens);
  }

  if (executable === "timeout") {
    return extractTimeoutWrappedCommand(tokens);
  }

  if (executable === "time") {
    return joinShellTokens(
      tokens,
      skipWrapperOptions(tokens, 1, new Set(["-f", "--format", "-o", "--output"])),
    );
  }

  if (executable === "command") {
    return extractCommandBuiltinWrappedCommand(tokens);
  }

  if (executable === "exec") {
    return extractExecWrappedCommand(tokens);
  }

  if (executable === "nice") {
    return extractNiceWrappedCommand(tokens);
  }

  if (executable === "nohup") {
    return joinShellTokens(tokens, 1);
  }

  if (executable === "stdbuf") {
    return joinShellTokens(
      tokens,
      skipWrapperOptions(
        tokens,
        1,
        new Set(["-i", "-o", "-e", "--input", "--output", "--error"]),
      ),
    );
  }

  if (executable === "xvfb-run") {
    return extractXvfbRunWrappedCommand(tokens);
  }

  if (executable === "poetry" || executable === "uv" || executable === "pipenv") {
    return extractRunSubcommandWrappedCommand(tokens);
  }

  return null;
}

function extractEnvWrappedCommand(tokens: readonly string[]): string | null {
  let commandIndex = 1;

  while (commandIndex < tokens.length) {
    const token = tokens[commandIndex]!;

    if (token === "--") {
      commandIndex += 1;
      break;
    }

    if (token === "-S" || token === "--split-string") {
      return tokens[commandIndex + 1] ?? null;
    }

    if (token.startsWith("--split-string=")) {
      return token.slice("--split-string=".length) || null;
    }

    if (
      token === "-u" ||
      token === "--unset" ||
      token === "-C" ||
      token === "--chdir"
    ) {
      commandIndex += 2;
      continue;
    }

    if (
      token.startsWith("--unset=") ||
      token.startsWith("--chdir=") ||
      isShellEnvironmentAssignment(token)
    ) {
      commandIndex += 1;
      continue;
    }

    if (token.startsWith("-")) {
      commandIndex += 1;
      continue;
    }

    break;
  }

  return joinShellTokens(tokens, commandIndex);
}

function extractTimeoutWrappedCommand(tokens: readonly string[]): string | null {
  let durationIndex = 1;

  while (durationIndex < tokens.length) {
    const token = tokens[durationIndex]!;

    if (token === "--") {
      durationIndex += 1;
      break;
    }

    if (
      token === "-s" ||
      token === "--signal" ||
      token === "-k" ||
      token === "--kill-after"
    ) {
      durationIndex += 2;
      continue;
    }

    if (
      token.startsWith("--signal=") ||
      token.startsWith("--kill-after=")
    ) {
      durationIndex += 1;
      continue;
    }

    if (token.startsWith("-")) {
      durationIndex += 1;
      continue;
    }

    break;
  }

  return joinShellTokens(tokens, durationIndex + 1);
}

function extractCommandBuiltinWrappedCommand(
  tokens: readonly string[],
): string | null {
  let commandIndex = 1;

  while (commandIndex < tokens.length) {
    const token = tokens[commandIndex]!;

    if (token === "--") {
      commandIndex += 1;
      break;
    }

    if (token === "-p") {
      commandIndex += 1;
      continue;
    }

    break;
  }

  const token = tokens[commandIndex];
  if (!token || token.startsWith("-")) {
    return null;
  }

  return joinShellTokens(tokens, commandIndex);
}

function extractExecWrappedCommand(tokens: readonly string[]): string | null {
  let commandIndex = 1;

  while (commandIndex < tokens.length) {
    const token = tokens[commandIndex]!;

    if (token === "--") {
      commandIndex += 1;
      break;
    }

    if (token === "-a") {
      commandIndex += 2;
      continue;
    }

    if (token === "-c" || token === "-l") {
      commandIndex += 1;
      continue;
    }

    break;
  }

  return joinShellTokens(tokens, commandIndex);
}

function extractNiceWrappedCommand(tokens: readonly string[]): string | null {
  let commandIndex = 1;

  while (commandIndex < tokens.length) {
    const token = tokens[commandIndex]!;

    if (token === "-n" || token === "--adjustment") {
      commandIndex += 2;
      continue;
    }

    if (/^--adjustment=/.test(token) || /^-\d+$/.test(token)) {
      commandIndex += 1;
      continue;
    }

    break;
  }

  return joinShellTokens(tokens, commandIndex);
}

function extractXvfbRunWrappedCommand(
  tokens: readonly string[],
): string | null {
  let commandIndex = 1;
  const optionsWithValue = new Set([
    "-e",
    "-f",
    "-n",
    "-p",
    "-s",
    "--auth-file",
    "--error-file",
    "--server-args",
    "--server-num",
  ]);

  while (commandIndex < tokens.length) {
    const token = tokens[commandIndex]!;

    if (token === "--") {
      commandIndex += 1;
      break;
    }

    if (optionsWithValue.has(token)) {
      commandIndex += 2;
      continue;
    }

    if (
      token.startsWith("--auth-file=") ||
      token.startsWith("--error-file=") ||
      token.startsWith("--server-args=") ||
      token.startsWith("--server-num=")
    ) {
      commandIndex += 1;
      continue;
    }

    if (token.startsWith("-")) {
      commandIndex += 1;
      continue;
    }

    break;
  }

  return joinShellTokens(tokens, commandIndex);
}

function extractRunSubcommandWrappedCommand(
  tokens: readonly string[],
): string | null {
  const runIndex = tokens.findIndex((token) => token === "run");
  if (runIndex < 1) {
    return null;
  }

  let commandIndex = runIndex + 1;
  if (tokens[commandIndex] === "--") {
    commandIndex += 1;
  }

  return joinShellTokens(tokens, commandIndex);
}

function skipWrapperOptions(
  tokens: readonly string[],
  startIndex: number,
  optionsWithValue: ReadonlySet<string>,
): number {
  let commandIndex = startIndex;

  while (commandIndex < tokens.length) {
    const token = tokens[commandIndex]!;

    if (token === "--") {
      return commandIndex + 1;
    }

    if (optionsWithValue.has(token)) {
      commandIndex += 2;
      continue;
    }

    const optionName = token.split("=", 1)[0]!;
    if (optionsWithValue.has(optionName)) {
      commandIndex += 1;
      continue;
    }

    if (token.startsWith("-")) {
      commandIndex += 1;
      continue;
    }

    break;
  }

  return commandIndex;
}

function joinShellTokens(
  tokens: readonly string[],
  startIndex: number,
): string | null {
  const command = tokens.slice(startIndex).join(" ").trim();
  return command.length > 0 ? command : null;
}

function normalizeExecutableName(token: string): string {
  const normalizedPath = token.replace(/\\/g, "/").toLowerCase();
  return (normalizedPath.split("/").pop() ?? normalizedPath).replace(/\.exe$/, "");
}

function isShellEnvironmentAssignment(token: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(token);
}

function extractLeadingQuotedValue(value: string): string | null {
  const quote = value[0];
  if (quote !== "\"" && quote !== "'") {
    return null;
  }

  let escaped = false;
  for (let index = 1; index < value.length; index += 1) {
    const char = value[index];

    if (escaped) {
      escaped = false;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      continue;
    }

    if (char === quote) {
      return value.slice(1, index);
    }
  }

  return null;
}

function isShellSetupSegment(segment: string): boolean {
  return /^(?:cd|chdir|pushd|set-location)\b/i.test(segment.trim());
}

function stripLeadingEnvironmentAssignments(command: string): string {
  return command
    .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+/, "")
    .replace(/^(?:\$env:[A-Za-z_][A-Za-z0-9_]*\s*=\s*[^;]+;\s*)+/i, "")
    .trim();
}

function hasUnsafeFallbackVerificationControlOperator(
  command: string,
): boolean {
  let quote: "\"" | "'" | null = null;
  let escaped = false;

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    const next = command[index + 1];
    const previous = command[index - 1];

    if (escaped) {
      escaped = false;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      continue;
    }

    if (quote) {
      if (char === quote) {
        quote = null;
      }
      continue;
    }

    if (char === "\"" || char === "'") {
      quote = char;
      continue;
    }

    if (char === "|" || (char === "&" && next !== "&" && previous !== "&")) {
      return true;
    }
  }

  return false;
}

function hasShellExpansionSyntax(command: string): boolean {
  return command.includes("$(") || command.includes("`");
}

function isNarrowPytestDiagnosticCommand(command: string): boolean {
  const tokens = tokenizeShellCommandUnit(command);
  if (!/^pytest$/i.test(tokens[0] ?? "")) {
    return false;
  }

  const pytestArgs = tokens.slice(1);
  const selector = pytestArgs[0];
  if (!selector || !isPythonFilePytestSelector(selector)) {
    return false;
  }

  if (isExactPytestNodeIdSelector(selector)) {
    return pytestArgs.length === 1;
  }

  return isExactPytestFileKeywordCommand(pytestArgs);
}

function isExactPytestNodeIdSelector(selector: string): boolean {
  if (!selector.includes("::")) {
    return false;
  }

  const [filePath, ...nodeParts] = selector.split("::");
  return isPythonFilePytestSelector(filePath ?? "") &&
    nodeParts.length > 0 &&
    nodeParts.every((part) => part.trim().length > 0);
}

function isExactPytestFileKeywordCommand(tokens: readonly string[]): boolean {
  return tokens.length === 3 &&
    tokens[1] === "-k" &&
    typeof tokens[2] === "string" &&
    tokens[2].length > 0 &&
    !tokens[2].startsWith("-");
}

function isPythonFilePytestSelector(token: string): boolean {
  if (!token || token.startsWith("-")) {
    return false;
  }

  const filePath = token.split("::", 1)[0]!.replace(/\\/g, "/");
  return /\.py$/i.test(filePath);
}

export function tokenizeShellCommandUnit(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "\"" | "'" | null = null;
  let escaped = false;

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];

    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      continue;
    }

    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }

    if (char === "\"" || char === "'") {
      quote = char;
      continue;
    }

    if (/\s/.test(char)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }

    current += char;
  }

  if (current) {
    tokens.push(current);
  }

  return tokens;
}

function stripSurroundingQuotes(value: string): string {
  if (
    (value.startsWith("\"") && value.endsWith("\"")) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  return value;
}
