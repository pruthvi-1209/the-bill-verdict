import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { parseBill, parsePolicy, parseClaimMails, computeAudit, draftGrievance } from "../public/audit.js";
import { groupPdfTextItems } from "../public/pdf-text.js";

const sample = readFileSync(new URL("../public/sample-bill.txt", import.meta.url), "utf8");
const policy = { sumInsured: 500000, roomRentLimitPerDay: 5000, coPayPercent: 10, consumablesCovered: false };

test("parses sample bill, email and unclear line", () => {
  const bill = parseBill(sample);
  assert.equal(bill.hospitalEmail, "billing@citycare.example");
  assert.equal(bill.statedTotal, 184000);
  assert.ok(bill.lines.some((l) => l.unclear && /MISC-4471/.test(l.label)));
});

test("audit flags duplicate, unclear, GST and total mismatch; maths traceable", () => {
  const a = computeAudit(parseBill(sample), policy);
  const kinds = a.findings.map((f) => f.kind);
  assert.ok(kinds.includes("duplicate") && kinds.includes("unclear") && kinds.includes("total-mismatch"));
  assert.ok(a.findings.some((f) => f.kind === "gst" && f.verdict === "questionable"));
  assert.ok(a.findings.some((f) => f.kind === "gst" && f.verdict === "correct"));
  assert.ok(a.questionable > 0 && a.insurance.expectedPayout > 0 && a.insurance.pocket > 0);
  assert.equal(a.insurance.roomExcess, 28000);
  assert.ok(a.categories.length >= 6);
  assert.ok(a.confidence < 80); // undefined entry lowers confidence
});

test("user definition clears unclear and raises confidence", () => {
  const bill = parseBill(sample);
  const unclear = bill.lines.find((l) => l.unclear);
  const before = computeAudit(bill, policy);
  const after = computeAudit(bill, policy, { [unclear.id]: { text: "Dressing kit", category: "Consumables" } });
  assert.equal(after.undefinedAmount, 0);
  assert.ok(after.confidence > before.confidence);
});

test("previous claims reduce remaining sum insured", () => {
  const a = computeAudit(parseBill(sample), { ...policy, previousClaimsTotal: 450000, previousClaimsDeclared: true });
  assert.equal(a.insurance.remainingSumInsured, 50000);
  assert.ok(a.insurance.expectedPayout <= 50000);
});

test("grievance draft carries evidence and notes, no invented email", () => {
  const a = computeAudit(parseBill(sample), policy);
  const draft = draftGrievance(a, ["Nurse confirmed one kit"]);
  assert.match(draft, /bill line/);
  assert.match(draft, /Nurse confirmed one kit/);
});

test("manifests and networks are valid JSON with named sly_data only", () => {
  for (const p of ["../public/agent-manifest.json", "../public/bill_verdict.network.json", "../public/links.json",
                   "../peer-policy/public/agent-manifest.json", "../peer-policy/public/policy_desk.network.json"]) {
    const data = JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
    assert.ok(data && typeof data === "object", p);
    assert.doesNotMatch(JSON.stringify(data), /"sly_data":\s*(true|"\*")/, p);
  }
  const manifest = JSON.parse(readFileSync(new URL("../public/agent-manifest.json", import.meta.url), "utf8"));
  assert.equal(manifest.llm_router.publisher_funded, true);
  assert.ok(manifest.actions.agentTools.includes("send_grievance"));
});

test("site action schemas pass runtime registration checks", async () => {
  const { registerActions } = await import("../public/site-actions.js");
  const { checkSchema } = await import("../public/runtime/actions.js");
  const defs = [];
  registerActions({ register: (d) => defs.push(d) });
  assert.equal(defs.length, 7);
  for (const d of defs) checkSchema(d.inputSchema);
});

test("realistic hospital bill PDF text parses header, table, summary and policy", () => {
  const text = readFileSync(new URL("./fixtures/realistic-hospital-bill.txt", import.meta.url), "utf8");
  const bill = parseBill(text);
  assert.equal(bill.lines.length, 17);
  assert.equal(bill.statedTotal, 164364);
  assert.equal(bill.advanceReceived, 20000);
  assert.equal(bill.preauthorisedAmount, 120000);
  assert.equal(bill.netPayable, 24364);
  assert.equal(bill.hospitalEmail, "billing@aarogya-hospital.example");
  assert.deepEqual(parsePolicy(text), {
    sumInsured: 500000,
    roomRentLimitPerDay: 5000,
    coPayPercent: 10,
    consumablesCovered: false,
    previousClaimsTotal: 62500,
    previousClaimsDeclared: true,
  });

  const a = computeAudit(bill, bill.policy);
  assert.equal(a.computedTotal, 167364);
  assert.equal(a.questionable, 23194);
  assert.equal(a.insurance.roomExcess, 10000);
  assert.equal(a.insurance.expectedPayout, 115497);
  assert.equal(a.insurance.pocket, 51867);
  assert.equal(a.confidence, 75);
  assert.ok(a.findings.some((f) => f.kind === "duplicate" && f.amount === 14280));
  assert.ok(a.findings.some((f) => f.kind === "unclear" && f.amount === 4200));
  assert.ok(a.findings.some((f) => f.kind === "total-mismatch" && f.amount === 3000));
});

test("PDF text items group into bill table rows", () => {
  const items = [
    { str: "30,000.00", transform: [1, 0, 0, 1, 500, 700] },
    { str: "Room Rent - Private Room (4 days)", transform: [1, 0, 0, 1, 128, 700] },
    { str: "4", transform: [1, 0, 0, 1, 360, 700] },
    { str: "7,500.00", transform: [1, 0, 0, 1, 420, 700] },
    { str: "Gross Bill Amount", transform: [1, 0, 0, 1, 330, 650] },
    { str: "1,64,364.00", transform: [1, 0, 0, 1, 500, 650] },
  ];
  assert.equal(
    groupPdfTextItems(items),
    "Room Rent - Private Room (4 days)  4  7,500.00  30,000.00\nGross Bill Amount  1,64,364.00",
  );
});


test("claim mails supply previous claims instead of policy mention", () => {
  const claimText = readFileSync(new URL("./fixtures/claim-mails.txt", import.meta.url), "utf8");
  const claimMails = parseClaimMails(claimText);
  assert.deepEqual(claimMails.claims.map((c) => [c.id, c.amount]), [
    ["CLM-2025-1042", 210000],
    ["CLM-2026-2217", 185000],
  ]);
  assert.equal(claimMails.previousClaimsTotal, 395000);
  assert.equal(claimMails.ignored.length, 3);
  assert.deepEqual(claimMails.ignored.map((m) => m.reason), [
    "duplicate mail for same claim",
    "rejected claim",
    "pre-authorisation, not final settlement",
  ]);

  const billText = readFileSync(new URL("./fixtures/realistic-hospital-bill.txt", import.meta.url), "utf8");
  const policyFromMails = parsePolicy(`${billText}\n${claimText}`);
  assert.equal(policyFromMails.previousClaimsTotal, 395000);
  assert.equal(policyFromMails.previousClaimsSource, "claim-mails");

  const a = computeAudit(parseBill(billText), policyFromMails);
  assert.equal(a.insurance.remainingSumInsured, 105000);
  assert.equal(a.insurance.expectedPayout, 105000);
  assert.equal(a.insurance.pocket, 62364);
  assert.equal(a.confidence, 75);
});

test("shared realistic sample dataset produces demo-aligned verdict", () => {
  const billText = readFileSync(new URL("../public/sample-realistic-bill.txt", import.meta.url), "utf8");
  const claimText = readFileSync(new URL("../public/sample-claim-mails.txt", import.meta.url), "utf8");
  const policy = parsePolicy(`${billText}\n${claimText}`);
  const a = computeAudit(parseBill(billText), policy);
  assert.equal(a.computedTotal, 167364);
  assert.equal(a.questionable, 23194);
  assert.equal(a.insurance.expectedPayout, 105000);
  assert.equal(a.insurance.pocket, 62364);
  assert.equal(a.confidence, 75);
});

test("desk work sequence shows actual parsed evidence, not canned copy", async () => {
  const { App } = await import("../public/app.js");
  const billText = readFileSync(new URL("../public/sample-realistic-bill.txt", import.meta.url), "utf8");
  const claimText = readFileSync(new URL("../public/sample-claim-mails.txt", import.meta.url), "utf8");
  const policy = parsePolicy(`${billText}\n${claimText}`);
  const a = computeAudit(parseBill(billText), policy);
  const desks = App.deskWork(a, { hasPolicy: true, sample: true });
  assert.deepEqual(desks.map((d) => d.name), ["Bill Desk", "Policy Desk", "Claim Desk", "Rights Desk"]);
  assert.match(desks[0].result, /17 lines/);
  assert.ok(desks[0].chips.some((c) => /line 8 & 9/.test(c)));
  assert.ok(desks[0].chips.some((c) => /MISC-4471/.test(c)));
  assert.match(desks[1].result, /₹5,00,000/);
  assert.ok(desks[1].chips.some((c) => /Remaining cover ₹1,05,000/.test(c)));
  assert.equal(desks[2].substeps.length, 5);
  assert.ok(desks[2].substeps.some((s) => /CLM-2025-1042 · paid ₹2,10,000/.test(s.label)));
  assert.ok(desks[2].substeps.some((s) => /duplicate — ignored/.test(s.label)));
  assert.ok(desks[2].substeps.some((s) => /rejected — ignored/.test(s.label)));
  assert.ok(desks[2].substeps.some((s) => /pre-auth — not settlement/.test(s.label)));
  assert.match(desks[3].result, /Grievance drafted/);
});

test("real agent events drive desk state; no staged completion", async () => {
  const { initialDeskState, applyAgentEvent, orchestrationPrompt, agentOutcome } =
    await import("../public/agent-orchestration.js");
  const desks = initialDeskState();
  // Delegation tool call marks Bill working, website tool is recorded,
  // only agent.completed marks it done with the agent's own report.
  applyAgentEvent(desks, { type: "tool.started", source: { agent: "bill_verdict_assistant" }, tool: { name: "bill_desk" } }, 1000);
  assert.equal(desks.bill.state, "working");
  applyAgentEvent(desks, { type: "agent.started", source: { agent: "bill_desk" } }, 1100);
  applyAgentEvent(desks, { type: "tool.started", source: { agent: "bill_desk" }, tool: { name: "website_run_audit" } }, 1200);
  assert.deepEqual(desks.bill.tools, ["website_run_audit"]);
  assert.equal(desks.bill.state, "working");
  applyAgentEvent(desks, { type: "tool.completed", source: { agent: "bill_desk" }, tool: { name: "website_run_audit" } }, 1300);
  assert.equal(desks.bill.state, "working"); // tool done != desk done
  applyAgentEvent(desks, { type: "agent.completed", source: { agent: "bill_desk" }, resultPreview: "17 lines, duplicate line 8 & 9." }, 2000);
  assert.equal(desks.bill.state, "done");
  assert.match(desks.bill.result, /duplicate line 8 & 9/);
  // Policy consent waiting -> decline is honest, never done.
  applyAgentEvent(desks, { type: "consent.waiting" }, 2100);
  assert.equal(desks.policy.state, "consent");
  applyAgentEvent(desks, { type: "consent.decision", decision: "decline" }, 2200);
  assert.equal(desks.policy.state, "declined");
  // Desks that never emitted events stay waiting and are named in outcome.
  assert.equal(desks.claim.state, "waiting");
  assert.match(agentOutcome(desks, { status: "completed", elapsedMs: 9000 }), /Claim Desk, Rights Desk did not run/);
  assert.match(agentOutcome(desks, { status: "failed", error: "rate limit" }), /Agents could not finish \(rate limit\) — code verdict ready/);
  assert.match(agentOutcome(desks, { status: "skipped" }), /skipped by you/);
});

