// Real-agent orchestration helpers for The Bill Verdict.
//
// The bill/policy/claim-mail substrate is parsed by code first (exact maths,
// evidence, fallback). A single real runtime turn then delegates the desks;
// the work panel is driven only by that turn's stream/consent events. There
// are no staged durations here: a desk is Working only while its agent/tool
// events say so.

export const DESKS = [
  { key: "bill", agent: "bill_desk", person: "Bina", desk: "Bill Desk", name: "Bina · Bill Desk", initial: "B", role: "Charges & evidence", accessory: "receipt", waiting: "Waiting for Maya…" },
  { key: "policy", agent: "policy_desk", person: "Pia", desk: "Policy Desk", name: "Pia · Policy Desk", initial: "P", role: "Cover rules", accessory: "shield", waiting: "Waiting for Maya…" },
  { key: "claim", agent: "claim_desk", person: "Clara", desk: "Claim Desk", name: "Clara · Claim Desk", initial: "C", role: "Payout & documents", accessory: "coin", waiting: "Waiting for Maya…" },
  { key: "rights", agent: "rights_desk", person: "Rhea", desk: "Rights Desk", name: "Rhea · Rights Desk", initial: "R", role: "Grievance & escalation", accessory: "scale", waiting: "Waiting for Maya…" },
];

// The team as named bots in a chat: Maya, the manager, coordinates from the right,
// the four desks report from the left. Presentation only — every message
// below is still derived from a real stream/consent event. Network agent
// IDs (bill_desk, policy_desk, …) are unchanged.
export const TEAM = [
  { key: "front", person: "Maya", desk: "Manager (Front Desk)", name: "Maya · Manager (Front Desk)", initial: "M", role: "Manager", accessory: "headset" },
  ...DESKS.map(({ key, person, desk, name, initial, role, accessory }) => ({ key, person, desk, name, initial, role, accessory })),
];

export function teamMember(key) {
  return TEAM.find((m) => m.key === key) || TEAM[0];
}

// One cute premium bot family: rounded head, antenna, dark face screen,
// smile and cheeks, with a role badge (headset/star, receipt, shield,
// rupee coin, scales). Inline SVG, no image assets. Decorative by
// default; pass { label: true } for a standalone accessible avatar.
const BOT_BADGES = {
  front: '<path d="M36 30.6l1.7 3.5 3.8.5-2.8 2.7.7 3.8-3.4-1.8-3.4 1.8.7-3.8-2.8-2.7 3.8-.5z" fill="#fff"/>',
  bill: '<rect x="32.4" y="30.8" width="7.2" height="9.6" rx="1.2" fill="none" stroke="#fff" stroke-width="1.5"/><path d="M34.4 34h3.2M34.4 36.6l1.4 1.4 2.2-2.4" fill="none" stroke="#fff" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  policy: '<path d="M36 30.7l4 1.5v3.2c0 2.7-1.7 4.5-4 5.6-2.3-1.1-4-2.9-4-5.6v-3.2z" fill="none" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/><path d="M34.2 35.8l1.3 1.3 2.4-2.6" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  claim: '<circle cx="36" cy="36" r="4.6" fill="none" stroke="#fff" stroke-width="1.5"/><text x="36" y="39.4" text-anchor="middle" font-size="8" font-weight="700" fill="#fff">₹</text>',
  rights: '<path d="M36 31v8.4M32.8 33h6.4M32.8 33l-1.7 3.4h3.4zM39.2 33l-1.7 3.4h3.4zM33.6 40.4h4.8" fill="none" stroke="#fff" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
};

