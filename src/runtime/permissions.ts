import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

export type ApprovalMode = "always" | "never" | "on-request";

export type PermissionActorRole =
  | "single-agent"
  | "coordinator"
  | "explorer"
  | "implementer"
  | "verifier";

export type PermissionDecision = "allow" | "deny" | "ask";

export type PermissionRuleSource =
  | "approval-mode"
  | "session"
  | "project"
  | "user"
  | "system-policy";

export type PermissionRuleScope = {
  tool?: string;
  pathPattern?: string;
  commandPattern?: string;
  role?: PermissionActorRole;
  runId?: string;
  riskClass?: PermissionRiskClass;
};

export type PermissionRule = PermissionRuleScope & {
  id?: string;
  decision: PermissionDecision;
  source: PermissionRuleSource;
  reason?: string;
};

export type PermissionRequestTarget = {
  tool?: string;
  path?: string;
  command?: string;
  role: PermissionActorRole;
  runId: string;
  riskClass?: PermissionRiskClass;
};

export type PermissionRiskClass =
  | "read-only"
  | "workspace-write"
  | "package-script"
  | "networked"
  | "destructive"
  | "unknown";

export type PermissionRuleCollection = {
  sessionRules: readonly PermissionRule[];
  projectRules: readonly PermissionRule[];
  userRules: readonly PermissionRule[];
};

export type PermissionResolution = {
  decision: PermissionDecision;
  source: PermissionRuleSource;
  reason: string;
  matchedRule: PermissionRule | null;
  target: PermissionRequestTarget;
};

export type ApprovalRequest = {
  mode: ApprovalMode;
  action: string;
  details: string;
  workspaceRoot: string;
  tool?: string;
  targetPath?: string;
  command?: string;
  role?: PermissionActorRole;
  runId?: string;
  matchedRule?: PermissionRule | null;
};

export async function requestApproval(
  params: ApprovalRequest,
): Promise<PermissionResolution> {
  const resolution = await resolveApprovalRequest(params);
  if (resolution.decision === "allow") {
    return resolution;
  }

  if (resolution.decision === "deny") {
    throw createPermissionDeniedError(params, resolution);
  }

  const rl = createInterface({ input, output });
  try {
    output.write(
      `\n[approval] ${params.action}\n${params.details}\n` +
      `Source: ${resolution.source}\nReason: ${resolution.reason}\n`,
    );
    const answer = await rl.question("Approve? [y/N] ");
    if (answer.trim().toLowerCase() !== "y") {
      throw new Error(`User denied action: ${params.action}`);
    }

    return createApprovedAskResolution(resolution);
  } finally {
    rl.close();
  }
}

export async function resolveApprovalRequest(
  params: ApprovalRequest,
): Promise<PermissionResolution> {
  const target = resolvePermissionRequestTarget(params);
  const systemRule = resolveSystemPermissionRule(target);
  if (systemRule) {
    return createPermissionResolution({
      rule: systemRule,
      target,
    });
  }

  const matchedRule =
    params.matchedRule ??
    await findMatchingPermissionRule({
      workspaceRoot: params.workspaceRoot,
      target,
    });
  if (matchedRule) {
    return createPermissionResolution({
      rule: matchedRule,
      target,
    });
  }

  switch (params.mode) {
    case "always":
      return {
        decision: "allow",
        source: "approval-mode",
        reason: "Approval mode always automatically allows this action.",
        matchedRule: null,
        target,
      };
    case "never":
      return {
        decision: "deny",
        source: "approval-mode",
        reason: "Approval mode never automatically denies this action.",
        matchedRule: null,
        target,
      };
    case "on-request":
      return {
        decision: "ask",
        source: "approval-mode",
        reason: "Approval mode on-request requires explicit user approval.",
        matchedRule: null,
        target,
      };
  }
}

export function formatPermissionResolutionLines(
  resolution: PermissionResolution,
): readonly string[] {
  const summaryParts = [
    resolution.decision,
    `source=${resolution.source}`,
    `role=${resolution.target.role}`,
    resolution.target.riskClass ? `risk=${resolution.target.riskClass}` : null,
    resolution.matchedRule?.id ? `rule=${resolution.matchedRule.id}` : null,
  ].filter((value): value is string => !!value);

  return [
    "PERMISSION:",
    summaryParts.join(" | "),
    `REASON: ${resolution.reason}`,
  ];
}

