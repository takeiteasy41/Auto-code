import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDefaultModelClient,
  renderDefaultModelClientDebugReport,
} from "./defaultModelClientFactory.js";
import {
  buildPayload,
  buildRequestHeaders,
  extractText,
  inferProvider,
  normalizeRequestUrl,
  OpenAICompatibleClient,
  resolveOpenAICompatibleMaxTokens,
  resolveOpenAICompatibleNetworkRetryConfig,
  resolveRequestProvider,
} from "./openaiCompatible.js";

async function main(): Promise<void> {
  assert.equal(
    inferProvider("minimax-m2.5", "https://ark.cn-beijing.volces.com/api/coding"),
    "anthropic",
  );
  assert.equal(
    inferProvider("doubao-seed-2.0-pro", "https://ark.cn-beijing.volces.com/api/coding/v3"),
    "openai",
  );
  assert.equal(
    resolveRequestProvider({
      provider: "ark",
      model: "minimax-m2.5",
      baseUrl: "https://ark.cn-beijing.volces.com/api/coding",
    }),
    "anthropic",
  );
  assert.equal(
    normalizeRequestUrl(
      "anthropic",
      "https://ark.cn-beijing.volces.com/api/coding",
    ),
    "https://ark.cn-beijing.volces.com/api/coding/v1/messages",
  );
  assert.equal(
    normalizeRequestUrl(
      "openai",
      "https://ark.cn-beijing.volces.com/api/coding/v3",
    ),
    "https://ark.cn-beijing.volces.com/api/coding/v3/chat/completions",
  );
  assert.deepEqual(
    buildRequestHeaders({
      requestProvider: "anthropic",
      apiKey: "test-key",
      anthropicVersion: "2023-06-01",
    }),
    {
      Authorization: "Bearer test-key",
      "x-api-key": "test-key",
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
  );

  const anthropicPayload = buildPayload({
    requestProvider: "anthropic",
    provider: "ark",
    model: "minimax-m2.5",
    baseUrl: "https://ark.cn-beijing.volces.com/api/coding",
    messages: [
      { role: "system", content: "You are a concise assistant." },
      { role: "user", content: "introduce yourself in a concise way." },
    ],
    temperature: 0,
    maxTokens: 256,
  });
  assert.equal(anthropicPayload.model, "minimax-m2.5");
  assert.equal(anthropicPayload.system, "You are a concise assistant.");
  assert.deepEqual(anthropicPayload.messages, [
    {
      role: "user",
      content: [{ type: "text", text: "introduce yourself in a concise way." }],
    },
  ]);

  assert.equal(
    normalizeRequestUrl("openai", "https://api.openai.com"),
    "https://api.openai.com/v1/chat/completions",
  );
  assert.equal(
    normalizeRequestUrl("openai", "https://api.openai.com/v1"),
    "https://api.openai.com/v1/chat/completions",
  );
  assert.equal(
    normalizeRequestUrl({
      requestProvider: "openai",
      baseUrl: "https://gateway.example.test/",
      wireApi: "responses",
    }),
    "https://gateway.example.test/responses",
  );
  assert.equal(
    normalizeRequestUrl({
      requestProvider: "openai",
      baseUrl: "https://api.openai.com/v1",
      wireApi: "responses",
    }),
    "https://api.openai.com/v1/responses",
  );
  assert.equal(
    normalizeRequestUrl("zhipu", "https://open.bigmodel.cn/api/paas/v4"),
    "https://open.bigmodel.cn/api/paas/v4/chat/completions",
  );

  const arkOpenAIPayload = buildPayload({
    requestProvider: "openai",
    provider: "ark",
    model: "doubao-seed-2.0-pro",
    baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v3",
    messages: [{ role: "user", content: "reply with one json object" }],
    temperature: 0,
    maxTokens: 128,
  });
  assert.equal("response_format" in arkOpenAIPayload, false);

  const openAIPayload = buildPayload({
    requestProvider: "openai",
    provider: "openai",
    model: "gpt-4.1-mini",
    baseUrl: "https://api.openai.com/v1",
    messages: [{ role: "user", content: "reply with one json object" }],
    temperature: 0,
    maxTokens: 128,
  });
  assert.deepEqual(openAIPayload.response_format, { type: "json_object" });

  const proxiedOpenAIPayload = buildPayload({
    requestProvider: "openai",
    provider: "auto-code",
    model: "gpt-5.4",
    baseUrl: "https://gateway.example.test/",
    messages: [{ role: "user", content: "introduce yourself in a concise way." }],
    temperature: 0,
    maxTokens: 256,
  });
  assert.equal("response_format" in proxiedOpenAIPayload, false);

  const streamingOpenAIPayload = buildPayload({
    requestProvider: "openai",
    provider: "auto-code",
    model: "gpt-5.4",
    baseUrl: "https://gateway.example.test/",
    messages: [{ role: "user", content: "reply with OK" }],
    temperature: 0,
    maxTokens: 16,
    stream: true,
  });
  assert.equal(streamingOpenAIPayload.stream, true);

  const responsesApiPayload = buildPayload({
    requestProvider: "openai",
    provider: "auto-code",
    model: "gpt-5.4",
    baseUrl: "https://gateway.example.test/",
    messages: [
      { role: "system", content: "You are concise." },
      { role: "user", content: "reply with OK" },
      { role: "assistant", content: "Thinking about it." },
    ],
    temperature: 0,
    maxTokens: 16,
    stream: true,
    wireApi: "responses",
  });
  assert.equal(responsesApiPayload.model, "gpt-5.4");
  assert.equal(responsesApiPayload.instructions, "You are concise.");
  assert.equal(responsesApiPayload.temperature, 0);
  assert.equal(responsesApiPayload.max_output_tokens, 16);
  assert.equal(responsesApiPayload.store, false);
  assert.equal(responsesApiPayload.stream, true);
  assert.equal("messages" in responsesApiPayload, false);
  assert.equal("max_tokens" in responsesApiPayload, false);
  assert.deepEqual(responsesApiPayload.input, [
    {
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: "reply with OK" }],
    },
    {
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "Thinking about it." }],
    },
  ]);

  const previousForceJsonObject =
    process.env.AUTO_CODE_OPENAI_COMPAT_FORCE_JSON_OBJECT;
  process.env.AUTO_CODE_OPENAI_COMPAT_FORCE_JSON_OBJECT = "1";
  try {
    const forcedArkPayload = buildPayload({
      requestProvider: "openai",
      provider: "ark",
      model: "doubao-seed-2.0-pro",
      baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v3",
      messages: [{ role: "user", content: "reply with one json object" }],
      temperature: 0,
      maxTokens: 128,
    });
    assert.deepEqual(forcedArkPayload.response_format, {
      type: "json_object",
    });
  } finally {
    if (typeof previousForceJsonObject === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_FORCE_JSON_OBJECT =
        previousForceJsonObject;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_FORCE_JSON_OBJECT;
    }
  }

  assert.equal(
    extractText("anthropic", {
      content: [{ type: "text", text: "OK" }],
    }),
    "OK",
  );
  assert.equal(
    extractText("openai", {
      choices: [{ message: { content: "OK" } }],
    }),
    "OK",
  );
  assert.equal(
    extractText("openai", {
      output: [{
        content: [{ type: "output_text", text: "RESPONSES OK" }],
      }],
    }),
    "RESPONSES OK",
  );
  assert.equal(
    extractText("openai", {
      message: {
        content: "DIRECT MESSAGE OK",
      },
    }),
    "DIRECT MESSAGE OK",
  );

  const previousTimeoutMs = process.env.AUTO_CODE_OPENAI_COMPAT_REQUEST_TIMEOUT_MS;
  const previousRetryCount = process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT;
  const previousRetryBackoffMs =
    process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_BACKOFF_MS;
  const previousEmptyContentRetryCount =
    process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT;
  const previousMaxTokens = process.env.AUTO_CODE_OPENAI_COMPAT_MAX_TOKENS;
  try {
    delete process.env.AUTO_CODE_OPENAI_COMPAT_REQUEST_TIMEOUT_MS;
    delete process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT;
    delete process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_BACKOFF_MS;
    delete process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT;
    delete process.env.AUTO_CODE_OPENAI_COMPAT_MAX_TOKENS;
    assert.deepEqual(resolveOpenAICompatibleNetworkRetryConfig(), {
      requestTimeoutMs: 60000,
      networkRetryCount: 1,
      networkRetryBackoffMs: 2000,
      emptyContentRetryCount: 1,
    });
    assert.equal(resolveOpenAICompatibleMaxTokens(), 1024);
    assert.equal(resolveOpenAICompatibleMaxTokens(384), 384);

    process.env.AUTO_CODE_OPENAI_COMPAT_REQUEST_TIMEOUT_MS = "180000";
    process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT = "2";
    process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_BACKOFF_MS = "5000";
    process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT = "3";
    process.env.AUTO_CODE_OPENAI_COMPAT_MAX_TOKENS = "256";
    assert.deepEqual(resolveOpenAICompatibleNetworkRetryConfig(), {
      requestTimeoutMs: 180000,
      networkRetryCount: 2,
      networkRetryBackoffMs: 5000,
      emptyContentRetryCount: 3,
    });
    assert.equal(resolveOpenAICompatibleMaxTokens(), 256);
  } finally {
    if (typeof previousTimeoutMs === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_REQUEST_TIMEOUT_MS = previousTimeoutMs;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_REQUEST_TIMEOUT_MS;
    }
    if (typeof previousRetryCount === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT =
        previousRetryCount;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT;
    }
    if (typeof previousRetryBackoffMs === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_BACKOFF_MS =
        previousRetryBackoffMs;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_BACKOFF_MS;
    }
    if (typeof previousEmptyContentRetryCount === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT =
        previousEmptyContentRetryCount;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT;
    }
    if (typeof previousMaxTokens === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_MAX_TOKENS = previousMaxTokens;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_MAX_TOKENS;
    }
  }

  await retriesEmptyOpenAICompletionContent();
  await reportsSanitizedEmptyContentDiagnostics();
  await reportsSanitizedHttpProviderErrorDiagnostics();
  await readsStreamingOpenAICompletionContent();
  await stopsStreamingReadAtDoneWithoutWaitingForClosedBody();
  await stopsStreamingReadAtFinishReasonWithoutDone();
  await timesOutStreamingReadWhenBodyNeverFinishes();
  await canDisableStreamingOpenAICompletionContent();
  await canUseResponsesApiWireForOpenAICompatibleClient();
  await prefersAutoCodeDirectEnvOverEnvFileModelProfile();

  console.log("OpenAI-compatible adapter smoke passed.");
}

