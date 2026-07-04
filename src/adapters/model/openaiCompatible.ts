import { z } from "zod";
import type { ModelClient, ModelMessage } from "./base.js";

const DEFAULT_ANTHROPIC_VERSION = "2023-06-01" as const;
const DEFAULT_OPENAI_COMPATIBLE_MAX_TOKENS = 1024;
const DEFAULT_OPENAI_COMPATIBLE_REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_OPENAI_COMPATIBLE_NETWORK_RETRY_COUNT = 1;
const DEFAULT_OPENAI_COMPATIBLE_NETWORK_RETRY_BACKOFF_MS = 2_000;
const DEFAULT_OPENAI_COMPATIBLE_EMPTY_CONTENT_RETRY_COUNT = 1;
const OPENAI_COMPATIBLE_REQUEST_TIMEOUT_ENV =
  "AUTO_CODE_OPENAI_COMPAT_REQUEST_TIMEOUT_MS";
const OPENAI_COMPATIBLE_NETWORK_RETRY_COUNT_ENV =
  "AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT";
const OPENAI_COMPATIBLE_NETWORK_RETRY_BACKOFF_MS_ENV =
  "AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_BACKOFF_MS";
const OPENAI_COMPATIBLE_EMPTY_CONTENT_RETRY_COUNT_ENV =
  "AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT";
const OPENAI_COMPATIBLE_MAX_TOKENS_ENV =
  "AUTO_CODE_OPENAI_COMPAT_MAX_TOKENS";
const FORCE_JSON_OBJECT_RESPONSE_FORMAT_ENV =
  "AUTO_CODE_OPENAI_COMPAT_FORCE_JSON_OBJECT";
const REQUEST_METADATA_DEBUG_ENV =
  "AUTO_CODE_OPENAI_COMPAT_REQUEST_METADATA_DEBUG";
const OPENAI_COMPATIBLE_STREAM_ENV =
  "AUTO_CODE_OPENAI_COMPAT_STREAM";
const OPENAI_COMPATIBLE_WIRE_API_ENV =
  "AUTO_CODE_OPENAI_COMPAT_WIRE_API";

type OpenAICompatibleWireApi = "chat_completions" | "responses";

const chatCompletionSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.union([
            z.string().nullable().optional(),
            z.array(
              z.object({
                type: z.string().optional(),
                text: z.string().optional(),
              }),
            ).optional(),
          ]).optional(),
        }),
      }),
    )
    .min(1),
});

const anthropicResponseSchema = z.object({
  content: z.array(
    z.object({
      type: z.string().optional(),
      text: z.string().optional(),
    }),
  ).optional(),
});

const responsesApiSchema = z.object({
  output_text: z.string().optional(),
  output: z.array(
    z.object({
      content: z.array(
        z.object({
          type: z.string().optional(),
          text: z.string().optional(),
        }),
      ).optional(),
    }),
  ).optional(),
});

export type OpenAICompatibleRequestProvider =
  | "openai"
  | "anthropic"
  | "zhipu";

export class OpenAICompatibleClient implements ModelClient {
  constructor(
    private readonly config: {
      apiKey: string;
      model: string;
      baseUrl: string;
      provider?: string;
      temperature?: number;
      maxTokens?: number;
      anthropicVersion?: string;
    },
  ) {}