export function botAvatarSvg(key, { label = false } = {}) {
  const m = teamMember(key);
  const headset = key === "front"
    ? '<path d="M13.5 23a10.5 10.5 0 0 1 21 0" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/><rect x="10.8" y="21.5" width="4.4" height="7" rx="2.2" fill="currentColor"/><rect x="32.8" y="21.5" width="4.4" height="7" rx="2.2" fill="currentColor"/><path d="M34.8 28.5c0 2.4-1.8 3.6-4.3 3.9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="29.8" cy="32.5" r="1.5" fill="currentColor"/>'
    : "";
  const a11y = label
    ? `role="img" aria-label="${m.person}, ${m.desk} bot avatar"`
    : 'aria-hidden="true" focusable="false"';
  return `<svg class="bot-avatar" data-bot="${m.key}" viewBox="0 0 48 48" ${a11y}>`
    + '<path d="M24 6v5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><circle cx="24" cy="4.6" r="2.6" fill="currentColor"/>'
    + '<rect x="7.6" y="20" width="4" height="9" rx="2" fill="currentColor" opacity=".45"/><rect x="36.4" y="20" width="4" height="9" rx="2" fill="currentColor" opacity=".45"/>'
    + '<rect x="11" y="11" width="26" height="26" rx="9.5" fill="#fff"/>'
    + '<rect x="15" y="15.5" width="18" height="15" rx="6.5" fill="#172033"/>'
    + '<circle cx="20.4" cy="21.6" r="1.9" fill="#7dd3fc"/><circle cx="27.6" cy="21.6" r="1.9" fill="#7dd3fc"/>'
    + '<path d="M20.6 26.2c1 1.3 2.2 2 3.4 2s2.4-.7 3.4-2" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/>'
    + '<circle cx="17.4" cy="25.4" r="1.7" fill="#fda4af" opacity=".75"/><circle cx="30.6" cy="25.4" r="1.7" fill="#fda4af" opacity=".75"/>'
    + headset
    + `<circle cx="36" cy="36" r="8" fill="currentColor" stroke="#fff" stroke-width="2.2"/>${BOT_BADGES[m.key] || ""}`
    + "</svg>";
}

// Landing team intro. Static role copy, clearly labelled as an introduction:
// no agent is working until a bill is uploaded. Each member explains their
// job, what they check, what they need from the visitor, and their output.
export const TEAM_INTRO = {
  front: {
    intro: "I'm Maya, your manager. I assign the team, collect your answers, and give one verdict.",
    catch: "I catch confusion: unclear charges, missing answers, and anything the desks disagree on — before you see a verdict.",
    need: "Just your hospital bill to start. If a question blocks the verdict, I'll ask it as a simple card on the right.",
    output: "One verdict: what to question, what insurance may pay, what comes from your pocket, and why.",
  },
  bill: {
    intro: "I'm Bina, your Bill Desk. I read every charge line on your hospital bill, one by one.",
    catch: "Duplicates, unclear entries like MISC codes, GST lines, and totals that don't add up — each with its bill line as evidence.",
    need: "Your itemised bill. If a line is unclear, I'll ask you what it was instead of guessing.",
    output: "The questionable charges, grouped by category, each linked to the exact line on your bill.",
  },
  policy: {
    intro: "I'm Pia, your Policy Desk. I check your insurance cover rules. I work from a separate site, so I only join with your OK.",
    catch: "Room-rent limits, co-pay, exclusions and previous claims that quietly shrink what insurance pays.",
    need: "Your policy terms if you have them, and your OK to contact me. Decline, and local policy maths covers my part.",
    output: "How your cover rules change the payout, step by step.",
  },
  claim: {
    intro: "I'm Clara, your Claim Desk. I work out what insurance may actually pay and what is still missing.",
    catch: "Likely deductions, previous paid claims eating into your cover, and documents the insurer will ask for.",
    need: "Claim settlement mails if you have them — only final paid claims count; duplicates and rejections are ignored.",
    output: "Expected payout, your pocket amount, remaining cover, and a documents checklist.",
  },
  rights: {
    intro: "I'm Rhea, your Rights Desk. If charges look wrong, I prepare your case — you stay in control.",
    catch: "Charges worth disputing, and the right escalation path: hospital, insurer, IRDAI Bima Bharosa, ombudsman.",
    need: "Your approval of the exact grievance letter. Nothing is ever sent without it.",
    output: "A ready-to-send grievance draft with evidence, plus your escalation steps.",
  },
};

const ASSIGNMENTS = {
  bill: "Bina, please check every charge line by line and flag anything questionable, with line numbers.",
  policy: "Pia, please check the cover rules — room limit, co-pay and previous claims — and how they cut the payout.",
  claim: "Clara, please work out what insurance may pay, what gets deducted, and which documents are still needed.",
  rights: "Rhea, please prepare the grievance draft for the flagged charges. Nothing sends without approval.",
};