async function prefersAutoCodeDirectEnvOverEnvFileModelProfile(): Promise<void> {
  const tempRoot = await mkdtemp(join(tmpdir(), "auto-code-model-config-"));
  try {
    const envDir = join(tempRoot, ".auto-code");
    await mkdir(envDir, { recursive: true });
    await writeFile(
      join(envDir, "local.env"),
      [
        "OPENAI_API_KEY=profile-key",
        "OPENAI_BASE_URL=https://wrong-profile.example/v1",
        "",
        "AUTO_CODE_PROVIDER=openai-compatible",
        "AUTO_CODE_API_KEY=direct-key",
        "AUTO_CODE_BASE_URL=https://gateway.example.test/",
        "AUTO_CODE_MODEL=gpt-5.4",
        "",
        "model_name: gpt-5.4",
        "",
        "models:",
        "  gpt-5.4:",
        "    provider: openai",
        "    api_key_env: OPENAI_API_KEY",
        "    base_url_env: OPENAI_BASE_URL",
        "    model: gpt-5.4",
        "",
      ].join("\n"),
      "utf8",
    );

    await withTemporaryModelEnvironment(async () => {
      const report = renderDefaultModelClientDebugReport("openai-compatible", {
        searchFrom: tempRoot,
      });
      assert.match(report, /- Provider filter: auto-code \(AUTO_CODE_PROVIDER/);
      assert.match(report, /- Resolution strategy: direct-env/);
      assert.match(
        report,
        /- Final base URL: AUTO_CODE_BASE_URL=https:\/\/gateway\.example\.test\//,
      );

      const previousFetch = globalThis.fetch;
      let capturedUrl = "";
      let capturedBody: Record<string, unknown> = {};
      globalThis.fetch = async (input, init) => {
        capturedUrl = String(input);
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          [
            'data: {"choices":[{"delta":{"content":"O"}}]}',
            "",
            'data: {"choices":[{"delta":{"content":"K"}}]}',
            "",
            "data: [DONE]",
            "",
          ].join("\n"),
          {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          },
        );
      };

      try {
        const client = createDefaultModelClient("openai-compatible", {
          searchFrom: tempRoot,
        });
        assert.equal(await client.complete([{ role: "user", content: "Hi" }]), "OK");
        assert.equal(capturedUrl, "https://gateway.example.test/v1/chat/completions");
        assert.equal(capturedBody.model, "gpt-5.4");
        assert.equal(capturedBody.stream, true);
        assert.equal(Object.hasOwn(capturedBody, "response_format"), false);
        assert.deepEqual(capturedBody.messages, [
          { role: "user", content: "Hi" },
        ]);
      } finally {
        globalThis.fetch = previousFetch;
      }
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

async function withTemporaryModelEnvironment(
  run: () => Promise<void>,
): Promise<void> {
  const names = [
    "AUTO_CODE_PROVIDER",
    "AUTO_CODE_API_KEY",
    "AUTO_CODE_BASE_URL",
    "AUTO_CODE_MODEL",
    "AUTO_CODE_MODEL_NAME",
    "MODEL_NAME",
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
    "OPENAI_MODEL",
    "ZHIPU_API_KEY",
    "ZHIPU_BASE_URL",
    "ZHIPU_MODEL",
    "ARK_API_KEY",
    "ARK_BASE_URL",
    "ARK_MODEL",
    "AUTO_CODE_OPENAI_COMPAT_FORCE_JSON_OBJECT",
    "AUTO_CODE_OPENAI_COMPAT_STREAM",
    "AUTO_CODE_OPENAI_COMPAT_WIRE_API",
  ];
  const previousValues = new Map<string, string | undefined>(
    names.map((name) => [name, process.env[name]]),
  );
  for (const name of names) {
    delete process.env[name];
  }

  try {
    await run();
  } finally {
    for (const [name, value] of previousValues) {
      if (typeof value === "string") {
        process.env[name] = value;
      } else {
        delete process.env[name];
      }
    }
  }
}

async function readsStreamingOpenAICompletionContent(): Promise<void> {
  const previousFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> = {};
  globalThis.fetch = async (_input, init) => {
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(
      [
        'data: {"choices":[{"delta":{"content":"STREAM "}}]}',
        "",
        'data: {"choices":[{"delta":{"content":"OK"}}]}',
        "",
        "data: [DONE]",
        "",
      ].join("\n"),
      {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      },
    );
  };

  try {
    const client = new OpenAICompatibleClient({
      apiKey: "test-key",
      model: "gpt-5.4",
      baseUrl: "https://api.example.test/v1",
      provider: "openai",
    });
    assert.equal(
      await client.complete([{ role: "user", content: "reply with OK" }]),
      "STREAM OK",
    );
    assert.equal(capturedBody.stream, true);
  } finally {
    globalThis.fetch = previousFetch;
  }
}

async function stopsStreamingReadAtDoneWithoutWaitingForClosedBody(): Promise<void> {
  const previousFetch = globalThis.fetch;
  let cancelled = false;
  globalThis.fetch = async () => {
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              [
                'data: {"choices":[{"delta":{"content":"FAST "}}]}',
                "",
                'data: {"choices":[{"delta":{"content":"DONE"}}]}',
                "",
                "data: [DONE]",
                "",
              ].join("\n"),
            ),
          );
        },
        cancel() {
          cancelled = true;
        },
      }),
      {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      },
    );
  };

  try {
    const client = new OpenAICompatibleClient({
      apiKey: "test-key",
      model: "gpt-5.4",
      baseUrl: "https://api.example.test/v1",
      provider: "openai",
    });
    const result = await Promise.race([
      client.complete([{ role: "user", content: "reply with OK" }]),
      rejectAfterMs(500, "stream read waited for body close after [DONE]"),
    ]);
    assert.equal(result, "FAST DONE");
    assert.equal(cancelled, true);
  } finally {
    globalThis.fetch = previousFetch;
  }
}