  async complete(messages: ModelMessage[]): Promise<string> {
    const requestProvider = resolveRequestProvider({
      provider: this.config.provider,
      model: this.config.model,
      baseUrl: this.config.baseUrl,
    });
    const wireApi = resolveOpenAICompatibleWireApi({ requestProvider });
    const url = normalizeRequestUrl({
      requestProvider,
      baseUrl: this.config.baseUrl,
      wireApi,
    });
    const retryConfig = resolveOpenAICompatibleNetworkRetryConfig();
    const requestHeaders = buildRequestHeaders({
      requestProvider,
      apiKey: this.config.apiKey,
      anthropicVersion:
        this.config.anthropicVersion ?? DEFAULT_ANTHROPIC_VERSION,
    });
    const useStreamingResponse = shouldUseStreamingResponse({
      requestProvider,
    });
    const maxTokens = resolveOpenAICompatibleMaxTokens(this.config.maxTokens);
    const payload = buildPayload({
      requestProvider,
      provider: this.config.provider,
      model: this.config.model,
      baseUrl: this.config.baseUrl,
      messages,
      temperature: this.config.temperature ?? 0.1,
      maxTokens,
      stream: useStreamingResponse,
      wireApi,
    });
    const requestBody = JSON.stringify(payload);
    emitRequestMetadataDebug({
      url,
      requestProvider,
      provider: this.config.provider,
      model: this.config.model,
      messageCount: messages.length,
      messageChars: messages.reduce(
        (sum, message) => sum + clean(message.content).length,
        0,
      ),
      bodyChars: requestBody.length,
      hasResponseFormat: Object.hasOwn(payload, "response_format"),
      hasStream: Object.hasOwn(payload, "stream"),
      maxTokens,
      temperature: this.config.temperature ?? 0.1,
      wireApi,
    });
    for (
      let attemptIndex = 0;
      attemptIndex <= retryConfig.emptyContentRetryCount;
      attemptIndex += 1
    ) {
      const response = await performOpenAICompatibleRequestWithRetry({
        url,
        headers: requestHeaders,
        body: requestBody,
        requestTimeoutMs: retryConfig.requestTimeoutMs,
        networkRetryCount: retryConfig.networkRetryCount,
        networkRetryBackoffMs: retryConfig.networkRetryBackoffMs,
        provider: this.config.provider,
        model: this.config.model,
      });

      if (!response.ok) {
        const text = await response.text();
        const diagnostic = buildProviderTransportDiagnostic({
          requestProvider,
          requestMode: useStreamingResponse ? "stream" : "non-stream",
          response,
          isSse: isServerSentEventsResponse(response),
          providerError: extractProviderErrorDiagnostic(
            parseJsonResponseTextIfPossible(text),
          ),
        });
        throw new Error(
          `Model request failed for provider "${this.config.provider ?? "openai-compatible"}" ` +
          `model "${this.config.model}" at ${formatRequestHost(url)}: ${response.status} ${formatProviderResponseSummaryForError(text)} ` +
          formatProviderTransportDiagnostic(diagnostic),
        );
      }

      const isSse = isServerSentEventsResponse(response);
      const content = useStreamingResponse
        ? await extractStreamingOrJsonText(
            requestProvider,
            response,
            retryConfig.requestTimeoutMs,
          )
        : extractText(requestProvider, await response.json());
      if (content) {
        return content;
      }

      if (attemptIndex < retryConfig.emptyContentRetryCount) {
        await sleep(retryConfig.networkRetryBackoffMs * (attemptIndex + 1));
        continue;
      }

      const diagnostic = buildProviderTransportDiagnostic({
        requestProvider,
        requestMode: useStreamingResponse ? "stream" : "non-stream",
        response,
        isSse,
        emptyContentAttemptIndex: attemptIndex,
      });
      if (retryConfig.emptyContentRetryCount > 0) {
        throw new Error(
          `Model returned empty content after ${retryConfig.emptyContentRetryCount + 1} response attempts. ` +
          formatProviderTransportDiagnostic(diagnostic),
        );
      }
      throw new Error(
        `Model returned empty content. ${formatProviderTransportDiagnostic(diagnostic)}`,
      );
    }

    throw new Error("Model returned empty content.");
  }
}

export function resolveOpenAICompatibleMaxTokens(
  configuredMaxTokens?: number,
): number {
  if (typeof configuredMaxTokens === "number" && Number.isFinite(configuredMaxTokens)) {
    return Math.max(1, Math.floor(configuredMaxTokens));
  }

  return resolvePositiveIntegerFromEnv(
    OPENAI_COMPATIBLE_MAX_TOKENS_ENV,
    DEFAULT_OPENAI_COMPATIBLE_MAX_TOKENS,
  );
}

export type OpenAICompatibleNetworkRetryConfig = {
  requestTimeoutMs: number;
  networkRetryCount: number;
  networkRetryBackoffMs: number;
  emptyContentRetryCount: number;
};

export function resolveOpenAICompatibleNetworkRetryConfig(): OpenAICompatibleNetworkRetryConfig {
  return {
    requestTimeoutMs: resolvePositiveIntegerFromEnv(
      OPENAI_COMPATIBLE_REQUEST_TIMEOUT_ENV,
      DEFAULT_OPENAI_COMPATIBLE_REQUEST_TIMEOUT_MS,
    ),
    networkRetryCount: resolveNonNegativeIntegerFromEnv(
      OPENAI_COMPATIBLE_NETWORK_RETRY_COUNT_ENV,
      DEFAULT_OPENAI_COMPATIBLE_NETWORK_RETRY_COUNT,
    ),
    networkRetryBackoffMs: resolvePositiveIntegerFromEnv(
      OPENAI_COMPATIBLE_NETWORK_RETRY_BACKOFF_MS_ENV,
      DEFAULT_OPENAI_COMPATIBLE_NETWORK_RETRY_BACKOFF_MS,
    ),
    emptyContentRetryCount: resolveNonNegativeIntegerFromEnv(
      OPENAI_COMPATIBLE_EMPTY_CONTENT_RETRY_COUNT_ENV,
      DEFAULT_OPENAI_COMPATIBLE_EMPTY_CONTENT_RETRY_COUNT,
    ),
  };
}

