"use strict";

/**
 * cudaweb as an NVIDIA PAIR engine.
 *
 * PAIR routes requests to engines on each machine through a local proxy. This
 * is the engine end: a loopback-only HTTP server that answers the same routes
 * PAIR expects of LM Studio, backed by cudaweb's own OpenAI-compatible
 * endpoint on the app's server:
 *
 *   GET  /v1/models            OpenAI list - PAIR's ready and health probe
 *   GET  /api/v1/models        LM Studio's native list - PAIR's model inventory,
 *                              which decides whether this node is eligible for
 *                              a request at all
 *   POST /v1/chat/completions  forwarded, streaming included
 *   POST /v1/completions       answered through chat (non-streaming)
 *
 * Everything that would change what is loaded (pull, load, unload, delete)
 * answers 501 and says to use the app. Placement across machines is a
 * decision cudaweb makes with the operator; PAIR is not given a lever that
 * could evict a model spread over a Tailscale cluster.
 *
 * Loopback only. PAIR's proxy on this machine is what peers reach, over
 * PAIR's own mTLS, and it forwards here.
 */

const http = require("http");

const { CUDAWEB_ENGINE_PORT } = require("../../lib/pair/pair");

const APP_PORT = 1717;
const APP_API = "/api/cudawebdc/v1";

let server = null;
let listening = false;

function isRunning() {
  return Boolean(server && listening);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function openAiError(res, status, message, code) {
  sendJson(res, status, { error: { message, type: status >= 500 ? "server_error" : "invalid_request_error", code } });
}

/** Forward to the app's server and stream the answer back unchanged. */
function forward(req, res, targetPath, body) {
  const upstream = http.request(
    {
      host: "127.0.0.1",
      port: APP_PORT,
      path: targetPath,
      method: req.method,
      headers: {
        "content-type": req.headers["content-type"] || "application/json",
        ...(body ? { "content-length": Buffer.byteLength(body) } : {}),
      },
      timeout: 900000,
    },
    (up) => {
      const headers = { "Content-Type": up.headers["content-type"] || "application/json" };
      if (up.headers["cache-control"]) headers["Cache-Control"] = up.headers["cache-control"];
      res.writeHead(up.statusCode || 502, headers);
      up.pipe(res);
    },
  );
  upstream.on("timeout", () => upstream.destroy(new Error("timed out")));
  upstream.on("error", (err) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    openAiError(res, 503, `cudaweb is not serving yet (${err.message}).`, "cudaweb_unavailable");
  });
  // A client that disconnects mid-stream must not leave a generation running.
  res.on("close", () => upstream.destroy());
  if (body) upstream.write(body);
  upstream.end();
}

/** Ask the app for its OpenAI model list. */
function fetchModels() {
  return new Promise((resolve) => {
    const req = http.get(
      { host: "127.0.0.1", port: APP_PORT, path: `${APP_API}/models`, timeout: 8000 },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () => {
          try {
            const parsed = JSON.parse(text);
            resolve({ ok: res.statusCode === 200, data: Array.isArray(parsed.data) ? parsed.data : [] });
          } catch (_) {
            resolve({ ok: false, data: [] });
          }
        });
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve({ ok: false, data: [] }));
  });
}

