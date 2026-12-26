// Cloudflare Pages Function: publisher-funded default inference.
// The OpenRouter key lives only as a server secret (OPENROUTER_API_KEY), never in
// client files or the repo. Free models only, capped output, no client key forwarded.
//
// 429 resilience: free models rate-limit often and `:free` IDs retire
// without notice (the previous pinned list all 404'd in Dec 2026). On
// 429/5xx/404 we rotate to the next free model with a short backoff, so one
// busy or retired free model does not fail a whole desk. Every candidate is
// free (`:free` or the `openrouter/free` router), so rotation can never
// spend money. `openrouter/free` is tried first and again last (the router
// picks a random free model each time). If every candidate fails, the most
// informative error is returned — a trailing retired-model 404 never masks
// an earlier rate-limit/provider error.
const ALLOWED = (model) => model === "openrouter/free" || /:free$/.test(model || "") || /^gemini-[\w.-]*flash-lite$/.test(model || "");

// Verified against the public OpenRouter catalog (2026-12-26): each ID is
// listed, free, supports tools, and serves chat completions.
export const FREE_FALLBACKS = [
  "openrouter/free",
  "particle-ai/particle-1:free",
  "nvidia/nemotron-3.5-lightning:free",
  "google/gemma-4-31b-it:free",
  "prime-intellect/intellect-4:free",
];

export function modelCandidates(requested) {
  const list = [requested, ...FREE_FALLBACKS].filter((m) => ALLOWED(m));
  const unique = [...new Set(list)];
  // Final retry through the free router: it re-rolls a random free model,
  // so it can succeed even when every pinned ID is busy or retired.
  unique.push("openrouter/free");
  return unique;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Reliability: one agent step must either call its tool or answer from the
// tool result — never loop. Force that shape, trim history, temperature 0.
export function normalizeBody(body) {
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  const system = msgs.filter((m) => m.role === "system").slice(0, 1);
  const rest = msgs.filter((m) => m.role !== "system").slice(-10);
  const messages = [...system, ...rest].map((m) => ({
    ...m,
    content: typeof m.content === "string" ? m.content.slice(0, 3500) : m.content,
  }));
  const last = messages[messages.length - 1];
  const out = { ...body, messages, temperature: 0, max_tokens: Math.min(body.max_tokens || 320, 320) };
  if (body.tools?.length) {
    if (last?.role === "tool") out.tool_choice = "none";
    else {
      // "required" lets Manager call ANY desk (bill/claim/rights code desks
      // again) and Policy Desk stay waiting -> settled failed. On the
      // orchestration step force the exact peer tool; on the peer step
      // force its one rules tool. Other turns keep plain "required".
      const names = body.tools.map((t) => t.function?.name || t.name);
      const text = messages.map((m) => typeof m.content === "string" ? m.content : "").join("\n");
      const forced = text.includes("[ORCHESTRATE") && names.includes("policy_desk") ? "policy_desk"
        : text.includes("Call website_get_policy_rules ONCE") && names.includes("website_get_policy_rules") ? "website_get_policy_rules"
        : null;
      out.tool_choice = forced ? { type: "function", function: { name: forced } } : "required";
    }
  }
  return out;
}
export function sseHasAnswer(text) {
  return /"content"\s*:\s*"[^"]/.test(text || "") || /"tool_calls"/.test(text || "") && /"name"\s*:\s*"[a-z_]/i.test(text || "");
}
async function bufferedSse(upstream, provider) {
  const text = await upstream.text();
  if (!sseHasAnswer(text)) throw new Error(`${provider} returned an empty response`);
  return new Response(text, { status: 200, headers: {
    "Content-Type": "text/event-stream", "X-BillVerdict-Provider": provider } });
}

// One model call must finish well inside the 55s team budget. The peer desk
// starts after consent, so an unbounded fallback chain (Gemini x2 -> Workers
// AI -> OpenRouter x3 -> Gemini/Workers again) was exactly what timed it out.
// Every attempt shares one 22s deadline; nothing is tried twice.
export const PROXY_DEADLINE_MS = 16000;
const remainingMs = (deadline) => Math.max(0, deadline - Date.now());
function attemptSignal(deadline, capMs, clientSignal) {
  const ms = Math.min(capMs, remainingMs(deadline));
  if (ms <= 0) return null;
  const timeout = AbortSignal.timeout(ms);
  return clientSignal && AbortSignal.any ? AbortSignal.any([clientSignal, timeout]) : timeout;
}
const CORS_ORIGINS = new Set([
  "https://the-bill-verdict.pages.dev",
  "https://the-bill-verdict-policy.pages.dev",
]);
function withCors(response, request) {
  const origin = request?.headers?.get?.("Origin") || "";
  if (!CORS_ORIGINS.has(origin)) return response;
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Vary", "Origin");
  return new Response(response.body, { status: response.status, headers });
}
export function onRequestOptions({ request }) {
  const origin = request.headers.get("Origin") || "";
  if (!CORS_ORIGINS.has(origin)) return new Response(null, { status: 403 });
  return new Response(null, { status: 204, headers: {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400", Vary: "Origin",
  } });
}