export function resolveRequestProvider(params: {
  provider?: string;
  model: string;
  baseUrl: string;
}): OpenAICompatibleRequestProvider {
  const explicitProvider = normalizeExplicitProvider(params.provider);
  if (explicitProvider) {
    return explicitProvider;
  }

  return inferProvider(params.model, params.baseUrl);
}

export function inferProvider(
  modelName: string,
  baseUrl: string,
): OpenAICompatibleRequestProvider {
  const normalizedModel = clean(modelName).toLowerCase();
  const normalizedUrl = clean(baseUrl).toLowerCase();

  if (normalizedUrl.includes("/api/coding/v3")) {
    return "openai";
  }

  if (
    normalizedUrl.endsWith("/api/coding") ||
    normalizedUrl.includes("/api/coding/")
  ) {
    return "anthropic";
  }

  if (normalizedModel.startsWith("glm") || normalizedUrl.includes("bigmodel.cn")) {
    return "zhipu";
  }

  const anthropicCompatibleModelPrefixes = [
    "kimi",
    "minimax",
    "deepseek",
    "doubao",
    "clau" + "de",
  ];

  if (
    anthropicCompatibleModelPrefixes.some((prefix) =>
      normalizedModel.startsWith(prefix),
    )
  ) {
    return "anthropic";
  }

  if (
    normalizedModel.startsWith("gpt") ||
    normalizedModel.startsWith("o1") ||
    normalizedModel.startsWith("o3") ||
    normalizedModel.startsWith("o4")
  ) {
    return "openai";
  }

  if (
    normalizedUrl.endsWith("/messages") ||
    normalizedUrl.includes("/v1/messages")
  ) {
    return "anthropic";
  }

  return "openai";
}

export function normalizeRequestUrl(
  paramsOrRequestProvider: OpenAICompatibleRequestProvider | {
    requestProvider: OpenAICompatibleRequestProvider;
    baseUrl: string;
    wireApi?: OpenAICompatibleWireApi;
  },
  maybeBaseUrl?: string,
): string {
  const requestProvider = typeof paramsOrRequestProvider === "string"
    ? paramsOrRequestProvider
    : paramsOrRequestProvider.requestProvider;
  const baseUrl = typeof paramsOrRequestProvider === "string"
    ? maybeBaseUrl
    : paramsOrRequestProvider.baseUrl;
  const wireApi = typeof paramsOrRequestProvider === "string"
    ? "chat_completions"
    : paramsOrRequestProvider.wireApi ?? "chat_completions";
  const normalized = clean(baseUrl).replace(/\/+$/, "");
  if (!normalized) {
    throw new Error("Model base URL is required.");
  }

  if (requestProvider === "zhipu") {
    if (normalized.endsWith("/chat/completions")) {
      return normalized;
    }
    return `${normalized}/chat/completions`;
  }

  if (requestProvider === "anthropic") {
    if (normalized.endsWith("/v1/messages") || normalized.endsWith("/messages")) {
      return normalized;
    }
    if (normalized.endsWith("/v1")) {
      return `${normalized}/messages`;
    }
    return `${normalized}/v1/messages`;
  }

  if (wireApi === "responses") {
    if (normalized.endsWith("/responses")) {
      return normalized;
    }
    if (normalized.endsWith("/v1")) {
      return `${normalized}/responses`;
    }
    return `${normalized}/responses`;
  }

  if (normalized.endsWith("/chat/completions")) {
    return normalized;
  }
  if (normalized.endsWith("/v3")) {
    return `${normalized}/chat/completions`;
  }
  if (normalized.endsWith("/v1")) {
    return `${normalized}/chat/completions`;
  }
  return `${normalized}/v1/chat/completions`;
}

export function buildRequestHeaders(params: {
  requestProvider: OpenAICompatibleRequestProvider;
  apiKey: string;
  anthropicVersion: string;
}): Record<string, string> {
  if (params.requestProvider === "anthropic") {
    const bearer = params.apiKey.toLowerCase().startsWith("bearer ")
      ? params.apiKey
      : `Bearer ${params.apiKey}`;
    return {
      Authorization: bearer,
      "x-api-key": params.apiKey,
      "anthropic-version": clean(params.anthropicVersion) || DEFAULT_ANTHROPIC_VERSION,
      "Content-Type": "application/json",
    };
  }

  if (params.requestProvider === "openai") {
    const bearer = params.apiKey.toLowerCase().startsWith("bearer ")
      ? params.apiKey
      : `Bearer ${params.apiKey}`;
    return {
      Authorization: bearer,
      "Content-Type": "application/json",
    };
  }

  return {
    Authorization: params.apiKey,
    "Content-Type": "application/json",
  };
}

