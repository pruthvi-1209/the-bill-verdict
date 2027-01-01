# The Bill Verdict

Repository: `pruthvi-1209/the-bill-verdict` (public).

**Forward it. We do the rest.** Your hospital bill, checked line by line. Your insurance claim, explained before you file.

Built for the Open Agentic Web Challenge (deadline 11 Jan 2027, 9:30 PM IST). Plain-English product, emergency-first: bill alone is enough for a verdict in about 30 seconds; policy and previous claims are optional and only sharpen confidence.

## What it does

Four agent desks run in the visitor's browser from a published network:

- **Bill Desk** — parses the bill, splits it into category sub-bills, flags duplicates, unclear entries (stops and asks, never guesses), GST verdicts (correct / questionable / cannot verify, sample-labelled), and package/savings checks.
- **Policy Desk** — a **separate-origin peer** (`peer-policy/`) loaded only after a consent card. Explains room-rent limit, co-pay, sub-limits, waiting period, exclusions, and previous-claims validation.
- **Claim Desk** — expected payout maths step by step, likely deductions, documents checklist.
- **Rights Desk** — grievance draft with bill-line evidence, approval before any mail draft opens, IRDAI Bima Bharosa / ombudsman escalation.

Trust rules: code decides every number, the model only explains; every finding single-clicks to its bill line; medical terms are clickable plain-English cards; note/flag only at judgement points; privacy receipt; synthetic sample data only. Not medical advice, not insurance advice.

Roadmap highlight: IRDAI **Bima Sugam + Public Insurance Registry** — today policy/claims come from documents/email with consent; tomorrow one Bima Pehchaan ID and one consent tap, zero documents, 95%+ confidence. Labelled roadmap, not live.

## Agentic-web conformance shape

- `public/agent-manifest.json` — networks, front agent, router, peer policy, `actions.agentTools`
- `public/bill_verdict.network.json` — resolved Neuro SAN data model as JSON (source: `bill_verdict.hocon`)
- `public/links.json` — `policy_desk`, Plainly and RxGuard Commons peer bindings
- Optional external peers, only on explicit visitor request after a consent card naming the peer: **Plainly (external document explainer)** — short redacted question only, never the raw bill/identifiers; **RxGuard Commons (external medication-safety desk)** — generic medicine names only, U.S. FDA-based information, not medical advice and not an India insurance decision. Neither runs in the sample verdict flow.
- `public/runtime/` — browser runtime (Apache-2.0, see NOTICE) that runs the published graph in-browser
- Grounded site actions (`website_*`): `get_audit_state`, `parse_bill`, `run_audit`, `explain_term`, `draft_grievance`, `add_note_flag`, and irreversible ask-first `send_grievance` (opens the visitor's own mail draft; the site sends nothing)
- Inference: default `/api/llm` publisher-funded proxy to Gemini free Flash-Lite, then OpenRouter **free models only** (key is a server secret, never in client files or this repo) + BYOK panel (OpenRouter) in AI model settings
- Private context (`sly_data`): named fields only (`audit_id`, `confidence_level`); visitor key never goes to the peer
- `data-agent-check` marks on the chat input/send for the conformance checker
- CORS `Access-Control-Allow-Origin: *` on manifest/network/links via `_headers`; HTTPS required in production

## Run locally

```sh
node scripts/serve.mjs public 8080            # main site  http://localhost:8080/
node scripts/serve.mjs peer-policy/public 8081 # Policy Desk peer
node --test "tests/*.test.mjs"
```

Without `OPENROUTER_API_KEY` in your shell, the default proxy returns a clear setup message and visitors can add their own free OpenRouter key in AI model settings. The manual bill check works with no model at all.

Rebuild network JSON after editing a `.hocon` (never edit generated files by hand):

```sh
node <agentify-website-skill>/scripts/build_network.mjs public/bill_verdict.hocon --manifest public/agent-manifest.json
```

One intentional builder warning remains: `partner_rules` is stricter than the template (aggregate amounts only, no personal details to the peer).

## Deploy (free HTTPS, zero spend)

See [docs/deploy.md](docs/deploy.md). Short version: two Cloudflare Pages projects (`the-bill-verdict`, `the-bill-verdict-policy`), `OPENROUTER_API_KEY` as a Pages secret, then update the peer origin in `agent-manifest.json`, `links.json`, `bill_verdict.hocon` if the deployed peer URL differs, rebuild, and run the conformance checker.

## Submission

See [docs/submission.md](docs/submission.md) for the Devpost checklist (submit by 10 Jan 2027; video under 2 minutes, public YouTube, own voice; keep site + inference live through judging to 18 Jan 2027).

## Licence / attribution

The Bill Verdict code in this repo: see repository licence choice by the owner. `public/runtime/` and `peer-policy/public/runtime/` are the nsdeploy-derived browser runtime from cognizant-ai-labs/agentic-web, Apache-2.0 (see `runtime/LICENSE.txt` and NOTICE).


Inference: Gemini free Flash-Lite is primary (network model_name); OpenRouter free is fallback. The Pages Function tries Gemini free Flash-Lite (`gemini-3.1-flash-lite`, then `gemini-3.5-flash-lite`) via the OpenAI-compatible endpoint using the server secret `GEMINI_API_KEY` only, then Cloudflare Workers AI if the `AI` binding is present. Do not link a billing account to the Gemini project — free tier only, so quota errors instead of charges. Privacy: Google may use free-tier prompts/outputs to improve its products; the site sends audit summaries and tool results, not the raw bill file.

Policy Desk peer inference: the peer manifest routes through the main site's publisher proxy (`https://the-bill-verdict.pages.dev/api/llm`, Gemini primary), and the caller runtime also runs peers on the caller's router — so the peer Pages project needs NO `GEMINI_API_KEY` secret of its own. Do not add a second key. The proxy allows CORS only from the main and peer origins and bounds every model call to one 22s deadline so the consent-delayed Policy Desk cannot time out in a fallback chain.