function createApprovedAskResolution(
  resolution: PermissionResolution,
): PermissionResolution {
  if (resolution.decision !== "ask") {
    return resolution;
  }

  return {
    ...resolution,
    decision: "allow",
    reason: [
      "User explicitly approved this action after an ask decision.",
      `Initial resolution source: ${resolution.source}.`,
      resolution.reason,
    ].join(" "),
  };
}

function resolvePermissionRequestTarget(
  params: ApprovalRequest,
): PermissionRequestTarget {
  return {
    tool: params.tool,
    path: params.targetPath,
    command: params.command,
    role: params.role ?? "single-agent",
    runId: params.runId ?? "unknown-run",
    riskClass: resolvePermissionRiskClass({
      tool: params.tool,
      command: params.command,
    }),
  };
}

function createPermissionDeniedError(
  params: ApprovalRequest,
  resolution: PermissionResolution,
): Error {
  if (
    resolution.source === "approval-mode" &&
    params.mode === "never" &&
    !resolution.matchedRule
  ) {
    return new Error(`Approval denied by mode=never for action: ${params.action}`);
  }

  if (resolution.matchedRule?.id) {
    return new Error(
      `Permission denied by ${resolution.source} (${resolution.matchedRule.id}) for action: ${params.action}`,
    );
  }

  return new Error(
    `Permission denied by ${resolution.source} for action: ${params.action}`,
  );
}

function createPermissionResolution(params: {
  rule: PermissionRule;
  target: PermissionRequestTarget;
}): PermissionResolution {
  return {
    decision: params.rule.decision,
    source: params.rule.source,
    reason:
      params.rule.reason ??
      `Matched permission rule ${params.rule.id ?? "(anonymous)"}.`,
    matchedRule: params.rule,
    target: params.target,
  };
}

async function findMatchingPermissionRule(params: {
  workspaceRoot: string;
  target: PermissionRequestTarget;
}): Promise<PermissionRule | null> {
  const collections = await loadPermissionRuleCollections({
    workspaceRoot: params.workspaceRoot,
    runId: params.target.runId,
  });
  return (
    findFirstMatchingPermissionRule(collections.sessionRules, params.target) ??
    findFirstMatchingPermissionRule(collections.projectRules, params.target) ??
    findFirstMatchingPermissionRule(collections.userRules, params.target)
  );
}

export async function loadPermissionRuleCollections(params: {
  workspaceRoot: string;
  runId: string;
}): Promise<PermissionRuleCollection> {
  const [sessionRules, projectRules, userRules] = await Promise.all([
    loadPermissionRulesForSource({
      path: getSessionPermissionRulesPath(params.workspaceRoot),
      source: "session",
      runId: params.runId,
    }),
    loadPermissionRulesForSource({
      path: getProjectPermissionRulesPath(params.workspaceRoot),
      source: "project",
      runId: params.runId,
    }),
    loadPermissionRulesForSource({
      path: getUserPermissionRulesPath(),
      source: "user",
      runId: params.runId,
    }),
  ]);

  return {
    sessionRules,
    projectRules,
    userRules,
  };
}

export function getProjectPermissionRulesPath(workspaceRoot: string): string {
  return join(workspaceRoot, ".auto-code", "project-permissions.json");
}

export function getSessionPermissionRulesPath(workspaceRoot: string): string {
  return join(workspaceRoot, ".auto-code", "session-permissions.json");
}

export function getUserPermissionRulesPath(): string {
  return join(resolveUserPermissionHome(), ".auto-code", "user-permissions.json");
}

function resolveUserPermissionHome(): string {
  const override = process.env.AUTO_CODE_USER_HOME?.trim();
  return override && override.length > 0 ? override : homedir();
}

async function loadPermissionRulesForSource(params: {
  path: string;
  source: Exclude<PermissionRuleSource, "approval-mode" | "system-policy">;
  runId: string;
}): Promise<readonly PermissionRule[]> {
  let raw: string;
  try {
    raw = await readFile(params.path, "utf8");
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return [];
    }

    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return [];
  }

  return normalizePermissionRules(parsed, params.source, params.runId);
}

