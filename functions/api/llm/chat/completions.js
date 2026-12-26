// Cloudflare Pages Function: publisher-funded default inference.
// The OpenRouter key lives only as a server secret (OPENROUTER_API_KEY), never in
// client files or the repo. Free models only, capped output, no client key forwarded.
const ALLOWED = (model) => model === "openrouter/free" || /:free$/.test(model || "");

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
  const upstream = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
      "HTTP-Referer": new URL(request.url).origin,
      "X-Title": "The Bill Verdict",
    },
    body: JSON.stringify({ ...body, max_tokens: Math.min(body.max_tokens || 1200, 1200) }),
  });
  return new Response(upstream.body, {
    status: upstream.status,
    headers: { "Content-Type": upstream.headers.get("Content-Type") || "text/event-stream" },
  });
}