async function stopsStreamingReadAtFinishReasonWithoutDone(): Promise<void> {
  const previousFetch = globalThis.fetch;
  let cancelled = false;
  globalThis.fetch = async () => {
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              [
                'data: {"choices":[{"delta":{"content":"FINISH"}}]}',
                "",
                'data: {"choices":[{"delta":{"content":""},"finish_reason":"stop"}]}',
                "",
              ].join("\n"),
            ),
          );
        },
        cancel() {
          cancelled = true;
        },
      }),
      {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      },
    );
  };

  try {
    const client = new OpenAICompatibleClient({
      apiKey: "test-key",
      model: "gpt-5.4",
      baseUrl: "https://api.example.test/v1",
      provider: "openai",
    });
    const result = await Promise.race([
      client.complete([{ role: "user", content: "reply with OK" }]),
      rejectAfterMs(500, "stream read waited for [DONE] after finish_reason"),
    ]);
    assert.equal(result, "FINISH");
    assert.equal(cancelled, true);
  } finally {
    globalThis.fetch = previousFetch;
  }
}

async function timesOutStreamingReadWhenBodyNeverFinishes(): Promise<void> {
  const previousFetch = globalThis.fetch;
  const previousTimeoutMs = process.env.AUTO_CODE_OPENAI_COMPAT_REQUEST_TIMEOUT_MS;
  const previousNetworkRetryCount =
    process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT;
  const previousEmptyRetryCount =
    process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT;
  let cancelled = false;
  process.env.AUTO_CODE_OPENAI_COMPAT_REQUEST_TIMEOUT_MS = "25";
  process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT = "0";
  process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT = "0";
  globalThis.fetch = async () => {
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              [
                'data: {"choices":[{"delta":{"content":"PARTIAL"}}]}',
                "",
              ].join("\n"),
            ),
          );
        },
        cancel() {
          cancelled = true;
        },
      }),
      {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      },
    );
  };

  try {
    const client = new OpenAICompatibleClient({
      apiKey: "test-key",
      model: "gpt-5.4",
      baseUrl: "https://api.example.test/v1",
      provider: "openai",
    });
    await assert.rejects(
      client.complete([{ role: "user", content: "reply with OK" }]),
      /Timed out waiting for OpenAI-compatible streaming response chunk after 25ms/,
    );
    assert.equal(cancelled, true);
  } finally {
    globalThis.fetch = previousFetch;
    if (typeof previousTimeoutMs === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_REQUEST_TIMEOUT_MS = previousTimeoutMs;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_REQUEST_TIMEOUT_MS;
    }
    if (typeof previousNetworkRetryCount === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT =
        previousNetworkRetryCount;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT;
    }
    if (typeof previousEmptyRetryCount === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT =
        previousEmptyRetryCount;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT;
    }
  }
}