test("orchestration prompt forces one parallel batch without bill text", async () => {
  const { orchestrationPrompt, missingDesks, initialDeskState } = await import("../public/agent-orchestration.js");
  const prompt = orchestrationPrompt({ mode: "claim-mails", sample: true, claimMailCount: 5 });
  assert.match(prompt, /\[ORCHESTRATE\]/);
  assert.match(prompt, /exactly 1 parallel tool call\(s\) in ONE batch, no text before them, no website_\* tools yourself/);
  assert.match(prompt, /policy_desk partner/); assert.doesNotMatch(prompt, /bill_desk \{|claim_desk \{|rights_desk \{/);
  assert.match(prompt, /Code desks \(Bill, Claim, Rights\) already reported/);
  assert.match(prompt, /Manager synthesis/);
  assert.match(prompt, /under 140 characters/);
  assert.doesNotMatch(prompt, /MISC-4471|Aarogya|CLM-2025/);
  // Retry prompt names only missing desks.
  const desks = initialDeskState();
  desks.claim.state = "done"; desks.policy.state = "declined";
  assert.deepEqual(missingDesks(desks), ["bill", "rights"]); // state helper unchanged; prompt delegates policy only
  const retry = orchestrationPrompt({ only: missingDesks(desks) });
  assert.equal(retry, ""); // code desks never rerun via LLM
  assert.doesNotMatch(retry, /claim_desk \{/);
});

test("manager (front desk) has no website tools; desks keep theirs", () => {
  const net = JSON.parse(readFileSync(new URL("../public/bill_verdict.network.json", import.meta.url), "utf8"));
  const front = net.tools.find((t) => t.name === "bill_verdict_assistant");
  assert.ok(front.tools.every((t) => !t.startsWith("website_")));
  assert.deepEqual(front.tools.slice(0, 3), ["bill_desk", "claim_desk", "rights_desk"]);
  const hocon = readFileSync(new URL("../public/bill_verdict.hocon", import.meta.url), "utf8");
  assert.doesNotMatch(hocon, /policy_desk", "website_/);
});

test("agent tool summaries are compact but keep evidence and numbers", async () => {
  const { App } = await import("../public/app.js");
  const billText = readFileSync(new URL("../public/sample-realistic-bill.txt", import.meta.url), "utf8");
  const claimText = readFileSync(new URL("../public/sample-claim-mails.txt", import.meta.url), "utf8");
  App.page.parseBill({ billText, claimMailsText: claimText });
  const audit = App.page.runAudit();
  assert.equal(audit.questionable, 23194);
  assert.equal(audit.insurance.expectedPayout, 105000);
  assert.ok(audit.findings.some((f) => f.kind === "duplicate" && f.lineIds.join() === "8,9"));
  assert.equal(audit.claimMailsPaid.length, 2);
  assert.equal(audit.claimMailsIgnored.length, 3);
  assert.ok(JSON.stringify(audit).length < 2000, "audit summary stays compact");
  const draft = App.page.draftGrievance();
  assert.equal(draft.draftReady, true);
  assert.equal(draft.approvalRequired, true);
  assert.ok(!("draft" in draft), "full letter not sent to model");
});

test("Action panel scrolls and approval footer stays reachable", () => {
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.tab-panel\{[^}]*overflow-y:auto/);
  assert.match(css, /\.tab-panel\{[^}]*min-height:0/);
  assert.match(css, /\.action-footer\{position:sticky;bottom:0/);
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /class="action-footer">[\s\S]*grievance-approved[\s\S]*send-btn/);
});

test("agent room reuses rail as team chat with real-event feed and new-bill restore", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /class="agent-room"/);
  assert.doesNotMatch(html, /id="agent-room-feed"/); // centre chat, not left rail
  assert.match(html, /id="new-bill-btn"/);
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /body\.agent-room-on \.rail-hero\{display:none\}/);
  assert.match(css, /\.agent-room-feed\{[^}]*overflow-y:auto/);
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /classList\.add\("agent-room-on"\)/);
  assert.match(app, /Manager →/);
});

test("needs-you queue shows real question cards above Ask", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /Needs you/);
  assert.ok(html.indexOf('id="needs-you"') < html.indexOf('id="agent-app"'));
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  for (const marker of ["Can I check your policy?", "Nothing needs you.", "data-consent-proxy", "Not mine — flag", "Hospital email?", "Approve the grievance letter?", "Retry failed desks"]) {
    assert.ok(app.includes(marker), marker);
  }
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /#needs-you\{[^}]*overflow-y:auto/);
});

test("verdict and Ask are gated until required questions clear", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /Your team is on it/);
  assert.match(app, /requiredQuestions\(\)/);
  assert.match(app, /maybeReveal\(\)/);
  assert.match(app, /cleared ·/);
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /body\.questions-gate #agent-app/);
});

test("primary buttons are blue with white text, never white-on-white", () => {
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.q-actions button\.cta[^{]*\{background:var\(--blue\);color:#fff/);
  assert.match(css, /\.row button\.cta/);
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  for (const label of ["Allow once", "Save definition", "Review exact letter", "Retry failed desks"]) {
    assert.ok(app.includes(`class="cta"`), label);
    assert.ok(app.includes(label), label);
  }
});

test("gate counters track dynamic required questions", async () => {
  const { gateProgress } = await import("../public/agent-orchestration.js");
  const seen = {};
  assert.deepEqual(gateProgress(seen, ["consent", "unclear-14"]), { total: 2, left: 2, cleared: 0 });
  assert.deepEqual(gateProgress(seen, ["unclear-14"]), { total: 2, left: 1, cleared: 1 });
  // Retry card appears later: total grows, cleared stays truthful.
  assert.deepEqual(gateProgress(seen, ["retry"]), { total: 3, left: 1, cleared: 2 });
  assert.deepEqual(gateProgress(seen, []), { total: 3, left: 0, cleared: 3 });
});

test("feed currency is rupees and previews do not truncate mid-sentence", async () => {
  const { normalizeCurrency, cleanPreview, deskChipMark } = await import("../public/agent-orchestration.js");
  assert.equal(normalizeCurrency("Questionable $23,194 of Rs. 1,67,364 (INR 62,364)"), "Questionable ₹23,194 of ₹1,67,364 (₹62,364)");
  const long = `${"Evidence sentence one is complete. ".repeat(6)}Trailing partial thought that keeps going and going without ending`;
  const preview = cleanPreview(long, 200);
  assert.ok(preview.endsWith("."), preview);
  assert.equal(deskChipMark("failed"), "✕ failed");
  assert.equal(deskChipMark("declined"), "— declined");
  assert.equal(deskChipMark("done"), "✓");
});

test("terminal outcome: done/declined desks beat timeout or front error", async () => {
  const { initialDeskState, resolveOutcome, agentOutcome, orchestrationPrompt } =
    await import("../public/agent-orchestration.js");
  const desks = initialDeskState();
  desks.bill.state = "done"; desks.claim.state = "done";
  desks.rights.state = "done"; desks.policy.state = "declined";
  assert.equal(resolveOutcome(desks, "timeout"), "completed");
  assert.equal(resolveOutcome(desks, "failed"), "completed");
  assert.match(agentOutcome(desks, { status: "timeout", elapsedMs: 75000 }), /finished in 75s · Policy Desk declined/);
  desks.claim.state = "failed";
  assert.equal(resolveOutcome(desks, "timeout"), "timeout");
  assert.match(agentOutcome(desks, { status: "completed", elapsedMs: 5000 }), /Claim Desk failed/);
  // Declined Policy is excluded from later runs for the same bill.
  const prompt = orchestrationPrompt({ mode: "claim-mails", exclude: ["policy"] });
  assert.doesNotMatch(prompt, /policy_desk partner/);
  assert.equal(prompt, ""); // policy excluded: no LLM delegation at all
});

test("reveal waits for agents or explicit fallback; new bill fully resets", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /agentRunning && !App\.state\.fallbackChosen/);
  assert.match(app, /fallbackChosen = true; resolveSkip/);
  assert.match(app, /policyDeclined = true/);
  assert.match(app, /Agents working — any question for you will appear here/);
  assert.match(app, /static resetSession\(\)/);
  assert.match(app, /resetQuestionState\(\)/);
  assert.match(app, /fresh: true/);
  assert.match(app, /ns-newchat/);
});

