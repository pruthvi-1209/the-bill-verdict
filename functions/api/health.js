// Provider health, no secrets: configured booleans + binding presence only.
// ?probe=workers-ai runs one synthetic tiny Workers AI call to prove the
// binding/model route actually answers (free allocation; no user data).
export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const health = {
    ok: true,
    providers: {
      gemini: { configured: !!env?.GEMINI_API_KEY, model: "gemini-3.1-flash-lite" },
      workers_ai: { binding: !!env?.AI?.run, model: "@cf/zai-org/glm-4.7-flash" },
      openrouter: { configured: !!env?.OPENROUTER_API_KEY, model: "openrouter/free" },
    },
  };
  if (url.searchParams.get("probe") === "workers-ai") {
    const started = Date.now();
    if (!env?.AI?.run) health.probe = { provider: "workers-ai", ok: false, error: "binding missing" };
    else {
      try {
        const result = await Promise.race([
          env.AI.run(health.providers.workers_ai.model, { messages: [{ role: "user", content: "Reply with OK only." }], max_tokens: 128 }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 12000)),
        ]);
        health.probe = { provider: "workers-ai", ok: !!(result?.response || result?.choices?.[0]?.message?.content || result?.tool_calls?.length || result?.choices?.[0]?.message?.tool_calls?.length), ms: Date.now() - started };
      } catch (error) {
        health.probe = { provider: "workers-ai", ok: false, ms: Date.now() - started, error: String(error?.message || error).slice(0, 160) };
      }
    }
    health.ok = health.probe.ok;
  }
  return new Response(JSON.stringify(health), { status: health.ok ? 200 : 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