async function canDisableStreamingOpenAICompletionContent(): Promise<void> {
  const previousFetch = globalThis.fetch;
  const previousStream = process.env.AUTO_CODE_OPENAI_COMPAT_STREAM;
  let capturedBody: Record<string, unknown> = {};
  process.env.AUTO_CODE_OPENAI_COMPAT_STREAM = "0";
  globalThis.fetch = async (_input, init) => {
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: "SYNC OK" } }],
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  };

  try {
    const client = new OpenAICompatibleClient({
      apiKey: "test-key",
      model: "gpt-5.4",
      baseUrl: "https://api.example.test/v1",
      provider: "openai",
    });
    assert.equal(
      await client.complete([{ role: "user", content: "reply with OK" }]),
      "SYNC OK",
    );
    assert.equal(Object.hasOwn(capturedBody, "stream"), false);
  } finally {
    globalThis.fetch = previousFetch;
    if (typeof previousStream === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_STREAM = previousStream;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_STREAM;
    }
  }
}

async function canUseResponsesApiWireForOpenAICompatibleClient(): Promise<void> {
  const previousFetch = globalThis.fetch;
  const previousWireApi = process.env.AUTO_CODE_OPENAI_COMPAT_WIRE_API;
  const previousNetworkRetryCount =
    process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT;
  let capturedUrl = "";
  let capturedBody: Record<string, unknown> = {};
  let capturedHeaders: Record<string, string> = {};

  process.env.AUTO_CODE_OPENAI_COMPAT_WIRE_API = "responses";
  process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT = "0";
  globalThis.fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    capturedHeaders = init?.headers as Record<string, string>;
    return new Response(
      [
        'data: {"type":"response.output_text.delta","delta":"RESPONSES "}',
        "",
        'data: {"type":"response.output_text.delta","delta":"OK"}',
        "",
        'data: {"type":"response.completed","response":{"status":"completed"}}',
        "",
        "data: [DONE]",
        "",
      ].join("\n"),
      {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      },
    );
  };

  try {
    const client = new OpenAICompatibleClient({
      apiKey: "test-key",
      model: "gpt-5.4",
      baseUrl: "https://gateway.example.test/",
      provider: "openai",
    });
    assert.equal(
      await client.complete([
        { role: "system", content: "You are concise." },
        { role: "user", content: "reply with OK" },
      ]),
      "RESPONSES OK",
    );
    assert.equal(capturedUrl, "https://gateway.example.test/responses");
    assert.equal(capturedHeaders.Authorization, "Bearer test-key");
    assert.equal(capturedHeaders["Content-Type"], "application/json");
    assert.equal(capturedBody.model, "gpt-5.4");
    assert.equal(capturedBody.instructions, "You are concise.");
    assert.equal(capturedBody.max_output_tokens, 1024);
    assert.equal(capturedBody.stream, true);
    assert.equal(capturedBody.store, false);
    assert.equal("messages" in capturedBody, false);
    assert.equal("max_tokens" in capturedBody, false);
    assert.deepEqual(capturedBody.input, [
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "reply with OK" }],
      },
    ]);
  } finally {
    globalThis.fetch = previousFetch;
    if (typeof previousWireApi === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_WIRE_API = previousWireApi;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_WIRE_API;
    }
    if (typeof previousNetworkRetryCount === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT =
        previousNetworkRetryCount;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT;
    }
  }
}