// Human step for a real tool call. Raw tool names stay behind "details".
const TOOL_STEPS = {
  website_run_audit: { bill: "Checking every line against the audit…", claim: "Running the payout maths…", default: "Checking the numbers…" },
  website_get_audit_state: { default: "Reading the audit so far…" },
  website_get_verdict: { default: "Reading the verdict so far…" },
  website_parse_bill: { default: "Reading the bill…" },
  website_draft_grievance: { default: "Drafting the grievance letter…" },
  website_explain_term: { default: "Looking up that term in plain English…" },
  website_add_note_flag: { default: "Saving your note to the audit trail…" },
  website_get_policy_rules: { default: "Checking the policy rules…" },
  website_policy_calculate: { default: "Working out the payout…" },
  website_rescan_claims: { default: "Rescanning the claim mails…" },
  website_send_grievance: { default: "Opening your mail app with the approved letter…" },
};

export function humanToolStep(key, toolName) {
  const step = TOOL_STEPS[toolName];
  return step?.[key] || step?.default || "Working on my part…";
}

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
      d.action = "Paused — Pia is waiting for your OK.";
      d.startedAt = d.startedAt || now;
    }
    return { key: "policy", feed: { who: "Maya · Manager (Front Desk)", key: "front", kind: "pause", text: "Quick pause: Pia (Policy Desk) works from a separate site, so we need your OK before contacting them. The rest of the team keeps going — your answer card is on the right." } };
  }
  if (event.type === "consent.decision") {
    const d = desks.policy;
    if (event.decision === "decline") {
      if (d) {
        d.state = "declined";
        d.action = "Declined — local policy maths used.";
        d.result = "Pia declined by you; local maths used.";
        d.endedAt = now;
      }
      return { key: "policy", feed: { who: "Maya · Manager (Front Desk)", key: "front", kind: "decision", text: "No problem — Pia stays out of it. We'll cover that part with local policy maths." } };
    }
    if (d && d.state === "consent") {
      d.state = "working";
      d.action = "Thanks — contacting Pia now…";
    }
    return { key: "policy", feed: { who: "Maya · Manager (Front Desk)", key: "front", kind: "decision", text: "Thanks for the OK — contacting Pia now." } };
  }

  const key = deskKeyForEvent(event);
  const desk = key && key !== "front" ? desks[key] : null;
  const toolName = event.tool?.name || "";

  switch (event.type) {
    case "turn.started":
      return { key: "front", feed: { who: "Maya · Manager (Front Desk)", key: "front", kind: "intro", text: "Team, we have a bill to check. I'll manage — everyone report back with evidence, please." } };
    case "agent.started": {
      if (key === "front") return { key, feed: null }; // intro already said it
      if (!desk) return { key, feed: null };
      if (desk.state === "declined") return { key, feed: null };
      desk.state = "working";
      desk.startedAt = desk.startedAt || now;
      desk.action = "On it…";
      return { key, feed: null }; // typing indicator carries the ack
    }
    case "tool.started": {
      const delegated = deskKeyForAgent(toolName);
      if (delegated && delegated !== "front" && desk) {
        if (desk.state !== "declined") {
          desk.state = desk.state === "consent" ? "consent" : "working";
          desk.startedAt = desk.startedAt || now;
          desk.action = key === "policy" && desk.state === "consent"
            ? "Paused — Pia is waiting for your OK."
            : "On it…";
        }
        return { key, feed: { who: "Maya · Manager (Front Desk)", key: "front", kind: "assign", to: key, text: ASSIGNMENTS[key] || `${desk.name}, please check your part and report with evidence.` } };
      }
      if (!desk) return { key, feed: toolName ? { who: "Maya · Manager (Front Desk)", key: "front", kind: "step", tool: toolName, text: humanToolStep("front", toolName) } : null };
      desk.state = desk.state === "consent" ? "consent" : "working";
      desk.startedAt = desk.startedAt || now;
      if (!desk.tools.includes(toolName)) desk.tools.push(toolName);
      desk.action = humanToolStep(key, toolName);
      return { key, feed: { who: desk.name, key, kind: "step", tool: toolName, text: desk.action } };
    }
    case "tool.completed": {
      const delegated = deskKeyForAgent(toolName);
      if (delegated && delegated !== "front") return { key, feed: null }; // agent.completed carries the report
      if (!desk) return { key, feed: null };
      desk.action = "Putting my finding together…";
      return { key, feed: null }; // typing persists until the desk reports
    }
    case "tool.failed": {
      if (!desk) return { key, feed: { who: "Maya · Manager (Front Desk)", key: "front", kind: "fail", tool: toolName, text: "That check hit a snag — carrying on with the rest." } };
      if (key === "policy" && desk.state === "declined") return { key, feed: null };
      desk.action = "That check hit a snag — carrying on…";
      desk.error = cleanPreview(event.error || event.resultPreview || "");
      return { key, feed: { who: desk.name, key, kind: "fail", tool: toolName, detail: desk.error, text: "That check hit a snag — carrying on with what I have." } };
    }
    case "agent.completed": {
      if (key === "front") {
        const text = cleanPreview(event.resultPreview);
        return { key, feed: text ? { who: "Maya · Manager (Front Desk)", key: "front", kind: "report", text } : null };
      }
      if (!desk || desk.state === "declined") return { key, feed: null };
      desk.state = "done";
      desk.endedAt = now;
      desk.result = cleanPreview(event.resultPreview) || "Done.";
      desk.action = "";
      return { key, feed: { who: desk.name, key, kind: "report", text: desk.result } };
    }
    case "agent.failed": {
      if (key === "front") return { key, feed: { who: "Maya · Manager (Front Desk)", key: "front", kind: "fail", detail: cleanPreview(event.error || ""), text: "I hit a limit managing the team — the code verdict will cover it." } };
      if (!desk) return { key, feed: null };
      desk.state = "failed";
      desk.endedAt = now;
      desk.error = cleanPreview(event.error || "");
      desk.action = "Couldn't finish — local maths covers my part.";
      return { key, feed: { who: desk.name, key, kind: "fail", detail: desk.error, text: "I hit a limit and couldn't finish my part — local maths will cover it, and the verdict will say so." } };
    }
    case "agent.output.delta":
      return { key, feed: null }; // deltas are not desk evidence; final reports are
    case "turn.completed":
      return { key: "front", feed: null }; // page adds the honest roll-call
    case "turn.failed":
      return { key: "front", feed: { who: "Maya · Manager (Front Desk)", key: "front", kind: "fail", detail: cleanPreview(event.error || ""), text: "The team turn hit a limit — whatever desks already reported still counts, and the code verdict covers the rest." } };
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
    mode === "claim-mails" && !retry ? `Claim mails rescanned by code (${claimMailCount} in page state); Clara reports paid vs ignored from tool evidence.` : "",
    `Maya (Manager): your FIRST response must be exactly ${keys.length} parallel tool call(s) in ONE batch, no text before them, no website_* tools yourself:`,
    ...keys.map((k) => `- ${DESK_REQUESTS[k]}`),
    "Policy partner request stays under 140 characters, aggregate only, no names/emails/policy numbers. If declined/failed, continue and name it.",
    "After results: final max 50 words, numbers only from desk/tool results, name any desk that failed or was declined.",
    sample ? "Sample data; label it sample." : "",
  ].filter(Boolean).join("\n");
}