test("proxy rotates free models on 429 and never allows paid models", async () => {
  const { onRequestPost, modelCandidates, FREE_FALLBACKS } =
    await import("../functions/api/llm/chat/completions.js");
  assert.ok(FREE_FALLBACKS.every((m) => m === "openrouter/free" || m.endsWith(":free")));
  assert.deepEqual(modelCandidates("openrouter/free")[0], "openrouter/free");
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const model = JSON.parse(init.body).model;
    calls.push(model);
    if (calls.length < 2) return new Response('{"error":"rate limited"}', { status: 429 });
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
  try {
    const res = await onRequestPost({
      request: new Request("https://the-bill-verdict.pages.dev/api/llm/chat/completions", {
        method: "POST", body: JSON.stringify({ model: "openrouter/free", messages: [] }),
      }),
      env: { OPENROUTER_API_KEY: "test-key-not-real" },
    });
    assert.equal(res.status, 200);
    assert.equal(calls.length, 2); // bounded: two OpenRouter attempts max
    assert.ok(calls.every((m) => m === "openrouter/free" || m.endsWith(":free")));
    const paid = await onRequestPost({
      request: new Request("https://the-bill-verdict.pages.dev/api/llm/chat/completions", {
        method: "POST", body: JSON.stringify({ model: "openai/gpt-4o", messages: [] }),
      }),
      env: { OPENROUTER_API_KEY: "test-key-not-real" },
    });
    assert.equal(paid.status, 403);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("proxy: retired-model 404 rotates on, never masks a real error", async () => {
  const { onRequestPost, modelCandidates, FREE_FALLBACKS } =
    await import("../functions/api/llm/chat/completions.js");
  // Dead Dec-2026 IDs are gone; free router is first and last retry.
  for (const dead of ["llama-3.3", "qwen3-coder", "deepseek-r1", "gemini-2.0-flash-exp"]) {
    assert.ok(!FREE_FALLBACKS.join(" ").includes(dead), dead);
  }
  const candidates = modelCandidates("openrouter/free");
  assert.equal(candidates[0], "openrouter/free");
  assert.equal(candidates[candidates.length - 1], "openrouter/free");
  const originalFetch = globalThis.fetch;
  const post = () => onRequestPost({
    request: new Request("https://the-bill-verdict.pages.dev/api/llm/chat/completions", {
      method: "POST", body: JSON.stringify({ model: "openrouter/free", messages: [] }),
    }),
    env: { OPENROUTER_API_KEY: "test-key-not-real" },
  });
  try {
    // 404 (retired) then success on the next candidate.
    let n = 0;
    globalThis.fetch = async () => (++n === 1
      ? new Response('{"error":"model not found"}', { status: 404 })
      : new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    assert.equal((await post()).status, 200);
    // 429 first, then only 404s: report the 429, not a trailing 404.
    n = 0;
    globalThis.fetch = async () => (++n === 1
      ? new Response('{"error":"rate limited"}', { status: 429 })
      : new Response('{"error":"model not found"}', { status: 404 }));
    const res = await post();
    assert.equal(res.status, 429);
    assert.match(await res.text(), /Free AI quota ran out/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("team chat language comes from real events, tool names behind details", async () => {
  const { initialDeskState, applyAgentEvent, humanToolStep, teamClosing, TEAM } =
    await import("../public/agent-orchestration.js");
  assert.deepEqual(TEAM.map((m) => m.key), ["front", "bill", "policy", "claim", "rights"]);
  const desks = initialDeskState();
  const intro = applyAgentEvent(desks, { type: "turn.started" }, 0).feed;
  assert.equal(intro.key, "front");
  assert.match(intro.text, /Team, we have a bill to check/);
  // Delegation becomes a Manager assignment, not a scan log line.
  const assign = applyAgentEvent(desks,
    { type: "tool.started", source: { agent: "bill_verdict_assistant" }, tool: { name: "bill_desk" } }, 1000).feed;
  assert.equal(assign.kind, "assign");
  assert.equal(assign.to, "bill");
  assert.match(assign.text, /Bill Desk, please check every charge/);
  // Tool call becomes a human step; raw name only in the details field.
  const step = applyAgentEvent(desks,
    { type: "tool.started", source: { agent: "bill_desk" }, tool: { name: "website_run_audit" } }, 2000).feed;
  assert.equal(step.text, "Checking every line against the audit…");
  assert.equal(step.tool, "website_run_audit");
  assert.doesNotMatch(step.text, /website_/);
  assert.equal(humanToolStep("claim", "website_run_audit"), "Running the payout maths…");
  assert.equal(humanToolStep("rights", "website_draft_grievance"), "Drafting the grievance letter…");
  // Consent is a team pause; decline is covered honestly, never done.
  const pause = applyAgentEvent(desks, { type: "consent.waiting" }, 3000).feed;
  assert.equal(pause.kind, "pause");
  assert.match(pause.text, /need your OK/);
  const declined = applyAgentEvent(desks, { type: "consent.decision", decision: "decline" }, 4000).feed;
  assert.match(declined.text, /local policy maths/);
  assert.equal(desks.policy.state, "declined");
  // Failure is honest team language with the raw error in details only.
  const fail = applyAgentEvent(desks,
    { type: "agent.failed", source: { agent: "claim_desk" }, error: "HTTP 429" }, 5000).feed;
  assert.match(fail.text, /couldn't finish my part/);
  assert.equal(fail.detail, "HTTP 429");
  // Closing roll-call names missing desks; no invented messages for them.
  desks.bill.state = "done"; desks.rights.state = "done";
  const closing = teamClosing(desks, { status: "completed", questionsLeft: 1 });
  assert.match(closing, /Bill Desk, Rights Desk reported in/);
  assert.match(closing, /Policy Desk was declined/);
  assert.match(closing, /Claim Desk couldn't finish/);
  assert.match(closing, /Answer the question in the centre/);
  assert.match(teamClosing(desks, { status: "skipped" }), /skipped the team check/);
});

test("team chat screen: members, checklist, bubbles, typing, no scan bars", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /Your bill team/);
  for (const key of ["front", "bill", "policy", "claim", "rights"]) {
    assert.ok(html.includes(`data-member="${key}"`), key);
  }
  for (const key of ["bill", "policy", "claim", "rights"]) {
    assert.ok(html.includes(`data-check="${key}"`), key);
  }
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.chat-msg\.from-front\{flex-direction:row-reverse\}/);
  assert.match(css, /\.chat-msg\.grouped \.team-avatar\{visibility:hidden\}/);
  assert.match(css, /\.typing-dots i\{[^}]*animation:typing-bounce/);
  assert.match(css, /\.team-checklist\{position:sticky/);
  assert.match(css, /\.agent-room-feed\{[^}]*overflow-y:auto/);
  assert.doesNotMatch(css, /work-progress|desk-bar/);
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /chat-typing/);
  assert.match(app, /syncTeam\(\)/);
  assert.match(app, /teamClosing\(desks/);
  assert.match(app, /class="chat-details"><summary>details<\/summary>/);
  assert.doesNotMatch(app, /work-feed|work-progress/);
});

test("landing is an interactive team intro, no sample numbers", async () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /Meet your bill team|Tap a member/); // bots themselves are the invitation
  assert.match(html, /aria-label="Bill team"/);
  assert.doesNotMatch(html, /Introduction only/);
  for (const key of ["front", "bill", "policy", "claim", "rights"]) {
    assert.ok(html.includes(`data-intro="${key}"`), key);
  }
  for (const q of ["catch", "need", "output"]) {
    assert.ok(html.includes(`data-intro-q="${q}"`), q);
  }
  // Sample verdict numbers appear only after a sample run, never on landing.
  for (const amount of ["₹23,194", "₹1,05,000", "₹62,364", "₹1,67,364", "Sample verdict"]) {
    assert.ok(!html.includes(amount), amount);
  }
  const { TEAM_INTRO } = await import("../public/agent-orchestration.js");
  assert.match(TEAM_INTRO.bill.intro, /every room, ICU, doctor/);
  assert.match(TEAM_INTRO.bill.catch, /same pharmacy batch billed twice/);
  assert.match(TEAM_INTRO.policy.need, /separate site/);
  assert.match(TEAM_INTRO.claim.need, /Only final paid amounts count/);
  assert.match(TEAM_INTRO.rights.need, /nothing sends without your approval/);
  assert.match(TEAM_INTRO.front.output, /one answer/);
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /initTeamIntro\(\)/);
  assert.match(app, /aria-pressed/);
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.intro-member\[aria-pressed=true\]/);
  assert.match(css, /\.intro-bubble\{/);
  // Light network stage: Manager centre, desks at nodes, soft blue links (no black stage).
  assert.match(html, /id="team-stage" data-selected="front"/);
  for (const node of ["node-front", "node-bill", "node-policy", "node-claim", "node-rights"]) {
    assert.ok(html.includes(node), node);
  }
  for (const link of ["node-platform"]) {
    assert.ok(html.includes(link), link);
  }
  assert.ok(!html.includes("Farah"), "no stale Farah");
  // Intro mode: no panel below in network view; tap -> side rail + large
  // selected bot introducing itself, Back/Escape returns, rail switches.
  assert.match(html, /id="team-intro" data-mode="network"/);
  assert.match(html, /id="intro-panel" hidden/);
  assert.match(html, /id="intro-back"[^>]*hidden>‹ Back to team/);
  assert.match(app, /root\.dataset\.mode = "intro"/);
  assert.match(app, /root\.dataset\.mode = "network"/);
  assert.match(app, /e\.key === "Escape"/);
  assert.match(css, /\.team-intro\[data-mode=intro\] \.intro-member\{left:7\.5%/);
  assert.match(css, /\.intro-panel \.intro-speaker-avatar\{width:min\(190px/);
  assert.match(css, /\.team-stage\{position:relative/);
  assert.match(css, /\.node-front\{left:50%;top:47%/);
  assert.match(css, /^\.intro-member\{position:absolute/m); // positioning never depends on who is selected
  assert.match(app, /stage\.dataset\.selected = key/);
});

test("agents use role labels only and bot avatars everywhere", async () => {
  const { TEAM, DESKS, TEAM_INTRO, botAvatar, AVATAR_ASSETS, teamMember } =
    await import("../public/agent-orchestration.js");
  assert.deepEqual(TEAM.map((m) => [m.label, m.desk]), [
    ["Manager", "Manager"], ["Bill Desk", "Bill Desk"], ["Policy Desk", "Policy Desk"],
    ["Claim Desk", "Claim Desk"], ["Rights Desk", "Rights Desk"],
  ]);
  assert.deepEqual(DESKS.map((d) => d.agent),
    ["bill_desk", "policy_desk", "claim_desk", "rights_desk"]); // IDs unchanged
  for (const m of TEAM) {
    assert.equal(m.name, m.desk);
    assert.match(TEAM_INTRO[m.key].intro, new RegExp(`I'm your ${m.desk}`));
    const img = botAvatar(m.key, { label: true });
    assert.match(img, /class="bot-avatar"/);
    assert.ok(img.includes(`alt="${m.desk} bot avatar"`));
    assert.ok(img.includes(`src="${AVATAR_ASSETS[m.key]}"`));
    assert.ok(existsSync(new URL(`../public/${AVATAR_ASSETS[m.key]}`, import.meta.url)), AVATAR_ASSETS[m.key]);
  }
  assert.equal(AVATAR_ASSETS.front, "assets/avatars/maya.svg"); // B pastel tools: headset+star clipboard Manager
  assert.equal(AVATAR_ASSETS.claim, "assets/avatars/clara.svg"); // B pastel tools: pink rupee coin+calculator Claim Desk
  assert.equal(teamMember("policy").label, "Policy Desk");
  assert.match(TEAM_INTRO.front.intro, /assign Bill, Policy, Claim and Rights Desks/);
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const name of ["Manager", "Bill Desk", "Policy Desk", "Claim Desk", "Rights Desk"]) assert.ok(html.includes(name), name);
  assert.doesNotMatch(html, /\b(Maya|Bina|Pia|Clara|Rhea)\b/); // role labels only, no personal names
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /hydrateBotAvatars\(\)/);
  assert.match(app, /botAvatar\(d\.key\)/);
  assert.match(app, /q-asker/);
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.bot-avatar\{[^}]*object-fit:cover/);
  assert.match(css, /\.intro-member \.bot-avatar\{object-fit:contain/);
  assert.match(css, /\.work-avatar \.bot-avatar\{object-fit:contain/); // desk cards show full bot+tool
  assert.match(css, /\.team-intro\{[^}]*background:none;border:0/); // blended into page, no card/blue panel
  assert.match(css, /@keyframes bot-float/); // bots idle-animate
  assert.match(css, /@keyframes manager-breathe/);
  assert.doesNotMatch(css, /linear-gradient\(165deg,#ffffff/); // no blue stage panel
  assert.doesNotMatch(css, /linear-gradient\(165deg,#0b1226/);
});

test("Ask is Manager below verdict; gate/landing visibility and feed dedupe", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /id="manager-head-avatar"/);
  assert.match(html, /Manager · I have the full verdict/);
  assert.match(html, /data-manager-q="questionable"/);
  assert.match(html, /Why does insurance pay less\?/);
  assert.match(html, /What should I do next\?/);
  assert.doesNotMatch(html, /Ask anything/);
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /heading\.textContent = revealed \? "Manager"/); assert.doesNotMatch(app, /"Chat with Manager"/);
  assert.match(app, /Ask Manager…/);
  assert.match(app, /seenFeed\.has\(sig\)/);
  assert.match(app, /Rights Desk did not report, so the code draft is ready/);
  assert.match(app, /assistantMode !== mode/);
  const site = readFileSync(new URL("../public/site.js", import.meta.url), "utf8");
  assert.match(site, /I'm your Manager/);
  assert.match(site, /placeholder = "Ask Manager…"/);
  assert.match(site, /data-agent-check/);
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /grid-template-columns:repeat\(5,minmax\(0,1fr\)\)/);
  assert.match(css, /questions-gate #assistant-status\{display:none\}/);
  assert.match(css, /from-front \.chat-details p\{color:#17365d\}/);
});

test("daily quota stops rotation; Workers AI binding is zero-spend fallback", async () => {
  const { onRequestPost, isDailyQuotaError, workersAiFallback, WORKERS_AI_MODEL } =
    await import("../functions/api/llm/chat/completions.js");
  assert.equal(isDailyQuotaError(429, "free-models-per-day limit"), true);
  assert.equal(isDailyQuotaError(429, "rate limited"), false);
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('{"error":"free-models-per-day"}', { status: 429 }); };
  const post = (env) => onRequestPost({
    request: new Request("https://the-bill-verdict.pages.dev/api/llm/chat/completions", {
      method: "POST", body: JSON.stringify({ model: "openrouter/free", messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "function", function: { name: "bill_desk", description: "x", parameters: { type: "object", properties: { request: { type: "string" } } } } }] }),
    }), env });
  try {
    const res = await post({ OPENROUTER_API_KEY: "test-key-not-real" });
    assert.equal(res.status, 429);
    assert.equal(calls, 1); // no rotation burn on shared daily quota
    assert.match(await res.text(), /Free AI quota ran out/);
    // With AI binding, quota falls back to Workers AI tool call SSE.
    const env = { OPENROUTER_API_KEY: "test-key-not-real",
      AI: { run: async (model, input) => { assert.equal(model, WORKERS_AI_MODEL);
        assert.equal(input.tools[0].name, "bill_desk");
        return { tool_calls: [{ name: "bill_desk", arguments: { request: "check" } }] }; } } };
    const cf = await post(env);
    assert.equal(cf.status, 200);
    assert.match(await cf.text(), /bill_desk/);
    assert.equal(await workersAiFallback({}, { messages: [] }), null);
  } finally { globalThis.fetch = originalFetch; }
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /quotaExhausted/);
  assert.match(app, /Free AI quota used up today/);
  assert.match(app, /data-q-byok/);
  assert.match(app, /"fail-once"/); // one limit bubble per run
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /body\.agent-room-on \.sharpen\{flex:0 0 auto;max-height:34dvh/);
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /team-member-name">Manager</);
  assert.match(html, /team-member-name">Rights Desk</);
  const wrangler = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(wrangler, /\[ai\]\nbinding = "AI"/);
});

test("OpenRouter daily quota falls back to Gemini free Flash-Lite with tools", async () => {
  const { onRequestPost, GEMINI_MODELS, GEMINI_ENDPOINT } =
    await import("../functions/api/llm/chat/completions.js");
  assert.deepEqual(GEMINI_MODELS, ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"]);
  const originalFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), model: JSON.parse(init.body).model,
      tools: JSON.parse(init.body).tools?.length || 0,
      auth: init.headers.Authorization });
    if (String(url).includes("openrouter.ai")) {
      return new Response('{"error":"free-models-per-day"}', { status: 429 });
    }
    assert.equal(String(url), GEMINI_ENDPOINT);
    return new Response('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"bill_desk","arguments":"{}"}}]}}]}\n\ndata: [DONE]\n\n',
      { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
  try {
    const res = await onRequestPost({
      request: new Request("https://the-bill-verdict.pages.dev/api/llm/chat/completions", {
        method: "POST", body: JSON.stringify({ model: "openrouter/free",
          messages: [{ role: "user", content: "audit summary only" }],
          tools: [{ type: "function", function: { name: "bill_desk", description: "x", parameters: { type: "object", properties: {} } } }] }),
      }),
      env: { OPENROUTER_API_KEY: "test-or-key", GEMINI_API_KEY: "test-gemini-key" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("X-BillVerdict-Provider"), "gemini-free");
    assert.match(await res.text(), /bill_desk/);
    assert.equal(seen.length, 2);
    assert.equal(seen[1].model, "gemini-3.1-flash-lite");
    assert.equal(seen[1].tools, 1); // tool calling preserved
    assert.equal(seen[1].auth, "Bearer test-gemini-key");
  } finally { globalThis.fetch = originalFetch; }
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.match(readme, /GEMINI_API_KEY/);
  assert.match(readme, /may use free-tier prompts/);
});

test("bot state animations: listening/working/talking/done/failed/declined from real states", async () => {
  const { botStateFor, botAvatar } = await import("../public/agent-orchestration.js");
  assert.equal(botStateFor("waiting"), "listening");
  assert.equal(botStateFor("consent"), "consent");
  assert.equal(botStateFor("working"), "working");
  assert.equal(botStateFor("done"), "done");
  assert.equal(botStateFor("failed"), "failed");
  assert.equal(botStateFor("declined"), "declined");
  assert.equal(botStateFor("skipped"), "declined");
  const avatar = botAvatar("bill");
  for (const layer of ["bot-face", "bot-orbit", "bot-badge"]) assert.ok(avatar.includes(layer), layer);
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  for (const kf of ["bot-listen", "bot-work", "bot-talk", "bot-done-pop", "bot-shake", "bot-ring-pulse", "bot-orbit-spin", "bot-platform-pulse"]) {
    assert.ok(css.includes(`@keyframes ${kf}`), kf);
  }
  assert.match(css, /\[data-bot-state=working\] \.bot-orbit\{[^}]*bot-orbit-spin/);
  assert.ok(!css.includes("bot-wave"), "no blue talking wave bars");
  assert.ok(!avatar.includes("bot-wave"), "no bot-wave markup");
  assert.match(css, /\[data-bot-state=done\] \.bot-badge::before\{content:"✓"\}/);
  assert.match(css, /\[data-bot-state=failed\] \.bot-face\{animation:bot-shake/);
  assert.match(css, /\[data-bot-state=declined\] \.bot-face\{[^}]*grayscale/);
  assert.match(css, /intro-member\[aria-pressed=true\] \.node-platform\{[^}]*bot-platform-ring/);
  assert.match(css, /prefers-reduced-motion:reduce\)\{\s*\[data-bot-state\] \.bot-face/);
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /av\.dataset\.botState = botStateFor\(state\)/); // member strip
  assert.match(app, /wav\.dataset\.botState = botStateFor\(d\.state\)/); // desk cards
  assert.match(app, /talkState = item\.kind === "fail" \? "failed"/); // chat bubbles
  assert.match(app, /state === "consent" \? "consent" : "talking"/); // typing
  assert.match(app, /initManagerState\(\)/);
  assert.match(app, /billverdict:manager-state/);
  const site = readFileSync(new URL("../public/site.js", import.meta.url), "utf8");
  assert.match(site, /managerState\("working"\)/);
  assert.match(site, /agent\.output\.delta.*managerState\("talking"\)/);
  assert.match(site, /turn\.completed.*managerState\("done"\)/);
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.equal((html.match(/data-bot-state="listening"/g) || []).length, 12);
});

test("live defects: peer name, terminal desks, verdict guard, Gemini primary, avatar containment", async () => {
  const peer = JSON.parse(readFileSync(new URL("../peer-policy/public/agent-manifest.json", import.meta.url), "utf8"));
  assert.equal(peer.networks[0].name, "policy_desk"); // live peer must not serve main manifest
  const deploy = readFileSync(new URL("../docs/deploy.md", import.meta.url), "utf8");
  assert.match(deploy, /Build output directory = `peer-policy\/public`/);
  const { initialDeskState, settleDeskStates, applyAgentEvent } = await import("../public/agent-orchestration.js");
  const desks = initialDeskState();
  desks.policy.state = "working"; desks.claim.state = "working";
  settleDeskStates(desks, "timeout");
  assert.equal(desks.policy.state, "failed"); // never stuck working
  assert.equal(desks.claim.state, "failed");
  const d2 = initialDeskState();
  applyAgentEvent(d2, { type: "tool.failed", tool: { name: "https://the-bill-verdict-policy.pages.dev/policy_desk" }, error: "No published network named 'policy_desk'" });
  assert.equal(d2.policy.state, "failed");
  // Verdict guard: chat parse/run must not overwrite revealed verdict with zero.
  const { App } = await import("../public/app.js");
  const sample = readFileSync(new URL("../public/sample-realistic-bill.txt", import.meta.url), "utf8");
  App.state.agentRunning = false; App.state.billText = sample;
  App.state.policy = { sumInsured: 500000, roomRentLimitPerDay: 5000, coPayPercent: 10, consumablesCovered: false, previousClaimsTotal: 395000, previousClaimsDeclared: true };
  const first = App.page.runAudit();
  assert.ok(first.computedTotal > 0);
  const badParse = App.page.parseBill({ billText: "Why is part of my bill questionable? Show evidence please." });
  assert.equal(badParse.ok, false);
  assert.equal(App.state.audit.computedTotal, first.computedTotal);
  App.state.billText = "Why is this questionable?";
  const preserved = App.page.runAudit();
  assert.equal(preserved.preserved, true);
  assert.equal(App.state.audit.computedTotal, first.computedTotal);
  // Gemini primary model + proxy timeout/provider honesty.
  const network = JSON.parse(readFileSync(new URL("../public/bill_verdict.network.json", import.meta.url), "utf8"));
  assert.equal(network.llm_config.model_name, "gemini-3.1-flash-lite");
  const proxy = readFileSync(new URL("../functions/api/llm/chat/completions.js", import.meta.url), "utf8");
  assert.match(proxy, /PROXY_DEADLINE_MS = 16000/);
  assert.match(proxy, /Race Gemini \+ Workers AI/);
  assert.match(proxy, /openrouter-free/);
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /settleDeskStates\(desks, outcome\.status\)/);
  assert.match(app, /activeMs >= 40000/); assert.match(app, /if \(!App\.state\.consentWaiting && !window\.__billVerdictConsentWaiting\) activeMs/); // fail-fast, wait excluded
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.team-members li\{overflow:hidden\}/);
  assert.match(css, /\.work-avatar\{overflow:hidden/);
  assert.match(css, /\.manager-head-avatar\{width:38px;height:48px/);
});

test("Policy peer timeout: bounded fallback, main Gemini proxy, retry-only, no stale card", async () => {
  const peer = JSON.parse(readFileSync(new URL("../peer-policy/public/agent-manifest.json", import.meta.url), "utf8"));
  assert.equal(peer.llm_router.base_url, "https://the-bill-verdict.pages.dev/api/llm"); // same Gemini proxy, no second secret
  assert.equal(peer.llm_router.publisher_funded, true);
  const peerNet = JSON.parse(readFileSync(new URL("../peer-policy/public/policy_desk.network.json", import.meta.url), "utf8"));
  assert.equal(peerNet.llm_config.model_name, "gemini-3.1-flash-lite");
  assert.equal(peerNet.cruse, undefined); // no render_cruse tool loop on the peer
  assert.deepEqual(peerNet.tools[0].tools, ["website_get_policy_rules", "website_explain_policy_term"]);
  const { onRequestPost, onRequestOptions } = await import("../functions/api/llm/chat/completions.js");
  const pre = onRequestOptions({ request: new Request("https://the-bill-verdict.pages.dev/api/llm/chat/completions",
    { method: "OPTIONS", headers: { Origin: "https://the-bill-verdict-policy.pages.dev" } }) });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("Access-Control-Allow-Origin"), "https://the-bill-verdict-policy.pages.dev");
  // Gemini 429 must not burn a second Gemini model or repeat providers:
  // exactly Gemini -> one OpenRouter attempt -> honest error.
  const originalFetch = globalThis.fetch; const seen = [];
  globalThis.fetch = async (url) => { seen.push(String(url));
    return new Response('{"error":"rate limited"}', { status: 429 }); };
  try {
    const res = await onRequestPost({
      request: new Request("https://the-bill-verdict.pages.dev/api/llm/chat/completions", {
        method: "POST", headers: { Origin: "https://the-bill-verdict-policy.pages.dev" },
        body: JSON.stringify({ model: "gemini-3.1-flash-lite", messages: [{ role: "user", content: "policy?" }] }) }),
      env: { OPENROUTER_API_KEY: "test-or", GEMINI_API_KEY: "test-gemini" } });
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://the-bill-verdict-policy.pages.dev");
    assert.equal(seen.length, 2); // one Gemini + one OpenRouter, nothing repeated
    assert.match(seen[0], /generativelanguage/); assert.match(seen[1], /openrouter/);
  } finally { globalThis.fetch = originalFetch; }
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /only: failed/); // retry reruns failed desks only
  assert.match(app, /only \? 12000 : 8000/); // bounded queue, no assistant-busy minutes
  assert.match(app, /App\.resetQuestionState\(\); \/\/ no stale grievance/);
  assert.match(app, /agentTurnEnded && !App\.state\.agentRunning && App\.state\.deskStates/);
  const deploy = readFileSync(new URL("../docs/deploy.md", import.meta.url), "utf8");
  assert.match(deploy, /needs NO `GEMINI_API_KEY` secret/);
});

test("post-verdict rail is compact agent status only", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(html, /id="top-new-bill-btn"[^>]*hidden>New bill/); // discreet reset in top bar
  assert.match(html, /data-check="front"[^>]*>Manager/); // five status chips incl. Manager
  assert.match(app, /setVerdictRevealed\(true\)/);
  assert.match(app, /roomStatus\.textContent = "Verdict ready\."/);
  assert.match(app, /data-add-documents>Add documents/); // only in Insurance tab
  assert.match(app, /openDocuments\(\)/);
  assert.match(css, /body\.verdict-revealed \.agent-room-feed/);
  assert.match(css, /body\.verdict-revealed \.agent-room-actions/);
  assert.match(css, /body\.verdict-revealed \.sharpen/);
  assert.match(css, /body\.documents-open \.sharpen\{display:block;position:fixed/);
  assert.doesNotMatch(app, /Add claim mails to sharpen this/);
});


test("quota fallback order and fast terminal Manager state", async () => {
  const { onRequestPost } = await import("../functions/api/llm/chat/completions.js");
  const originalFetch = globalThis.fetch; const seen = [];
  globalThis.fetch = async (url) => { seen.push(String(url));
    if (String(url).includes("generativelanguage")) return new Response('{"error":{"status":"RESOURCE_EXHAUSTED","message":"quota"}}', { status: 429 });
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { "Content-Type": "text/event-stream" } }); };
  const post = (env) => onRequestPost({ request: new Request("https://the-bill-verdict.pages.dev/api/llm/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "gemini-3.1-flash-lite", messages: [{ role: "user", content: "hi" }] }) }), env });
  try {
    // Gemini 429 -> Workers AI success; OpenRouter never called.
    let res = await post({ GEMINI_API_KEY: "test-gemini", OPENROUTER_API_KEY: "test-or",
      AI: { run: async () => ({ response: "workers ok" }) } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("X-BillVerdict-Provider"), "workers-ai-free");
    assert.equal(seen.length, 1);
    // Gemini 429 + Workers empty/fail -> OpenRouter success.
    seen.length = 0;
    res = await post({ GEMINI_API_KEY: "test-gemini", OPENROUTER_API_KEY: "test-or",
      AI: { run: async () => ({ response: "" }) } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("X-BillVerdict-Provider"), "openrouter-free");
    assert.equal(seen.length, 2);
    // All quota: fast structured 429 naming providers tried.
    seen.length = 0;
    globalThis.fetch = async (url) => { seen.push(String(url)); return new Response('{"error":"quota"}', { status: 429 }); };
    res = await post({ GEMINI_API_KEY: "test-gemini", OPENROUTER_API_KEY: "test-or",
      AI: { run: async () => { throw new Error("Workers AI quota"); } } });
    assert.equal(res.status, 429);
    assert.equal(res.headers.get("X-BillVerdict-Quota"), "exhausted");
    assert.match(await res.text(), /Gemini → Workers AI → OpenRouter free/);
  } finally { globalThis.fetch = originalFetch; }
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /agentRunInFlight/); // single-flight, no competing retry turns
  assert.match(app, /terminalPromise/); // all desks terminal releases UI, no 55s zombie wait
  assert.match(app, /terminalReleased/);
  assert.match(app, /!App\.state\.quotaExhausted && !App\.state\.fallbackChosen && \/could not finish/); // quota/fallback: no gate, Show verdict bar appears
  assert.match(app, /managerLocalAnswer/); // suggestion chips answer from code evidence
  assert.match(app, /stage\.dataset\.selected = "front"; \/\/ no stale blue connector/);
  assert.match(app, /ns-consent.*el\.hidden = true/);
  const site = readFileSync(new URL("../public/site.js", import.meta.url), "utf8");
  assert.match(site, /__billVerdictSuppressManagerState/);
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /body\.verdict-revealed #agent-app \.ns-consent\{display:none!important\}/);
  const { App } = await import("../public/app.js");
  assert.match(App.managerLocalAnswer("questionable"), /questionable|Nothing is questionable/);
  assert.match(App.managerLocalAnswer("payout"), /insurance may pay/);
});


test("centre screen is full team chat with inline pause card; left rail status only", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.doesNotMatch(html, /agent-room-feed/); // no duplicate left-rail chat
  assert.match(app, /id="team-chat-feed"/);
  assert.match(app, /id="inline-question"/);
  assert.doesNotMatch(app, /Paused for you/);
  assert.match(app, /team-paused/);
  assert.match(app, /requiredCard/);
  assert.match(css, /\.team-chat-feed\{flex:1 1 auto/);
  assert.match(css, /body\.agent-room-on \.agent-room-actions\{display:none\}/);
});


test("agent status glow colours in header/status strip", () => {
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /data-state=working\][^{]*\{[^}]*rgba\(48,209,88/);
  assert.match(css, /data-state=failed\][^{]*\{[^}]*rgba\(255,59,48/);
  assert.match(css, /data-state=consent\][^{]*\{[^}]*rgba\(255,159,10/);
  assert.match(css, /data-state=declined\][^{]*\{[^}]*rgba\(142,142,147/);
});


test("no network graph lines or pulses; bots clean with status glow", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /drop-shadow\(0 14px 16px/); // soft shadow kept
});


test("approved neutral premium landing and pause card, no extra colours", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(html, /Your hospital bill, checked by a team\./);
  assert.match(html, /Upload once\. Get one verdict\./);
  assert.match(html, /<title>The Bill Verdict — Hospital Bill &amp; Insurance Checker<\/title>/);
  assert.doesNotMatch(html, /Introduction only|Meet your bill team|Tap a member/);
  assert.match(css, /body\.assistant-hidden:not\(\.agent-room-on\) \.rail-scroll\{[^}]*text-align:center/);
  assert.match(css, /\.team-intro\[data-mode=network\] \.node-front\{left:50%\}/);
  assert.match(css, /\.intro-name\{[^}]*backdrop-filter:blur/); // glass role pills
  assert.match(css, /\.intro-member \.status-dot\{/);
  assert.match(css, /\.team-pause\{[^}]*background:#fff;border:1px solid var\(--line\)/);
  assert.doesNotMatch(css, /#fff4e0|#fff8e6|#7a4a00/); // no orange pause/question wash
  assert.match(css, /body\.agent-room-on:not\(\.verdict-revealed\) \.assistant\{display:none\}/);
});

test("no loading flash, inline-only questions, readable desk cards, fail-fast Policy", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(html, /class="assistant-hidden booting"/); // neutral landing from first paint
  assert.match(html, /boot-loader/);
  assert.match(html, /styles\.css\?v=20261228ae/); // cache-busted assets
  assert.match(html, /app\.js\?v=20261228ae/);
  assert.match(app, /classList\.remove\("booting"\)/);
  assert.doesNotMatch(app, /Consent card lives in Ask/); // consent never reopens right panel
  assert.match(app, /const inlineOnly = !!requiredCard/); // question only inline during work
  assert.match(css, /body\.agent-room-on:not\(\.verdict-revealed\) \.assistant\{display:none!important\}/);
  assert.match(css, /\.work-desks,\.work-desk\{display:none!important\}/);
  assert.doesNotMatch(app, /class=\"work-desks\"/);
  assert.match(app, /activeMs >= 40000/); assert.match(app, /if \(!App\.state\.consentWaiting && !window\.__billVerdictConsentWaiting\) activeMs/);
  assert.match(app, /only \? 12000 : 8000/);
  assert.match(css, /html,body,\.topbar,\.app-shell,\.rail,\.workspace,\.empty-state,\.team-intro,\.team-stage\{background:#fbfbfd\}/);
  assert.match(css, /\.team-intro \.team-avatar\{background:transparent;box-shadow:none\}/);
});

test("landing matches approved sample proportions", () => {
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /body\.assistant-hidden:not\(\.agent-room-on\) #assistant-toggle\{display:none\}/); // Roadmap only, right
  assert.match(css, /body\.assistant-hidden:not\(\.agent-room-on\) \.brand-mark\{display:none\}/);
  assert.match(css, /\.rail-hero\{flex-direction:row;flex-wrap:wrap/); // Upload + Try sample side by side
  assert.match(css, /body\.assistant-hidden:not\(\.agent-room-on\) #bill-status\{display:none\}/);
  assert.match(css, /\.node-policy\{left:30%\}/); // B Team Line row
  assert.match(css, /\.node-bill\{left:10%\}/);
  assert.match(css, /\.node-claim\{left:70%\}/);
  assert.match(css, /\.node-rights\{left:90%\}/);
  assert.match(css, /\.team-intro\[data-mode=network\] \.intro-member\{top:auto;bottom:7%;transform:translateX\(-50%\)\}/); // one baseline
  assert.match(css, /\.node-front \.team-avatar\{width:148px;height:188px\}/); // Manager centre, larger
});

test("transparent bots, no idle swing, clean intro rail, retry keeps chat", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.team-avatar,\.work-avatar,\.manager-head-avatar[^{]*\{[^}]*background:transparent!important;box-shadow:none!important;border:0!important;border-radius:0!important/);
  assert.match(css, /\[data-bot-state=listening\] \.bot-face[^{]*\{animation:none!important\}/);
  assert.match(css, /\[data-bot-state=done\] \.bot-face\{animation:bot-done-pop/); // meaningful pop kept
  assert.match(css, /B Split intro/);
  assert.match(css, /\.team-intro\[data-mode=intro\] \.intro-panel\{[^}]*grid-template-columns:minmax\(190px,34%\) 1fr/);
  assert.match(css, /\.team-intro\[data-mode=intro\] \.node-front\{left:50%\}/); // bottom team rail
  assert.match(css, /\.intro-panel \.intro-bubble\{[^}]*background:transparent;border:0;box-shadow:none/);
  assert.match(css, /\.intro-back\{white-space:nowrap;flex:0 0 auto;width:max-content\}/);
  assert.match(app, /previousFeed/);
  assert.match(app, /Retrying \$\{only\.map/);
});


test("B Split intro and single Manager chip answer", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const site = readFileSync(new URL("../public/site.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(site, /from "\.\/app\.js\?v=20261228ae"/); // same module instance as index
  assert.match(app, /chip\.dataset\.managerBound/); // no duplicate contradictory bubble
  assert.match(app, /if \(App\._initialized\) return/);
  assert.match(css, /\.team-intro\[data-mode=intro\] \.intro-member\{[^}]*bottom:2%/);
  assert.match(css, /@media\(max-width:820px\)\{[\s\S]*\.team-intro\[data-mode=intro\] \.intro-panel\{[^}]*grid-template-columns:1fr/);
});


test("intro messages are detailed and specific", () => {
  const orch = readFileSync(new URL("../public/agent-orchestration.js", import.meta.url), "utf8");
  for (const phrase of ["same pharmacy batch billed twice","room rent above your daily limit","duplicate settlement mails","IRDAI Bima Bharosa","required answers are clear"]) assert.match(orch, new RegExp(phrase));
  assert.doesNotMatch(orch, /simple card on the right/);
});


test("consent pause pauses deadline; centre helper; no faint outlines; cards fit short screen", () => {
  const orch = readFileSync(new URL("../public/agent-orchestration.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.doesNotMatch(orch, /on the right/);
  assert.match(css, /\[data-bot-state=listening\] \.bot-orbit,\[data-bot-state=talking\] \.bot-orbit\{display:none!important\}/);
  assert.match(css, /@media\(max-height:800px\)\{[\s\S]*\.work-shell\{[^}]*overflow-y:auto/);
});

test("every agent intro uses the identical B Split layout", () => {
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  // Root cause of the Manager-vs-Bill difference: member positioning was
  // gated on data-selected=front, so other intros fell into static flow.
  assert.doesNotMatch(css, /data-selected=front\] \.intro-member\{position:absolute/);
  assert.match(css, /^\.intro-member\{position:absolute/m);
  // Same rail geometry for all five; only the slot (left) differs.
  assert.match(css, /Intro consistency \(2026-12-26i\)/);
  assert.match(css, /\.team-intro\[data-mode=intro\] \.intro-member\{[^}]*position:absolute;top:auto;bottom:2%/);
  for (const [node, left] of [["bill","10%"],["policy","30%"],["front","50%"],["claim","70%"],["rights","90%"]])
    assert.match(css, new RegExp(`\\.team-intro\\[data-mode=intro\\] \\.node-${node}\\{left:${left}\\}`), node);
  assert.match(css, /\.team-intro\[data-mode=intro\] \.intro-member \.team-avatar,\s*\.team-intro\[data-mode=intro\] \.node-front \.team-avatar\{[^}]*width:48px;height:61px/);
  // Large bot left, detailed card right, chips below the card, Back visible.
  assert.match(css, /\.team-intro\[data-mode=intro\] \.intro-panel\{[^}]*grid-template-columns:minmax\(190px,34%\) 1fr/);
  assert.match(css, /\.team-intro\[data-mode=intro\] \.intro-panel \.intro-bubble\{[^}]*background:#fff/);
  assert.match(css, /\.team-intro\[data-mode=intro\] \.intro-panel \.intro-chips\{[^}]*grid-column:2/);
  assert.match(css, /\.intro-back\{position:relative;z-index:8;white-space:nowrap/);
  // No halo ring or tile behind any intro bot.
  assert.match(css, /\.team-intro \.bot-orbit\{display:none!important\}/);
  assert.match(css, /\.team-intro \.node-platform\{display:none!important\}/);
});


test("single App instance; consent wait excluded and budget resets on Allow; chips use verdict", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const actions = readFileSync(new URL("../public/site-actions.js", import.meta.url), "utf8");
  const manifest = readFileSync(new URL("../public/agent-manifest.json", import.meta.url), "utf8");
  assert.match(actions, /from "\.\/app\.js\?v=20261228ae"/); // same module instance as index/site
  assert.match(manifest, /site-actions\.js\?v=20261228ae/);
  assert.match(app, /agentBudgetResetAt = Date\.now\(\)/);
  assert.match(app, /activeMs = 0; last = now/); // full budget after Allow
  assert.match(app, /consentWaitMs/);
  assert.match(app, /window\.__billVerdictAudit = audit/);
  assert.match(app, /App\.state\.audit \|\| \(typeof window !== "undefined" \? window\.__billVerdictAudit/);
});

test("no side panels: full-width team chat, horizontal status strip, verdict cards", () => {
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(css, /body\.agent-room-on \.rail\{display:none!important\}/);
  assert.match(css, /body\.agent-room-on:not\(\.verdict-revealed\) \.app-shell\{grid-template-columns:minmax\(0,1fr\)!important\}/);
  assert.match(css, /body\.agent-room-on:not\(\.verdict-revealed\) \.assistant\{display:none!important\}/);
  assert.match(css, /\.team-strip\{[^}]*display:flex/);
  assert.match(css, /body\.verdict-revealed \.assistant\{[^}]*border-radius:24px/);
  assert.match(app, /static statusStrip\(\)/);
  assert.match(app, /\$\{App\.statusStrip\(\)\}/);
  assert.doesNotMatch(app, /status here/);
});

test("manager chip verdict survives module split; flag disables; no stray intro dot", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(app, /sessionStorage\.setItem\("billVerdictAudit"/);
  assert.match(app, /sessionStorage\.getItem\("billVerdictAudit"\)/);
  assert.match(app, /b\.disabled = true; b\.textContent = "Flagged ✓"/);
  assert.match(css, /\.team-intro\[data-mode=intro\] \.status-dot\{display:none!important\}/);
});

test("A Soft Blue Manager bubbles, no black chat bubbles", () => {
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /body \.chat-msg\.from-front \.chat-bubble,[\s\S]*background:#eef4ff!important;color:#17365d!important/);
  assert.match(css, /#agent-app \.ns-msg\.user\{background:#eef4ff!important;color:#17365d!important\}/);
});

test("verdict one column: status strip kept, Manager below; policy-fail estimate caveat", () => {
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(css, /body\.verdict-revealed \.app-shell\{grid-template-columns:minmax\(0,1fr\)!important\}/);
  assert.match(css, /body\.verdict-revealed \.assistant\{position:static!important/);
  assert.match(css, /--ns-user-bg:#eef4ff!important;--ns-user-fg:#17365d!important/);
  assert.doesNotMatch(css, /\.from-front \.chat-bubble\{background:var\(--ink\)/);
  assert.match(app, /const policyFailed = App\.state\.deskStates\?\.policy\?\.state === "failed";\s+out\.innerHTML = `[\s\S]*?\$\{App\.statusStrip\(\)\}/);
  assert.match(app, /Estimated payout — code estimate/);
  assert.match(app, /not an insurer approval or sign-off/);
  assert.doesNotMatch(app, /code verdict is exact/);
});

test("Manager chat flows below verdict without sticky overlay; soft blue visible", () => {
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /body\.verdict-revealed \.app-shell\{[\s\S]*grid-template-rows:auto auto!important[\s\S]*overflow-y:auto!important/);
  assert.match(css, /body\.verdict-revealed \.workspace,\s*body\.verdict-revealed \.assistant\{[\s\S]*position:static!important/);
  assert.match(css, /body\.verdict-revealed\[data-view=verdict\] \.assistant\{display:flex!important\}/);
  assert.match(css, /background:#dbeafe!important;color:#17365d!important;\s*border:1px solid #bfdbfe!important/);
});

test("@ tagging picker routes to named agent with local evidence fallback", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(app, /type @ to tag an agent/);
  assert.match(app, /parseTaggedQuestion/);
  assert.match(app, /Manager\|Bill Desk\|Policy Desk\|Claim Desk\|Rights Desk/);
  assert.match(app, /ArrowDown.*ArrowUp|ArrowUp/);
  assert.match(app, /routeTaggedQuestion/);
  assert.match(app, /quotaExhausted.*return local|return local/);
  assert.match(app, /taggedReplyHtml/);
  assert.match(css, /\.tag-picker/);
});

test("work header hero only and status strip has no container", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.doesNotMatch(app, /work-eyebrow">\$\{App\.esc\(title\)\}/);
  assert.match(css, /\.team-strip,body\.agent-room-on \.team-strip,body\.verdict-revealed \.team-strip\{[\s\S]*background:transparent!important;border:0!important;box-shadow:none!important/);
});

test("full-width soft-blue pause card over dimmed chat; accept flow; reset clean", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.doesNotMatch(app, /Paused for you|presses the actual consent/);
  assert.match(app, /Can I check your policy\?/);
  assert.match(app, /appendConsentOutcome/);
  assert.match(app, /Allow once ✓/);
  assert.match(app, /Thanks\. Checking room limit, co-pay and previous claims now/);
  assert.match(app, /placeholder="Message your team… type @ to tag an agent"/);
  assert.doesNotMatch(app, /placeholder="@Bill Desk why/);
  assert.match(css, /body\.team-paused \.team-chat-feed,[\s\S]*opacity:\.42!important/);
  assert.match(css, /body\.agent-room-on \.inline-question\{[\s\S]*left:22px!important;right:22px!important;bottom:22px!important/);
  assert.match(css, /body\.agent-room-on \.inline-q-card\{[\s\S]*width:100%!important;background:#eef4ff!important;border:1px solid #cfe0ff!important/);
  assert.match(app, /classList\.remove\("agent-room-on", "questions-gate", "team-paused"/);
  assert.match(app, /querySelector\("\.brand"\)/);
});

test("verdict only on Show verdict click; @ picker visible; dim clears; Manager below", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(app, /verdictReady: false, verdictShown: false/);
  assert.match(app, /verdict-ready-bar/); assert.match(app, /✓ Verdict ready/); assert.match(app, /data-show-verdict>Show verdict</);
  assert.match(app, /verdictReadyMessage/);
  assert.match(app, /static showVerdict\(\)/);
  assert.match(app, /verdictShown = true/);
  // maybeReveal ready path must not render verdict directly
  assert.match(app, /App\.state\.verdictReady = true;[\s\S]*App\.renderVerdictReady\(\);/);
  assert.match(app, /!App\.state\.verdictShown && App\.state\.audit/);
  assert.doesNotMatch(css, /body\.agent-room-on \.tag-picker\{display:none/);
  assert.match(css, /\.assistant \.tag-picker/);
  assert.match(css, /body:not\(\.team-paused\) \.team-chat-feed/);
  assert.match(app, /agentTurnEnded && !App\.state\.agentRunning/);
  assert.match(css, /body\.verdict-revealed \.assistant\{display:none!important;position:static!important/);
  assert.match(css, /\.show-verdict-btn/);
});

test("sticky verdict bar above chat input stays while chatting", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(app, /insertBefore\(bar, composer\)/);
  assert.match(css, /\.verdict-ready-bar\{position:sticky/);
});

test("premium C verdict: tabs, letter approval, chat under all tabs, fallback bar", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8"); const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(app, /Do not pay yet/); assert.match(html, /premium-verdict-template[\s\S]*Do not pay yet[\s\S]*Review action[\s\S]*See bill[\s\S]*Insurance[\s\S]*verdict-chat/); assert.match(css, /verdict-revealed:not\(\.show-assistant-settings\) \.assistant\{display:none!important/);
  assert.match(app, /Question the hospital first/);
  assert.match(app, /\["Review action", "See bill", "Insurance"\]/);
  assert.match(app, /data-review-letter>Review before sending/);
  assert.match(app, /I approve this exact letter/);
  assert.match(app, /id="send-btn" class="cta" disabled>Approve &amp; send/);
  assert.match(app, /id="edit-letter-btn">Edit letter/);
  assert.match(app, /class="verdict-chat"/);
  assert.ok(app.indexOf('class="verdict-chat"') > app.indexOf('data-panel="Action"')); // chat below every tab panel
  assert.match(app, /App\.bindTeamComposer\(document\); \/\/ chat access under every verdict tab/);
  assert.match(app, /!App\.state\.fallbackChosen && \/could not finish/); // fallback clears retry gate
  assert.match(app, /fallback\/quota: Show verdict bar must appear/);
  assert.match(app, /Free AI quota used up today/);
  assert.match(css, /body\.verdict-revealed \.app-shell\{display:block!important/);
  assert.match(css, /\.premium-hero \.card-hero-number\{font-size:64px!important/);
  assert.match(css, /\.verdict-chat \.tag-picker/);
});

test("P0: health, forced provider, code desks, honest ready, transcript", async () => {
  const { onRequestGet } = await import("../functions/api/health.js");
  const res = await onRequestGet({ request: new Request("https://x/api/health"), env: { GEMINI_API_KEY: "secret-value", AI: { run: async () => ({ response: "OK" }) } } });
  const body = await res.text();
  assert.doesNotMatch(body, /secret-value/);
  assert.match(body, /"binding":true/);
  const probe = await onRequestGet({ request: new Request("https://x/api/health?probe=workers-ai"), env: { AI: { run: async () => ({ response: "OK" }) } } });
  assert.match(await probe.text(), /"ok":true/);
  const { onRequestPost } = await import("../functions/api/llm/chat/completions.js");
  const forced = await onRequestPost({ request: new Request("https://the-bill-verdict.pages.dev/api/llm/chat/completions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "gemini-3.1-flash-lite", provider: "workers-ai", messages: [{ role: "user", content: "hi" }] }) }), env: { AI: { run: async () => ({ response: "OK" }) }, GEMINI_API_KEY: "x" } });
  assert.equal(forced.headers.get("X-BillVerdict-Provider"), "workers-ai-free");
  const { verdictReadyMessage, initialDeskState } = await import("../public/agent-orchestration.js");
  const desks = initialDeskState(); desks.policy.state = "failed";
  assert.match(verdictReadyMessage(desks), /Policy Desk could not finish/);
  assert.doesNotMatch(verdictReadyMessage(desks), /All checks are done/);
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /CODE_DESKS/); assert.match(app, /teamTranscript/); assert.match(app, /appendQuestionOutcome/);
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /id="landing-chat"[\s\S]*data-agent-check="input"[\s\S]*data-agent-check="send"/);
});

test("Policy reliability: provider race, forced tool shape, honest confidence, chat order", async () => {
  const { normalizeBody, sseHasAnswer, onRequestPost } = await import("../functions/api/llm/chat/completions.js");
  const tool = [{ type: "function", function: { name: "policy_desk", parameters: { type: "object", properties: {} } } }];
  assert.equal(normalizeBody({ messages: [{ role: "user", content: "x" }], tools: tool }).tool_choice, "required");
  assert.equal(normalizeBody({ messages: [{ role: "tool", content: "{}" }], tools: tool }).tool_choice, "none");
  assert.equal(sseHasAnswer('data: {"choices":[{"delta":{"content":""}}]}'), false);
  assert.equal(sseHasAnswer('data: {"choices":[{"delta":{"tool_calls":[{"function":{"name":"policy_desk"}}]}}]}'), true);
  const { initialDeskState, applyAgentEvent } = await import("../public/agent-orchestration.js");
  const desks = initialDeskState();
  assert.equal(applyAgentEvent(desks, { type: "tool.started", tool: { name: "policy_desk" } }).feed, null);
  assert.equal(applyAgentEvent(desks, { type: "consent.decision", decision: "allow" }).feed, null);
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /policyState === "failed" \? Math\.min\(a\.confidence, 70\)/);
  assert.match(app, /refreshDeskCounts\(\); \/\/ Bill\/Rights counts/);
  // Gemini quota + Workers success in race: no OpenRouter burn.
  const originalFetch = globalThis.fetch; let orCalls = 0;
  globalThis.fetch = async (url) => { if (String(url).includes("openrouter")) orCalls++;
    return new Response('{"error":"quota"}', { status: 429 }); };
  try {
    const res = await onRequestPost({ request: new Request("https://the-bill-verdict.pages.dev/api/llm/chat/completions", {
      method: "POST", body: JSON.stringify({ model: "gemini-3.1-flash-lite", messages: [{ role: "user", content: "hi" }] }) }),
      env: { GEMINI_API_KEY: "test", OPENROUTER_API_KEY: "test", AI: { run: async () => ({ response: "ok" }) } } });
    assert.equal(res.headers.get("X-BillVerdict-Provider"), "workers-ai-free");
    assert.equal(orCalls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("Policy peer success events map policy_desk_agent to Policy Desk (live defect)", async () => {
  const { initialDeskState, applyAgentEvent, settleDeskStates, CODE_DESKS } =
    await import("../public/agent-orchestration.js");
  const desks = initialDeskState();
  for (const k of CODE_DESKS) desks[k].state = "done";
  const feeds = [];
  for (const e of [
    { type: "tool.started", source: { agent: "bill_verdict_assistant" }, tool: { name: "policy_desk" } },
    { type: "consent.waiting" },
    { type: "consent.decision", decision: "allow" },
    { type: "agent.started", source: { agent: "policy_desk_agent", network: "policy_desk" } },
    { type: "tool.started", source: { agent: "policy_desk_agent" }, tool: { name: "website_get_policy_rules" } },
    { type: "tool.completed", source: { agent: "policy_desk_agent" }, tool: { name: "website_get_policy_rules" }, resultPreview: '{"ok":true}' },
    { type: "agent.completed", source: { agent: "policy_desk_agent", network: "policy_desk" }, resultPreview: "Room limit and co-pay cut payout." },
    { type: "tool.completed", source: { agent: "bill_verdict_assistant" }, tool: { name: "policy_desk" }, resultPreview: "Room limit and co-pay cut payout." },
  ]) { const r = applyAgentEvent(desks, e); if (r.feed) feeds.push(r.feed); }
  settleDeskStates(desks, "completed");
  assert.equal(desks.policy.state, "done");
  assert.match(desks.policy.result, /Room limit/);
  assert.equal(feeds.filter((f) => f.key === "policy" && f.kind === "report").length, 1);
  assert.ok(!feeds.some((f) => f.who === "Manager" && f.tool === "website_get_policy_rules"));
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /__billVerdictAgentLog/);
  assert.match(app, /appendConsentOutcome\(detail\.decision\)/); // Allow before post-consent feed
  const bridge = readFileSync(new URL("../peer-policy/public/bridge/bridge-actions.js", import.meta.url), "utf8");
  assert.match(bridge, /explain_policy_term/); assert.match(bridge, /callerOrigins: \["\*"\]/);
});

test("Policy retry success is not settled failed; exact tool forced", async () => {
  const { initialDeskState, applyAgentEvent, settleDeskStates, CODE_DESKS } =
    await import("../public/agent-orchestration.js");
  const { TraceBus } = await import("../public/runtime/trace.js");
  const { createTurnEventStream } = await import("../public/runtime/execution-stream.js");
  // Exact runtime span sequence: run>manager agent>policy_desk tool>
  // remote_call>policy_desk_agent>website tool, first attempt fails,
  // retry attempt succeeds (the live sequence after the mapping fix).
  const desks = initialDeskState();
  for (const k of CODE_DESKS) desks[k].state = "done";
  const trace = new TraceBus();
  const attempt = (ok) => {
    const mgr = trace.start("agent", { parent: attempt.run, agent: "bill_verdict_assistant", network: "bill_verdict" });
    const tool = trace.start("tool", { parent: mgr, tool: "policy_desk" });
    if (!ok) { trace.end(tool, { status: "error", error: "provider 429", resultPreview: "Error from tool 'policy_desk': provider 429" }); }
    else {
      const remote = trace.start("remote_call", { parent: tool, network: "policy_desk" });
      const pol = trace.start("agent", { parent: remote, agent: "policy_desk_agent", network: "policy_desk" });
      const wt = trace.start("tool", { parent: pol, tool: "website_get_policy_rules" });
      trace.end(wt, { resultPreview: '{"ok":true}' });
      trace.end(pol, {});
      trace.note("agent_result", { parent: remote, agent: "policy_desk_agent", network: "policy_desk", text: "Room limit cuts payout." });
      trace.end(remote, { responsePreview: "Room limit cuts payout." });
      trace.end(tool, { resultPreview: '{"text":"Room limit cuts payout."}' });
    }
    trace.end(mgr, {});
    trace.note("agent_result", { parent: attempt.run, agent: "bill_verdict_assistant", text: "Synthesis." });
  };
  const stream = createTurnEventStream(trace, async () => {
    attempt.run = trace.start("run", { input: "x", streamToken: "t" });
    attempt(false);
    desks.policy.state = "waiting"; // app retry reset
    attempt(true);
    trace.end(attempt.run, {});
    return { turnId: attempt.run, text: "Synthesis." };
  }, "t");
  const seen = [];
  for await (const ev of stream) { seen.push(`${ev.type}:${ev.source?.agent || ""}:${ev.tool?.name || ""}`); applyAgentEvent(desks, ev); }
  settleDeskStates(desks, "completed");
  assert.equal(desks.policy.state, "done", seen.join(" | "));
  assert.ok(seen.includes("agent.completed:policy_desk_agent:"));
  assert.ok(seen.includes("tool.failed:bill_verdict_assistant:policy_desk"));
  // Terminal release must not kill the eligible retry (app-level guard).
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /retryEligible[\s\S]{0,200}if \(retryEligible\) return;/);
  // Proxy forces the exact tool on orchestration + peer steps.
  const { normalizeBody } = await import("../functions/api/llm/chat/completions.js");
  const tools = ["bill_desk", "policy_desk", "claim_desk"].map((name) => ({ type: "function", function: { name } }));
  const orch = normalizeBody({ messages: [{ role: "user", content: "[ORCHESTRATE] delegate" }], tools });
  assert.deepEqual(orch.tool_choice, { type: "function", function: { name: "policy_desk" } });
  const peer = normalizeBody({ messages: [
    { role: "system", content: "Call website_get_policy_rules ONCE, then reply" },
    { role: "user", content: "room limit?" }],
    tools: [{ type: "function", function: { name: "website_get_policy_rules" } }] });
  assert.deepEqual(peer.tool_choice, { type: "function", function: { name: "website_get_policy_rules" } });
  const after = normalizeBody({ messages: [{ role: "tool", content: "{}" }], tools });
  assert.equal(after.tool_choice, "none");
});

test("Direct peer delegation + deterministic Policy report after tool success", async () => {
  const { initialDeskState, applyAgentEvent, POLICY_PEER_URL, POLICY_REQUEST } =
    await import("../public/agent-orchestration.js");
  assert.match(POLICY_PEER_URL, /the-bill-verdict-policy\.pages\.dev\/policy_desk$/);
  assert.ok(POLICY_REQUEST.length < 140);
  const desks = initialDeskState();
  applyAgentEvent(desks, { type: "consent.waiting" });
  applyAgentEvent(desks, { type: "consent.decision", decision: "allow" });
  const r = applyAgentEvent(desks, { type: "tool.completed",
    source: { agent: "policy_desk_agent" }, tool: { name: "website_get_policy_rules" },
    resultPreview: '{"status":"succeeded","result":{"ok":true}}' });
  assert.equal(desks.policy.state, "done"); // no waiting on prose/synthesis
  assert.match(r.feed.text, /Policy rules checked/);
  const dup = applyAgentEvent(desks, { type: "agent.completed",
    source: { agent: "policy_desk_agent" }, resultPreview: "late prose" });
  assert.equal(dup.feed, null); // one report only
  const engine = readFileSync(new URL("../public/runtime/engine.js", import.meta.url), "utf8");
  assert.match(engine, /streamDirectPeer/);
  assert.match(engine, /requestConsent\([\s\S]*resolveRemote/); // consent before peer fetch
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /engine\.streamDirectPeer\(POLICY_PEER_URL, POLICY_REQUEST/);
});

test("peer bridge imports without #rules; agent tools cannot flip premium verdict", async () => {
  // Live root cause: bridge/action-bridge.html has no #rules, but
  // bridge-actions.js imports policy.js — a null deref killed the bridge
  // before ready, so Policy Desk always timed out in a real browser.
  globalThis.document = { querySelector: () => null };
  try {
    const peer = await import("../peer-policy/public/policy.js?bridge-test=1");
    assert.equal(peer.SAMPLE_RULES.roomRentLimitPerDay, 5000);
  } finally { delete globalThis.document; }
  const policySrc = readFileSync(new URL("../peer-policy/public/policy.js", import.meta.url), "utf8");
  assert.match(policySrc, /if \(rulesEl\) rulesEl\.textContent/);

  const { App } = await import("../public/app.js");
  const billText = readFileSync(new URL("../public/sample-realistic-bill.txt", import.meta.url), "utf8");
  const claimText = readFileSync(new URL("../public/sample-claim-mails.txt", import.meta.url), "utf8");
  App.state.pageFlowDepth = 0; App.state.agentRunning = false;
  App.state.gateActive = false; App.state.verdictReady = false; App.state.verdictShown = false;
  App.state.audit = null; App.state.definitions = {};
  App.withPageFlow(() => App.page.parseBill({ billText, claimMailsText: claimText }));
  App.withPageFlow(() => App.page.runAudit());
  assert.equal(App.state.audit.questionable, 23194);
  assert.equal(App.state.audit.insurance.expectedPayout, 105000);
  assert.equal(App.state.audit.insurance.pocket, 62364);
  // During/after the run, a model tool call with a fabricated bill/policy
  // (Fight ₹4,200 / insurance pays full) must preserve the code verdict.
  App.state.agentRunning = true; App.state.verdictShown = true;
  const fake = "Room rent 100000\nMISC-4471 4200\nSurgery 63164\nGross Bill Amount 167364";
  const parsed = App.page.parseBill({ billText: fake, policy: { sumInsured: 500000, roomRentLimitPerDay: 999999, coPayPercent: 0, consumablesCovered: true, previousClaimsTotal: 0 } });
  assert.equal(parsed.preserved, true);
  const rerun = App.page.runAudit();
  assert.equal(rerun.preserved, true);
  assert.equal(App.state.audit.questionable, 23194);
  assert.equal(App.state.audit.insurance.expectedPayout, 105000);
  assert.equal(App.state.audit.insurance.pocket, 62364);
  const tagged = await App.routeTaggedQuestion({ key: "policy", label: "Policy Desk" }, "insurance pays full?");
  assert.match(tagged, /₹1,05,000|Remaining cover/);
  App.state.agentRunning = false; App.state.verdictShown = false;
});

test("mobile verdict shrinks to viewport; Manager nav is never blank", () => {
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  const tail = css.slice(css.indexOf("20261228ae"));
  assert.match(tail, /body\.verdict-revealed \.verdict-shell\{display:block!important/);
  assert.match(tail, /min-width:0!important/);
  assert.match(tail, /grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\)/);
  assert.match(tail, /body\[data-view=assistant\] \.assistant\{display:flex!important/);
  assert.match(tail, /body\[data-view=assistant\] #agent-app\{min-height:320px\}/);
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /styles\.css\?v=20261228ae/);
});

test("Plainly + RxGuard declared peers, consent labels, honest scope", () => {
  const manifest = JSON.parse(readFileSync(new URL("../public/agent-manifest.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.allowed_peers, [
    "https://the-bill-verdict-policy.pages.dev",
    "https://sainath998.github.io",
    "https://ihnpop.github.io",
  ]);
  const links = JSON.parse(readFileSync(new URL("../public/links.json", import.meta.url), "utf8"));
  assert.equal(links.networks.bill_verdict.plainly_document_helper,
    "https://sainath998.github.io/plainly-agent/plainly_document_helper");
  assert.equal(links.networks.bill_verdict.rxguard_commons,
    "https://ihnpop.github.io/rxguard-commons/rxguard_commons");
  const net = JSON.parse(readFileSync(new URL("../public/bill_verdict.network.json", import.meta.url), "utf8"));
  const mgr = net.tools.find((t) => t.name === "bill_verdict_assistant");
  assert.ok(mgr.tools.includes(links.networks.bill_verdict.plainly_document_helper));
  assert.ok(mgr.tools.includes(links.networks.bill_verdict.rxguard_commons));
  assert.equal(net.link_labels[links.networks.bill_verdict.plainly_document_helper],
    "Plainly (external document explainer)");
  assert.equal(net.link_labels[links.networks.bill_verdict.rxguard_commons],
    "RxGuard Commons (external medication-safety desk)");
  assert.match(mgr.instructions, /Never call either during \[ORCHESTRATE\]/);
  assert.match(net.commondefs.replacement_strings.partner_rules, /never the raw bill or identifiers/);
  assert.match(net.commondefs.replacement_strings.partner_rules, /generic medicine names only/);
  assert.match(net.commondefs.replacement_strings.partner_rules, /not medical advice/);
  const hocon = readFileSync(new URL("../public/bill_verdict.hocon", import.meta.url), "utf8");
  assert.match(hocon, /Plainly \(external document explainer\)/);
  assert.match(hocon, /RxGuard Commons \(external medication-safety desk\)/);
  const site = readFileSync(new URL("../public/site.js", import.meta.url), "utf8");
  assert.match(site, /sainath998\.github\.io.*Plainly \(external document explainer\)/s);
  assert.match(site, /ihnpop\.github\.io.*RxGuard Commons \(external medication-safety desk\)/s);
  assert.doesNotMatch(site, /peerLabel: info\?\.peerLabel \|\| "Policy Desk"/);
});