export function buildPayload(params: {
  requestProvider: OpenAICompatibleRequestProvider;
  provider?: string;
  model: string;
  baseUrl: string;
  messages: readonly ModelMessage[];
  temperature: number;
  maxTokens: number;
  stream?: boolean;
  wireApi?: OpenAICompatibleWireApi;
}): Record<string, unknown> {
  if (params.requestProvider === "anthropic") {
    const systemPrompt = params.messages
      .filter((message) => message.role === "system")
      .map((message) => clean(message.content))
      .filter((value) => value.length > 0)
      .join("\n\n");
    const conversationMessages = params.messages
      .filter((message) => message.role !== "system")
      .map((message) => ({
        role: message.role === "assistant" ? "assistant" : "user",
        content: [
          {
            type: "text",
            text: clean(message.content),
          },
        ],
      }));

    const payload: Record<string, unknown> = {
      model: params.model,
      messages:
        conversationMessages.length > 0
          ? conversationMessages
          : [
              {
                role: "user",
                content: [{ type: "text", text: "" }],
              },
            ],
      temperature: params.temperature,
      max_tokens: params.maxTokens,
    };
    if (systemPrompt) {
      payload.system = systemPrompt;
    }
    return payload;
  }

  if ((params.wireApi ?? "chat_completions") === "responses") {
    return buildResponsesApiPayload(params);
  }

  const payload: Record<string, unknown> = {
    model: params.model,
    messages: params.messages.map((message) => ({
      role: message.role,
      content: clean(message.content),
    })),
    temperature: params.temperature,
    max_tokens: params.maxTokens,
  };

  if (shouldUseJsonObjectResponseFormat(params)) {
    payload.response_format = { type: "json_object" };
  }
  if (params.stream) {
    payload.stream = true;
  }

  return payload;
}

function buildResponsesApiPayload(params: {
  model: string;
  messages: readonly ModelMessage[];
  temperature: number;
  maxTokens: number;
  stream?: boolean;
}): Record<string, unknown> {
  const instructions = params.messages
    .filter((message) => message.role === "system")
    .map((message) => clean(message.content))
    .filter((value) => value.length > 0)
    .join("\n\n");
  const input = params.messages
    .filter((message) => message.role !== "system")
    .map((message) => ({
      type: "message",
      role: message.role === "assistant" ? "assistant" : "user",
      content: [
        {
          type: message.role === "assistant" ? "output_text" : "input_text",
          text: clean(message.content),
        },
      ],
    }));

  const payload: Record<string, unknown> = {
    model: params.model,
    input:
      input.length > 0
        ? input
        : [
            {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: "" }],
            },
          ],
    temperature: params.temperature,
    max_output_tokens: params.maxTokens,
    store: false,
  };
  if (instructions) {
    payload.instructions = instructions;
  }
  if (params.stream) {
    payload.stream = true;
  }
  return payload;
}

function shouldUseStreamingResponse(params: {
  requestProvider: OpenAICompatibleRequestProvider;
}): boolean {
  if (params.requestProvider !== "openai") {
    return false;
  }

  const configured = clean(process.env[OPENAI_COMPATIBLE_STREAM_ENV]).toLowerCase();
  if (["0", "false", "no", "off"].includes(configured)) {
    return false;
  }

  return true;
}

function resolveOpenAICompatibleWireApi(params: {
  requestProvider: OpenAICompatibleRequestProvider;
}): OpenAICompatibleWireApi {
  if (params.requestProvider !== "openai") {
    return "chat_completions";
  }

  const configured = clean(process.env[OPENAI_COMPATIBLE_WIRE_API_ENV])
    .toLowerCase()
    .replace(/[-\s]+/g, "_");
  if (configured === "responses" || configured === "response") {
    return "responses";
  }
  return "chat_completions";
}