function normalizePermissionRules(
  value: unknown,
  source: Exclude<PermissionRuleSource, "approval-mode" | "system-policy">,
  runId: string,
): readonly PermissionRule[] {
  if (Array.isArray(value)) {
    return normalizePermissionRuleArray(value, source);
  }

  if (!value || typeof value !== "object") {
    return [];
  }

  const candidate = value as {
    rules?: unknown;
    runRules?: unknown;
  };

  const normalizedRules = normalizePermissionRuleArray(candidate.rules, source);
  const runRules = normalizePermissionRunRules(candidate.runRules, source, runId);
  return [...normalizedRules, ...runRules];
}

function normalizePermissionRunRules(
  value: unknown,
  source: Exclude<PermissionRuleSource, "approval-mode" | "system-policy">,
  runId: string,
): readonly PermissionRule[] {
  if (!value || typeof value !== "object") {
    return [];
  }

  const runRules = value as Record<string, unknown>;
  return normalizePermissionRuleArray(runRules[runId], source);
}

function normalizePermissionRuleArray(
  value: unknown,
  source: Exclude<PermissionRuleSource, "approval-mode" | "system-policy">,
): readonly PermissionRule[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => normalizePermissionRule(entry, source))
    .filter((rule): rule is PermissionRule => rule !== null);
}

function normalizePermissionRule(
  value: unknown,
  source: Exclude<PermissionRuleSource, "approval-mode" | "system-policy">,
): PermissionRule | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const candidate = value as {
    id?: unknown;
    tool?: unknown;
    pathPattern?: unknown;
    commandPattern?: unknown;
    role?: unknown;
    runId?: unknown;
    riskClass?: unknown;
    decision?: unknown;
    reason?: unknown;
  };

  const decision = normalizePermissionDecision(candidate.decision);
  if (!decision) {
    return null;
  }

  return {
    ...(typeof candidate.id === "string" && candidate.id.trim().length > 0
      ? { id: candidate.id.trim() }
      : {}),
    ...(typeof candidate.tool === "string" && candidate.tool.trim().length > 0
      ? { tool: candidate.tool.trim() }
      : {}),
    ...(typeof candidate.pathPattern === "string" &&
    candidate.pathPattern.trim().length > 0
      ? { pathPattern: normalizePermissionMatchString(candidate.pathPattern) }
      : {}),
    ...(typeof candidate.commandPattern === "string" &&
    candidate.commandPattern.trim().length > 0
      ? { commandPattern: normalizePermissionMatchString(candidate.commandPattern) }
      : {}),
    ...(isPermissionActorRole(candidate.role)
      ? { role: candidate.role }
      : {}),
    ...(typeof candidate.runId === "string" && candidate.runId.trim().length > 0
      ? { runId: candidate.runId.trim() }
      : {}),
    ...(isPermissionRiskClass(candidate.riskClass)
      ? { riskClass: candidate.riskClass }
      : {}),
    decision,
    source,
    ...(typeof candidate.reason === "string" && candidate.reason.trim().length > 0
      ? { reason: candidate.reason.trim() }
      : {}),
  };
}

function normalizePermissionDecision(
  value: unknown,
): PermissionDecision | null {
  switch (value) {
    case "allow":
    case "deny":
    case "ask":
      return value;
    default:
      return null;
  }
}

function findFirstMatchingPermissionRule(
  rules: readonly PermissionRule[],
  target: PermissionRequestTarget,
): PermissionRule | null {
  return rules.find((rule) => ruleMatchesPermissionTarget(rule, target)) ?? null;
}

function ruleMatchesPermissionTarget(
  rule: PermissionRule,
  target: PermissionRequestTarget,
): boolean {
  if (rule.tool && rule.tool !== target.tool) {
    return false;
  }

  if (rule.role && rule.role !== target.role) {
    return false;
  }

  if (rule.runId && rule.runId !== target.runId) {
    return false;
  }

  if (rule.riskClass && rule.riskClass !== target.riskClass) {
    return false;
  }

  if (rule.pathPattern && !permissionPatternMatches(rule.pathPattern, target.path)) {
    return false;
  }

  if (
    rule.commandPattern &&
    !permissionPatternMatches(rule.commandPattern, target.command)
  ) {
    return false;
  }

  return true;
}