function readBody(req, limit = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function handle(req, res) {
  const url = new URL(req.url, "http://127.0.0.1");
  const route = url.pathname.replace(/\/+$/, "") || "/";

  // Health and PAIR's ready probe. Answers 200 with an empty list while
  // nothing is loaded: the engine is up, it simply has nothing to offer, and
  // PAIR's inventory then keeps requests away from this node.
  if (req.method === "GET" && route === "/v1/models") {
    const models = await fetchModels();
    if (!models.ok) {
      openAiError(res, 503, "cudaweb is starting.", "cudaweb_starting");
      return;
    }
    sendJson(res, 200, { object: "list", data: models.data });
    return;
  }

  // LM Studio's native REST shape, which PAIR's list_models and
  // loaded_models actions read (field `key`, loaded when `loaded_instances`
  // is non-empty). Everything cudaweb lists is resident, so every entry is
  // loaded.
  if (req.method === "GET" && route === "/api/v1/models") {
    const models = await fetchModels();
    sendJson(res, models.ok ? 200 : 503, {
      models: models.data.map((m) => ({
        type: "llm",
        publisher: "cudaweb",
        key: m.id,
        display_name: m.id,
        loaded_instances: [{ id: m.id, config: {} }],
        cudaweb: m.cudawebdc || null,
      })),
    });
    return;
  }

  if (req.method === "POST" && route === "/v1/chat/completions") {
    let body;
    try {
      body = await readBody(req);
    } catch (err) {
      openAiError(res, 413, err.message, "body_too_large");
      return;
    }
    forward(req, res, `${APP_API}/chat/completions`, body);
    return;
  }

  // Legacy completions, answered through chat. Streaming is refused rather
  // than faked.
  if (req.method === "POST" && route === "/v1/completions") {
    let parsed;
    try {
      parsed = JSON.parse(await readBody(req));
    } catch (err) {
      openAiError(res, 400, `invalid JSON body: ${err.message}`, "invalid_json");
      return;
    }
    if (parsed.stream) {
      openAiError(res, 400, "Streaming /v1/completions is not supported; use /v1/chat/completions.", "stream_unsupported");
      return;
    }
    const prompt = Array.isArray(parsed.prompt) ? parsed.prompt.join("\n") : String(parsed.prompt || "");
    const chatBody = JSON.stringify({
      model: parsed.model,
      messages: [{ role: "user", content: prompt }],
      temperature: parsed.temperature,
      max_tokens: parsed.max_tokens,
      stream: false,
    });
    const upstream = http.request(
      {
        host: "127.0.0.1",
        port: APP_PORT,
        path: `${APP_API}/chat/completions`,
        method: "POST",
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(chatBody) },
        timeout: 900000,
      },
      (up) => {
        let text = "";
        up.setEncoding("utf8");
        up.on("data", (c) => (text += c));
        up.on("end", () => {
          let chat;
          try {
            chat = JSON.parse(text);
          } catch (_) {
            openAiError(res, 502, "cudaweb returned an unreadable answer.", "bad_upstream");
            return;
          }
          if (up.statusCode !== 200) {
            sendJson(res, up.statusCode || 502, chat);
            return;
          }
          sendJson(res, 200, {
            id: String(chat.id || "").replace("chatcmpl", "cmpl"),
            object: "text_completion",
            created: chat.created,
            model: chat.model,
            choices: (chat.choices || []).map((c, index) => ({
              index,
              text: c.message?.content || "",
              finish_reason: c.finish_reason || "stop",
            })),
            usage: chat.usage,
          });
        });
      },
    );
    upstream.on("timeout", () => upstream.destroy(new Error("timed out")));
    upstream.on("error", (err) => openAiError(res, 503, `cudaweb is not serving yet (${err.message}).`, "cudaweb_unavailable"));
    upstream.end(chatBody);
    return;
  }

  if (route === "/v1/embeddings") {
    openAiError(res, 501, "cudaweb does not serve embeddings through PAIR yet.", "not_implemented");
    return;
  }

  if (route.startsWith("/api/v1/")) {
    openAiError(
      res,
      501,
      "Downloading, loading, unloading and deleting models is done in the cudaweb app " +
        "(cudawebDC tab), not through PAIR - a model there may be spread across several machines.",
      "managed_in_cudaweb",
    );
    return;
  }

  if (req.method === "GET" && (route === "/" || route === "/health")) {
    sendJson(res, 200, { status: "ok", engine: "cudaweb" });
    return;
  }

  openAiError(res, 404, `No route ${req.method} ${route}.`, "not_found");
}

/** Start listening. Resolves {ok, reason}; never throws. */
function startPairEngine({ port = CUDAWEB_ENGINE_PORT } = {}) {
  if (isRunning()) return Promise.resolve({ ok: true, reason: "already running", port });

  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      handle(req, res).catch((err) => {
        if (!res.headersSent) openAiError(res, 500, err.message, "internal");
        else res.destroy();
      });
    });
    // Generations can run for minutes; Node's default request timeout would
    // cut a long answer off mid-stream.
    server.requestTimeout = 0;
    server.headersTimeout = 60000;

    server.on("error", (err) => {
      listening = false;
      const reason =
        err.code === "EADDRINUSE"
          ? `Port ${port} is in use, so PAIR cannot reach cudaweb as an engine.`
          : `PAIR engine could not listen on ${port}: ${err.message}`;
      console.warn(`[pair-engine] ${reason}`);
      try {
        server.close();
      } catch (_) {
        /* closing */
      }
      server = null;
      resolve({ ok: false, reason, port });
    });

    server.listen(port, "127.0.0.1", () => {
      listening = true;
      console.log(`[pair-engine] cudaweb engine for NVIDIA PAIR on 127.0.0.1:${port}`);
      resolve({ ok: true, reason: "listening", port });
    });
  });
}

function stopPairEngine() {
  if (!server) return;
  try {
    server.close();
  } catch (_) {
    /* closing */
  }
  server = null;
  listening = false;
  console.log("[pair-engine] stopped");
}

module.exports = { startPairEngine, stopPairEngine, isRunning };
