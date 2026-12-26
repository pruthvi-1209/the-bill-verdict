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

function cleanPreview(text, limit = 220) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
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

export function orchestrationPrompt({ mode = "bill", sample = false, claimMailCount = 0 } = {}) {
  const order = mode === "claim-mails"
    ? "claim_desk first, then policy_desk partner, then bill_desk, then rights_desk"
    : "bill_desk, then policy_desk partner, then claim_desk, then rights_desk";
  const focus = mode === "claim-mails"
    ? `Claim mails were just rescanned by code (${claimMailCount} mail(s) in page state). Claim Desk must report paid vs ignored mails from tool evidence.`
    : "A bill was just loaded on the page.";
  return [
    "[ORCHESTRATE] Real desk run. The bill, policy terms and claim mails are ALREADY loaded in page state.",
    focus,
    `Front desk: delegate exactly once each, in this order: ${order}. Do not answer from memory and do not paste the bill or mails.`,
    "bill_desk: call website_run_audit, report questionable charges with bill line numbers.",
    "policy_desk partner: aggregate request under 140 characters only, no names/emails/policy numbers; ask how room limit, co-pay, previous claims affect payout. If declined, say so and use local maths.",
    "claim_desk: call website_get_audit_state and website_run_audit; report payout, deductions, remaining cover, documents, and claim-mail paid/ignored outcomes.",
    "rights_desk: call website_draft_grievance only; NEVER website_send_grievance in this run. Report that approval is required.",
    "Each desk: max 45 words, numbers only from tool results. Front desk final: max 70 words, questionable/payout/pocket/confidence from tools, name any desk that failed or was declined.",
    sample ? "This is sample data; label it sample." : "",
  ].filter(Boolean).join("\n");
}

// Honest outcome label for the verdict banner. Never claims a desk ran when
// its events never arrived.
export function agentOutcome(desks, { status, elapsedMs = 0, error = "" } = {}) {
  const secs = Math.max(1, Math.round(elapsedMs / 1000));
  if (status === "skipped") return "Agents skipped by you — code verdict ready.";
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