// Daily free quota (e.g. OpenRouter "free-models-per-day") will not heal by
// rotating models — every candidate shares the same account quota. Detect it
// and stop after one attempt instead of burning calls on every desk.
export function isDailyQuotaError(status, text) {
  return status === 429 && /free-models-per-day|per-day|daily|quota|resource_exhausted|rate limit exceeded.*day/i.test(text || "");
}
export function isQuotaError(status, text) {
  return status === 429 || /quota|resource_exhausted|rate.?limit|too many requests/i.test(text || "");
}

export const WORKERS_AI_MODEL = "@cf/zai-org/glm-4.7-flash";

// Zero-spend fallback: Cloudflare Workers AI through the Pages `AI` binding
// (wrangler.toml [ai] binding = "AI"). No API key, no card; free daily
// neuron allocation, errors instead of bills on the free plan. Only used
// when the binding exists and OpenRouter free quota is exhausted/unavailable.
export async function workersAiFallback(env, body, deadline = Date.now() + 8000) {
  if (!env?.AI?.run) return null;
  const tools = (body.tools || []).map((t) => {
    const fn = t.function || t;
    return { name: fn.name, description: fn.description || "", parameters: fn.parameters || { type: "object", properties: {} } };
  }).filter((t) => t.name);
  const messages = (body.messages || []).slice(-6).map((m) => {
    const raw = typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "");
    const toolCalls = m.tool_calls?.length ? ` Tool calls: ${JSON.stringify(m.tool_calls).slice(0, 1200)}` : "";
    return {
      role: ["system", "user", "assistant"].includes(m.role) ? m.role : "user",
      content: `${raw.slice(0, 2200)}${toolCalls}`,
    };
  });
  const budget = Math.min(9000, remainingMs(deadline));
  if (budget <= 0) return null;
  const result = await Promise.race([
    env.AI.run(WORKERS_AI_MODEL, {
      messages,
      ...(tools.length ? { tools, tool_choice: typeof body.tool_choice === "string" ? body.tool_choice : "required" } : {}),
      max_tokens: 640,
    }),
    sleep(budget).then(() => { throw new Error("Workers AI timed out"); }),
  ]);
  const choice = result?.choices?.[0]?.message || {};
  const responseText = result?.response || choice.content || "";
  const toolCalls = (result?.tool_calls || choice.tool_calls || []).map((tc, i) => ({
    index: i,
    id: tc.id || `call_${i}`,
    type: "function",
    function: {
      name: tc.function?.name || tc.name,
      arguments: typeof (tc.function?.arguments ?? tc.arguments) === "string"
        ? (tc.function?.arguments ?? tc.arguments)
        : JSON.stringify(tc.function?.arguments ?? tc.arguments ?? {}),
    },
  })).filter((tc) => tc.function.name);
  if (!responseText && !toolCalls.length) throw new Error("Workers AI returned an empty response");
  const delta = {};
  if (responseText) delta.content = String(responseText);
  if (toolCalls.length) delta.tool_calls = toolCalls;
  const chunk = { choices: [{ delta, finish_reason: toolCalls.length ? "tool_calls" : "stop" }] };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "Content-Type": "text/event-stream", "X-BillVerdict-Provider": "workers-ai-free" },
  });
}


// Gemini free-tier fallback (user-chosen): Flash-Lite via Google's
// OpenAI-compatible endpoint, server secret GEMINI_API_KEY only, never in
// client/repo. Free tier only — no billing account should be linked, so
// quota exhaustion errors instead of charging. Privacy: Google may use
// free-tier prompts/outputs to improve its products; this site sends audit
// summaries and tool results, not the raw bill file.
export const GEMINI_MODELS = ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"];
export const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