async function rejectAfterMs(ms: number, message: string): Promise<never> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
  throw new Error(message);
}

async function retriesEmptyOpenAICompletionContent(): Promise<void> {
  const previousFetch = globalThis.fetch;
  const previousEmptyRetryCount =
    process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT;
  const previousNetworkRetryCount =
    process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT;
  const previousNetworkBackoffMs =
    process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_BACKOFF_MS;
  let requestCount = 0;

  process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT = "1";
  process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT = "0";
  process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_BACKOFF_MS = "1";
  globalThis.fetch = async () => {
    requestCount += 1;
    const content = requestCount === 1 ? null : "OK";
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: { content },
            finish_reason: "stop",
          },
        ],
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  };

  try {
    const client = new OpenAICompatibleClient({
      apiKey: "test-key",
      model: "gpt-5.4",
      baseUrl: "https://api.example.test/v1",
      provider: "openai",
    });
    assert.equal(
      await client.complete([{ role: "user", content: "reply with json" }]),
      "OK",
    );
    assert.equal(requestCount, 2);
  } finally {
    globalThis.fetch = previousFetch;
    if (typeof previousEmptyRetryCount === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT =
        previousEmptyRetryCount;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT;
    }
    if (typeof previousNetworkRetryCount === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT =
        previousNetworkRetryCount;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT;
    }
    if (typeof previousNetworkBackoffMs === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_BACKOFF_MS =
        previousNetworkBackoffMs;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_BACKOFF_MS;
    }
  }
}

