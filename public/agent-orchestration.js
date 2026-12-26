// Real-agent orchestration helpers for The Bill Verdict.
//
// The bill/policy/claim-mail substrate is parsed by code first (exact maths,
// evidence, fallback). A single real runtime turn then delegates the desks;
// the work panel is driven only by that turn's stream/consent events. There
// are no staged durations here: a desk is Working only while its agent/tool
// events say so.

export const DESKS = [
  { key: "bill", agent: "bill_desk", name: "Bill Desk", initial: "B", waiting: "Waiting for front desk…" },
  { key: "policy", agent: "policy_desk", name: "Policy Desk", initial: "P", waiting: "Waiting for front desk…" },
  { key: "claim", agent: "claim_desk", name: "Claim Desk", initial: "C", waiting: "Waiting for front desk…" },
  { key: "rights", agent: "rights_desk", name: "Rights Desk", initial: "R", waiting: "Waiting for front desk…" },
];

const AGENT_TO_KEY = {
  bill_desk: "bill",
  policy_desk: "policy",
  claim_desk: "claim",
  rights_desk: "rights",
  bill_verdict_assistant: "front",
};

export function deskKeyForAgent(agent) {
  if (!agent) return null;
  const name = String(agent).split("/").filter(Boolean).pop();
  return AGENT_TO_KEY[name] || null;
}

// Which desk card an event belongs to. Delegation is a tool call by the front
// desk, so a tool named bill_desk/policy_desk/… marks that desk, while
// website_* tools belong to the calling desk in event.source.
export function deskKeyForEvent(event) {
  if (!event) return null;
  const toolName = event.tool?.name || "";
  const delegated = deskKeyForAgent(toolName);
  if (delegated && delegated !== "front") return delegated;
  return deskKeyForAgent(event.source?.agent);
}

export function initialDeskState() {
  return Object.fromEntries(DESKS.map((d) => [d.key, {
    key: d.key, name: d.name, state: "waiting", action: d.waiting,
    tools: [], result: "", error: "", startedAt: null, endedAt: null,
  }]));
}

// Agents sometimes write $ / Rs / INR for rupee amounts. This product is
// rupee-only, so previews/feed always show ₹.
export function normalizeCurrency(text) {
  return String(text || "")
    .replace(/\$\s?(?=[\d])/g, "₹")
    .replace(/\b(?:Rs\.?|INR)\s?(?=[\d])/gi, "₹");
}

export function cleanPreview(text, limit = 340) {
  const clean = normalizeCurrency(text).replace(/\s+/g, " ").trim();
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit);
  const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (sentence > limit * 0.5) return cut.slice(0, sentence + 1);
  const space = cut.lastIndexOf(" ");
  return `${cut.slice(0, space > 0 ? space : limit)}…`;
}

// Gate counters: total = every required question seen this run, cleared =
// seen minus still-required. Dynamic cards (consent/retry) join the total
// when they appear, so cleared can never exceed or lag the real queue.
export function gateProgress(seen, currentIds) {
  for (const id of currentIds) seen[id] = true;
  const total = Object.keys(seen).length;
  const left = currentIds.length;
  return { total, left, cleared: Math.max(0, total - left) };
}

export function deskChipMark(state) {
  return { done: "✓", failed: "✕ failed", declined: "— declined", skipped: "— skipped",
    working: "… working", consent: "? consent", waiting: "· waiting" }[state] || "·";
}

// Terminal state from desk states, not the race that happened to fire first:
// if every desk is done/declined, the run finished even if the front turn
// errored or the page timeout fired afterwards.
export function resolveOutcome(desks, status) {
  if (status === "skipped" || status === "unavailable") return status;
  const states = DESKS.map((d) => desks[d.key].state);
  if (states.every((s) => s === "done" || s === "declined")) return "completed";
  return status;
}