export async function geminiAttempt(env, body, deadline = Date.now() + PROXY_DEADLINE_MS, clientSignal) {
  if (!env?.GEMINI_API_KEY) return { response: null, error: { status: 503, text: "Gemini key not configured", quota: false } };
  for (const model of GEMINI_MODELS) {
    let upstream;
    const signal = attemptSignal(deadline, 11000, clientSignal);
    if (!signal) return null;
    try {
      upstream = await fetch(GEMINI_ENDPOINT, {
        method: "POST", signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.GEMINI_API_KEY}` },
        body: JSON.stringify({ ...body, model, max_tokens: Math.min(body.max_tokens || 320, 320) }),
      });
    } catch { continue; }
    if (upstream.ok) {
      try { return { response: await bufferedSse(upstream, "gemini-free"), error: null }; }
      catch (e) { return { response: null, error: { status: 502, text: String(e?.message || e), quota: false } }; }
    }
    const text = await upstream.text().catch(() => "");
    const error = { status: upstream.status, text, quota: isQuotaError(upstream.status, text) };
    // A 429/timeout is shared quota/slowness: a second Gemini model will not
    // heal it and only burns the peer desk's budget. Only a retired ID (404)
    // earns the next model.
    if (upstream.status !== 404) return { response: null, error };
    if (model === GEMINI_MODELS[GEMINI_MODELS.length - 1]) return { response: null, error };
  }
  return { response: null, error: { status: 503, text: "Gemini unavailable", quota: false } };
}
export async function geminiFallback(env, body, deadline, clientSignal) {
  return (await geminiAttempt(env, body, deadline, clientSignal)).response;
}

export async function onRequestPost(ctx) {
  return withCors(await handlePost(ctx), ctx.request);
}

async function handlePost({ request, env }) {
  const deadline = Date.now() + PROXY_DEADLINE_MS;
  let body;
  try { body = await request.json(); } catch { return new Response("Bad request", { status: 400 }); }
  body = normalizeBody(body);
  // Safely forced provider for health testing: allowlist only, stripped
  // before any upstream call, never carries keys or arbitrary routing.
  const forced = ["gemini", "workers-ai", "openrouter"].includes(body.provider) ? body.provider : null;
  delete body.provider;
  const tried = [];
  const errors = [];
  const quotaResponse = () => new Response(JSON.stringify({ error: { message: `Free AI quota ran out (${tried.join(" → ") || "no provider"}). Code verdict still works; add your own key in Model settings or try tomorrow.` } }), {
    status: 429, headers: { "Content-Type": "application/json", "X-BillVerdict-Quota": "exhausted" },
  });
  const tryWorkers = async () => {
    if (!env?.AI?.run) return null;
    if (!tried.includes("Workers AI")) tried.push("Workers AI");
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return await workersAiFallback(env, body, deadline); }
      catch (error) {
        errors.push({ status: 502, text: String(error?.message || error), quota: isQuotaError(502, String(error?.message || error)) });
        if (remainingMs(deadline) < 2500) return null; // bounded retry, shared deadline
      }
    }
    return null;
  };
  const tryGemini = async () => {
    if (!env?.GEMINI_API_KEY) return null;
    if (!tried.includes("Gemini")) tried.push("Gemini");
    const { response, error } = await geminiAttempt(env, body, deadline, request.signal).catch((e) => ({ response: null, error: { status: 502, text: String(e?.message || e), quota: isQuotaError(502, String(e?.message || e)) } }));
    if (error) errors.push(error);
    return response;
  };
  const tryOpenRouter = async (maxAttempts = 1) => {
    if (!env.OPENROUTER_API_KEY) return null;
    tried.push("OpenRouter free");
    const origin = new URL(request.url).origin;
    const candidates = modelCandidates("openrouter/free");
    for (let i = 0; i < Math.min(candidates.length, maxAttempts); i++) {
      let upstream;
      try {
        const signal = attemptSignal(deadline, 7000, request.signal);
        if (!signal) break;
        upstream = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST", signal,
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "HTTP-Referer": origin, "X-Title": "The Bill Verdict" },
          body: JSON.stringify({ ...body, model: candidates[i] }),
        });
      } catch (error) {
        errors.push({ status: 502, text: `Model provider unreachable: ${error?.message || error}`, quota: false });
        continue;
      }
      if (upstream.ok) {
        try { return await bufferedSse(upstream, "openrouter-free"); }
        catch (error) { errors.push({ status: 502, text: String(error?.message || error), quota: false }); continue; }
      }
      const text = await upstream.text().catch(() => "");
      errors.push({ status: upstream.status, text, quota: isQuotaError(upstream.status, text) });
      if (isDailyQuotaError(upstream.status, text)) break;
      if (![404, 408, 409, 425, 429, 500, 502, 503, 504].includes(upstream.status)) break;
    }
    return null;
  };

  if (forced === "workers-ai") return (await tryWorkers()) || new Response(JSON.stringify({ error: { message: "Workers AI binding unavailable or failed." } }), { status: 503, headers: { "Content-Type": "application/json", "X-BillVerdict-Provider": "workers-ai-free" } });
  if (forced === "gemini") return (await tryGemini()) || quotaResponse();
  if (forced === "openrouter") return (await tryOpenRouter(1)) || quotaResponse();
  if (/^gemini-/.test(body.model || "")) {
    // Race Gemini + Workers AI: first validated answer wins, so one
    // provider's quota/slowness/empty reply cannot fail Policy Desk.
    // OpenRouter free is the bounded last fallback. One shared deadline.
    if (!tried.includes("Gemini") && env?.GEMINI_API_KEY) tried.push("Gemini");
    if (!tried.includes("Workers AI") && env?.AI?.run) tried.push("Workers AI");
    const racers = [tryGemini(), tryWorkers()].filter(Boolean);
    const raced = await new Promise((resolve) => {
      let pending = racers.length;
      if (!pending) return resolve(null);
      for (const r of racers) r.then((v) => { if (v) resolve(v); else if (--pending === 0) resolve(null); }, () => { if (--pending === 0) resolve(null); });
    });
    return raced || (await tryOpenRouter(1)) || quotaResponse();
  }
  if (!ALLOWED(body.model)) {
    return new Response("Only free models run on the site default. Add your own key for other models.", { status: 403, headers: { "Content-Type": "text/plain" } });
  }
  return (await tryOpenRouter(2)) || (await tryGemini()) || (await tryWorkers()) || quotaResponse();
}
