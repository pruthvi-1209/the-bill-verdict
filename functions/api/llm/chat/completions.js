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


// Daily free quota (e.g. OpenRouter "free-models-per-day") will not heal by
// rotating models — every candidate shares the same account quota. Detect it
// and stop after one attempt instead of burning calls on every desk.
export function isDailyQuotaError(status, text) {
  return status === 429 && /free-models-per-day|per-day|daily|quota.*(exceeded|exhausted|used up)|rate limit exceeded.*day/i.test(text || "");
}

export const WORKERS_AI_MODEL = "@hf/nousresearch/hermes-2-pro-mistral-7b";

// Zero-spend fallback: Cloudflare Workers AI through the Pages `AI` binding
// (wrangler.toml [ai] binding = "AI"). No API key, no card; free daily
// neuron allocation, errors instead of bills on the free plan. Only used
// when the binding exists and OpenRouter free quota is exhausted/unavailable.
export async function workersAiFallback(env, body) {
  if (!env?.AI?.run) return null;
  const tools = (body.tools || []).map((t) => {
    const fn = t.function || t;
    return { name: fn.name, description: fn.description || "", parameters: fn.parameters || { type: "object", properties: {} } };
  }).filter((t) => t.name);
  const messages = (body.messages || []).map((m) => ({
    role: ["system", "user", "assistant"].includes(m.role) ? m.role : "user",
    content: typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""),
  }));
  const result = await env.AI.run(WORKERS_AI_MODEL, {
    messages,
    ...(tools.length ? { tools } : {}),
    max_tokens: Math.min(body.max_tokens || 700, 700),
  });
  const toolCalls = (result?.tool_calls || []).map((tc, i) => ({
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
  const delta = {};
  if (result?.response) delta.content = String(result.response);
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

export async function geminiFallback(env, body) {
  if (!env?.GEMINI_API_KEY) return null;
  for (const model of GEMINI_MODELS) {
    let upstream;
    try {
      upstream = await fetch(GEMINI_ENDPOINT, {
        method: "POST", signal: AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.GEMINI_API_KEY}` },
        body: JSON.stringify({ ...body, model, max_tokens: Math.min(body.max_tokens || 500, 500) }),
      });
    } catch { continue; }
    if (upstream.ok) {
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { "Content-Type": upstream.headers.get("Content-Type") || "text/event-stream",
          "X-BillVerdict-Provider": "gemini-free" },
      });
    }
    if (![404, 429, 500, 502, 503, 504].includes(upstream.status)) return null;
  }
  return null;
}

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return new Response("Bad request", { status: 400 }); }
  if (!env.OPENROUTER_API_KEY) {
    try { const g = await geminiFallback(env, body); if (g) return g; } catch {}
    try { const cf = await workersAiFallback(env, body); if (cf) return cf; } catch {}
    return new Response(
      "The free default model is not configured yet. Open AI model settings and add your own OpenRouter key; free models work with it.",
      { status: 503, headers: { "Content-Type": "text/plain" } },
    );
  }
  // Gemini free Flash-Lite is the primary publisher model (network
  // model_name); OpenRouter free is the fallback. Provider header is honest.
  if (/^gemini-/.test(body.model || "")) {
    try { const g = await geminiFallback(env, body); if (g) return g; } catch {}
    try { const cf = await workersAiFallback(env, body); if (cf) return cf; } catch {}
    if (!env.OPENROUTER_API_KEY) return new Response("Gemini free model unavailable right now.", { status: 503 });
    body = { ...body, model: "openrouter/free" };
  }
  if (!ALLOWED(body.model)) {
    return new Response("Only free models run on the site default. Add your own key for other models.", {
      status: 403, headers: { "Content-Type": "text/plain" },
    });
  }
  const origin = new URL(request.url).origin;
  const candidates = modelCandidates(body.model);
  let lastError = null;
  let firstRealError = null; // first non-404: more honest than a retired-model 404
  for (let i = 0; i < Math.min(candidates.length, 3); i++) { // max 3 upstream tries per model call
    if (i > 0) await sleep(Math.min(400 * i, 1600)); // brief backoff between free models
    let upstream;
    try {
      upstream = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST", signal: AbortSignal.timeout(12000),
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
          "HTTP-Referer": origin,
          "X-Title": "The Bill Verdict",
        },
        body: JSON.stringify({ ...body, model: candidates[i], max_tokens: Math.min(body.max_tokens || 500, 500) }),
      });
    } catch (error) {
      lastError = { status: 502, text: `Model provider unreachable: ${error?.message || error}` };
      firstRealError ??= lastError;
      continue;
    }
    if (upstream.ok) {
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { "Content-Type": upstream.headers.get("Content-Type") || "text/event-stream", "X-BillVerdict-Provider": "openrouter-free" },
      });
    }
    const text = await upstream.text().catch(() => "");
    if (isDailyQuotaError(upstream.status, text)) {
      // Shared daily quota: rotating only burns calls. Try Workers AI, else
      // return one honest quota error the UI can act on.
      try { const g = await geminiFallback(env, body); if (g) return g; } catch {}
    try { const cf = await workersAiFallback(env, body); if (cf) return cf; } catch {}
      return new Response(JSON.stringify({ error: { message: "Free AI daily quota used up (free-models-per-day). Code verdict still works; add your own key in Model settings or try tomorrow." } }), {
        status: 429, headers: { "Content-Type": "application/json", "X-BillVerdict-Quota": "daily" },
      });
    }
    lastError = { status: upstream.status, text };
    if (upstream.status !== 404) firstRealError ??= lastError;
    // Only rotate on rate-limit / provider / model-gone errors. A 400 means
    // our request is wrong; rotating would just repeat it.
    if (![404, 408, 409, 425, 429, 500, 502, 503, 504].includes(upstream.status)) break;
  }
  try { const g = await geminiFallback(env, body); if (g) return g; } catch {}
    try { const cf = await workersAiFallback(env, body); if (cf) return cf; } catch {}
  const report = firstRealError || lastError;
  return new Response(report?.text || "Free models are busy right now. Try again, or add your own OpenRouter key.", {
    status: report?.status || 429,
    headers: { "Content-Type": "application/json" },
  });
}