// Reduce one real stream/consent event into desk state + a feed line.
// Returns { key, feed } where feed may be null. Mutates `desks` (owned by the
// caller) so the panel can re-render the changed card.
export function applyAgentEvent(desks, event, now = Date.now()) {
  if (!event?.type) return { key: null, feed: null };

  if (event.type === "consent.waiting") {
    const d = desks.policy;
    if (d && d.state !== "done") {
      d.state = "consent";
      d.action = "Waiting for your consent in the Ask panel…";
      d.startedAt = d.startedAt || now;
    }
    return { key: "policy", feed: { who: "Policy Desk", text: "Waiting for your consent to contact the separate-origin Policy Desk." } };
  }
  if (event.type === "consent.decision") {
    const d = desks.policy;
    if (event.decision === "decline") {
      if (d) {
        d.state = "declined";
        d.action = "Declined — local policy maths used.";
        d.result = "Policy Desk declined by you; local maths used.";
        d.endedAt = now;
      }
      return { key: "policy", feed: { who: "Policy Desk", text: "You declined. Continuing with local policy maths." } };
    }
    if (d && d.state === "consent") {
      d.state = "working";
      d.action = "Consent given — contacting Policy Desk…";
    }
    return { key: "policy", feed: { who: "Policy Desk", text: "Consent given. Contacting the separate-origin Policy Desk." } };
  }

  const key = deskKeyForEvent(event);
  const desk = key && key !== "front" ? desks[key] : null;
  const toolName = event.tool?.name || "";

  switch (event.type) {
    case "turn.started":
      return { key: "front", feed: { who: "Front desk", text: "Real agent turn started." } };
    case "agent.started": {
      if (key === "front") return { key, feed: { who: "Front desk", text: "Coordinating the four desks." } };
      if (!desk) return { key, feed: null };
      if (desk.state === "declined") return { key, feed: null };
      desk.state = "working";
      desk.startedAt = desk.startedAt || now;
      desk.action = "Agent running…";
      return { key, feed: { who: desk.name, text: "Agent started." } };
    }
    case "tool.started": {
      const delegated = deskKeyForAgent(toolName);
      if (delegated && delegated !== "front" && desk) {
        if (desk.state !== "declined") {
          desk.state = desk.state === "consent" ? "consent" : "working";
          desk.startedAt = desk.startedAt || now;
          desk.action = key === "policy" && desk.state === "consent"
            ? "Waiting for your consent in the Ask panel…"
            : "Delegated by front desk…";
        }
        return { key, feed: { who: "Front desk", text: `Delegated to ${desk.name}.` } };
      }
      if (!desk) return { key, feed: toolName ? { who: "Front desk", text: `Calling ${toolName}…` } : null };
      desk.state = desk.state === "consent" ? "consent" : "working";
      desk.startedAt = desk.startedAt || now;
      if (!desk.tools.includes(toolName)) desk.tools.push(toolName);
      desk.action = `Calling ${toolName}…`;
      return { key, feed: { who: desk.name, text: `Calling ${toolName}…` } };
    }
    case "tool.completed": {
      const delegated = deskKeyForAgent(toolName);
      if (delegated && delegated !== "front") return { key, feed: null }; // agent.completed carries the report
      if (!desk) return { key, feed: toolName ? { who: "Front desk", text: `${toolName} done.` } : null };
      desk.action = `${toolName} done. Agent thinking…`;
      return { key, feed: { who: desk.name, text: `${toolName} done.` } };
    }
    case "tool.failed": {
      if (!desk) return { key, feed: { who: "Front desk", text: `${toolName} failed.` } };
      if (key === "policy" && desk.state === "declined") return { key, feed: null };
      desk.action = `${toolName} failed. Agent continuing…`;
      desk.error = cleanPreview(event.error || event.resultPreview || "");
      return { key, feed: { who: desk.name, text: `${toolName} failed.` } };
    }
    case "agent.completed": {
      if (key === "front") {
        return { key, feed: { who: "Front desk", text: cleanPreview(event.resultPreview) || "Front desk finished." } };
      }
      if (!desk || desk.state === "declined") return { key, feed: null };
      desk.state = "done";
      desk.endedAt = now;
      desk.result = cleanPreview(event.resultPreview) || "Done.";
      desk.action = "";
      return { key, feed: { who: desk.name, text: desk.result } };
    }
    case "agent.failed": {
      if (key === "front") return { key, feed: { who: "Front desk", text: "Front desk failed." } };
      if (!desk) return { key, feed: null };
      desk.state = "failed";
      desk.endedAt = now;
      desk.error = cleanPreview(event.error || "");
      desk.action = "Agent failed.";
      return { key, feed: { who: desk.name, text: `Failed${desk.error ? `: ${desk.error}` : "."}` } };
    }
    case "agent.output.delta":
      return { key, feed: null }; // deltas are not desk evidence; final reports are
    case "turn.completed":
      return { key: "front", feed: { who: "Front desk", text: "Agent turn completed." } };
    case "turn.failed":
      return { key: "front", feed: { who: "Front desk", text: "Agent turn failed." } };
    default:
      return { key, feed: null };
  }
}