// Maya closing message, from real desk states only. A desk that
// never reported is named as such — never given an invented message.
export function teamClosing(desks, { status = "completed", questionsLeft = 0 } = {}) {
  if (status === "skipped") return "You skipped the team check — the code verdict is ready, and it will say the agents were skipped.";
  if (status === "unavailable") return "I couldn't reach the team just now — showing the code verdict instead.";
  const done = DESKS.filter((d) => desks[d.key].state === "done").map((d) => d.name);
  const declined = desks.policy.state === "declined";
  const failed = DESKS.filter((d) => desks[d.key].state === "failed").map((d) => d.name);
  const missing = DESKS.filter((d) => ["waiting", "working", "consent", "skipped"].includes(desks[d.key].state)).map((d) => d.name);
  const parts = [];
  if (done.length) parts.push(`That's ${done.join(", ")} reported in`);
  if (declined) parts.push("Pia was declined, so local maths covered it");
  if (failed.length) parts.push(`${failed.join(", ")} couldn't finish`);
  if (missing.length) parts.push(`${missing.join(", ")} did not report`);
  const roll = parts.length ? `${parts.join("; ")}.` : "The team could not report this time.";
  return questionsLeft > 0
    ? `${roll} Answer the question${questionsLeft === 1 ? "" : "s"} on the right and the verdict is yours.`
    : `${roll} The verdict is ready.`;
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
    if (declined) parts.push("Pia declined, local maths used");
    return `Agents finished in ${secs}s, but ${parts.join("; ")} — code verdict shown.`;
  }
  if (declined) return `Real agents finished in ${secs}s · Pia declined, local maths used.`;
  return `Real agents finished in ${secs}s.`;
}