function shouldUseJsonObjectResponseFormat(params: {
  requestProvider: OpenAICompatibleRequestProvider;
  provider?: string;
  model: string;
  baseUrl: string;
}): boolean {
  if (params.requestProvider !== "openai") {
    return false;
  }

  // Keep the current provider defaults conservative. Only opt in through an
  // explicit feature flag when a specific deployment has verified support.
  if (isForceJsonObjectResponseFormatEnabled()) {
    return true;
  }

  const normalizedModel = clean(params.model).toLowerCase();
  const normalizedUrl = clean(params.baseUrl).toLowerCase();

  if (
    normalizedUrl.includes("ark.cn-beijing.volces.com") ||
    normalizedModel.startsWith("doubao")
  ) {
    return false;
  }

  return isOfficialOpenAIBaseUrl(normalizedUrl);
}

function isForceJsonObjectResponseFormatEnabled(): boolean {
  const raw = clean(process.env[FORCE_JSON_OBJECT_RESPONSE_FORMAT_ENV]).toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

function emitRequestMetadataDebug(params: {
  url: string;
  requestProvider: OpenAICompatibleRequestProvider;
  provider?: string;
  model: string;
  messageCount: number;
  messageChars: number;
  bodyChars: number;
  hasResponseFormat: boolean;
  hasStream: boolean;
  maxTokens: number;
  temperature: number;
  wireApi: OpenAICompatibleWireApi;
}): void {
  if (!isRequestMetadataDebugEnabled()) {
    return;
  }
  const payload = {
    url: formatRequestHost(params.url),
    requestProvider: params.requestProvider,
    provider: params.provider ?? "openai-compatible",
    model: params.model,
    messageCount: params.messageCount,
    messageChars: params.messageChars,
    bodyChars: params.bodyChars,
    hasResponseFormat: params.hasResponseFormat,
    hasStream: params.hasStream,
    maxTokens: params.maxTokens,
    temperature: params.temperature,
    wireApi: params.wireApi,
  };
  console.error(`[auto-code-model-request] ${JSON.stringify(payload)}`);
}

function isRequestMetadataDebugEnabled(): boolean {
  const raw = clean(process.env[REQUEST_METADATA_DEBUG_ENV]).toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

function isOfficialOpenAIBaseUrl(normalizedUrl: string): boolean {
  try {
    return new URL(normalizedUrl).hostname === "api.openai.com";
  } catch {
    return false;
  }
}

export function extractText(
  requestProvider: OpenAICompatibleRequestProvider,
  responseJson: unknown,
): string {
  if (requestProvider === "anthropic") {
    const parsed = anthropicResponseSchema.parse(responseJson);
    for (const block of parsed.content ?? []) {
      if (block.type === "text" && clean(block.text)) {
        return clean(block.text);
      }
    }
    return "";
  }

  const providerError = extractProviderErrorMessage(responseJson);
  if (providerError) {
    throw new Error(`Model provider returned an error payload: ${providerError}`);
  }

  const chatCompletionParsed = chatCompletionSchema.safeParse(responseJson);
  if (chatCompletionParsed.success) {
    const rawContent = chatCompletionParsed.data.choices[0]?.message.content;
    if (typeof rawContent === "string") {
      return clean(rawContent);
    }
    if (Array.isArray(rawContent)) {
      for (const block of rawContent) {
        if (clean(block.text)) {
          return clean(block.text);
        }
      }
    }
  }

  const responsesApiParsed = responsesApiSchema.safeParse(responseJson);
  if (responsesApiParsed.success) {
    if (clean(responsesApiParsed.data.output_text)) {
      return clean(responsesApiParsed.data.output_text);
    }
    for (const item of responsesApiParsed.data.output ?? []) {
      for (const block of item.content ?? []) {
        if (clean(block.text)) {
          return clean(block.text);
        }
      }
    }
  }

  const directMessageText = extractDirectMessageText(responseJson);
  if (directMessageText) {
    return directMessageText;
  }

  if (typeof responseJson === "string" && clean(responseJson)) {
    return clean(responseJson);
  }

  if (!chatCompletionParsed.success) {
    throw new Error(
      `Unrecognized OpenAI-compatible response shape: ${formatUnexpectedResponseShape(responseJson, chatCompletionParsed.error)}`,
    );
  }

  return "";
}

function extractDirectMessageText(responseJson: unknown): string {
  if (!responseJson || typeof responseJson !== "object") {
    return "";
  }

  const candidate = responseJson as Record<string, unknown>;
  const topLevelContent = extractContentValue(candidate.content);
  if (topLevelContent) {
    return topLevelContent;
  }

  if (candidate.message && typeof candidate.message === "object") {
    const messageContent = extractContentValue(
      (candidate.message as Record<string, unknown>).content,
    );
    if (messageContent) {
      return messageContent;
    }
  }

  const text = clean(candidate.text);
  if (text) {
    return text;
  }

  return clean(candidate.completion);
}

function extractContentValue(value: unknown): string {
  if (typeof value === "string") {
    return clean(value);
  }

  if (!Array.isArray(value)) {
    return "";
  }

  for (const block of value) {
    if (!block || typeof block !== "object") {
      continue;
    }

    const text = clean((block as Record<string, unknown>).text);
    if (text) {
      return text;
    }
  }

  return "";
}

async function extractStreamingOrJsonText(
  requestProvider: OpenAICompatibleRequestProvider,
  response: Response,
  streamReadTimeoutMs: number,
): Promise<string> {
  if (!isServerSentEventsResponse(response)) {
    const raw = await response.text();
    return extractText(requestProvider, parseJsonResponseText(raw));
  }

  return clean(
    await extractTextFromServerSentEventsStream(response, streamReadTimeoutMs),
  );
}

function isServerSentEventsResponse(response: Response): boolean {
  return clean(response.headers.get("content-type"))
    .toLowerCase()
    .includes("text/event-stream");
}

function parseJsonResponseText(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    throw new Error(
      `Unrecognized OpenAI-compatible response text: ${formatResponseTextForError(raw)}`,
      { cause: error },
    );
  }
}

function parseJsonResponseTextIfPossible(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

type ServerSentEventTextState = {
  eventDataLines: string[];
  parts: string[];
  done: boolean;
};

async function extractTextFromServerSentEventsStream(
  response: Response,
  streamReadTimeoutMs: number,
): Promise<string> {
  if (!response.body) {
    return extractTextFromServerSentEvents(await response.text());
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const state: ServerSentEventTextState = {
    eventDataLines: [],
    parts: [],
    done: false,
  };
  let pending = "";

  while (true) {
    const read = await readStreamChunkWithTimeout(reader, streamReadTimeoutMs);
    if (read.done) {
      break;
    }

    pending += decoder.decode(read.value, { stream: true });
    pending = consumeCompleteServerSentEventLines(pending, state);
    if (state.done) {
      await cancelReadableStreamReader(reader);
      return state.parts.join("");
    }
  }

  pending += decoder.decode();
  if (pending) {
    consumeServerSentEventLine(pending, state);
  }
  flushServerSentEvent(state);
  return state.parts.join("");
}

function consumeCompleteServerSentEventLines(
  raw: string,
  state: ServerSentEventTextState,
): string {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const remainder = normalized.endsWith("\n") ? "" : lines.pop() ?? "";

  for (const line of lines) {
    consumeServerSentEventLine(line, state);
    if (state.done) {
      return "";
    }
  }

  return remainder;
}

function consumeServerSentEventLine(
  line: string,
  state: ServerSentEventTextState,
): void {
  if (line.length === 0) {
    flushServerSentEvent(state);
    return;
  }
  if (line.startsWith(":")) {
    return;
  }
  if (!line.startsWith("data:")) {
    return;
  }

  state.eventDataLines.push(line.slice("data:".length).replace(/^ /, ""));
}

function flushServerSentEvent(state: ServerSentEventTextState): void {
  if (state.eventDataLines.length === 0) {
    return;
  }

  const payload = state.eventDataLines.join("\n").trim();
  state.eventDataLines = [];
  if (!payload) {
    return;
  }

  if (payload === "[DONE]") {
    state.done = true;
    return;
  }

  const parsed = parseJsonResponseText(payload);
  const providerError = extractProviderErrorMessage(parsed);
  if (providerError) {
    throw new Error(`Model provider returned an error payload: ${providerError}`);
  }

  const text = extractStreamingChunkText(parsed);
  if (text) {
    state.parts.push(text);
  }
  if (hasStreamingTerminalFinishReason(parsed)) {
    state.done = true;
  }
}

async function cancelReadableStreamReader(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<void> {
  try {
    await reader.cancel();
  } catch {
    // The stream already produced the terminal SSE event; cancellation is best-effort.
  }
}

async function readStreamChunkWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          reject(
            new Error(
              `Timed out waiting for OpenAI-compatible streaming response chunk after ${timeoutMs}ms.`,
            ),
          );
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    await cancelReadableStreamReader(reader);
    throw error;
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

function extractTextFromServerSentEvents(raw: string): string {
  const state: ServerSentEventTextState = {
    eventDataLines: [],
    parts: [],
    done: false,
  };

  for (const line of raw.replace(/\r\n/g, "\n").split("\n")) {
    consumeServerSentEventLine(line, state);
    if (state.done) {
      break;
    }
  }
  flushServerSentEvent(state);

  return state.parts.join("");
}

function extractStreamingChunkText(value: unknown): string {
  if (!value || typeof value !== "object") {
    return "";
  }

  const record = value as Record<string, unknown>;
  const responsesApiDelta = extractResponsesApiStreamingDelta(record);
  if (responsesApiDelta) {
    return responsesApiDelta;
  }

  const choices = record.choices;
  if (!Array.isArray(choices)) {
    return "";
  }

  const parts: string[] = [];
  for (const choice of choices) {
    if (!choice || typeof choice !== "object") {
      continue;
    }
    const choiceRecord = choice as Record<string, unknown>;
    parts.push(
      extractStreamingContentFromObject(choiceRecord.delta),
      extractStreamingContentFromObject(choiceRecord.message),
      extractStreamingContentValue(choiceRecord.text),
    );
  }

  return parts.join("");
}

function hasStreamingTerminalFinishReason(value: unknown): boolean {
  if (!value || typeof value !== "object") {
    return false;
  }

  const choices = (value as Record<string, unknown>).choices;
  if (!Array.isArray(choices)) {
    return false;
  }

  return choices.some((choice) => {
    if (!choice || typeof choice !== "object") {
      return false;
    }
    const finishReason = clean(
      (choice as Record<string, unknown>).finish_reason,
    );
    return finishReason.length > 0;
  });
}

function extractResponsesApiStreamingDelta(
  record: Record<string, unknown>,
): string {
  const type = clean(record.type);
  if (
    type === "response.output_text.delta" ||
    type === "response.text.delta"
  ) {
    return extractStreamingContentValue(record.delta);
  }

  if (type === "content_block_delta" && record.delta && typeof record.delta === "object") {
    return extractStreamingContentValue(
      (record.delta as Record<string, unknown>).text,
    );
  }

  return "";
}

function extractStreamingContentFromObject(value: unknown): string {
  if (!value || typeof value !== "object") {
    return "";
  }
  return extractStreamingContentValue((value as Record<string, unknown>).content);
}

function extractStreamingContentValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (!Array.isArray(value)) {
    return "";
  }

  const parts: string[] = [];
  for (const block of value) {
    if (!block || typeof block !== "object") {
      continue;
    }
    const text = (block as Record<string, unknown>).text;
    if (typeof text === "string") {
      parts.push(text);
    }
  }

  return parts.join("");
}

function formatResponseTextForError(raw: string): string {
  const trimmed = clean(raw);
  if (!trimmed) {
    return "(empty response)";
  }
  return trimmed.length > 500
    ? `${trimmed.slice(0, 500)}...`
    : trimmed;
}

function formatUnexpectedResponseShape(
  responseJson: unknown,
  chatCompletionError: z.ZodError,
): string {
  if (!responseJson || typeof responseJson !== "object") {
    return chatCompletionError.message;
  }

  const keys = Object.keys(responseJson as Record<string, unknown>);
  return keys.length > 0
    ? `top-level keys=${keys.join(", ")}`
    : chatCompletionError.message;
}

function formatProviderResponseSummaryForError(raw: string): string {
  const trimmed = clean(raw);
  if (!trimmed) {
    return "response_body=(empty)";
  }
  const parsed = parseJsonResponseTextIfPossible(trimmed);
  if (parsed && typeof parsed === "object") {
    const providerError = extractProviderErrorDiagnostic(parsed);
    if (providerError.type || providerError.code || providerError.message) {
      return "response_body=provider_error_payload";
    }
    const keys = Object.keys(parsed as Record<string, unknown>);
    return keys.length > 0
      ? `response_body_json_keys=${keys.join(",")}`
      : "response_body_json_keys=(none)";
  }
  return `response_body_text_chars=${trimmed.length}`;
}

function extractProviderErrorMessage(responseJson: unknown): string {
  const diagnostic = extractProviderErrorDiagnostic(responseJson);
  const details = [
    diagnostic.message,
    diagnostic.type ? `type=${diagnostic.type}` : "",
    diagnostic.code ? `code=${diagnostic.code}` : "",
  ]
    .filter(Boolean)
    .join(" | ");
  return details;
}

function extractProviderErrorDiagnostic(responseJson: unknown): {
  type?: string;
  code?: string;
  message?: string;
} {
  if (!responseJson || typeof responseJson !== "object") {
    return {};
  }

  const errorValue = (responseJson as Record<string, unknown>).error;
  if (!errorValue) {
    return {};
  }

  if (typeof errorValue === "string") {
    return { message: truncateDiagnosticText(errorValue) };
  }

  if (typeof errorValue !== "object") {
    return { message: truncateDiagnosticText(errorValue) };
  }

  const errorRecord = errorValue as Record<string, unknown>;
  return {
    type: truncateDiagnosticText(errorRecord.type),
    code: truncateDiagnosticText(errorRecord.code),
    message: truncateDiagnosticText(errorRecord.message),
  };
}

function buildProviderTransportDiagnostic(params: {
  requestProvider: OpenAICompatibleRequestProvider;
  requestMode: "stream" | "non-stream";
  response: Response;
  isSse: boolean;
  emptyContentAttemptIndex?: number;
  providerError?: {
    type?: string;
    code?: string;
    message?: string;
  };
}): Record<string, unknown> {
  const diagnostic: Record<string, unknown> = {
    requestMode: params.requestMode,
    requestProvider: params.requestProvider,
    httpStatus: params.response.status,
    contentType: truncateDiagnosticText(params.response.headers.get("content-type")),
    isSse: params.isSse,
  };
  if (typeof params.emptyContentAttemptIndex === "number") {
    diagnostic.emptyContentAttemptIndex = params.emptyContentAttemptIndex;
  }
  if (params.providerError) {
    const providerError: Record<string, string> = {};
    if (params.providerError.type) {
      providerError.type = params.providerError.type;
    }
    if (params.providerError.code) {
      providerError.code = params.providerError.code;
    }
    if (params.providerError.message) {
      providerError.message = params.providerError.message;
    }
    if (Object.keys(providerError).length > 0) {
      diagnostic.providerError = providerError;
    }
  }
  return diagnostic;
}

function formatProviderTransportDiagnostic(
  diagnostic: Record<string, unknown>,
): string {
  return `PROVIDER_TRANSPORT_DIAGNOSTIC ${JSON.stringify(diagnostic)}`;
}

function truncateDiagnosticText(value: unknown): string {
  const text = clean(value).replace(/\s+/g, " ");
  if (text.length <= 240) {
    return text;
  }
  return `${text.slice(0, 240)}...`;
}

function normalizeExplicitProvider(
  provider: string | undefined,
): OpenAICompatibleRequestProvider | null {
  const normalized = clean(provider).toLowerCase();
  if (!normalized) {
    return null;
  }
  if (normalized === "zhipu") {
    return "zhipu";
  }
  if (normalized === "anthropic") {
    return "anthropic";
  }
  if (normalized === "openai") {
    return "openai";
  }
  return null;
}

function clean(value: unknown): string {
  return String(value ?? "").trim();
}

async function performOpenAICompatibleRequestWithRetry(params: {
  url: string;
  headers: Record<string, string>;
  body: string;
  requestTimeoutMs: number;
  networkRetryCount: number;
  networkRetryBackoffMs: number;
  provider?: string;
  model: string;
}): Promise<Response> {
  let lastError: unknown;
  for (let attemptIndex = 0; attemptIndex <= params.networkRetryCount; attemptIndex += 1) {
    try {
      return await fetch(params.url, {
        method: "POST",
        headers: params.headers,
        body: params.body,
        signal: AbortSignal.timeout(params.requestTimeoutMs),
      });
    } catch (error) {
      lastError = error;
      if (attemptIndex >= params.networkRetryCount) {
        break;
      }
      if (!isRetryableOpenAICompatibleNetworkError(error)) {
        break;
      }
      await sleep(params.networkRetryBackoffMs * (attemptIndex + 1));
    }
  }
  throw createOpenAICompatibleNetworkError({
    error: lastError,
    provider: params.provider,
    model: params.model,
    url: params.url,
  });
}

function isRetryableOpenAICompatibleNetworkError(error: unknown): boolean {
  const detail = error instanceof Error
    ? clean(error.message).toLowerCase()
    : clean(error).toLowerCase();
  if (!detail) {
    return false;
  }
  return /fetch failed|aborted due to timeout|timed?\s*out|network/.test(detail);
}

function resolvePositiveIntegerFromEnv(
  envName: string,
  fallback: number,
): number {
  const value = Number.parseInt(clean(process.env[envName]), 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function resolveNonNegativeIntegerFromEnv(
  envName: string,
  fallback: number,
): number {
  const value = Number.parseInt(clean(process.env[envName]), 10);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function createOpenAICompatibleNetworkError(params: {
  error: unknown;
  provider?: string;
  model: string;
  url: string;
}): Error {
  const detail = params.error instanceof Error
    ? params.error.message
    : String(params.error);
  return new Error(
    `Model network request failed for provider "${params.provider ?? "openai-compatible"}" ` +
    `model "${params.model}" at ${formatRequestHost(params.url)}: ${detail}`,
    { cause: params.error },
  );
}

function formatRequestHost(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.origin;
  } catch {
    return url;
  }
}