const DESK_REQUESTS = {
  bill: 'bill_desk {"request":"[ORCHESTRATE] Bill already loaded. Call website_run_audit once. Reply max 35 words: lines, total, questionable charges with line numbers."}',
  policy: 'policy_desk partner {"request":"Room limit, co-pay, previous claims: how do they cut payout? Aggregate only."}',
  claim: 'claim_desk {"request":"[ORCHESTRATE] Call website_run_audit once. Reply max 35 words: payout, pocket, deductions, remaining cover, claim-mail paid/ignored, missing documents."}',
  rights: 'rights_desk {"request":"[ORCHESTRATE] Call website_draft_grievance once, never send. Reply max 35 words: draft ready, approval required."}',
};

export function missingDesks(desks) {
  return DESKS.filter((d) => ["waiting", "failed"].includes(desks[d.key].state)).map((d) => d.key);
}

export function orchestrationPrompt({ mode = "bill", sample = false, claimMailCount = 0, only = null, exclude = [] } = {}) {
  const all = (mode === "claim-mails" ? ["claim", "bill", "policy", "rights"] : ["bill", "policy", "claim", "rights"]).filter((k) => !exclude.includes(k));
  const keys = only?.length ? all.filter((k) => only.includes(k)) : all;
  const retry = Boolean(only?.length);
  return [
    retry
      ? "[ORCHESTRATE-RETRY] Some desks did not finish. Bill/policy/claim mails are ALREADY in page state."
      : "[ORCHESTRATE] Real desk run. Bill, policy terms and claim mails are ALREADY loaded in page state.",
    mode === "claim-mails" && !retry ? `Claim mails rescanned by code (${claimMailCount} in page state); Claim Desk reports paid vs ignored from tool evidence.` : "",
    `Front desk: your FIRST response must be exactly ${keys.length} parallel tool call(s) in ONE batch, no text before them, no website_* tools yourself:`,
    ...keys.map((k) => `- ${DESK_REQUESTS[k]}`),
    "Policy partner request stays under 140 characters, aggregate only, no names/emails/policy numbers. If declined/failed, continue and name it.",
    "After results: final max 50 words, numbers only from desk/tool results, name any desk that failed or was declined.",
    sample ? "Sample data; label it sample." : "",
  ].filter(Boolean).join("\n");
}

// Honest outcome label for the verdict banner. Never claims a desk ran when
// its events never arrived.
export function agentOutcome(desks, { status, elapsedMs = 0, error = "" } = {}) {
  const secs = Math.max(1, Math.round(elapsedMs / 1000));
  if (status === "skipped") return "Agents skipped by you — code verdict ready.";
  status = resolveOutcome(desks, status);
  if (status === "timeout") return "Agents could not finish in time — code verdict ready.";
  if (status === "failed") return `Agents could not finish${error ? ` (${cleanPreview(error, 90)})` : ""} — code verdict ready.`;
  if (status === "unavailable") return "Agents unavailable — code verdict ready.";
  const missing = DESKS.filter((d) => desks[d.key].state === "waiting").map((d) => d.name);
  const failed = DESKS.filter((d) => desks[d.key].state === "failed").map((d) => d.name);
  const declined = desks.policy.state === "declined";
  if (missing.length || failed.length) {
    const parts = [];
    if (missing.length) parts.push(`${missing.join(", ")} did not run`);
    if (failed.length) parts.push(`${failed.join(", ")} failed`);
    if (declined) parts.push("Policy Desk declined, local maths used");
    return `Agents finished in ${secs}s, but ${parts.join("; ")} — code verdict shown.`;
  }
  if (declined) return `Real agents finished in ${secs}s · Policy Desk declined, local maths used.`;
  return `Real agents finished in ${secs}s.`;
}
