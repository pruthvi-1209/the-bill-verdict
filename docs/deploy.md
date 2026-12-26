# Deploy — free HTTPS, zero spend

Two static sites, so the Policy Desk is a real separate origin.

## 1. Peer first: the-bill-verdict-policy
Cloudflare Pages → Create project → connect the GitHub repo (or direct upload of `peer-policy/`).
- Build command: none. Build output directory: `peer-policy/public`
- Project name `the-bill-verdict-policy` gives https://the-bill-verdict-policy.pages.dev
- Check: https://the-bill-verdict-policy.pages.dev/agent-manifest.json and /policy_desk.network.json load with `Access-Control-Allow-Origin: *`.
- CRITICAL: the peer manifest must publish network `policy_desk`. If it shows `bill_verdict`, the Pages project output directory is wrong (serving main `public/`): Cloudflare Dashboard → Workers & Pages → `the-bill-verdict-policy` → Settings → Build → Build output directory = `peer-policy/public` → Save → Deployments → Retry deployment (latest main). Re-check the manifest before testing consent.

## 2. Main site: the-bill-verdict
- Build output directory: `public`
- Functions directory at repo root (`functions/`) is picked up automatically by Pages.
- Add secret (Settings → Environment variables → Encrypt): `OPENROUTER_API_KEY` = a free OpenRouter key.
  Free models only are enforced in `functions/api/llm/chat/completions.js` (50 requests/day on a fresh free account).
  Never put this key in the repo, manifest, network file or page scripts.
- If the peer URL is not https://the-bill-verdict-policy.pages.dev, update it in
  `public/agent-manifest.json` (allowed_peers), `public/links.json`, and `public/bill_verdict.hocon`
  (link_labels + front agent tools), then rebuild the network JSON and redeploy.

## 3. Verify
- Open the site, load the sample bill, run the desks (works with no model).
- Ask the assistant a sample query (default free model, or BYOK in AI model settings).
- Ask a policy question and approve the Policy Desk consent card; confirm the peer answers.
- Conformance: `node conformance/check_site.mjs https://the-bill-verdict.pages.dev/` from a clone of
  cognizant-ai-labs/agentic-web (Node 22+ and Chrome). Fix every FAIL; re-run after deploy.
- Keep both sites and the free-model allowance live and unrestricted through judging (to 18 Jan 2027).

Alternatives with the same shape: Netlify (publish `public`, functions adapted) or GitHub Pages for
static files only (no /api/llm proxy there, so BYOK-only default). Cloudflare Pages is the zero-spend fit.


Inference: Gemini free Flash-Lite is primary (network model_name); OpenRouter free is fallback. The Pages Function tries Gemini free Flash-Lite (`gemini-3.1-flash-lite`, then `gemini-3.5-flash-lite`) via the OpenAI-compatible endpoint using the server secret `GEMINI_API_KEY` only, then Cloudflare Workers AI if the `AI` binding is present. Do not link a billing account to the Gemini project — free tier only, so quota errors instead of charges. Privacy: Google may use free-tier prompts/outputs to improve its products; the site sends audit summaries and tool results, not the raw bill file.

Policy Desk peer inference: the peer manifest routes through the main site's publisher proxy (`https://the-bill-verdict.pages.dev/api/llm`, Gemini primary), and the caller runtime also runs peers on the caller's router — so the peer Pages project needs NO `GEMINI_API_KEY` secret of its own. Do not add a second key. The proxy allows CORS only from the main and peer origins and bounds every model call to one 22s deadline so the consent-delayed Policy Desk cannot time out in a fallback chain.
