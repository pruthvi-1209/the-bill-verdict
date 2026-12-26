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
const ALLOWED = (model) => model === "openrouter/free" || /:free$/.test(model || "");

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

export async function onRequestPost({ request, env }) {
  if (!env.OPENROUTER_API_KEY) {
    return new Response(
      "The free default model is not configured yet. Open AI model settings and add your own OpenRouter key; free models work with it.",
      { status: 503, headers: { "Content-Type": "text/plain" } },
    );
  }
  let body;
  try { body = await request.json(); } catch { return new Response("Bad request", { status: 400 }); }
  if (!ALLOWED(body.model)) {
    return new Response("Only free models run on the site default. Add your own key for other models.", {
      status: 403, headers: { "Content-Type": "text/plain" },
    });
  }
  const origin = new URL(request.url).origin;
  const candidates = modelCandidates(body.model);
  let lastError = null;
  let firstRealError = null; // first non-404: more honest than a retired-model 404
  for (let i = 0; i < candidates.length; i++) {
    if (i > 0) await sleep(Math.min(400 * i, 1600)); // brief backoff between free models
    let upstream;
    try {
      upstream = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
          "HTTP-Referer": origin,
          "X-Title": "The Bill Verdict",
        },
        body: JSON.stringify({ ...body, model: candidates[i], max_tokens: Math.min(body.max_tokens || 1200, 1200) }),
      });
    } catch (error) {
      lastError = { status: 502, text: `Model provider unreachable: ${error?.message || error}` };
      firstRealError ??= lastError;
      continue;
    }
    if (upstream.ok) {
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { "Content-Type": upstream.headers.get("Content-Type") || "text/event-stream" },
      });
    }
    const text = await upstream.text().catch(() => "");
    lastError = { status: upstream.status, text };
    if (upstream.status !== 404) firstRealError ??= lastError;
    // Only rotate on rate-limit / provider / model-gone errors. A 400 means
    // our request is wrong; rotating would just repeat it.
    if (![404, 408, 409, 425, 429, 500, 502, 503, 504].includes(upstream.status)) break;
  }
  const report = firstRealError || lastError;
  return new Response(report?.text || "Free models are busy right now. Try again, or add your own OpenRouter key.", {
    status: report?.status || 429,
    headers: { "Content-Type": "application/json" },
  });
}