async function reportsSanitizedEmptyContentDiagnostics(): Promise<void> {
  const previousFetch = globalThis.fetch;
  const previousEmptyRetryCount =
    process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT;
  const previousNetworkRetryCount =
    process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT;
  const previousStream = process.env.AUTO_CODE_OPENAI_COMPAT_STREAM;

  process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT = "0";
  process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT = "0";
  process.env.AUTO_CODE_OPENAI_COMPAT_STREAM = "0";
  globalThis.fetch = async () => new Response(
    JSON.stringify({
      choices: [{ message: { content: null } }],
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    },
  );

  try {
    const client = new OpenAICompatibleClient({
      apiKey: "test-key",
      model: "gpt-5.4",
      baseUrl: "https://api.example.test/v1",
      provider: "openai",
    });
    await assert.rejects(
      client.complete([{ role: "user", content: "reply with json" }]),
      (error: unknown) => {
        assert(error instanceof Error);
        assert.match(error.message, /Model returned empty content/);
        assert.match(error.message, /PROVIDER_TRANSPORT_DIAGNOSTIC/);
        assert.match(error.message, /"requestMode":"non-stream"/);
        assert.match(error.message, /"requestProvider":"openai"/);
        assert.match(error.message, /"httpStatus":200/);
        assert.match(error.message, /"contentType":"application\/json; charset=utf-8"/);
        assert.match(error.message, /"isSse":false/);
        assert.match(error.message, /"emptyContentAttemptIndex":0/);
        assert.doesNotMatch(error.message, /test-key/);
        assert.doesNotMatch(error.message, /reply with json/);
        assert.doesNotMatch(error.message, /choices/);
        return true;
      },
    );
  } finally {
    globalThis.fetch = previousFetch;
    if (typeof previousEmptyRetryCount === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT =
        previousEmptyRetryCount;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_EMPTY_CONTENT_RETRY_COUNT;
    }
    if (typeof previousNetworkRetryCount === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT =
        previousNetworkRetryCount;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT;
    }
    if (typeof previousStream === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_STREAM = previousStream;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_STREAM;
    }
  }
}

async function reportsSanitizedHttpProviderErrorDiagnostics(): Promise<void> {
  const previousFetch = globalThis.fetch;
  const previousNetworkRetryCount =
    process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT;
  const providerBody = {
    error: {
      code: "api_error",
      type: "api_error",
      message: "Upstream stream ended without a terminal response event",
      secret: "do-not-log-this",
    },
  };

  process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT = "0";
  globalThis.fetch = async () => new Response(
    JSON.stringify(providerBody),
    {
      status: 502,
      headers: { "Content-Type": "application/json" },
    },
  );

  try {
    const client = new OpenAICompatibleClient({
      apiKey: "test-key",
      model: "gpt-5.4",
      baseUrl: "https://api.example.test/v1",
      provider: "openai",
    });
    await assert.rejects(
      client.complete([{ role: "user", content: "reply with json" }]),
      (error: unknown) => {
        assert(error instanceof Error);
        assert.match(error.message, /Model request failed/);
        assert.match(error.message, /502 response_body=provider_error_payload/);
        assert.match(error.message, /PROVIDER_TRANSPORT_DIAGNOSTIC/);
        assert.match(error.message, /"requestMode":"stream"/);
        assert.match(error.message, /"requestProvider":"openai"/);
        assert.match(error.message, /"httpStatus":502/);
        assert.match(error.message, /"contentType":"application\/json"/);
        assert.match(error.message, /"isSse":false/);
        assert.match(error.message, /"type":"api_error"/);
        assert.match(error.message, /"code":"api_error"/);
        assert.match(error.message, /"message":"Upstream stream ended without a terminal response event"/);
        assert.doesNotMatch(error.message, /test-key/);
        assert.doesNotMatch(error.message, /reply with json/);
        assert.doesNotMatch(error.message, /do-not-log-this/);
        assert.doesNotMatch(error.message, /\{"error":/);
        return true;
      },
    );
  } finally {
    globalThis.fetch = previousFetch;
    if (typeof previousNetworkRetryCount === "string") {
      process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT =
        previousNetworkRetryCount;
    } else {
      delete process.env.AUTO_CODE_OPENAI_COMPAT_NETWORK_RETRY_COUNT;
    }
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