function permissionPatternMatches(
  pattern: string,
  candidate: string | undefined,
): boolean {
  if (!candidate) {
    return false;
  }

  const regex = new RegExp(
    `^${escapeRegExp(normalizePermissionMatchString(pattern)).replace(/\\\*/g, ".*")}$`,
    "i",
  );
  return regex.test(normalizePermissionMatchString(candidate));
}

function normalizePermissionMatchString(value: string): string {
  return value.trim().replace(/\\/g, "/");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolveSystemPermissionRule(
  target: PermissionRequestTarget,
): PermissionRule | null {
  if (target.tool === "shell" && target.riskClass === "destructive") {
    return {
      id: "system-shell-destructive-deny",
      tool: "shell",
      riskClass: "destructive",
      decision: "deny",
      source: "system-policy",
      reason: "Destructive shell commands are denied by system policy.",
    };
  }

  return null;
}

function resolvePermissionRiskClass(params: {
  tool?: string;
  command?: string;
}): PermissionRiskClass | undefined {
  if (params.tool !== "shell" || !params.command) {
    return undefined;
  }

  return classifyShellPermissionRisk(params.command);
}

export function classifyShellPermissionRisk(
  command: string,
): PermissionRiskClass {
  const normalizedCommand = command.trim().toLowerCase();

  if (normalizedCommand.length === 0) {
    return "unknown";
  }

  if (
    /\b(rm\s+-rf|rm\s+-r|rm\s+-f|del\s+\/|remove-item\b|git\s+reset\s+--hard|git\s+clean\b|format\s+[a-z]:)/i
      .test(command)
  ) {
    return "destructive";
  }

  if (
    /\b(curl|wget|invoke-webrequest|iwr|irm)\b/i.test(command)
  ) {
    return "networked";
  }

  if (shellCommandContainsWorkspaceWriteIndicators(command)) {
    return "workspace-write";
  }

  if (
    /\b(npm(?:\.cmd)?\s+(?:test|run\b)|pnpm\s+(?:test|run\b)|yarn\s+(?:test|\w+)|cargo\s+test|go\s+test|pytest\b|python\s+-m\s+pytest|mvn\s+test|gradle\s+test|npm(?:\.cmd)?\s+run\s+(?:build|check))/i
      .test(command)
  ) {
    return "package-script";
  }

  if (
    /\b(rg|grep|findstr|git\s+status|git\s+diff|git\s+show|ls|dir|get-childitem|get-content|cat|type|pwd)\b/i
      .test(command)
  ) {
    return "read-only";
  }

  if (
    /\b(echo|write-output|write-host|printf|cls|title)\b/i.test(command)
  ) {
    return "read-only";
  }

  return "workspace-write";
}

function shellCommandContainsWorkspaceWriteIndicators(command: string): boolean {
  if (/(?:^|[^<])(?:>>|>|1>|1>>|2>|2>>)\s*(?!&)/.test(command)) {
    return true;
  }

  return [
    /\b(set-content|add-content|out-file|tee-object|copy-item|move-item|rename-item|new-item|mkdir|copy|move|ren|touch)\b/i,
    /\bwrite_(?:text|bytes)\s*\(/i,
    /\b(?:open|io\.open)\s*\([^)]*,\s*["'][^"']*[wax+][^"']*["'][\s,)]/i,
    /\bwriteFile(?:Sync)?\s*\(/i,
    /\.write\s*\(/i,
  ].some((pattern) => pattern.test(command));
}

function isPermissionActorRole(value: unknown): value is PermissionActorRole {
  return (
    value === "single-agent" ||
    value === "coordinator" ||
    value === "explorer" ||
    value === "implementer" ||
    value === "verifier"
  );
}

function isPermissionRiskClass(value: unknown): value is PermissionRiskClass {
  return (
    value === "read-only" ||
    value === "workspace-write" ||
    value === "package-script" ||
    value === "networked" ||
    value === "destructive" ||
    value === "unknown"
  );
}
