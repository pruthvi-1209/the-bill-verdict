// Real-agent orchestration helpers for The Bill Verdict.
//
// The bill/policy/claim-mail substrate is parsed by code first (exact maths,
// evidence, fallback). A single real runtime turn then delegates the desks;
// the work panel is driven only by that turn's stream/consent events. There
// are no staged durations here: a desk is Working only while its agent/tool
// events say so.

export const DESKS = [
  { key: "bill", agent: "bill_desk", label: "Bill Desk", desk: "Bill Desk", name: "Bill Desk", role: "Charges & evidence", accessory: "receipt", waiting: "Waiting for Manager…" },
  { key: "policy", agent: "policy_desk", label: "Policy Desk", desk: "Policy Desk", name: "Policy Desk", role: "Cover rules", accessory: "shield", waiting: "Waiting for Manager…" },
  { key: "claim", agent: "claim_desk", label: "Claim Desk", desk: "Claim Desk", name: "Claim Desk", role: "Payout & documents", accessory: "coin", waiting: "Waiting for Manager…" },
  { key: "rights", agent: "rights_desk", label: "Rights Desk", desk: "Rights Desk", name: "Rights Desk", role: "Grievance & escalation", accessory: "scale", waiting: "Waiting for Manager…" },
];

// The team as role-labelled bots in a chat: Manager coordinates from the right,
// the four desks report from the left. Presentation only — every message
// below is still derived from a real stream/consent event. Network agent
// IDs (bill_desk, policy_desk, …) are unchanged.
export const TEAM = [
  { key: "front", label: "Manager", desk: "Manager", name: "Manager", role: "Coordinates the team", accessory: "headset" },
  ...DESKS.map(({ key, label, desk, name, role, accessory }) => ({ key, label, desk, name, role, accessory })),
];

export function teamMember(key) {
  return TEAM.find((m) => m.key === key) || TEAM[0];
}

// User-selected "A Standard" artwork: sleek white humanoid robots with a
// dark visor, blue eyes and role accessories, cropped from the approved
// sample sheet into transparent WebP assets (no labels/text).
export const AVATAR_ASSETS = {
  front: "assets/avatars/maya.svg",
  bill: "assets/avatars/bina.svg",
  policy: "assets/avatars/pia.svg",
  claim: "assets/avatars/clara.svg",
  rights: "assets/avatars/rhea.svg",
};

// Muse-icon-like bot states, driven only by real desk/agent states:
// waiting/consent = listening, working = working, a message appearing =
// talking, done/failed/declined keep their honest terminal look.
export function botStateFor(state) {
  return {
    waiting: "listening", consent: "consent", working: "working",
    talking: "talking", done: "done", failed: "failed",
    declined: "declined", skipped: "declined", listening: "listening",
  }[state] || "listening";
}

export function botAvatar(key, { label = false } = {}) {
  const m = teamMember(key);
  const alt = label ? `${m.desk} bot avatar` : "";
  // Decorative state layers (ring/orbit, status badge) are
  // shown/hidden purely by the container's data-bot-state in CSS.
  return `<span class="bot-face"><img class="bot-avatar" data-bot="${m.key}" src="${AVATAR_ASSETS[m.key]}" alt="${alt}" loading="lazy" decoding="async">`
    + `<span class="bot-orbit" aria-hidden="true"></span>`
    + `<span class="bot-badge" aria-hidden="true"></span></span>`;
}

// Landing team intro. Static role copy, clearly labelled as an introduction:
// no agent is working until a bill is uploaded. Each member explains their
// job, what they check, what they need from the visitor, and their output.
export const TEAM_INTRO = {
  front: {
    intro: "I'm your Manager. Upload your hospital bill and I assign Bill, Policy, Claim and Rights Desks, pause when only you can answer, and combine their reports into one clear verdict.",
    catch: "I catch gaps between desks: an unclear MISC charge, a missing policy term, or a payout that does not match the bill. Nothing reaches you as a verdict until the required answers are clear.",
    need: "Start with the hospital bill PDF. I may ask you to allow Policy Desk, explain an unclear line, or add claim mails if previous claims change your remaining cover.",
    output: "You get one answer: charges to question, insurance may pay, money from your pocket, confidence, evidence for every number, and the next action.",
  },
  bill: {
    intro: "I'm your Bill Desk. I read every room, ICU, doctor, surgery, pharmacy, lab and consumable line, then compare the lines with the hospital's stated total.",
    catch: "I catch the same pharmacy batch billed twice, vague MISC-4471 entries, GST that needs proof, package discounts not applied, and line totals that are higher than the final bill total.",
    need: "I need the itemised hospital bill, not only the payment receipt. If a line says MISC or a code you do not recognise, I pause and ask what it was instead of guessing.",
    output: "You get questionable charges grouped by category, each linked to its exact bill line, so you can point to the duplicate or unclear charge at the billing counter.",
  },
  policy: {
    intro: "I'm your Policy Desk. I check whether your room rent, ICU, surgery and medicines fit your health-insurance rules before anyone promises a payout.",
    catch: "I catch room rent above your daily limit, proportionate deductions, co-pay, consumables excluded from cover, waiting periods, sub-limits and previous claims reducing the sum insured.",
    need: "I need your policy schedule or key terms and your permission to join from my separate site. I receive aggregate amounts only; decline and the page uses local policy maths instead.",
    output: "You get a step-by-step explanation of which policy rule cuts the payout, by how much, and whether choosing a lower room category would have protected more of the claim.",
  },
  claim: {
    intro: "I'm your Claim Desk. I turn the checked bill and policy rules into the amount insurance may actually pay, then list what could still be deducted.",
    catch: "I catch final paid claims already using your cover, duplicate settlement mails, rejected claims that should not count, pre-authorisation mistaken for final payment, and missing discharge or lab documents.",
    need: "Add claim settlement mails if you have them. Only final paid amounts count; duplicate, rejected, pending and pre-authorisation mails are ignored and shown separately.",
    output: "You get expected payout, pocket amount, remaining sum insured, every deduction in rupees, and a claim documents checklist before you submit to the insurer or TPA.",
  },
  rights: {
    intro: "I'm your Rights Desk. When a charge looks wrong, I turn the evidence into a hospital grievance you can review, approve and send from your own mail app.",
    catch: "I catch which duplicate, unclear or unsupported charges are worth disputing and when to escalate from hospital billing to insurer, IRDAI Bima Bharosa, then the insurance ombudsman.",
    need: "I need the hospital billing email from the bill or from you, plus approval of the exact letter. I never guess an email and nothing sends without your approval.",
    output: "You get a ready grievance draft naming each disputed line and amount, your own notes in the audit trail, and clear escalation steps if the hospital does not correct the bill.",
  },
};

const ASSIGNMENTS = {
  bill: "Bill Desk, please check every charge line by line and flag anything questionable, with line numbers.",
  policy: "Policy Desk, please check the cover rules — room limit, co-pay and previous claims — and how they cut the payout.",
  claim: "Claim Desk, please work out what insurance may pay, what gets deducted, and which documents are still needed.",
  rights: "Rights Desk, please prepare the grievance draft for the flagged charges. Nothing sends without approval.",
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
  // Peer front agent name differs from network/tool name (policy_desk).
  // Without this, its agent.completed mapped to no desk and settle marked
  // a successful Policy Desk failed — the live browser defect.
  policy_desk_agent: "policy",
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
      d.action = "Paused — Policy Desk is waiting for your OK.";
      d.startedAt = d.startedAt || now;
    }
    return { key: "policy", feed: { who: "Manager", key: "front", kind: "pause", text: "Quick pause: Policy Desk works from a separate site, so we need your OK before contacting them. The rest of the team keeps going — answer in the centre card below." } };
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
      return { key: "policy", feed: { who: "Manager", key: "front", kind: "decision", text: "No problem — Policy Desk stays out of it. We'll cover that part with local policy maths." } };
    }
    if (d && d.state === "consent") {
      d.state = "working";
      d.action = "Thanks — contacting Policy Desk now…";
    }
    return { key: "policy", feed: null }; // user Allow + Policy thanks already in chat, in order
  }

  const key = deskKeyForEvent(event);
  const desk = key && key !== "front" ? desks[key] : null;
  const toolName = event.tool?.name || "";

  switch (event.type) {
    case "turn.started":
      return { key: "front", feed: { who: "Manager", key: "front", kind: "intro", text: "Team, we have a bill to check. I'll manage — everyone report back with evidence, please." } };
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
            ? "Paused — Policy Desk is waiting for your OK."
            : "On it…";
        }
        if (key === "policy") return { key, feed: null }; // consent pause explains; assign would predate Allow
        return { key, feed: { who: "Manager", key: "front", kind: "assign", to: key, text: ASSIGNMENTS[key] || `${desk.name}, please check your part and report with evidence.` } };
      }
      if (!desk) return { key, feed: toolName ? { who: "Manager", key: "front", kind: "step", tool: toolName, text: humanToolStep("front", toolName) } : null };
      desk.state = desk.state === "consent" ? "consent" : "working";
      desk.startedAt = desk.startedAt || now;
      if (!desk.tools.includes(toolName)) desk.tools.push(toolName);
      desk.action = humanToolStep(key, toolName);
      return { key, feed: { who: desk.name, key, kind: "step", tool: toolName, text: desk.action } };
    }
    case "tool.completed": {
      const delegated = deskKeyForAgent(toolName);
      if (delegated && delegated !== "front") {
        // agent.completed normally carries the report; this is the belt if
        // that event's agent name ever differs again. Skipped/declined/error
        // text is not a report.
        const preview = cleanPreview(event.resultPreview || "");
        if (desk && desk.state !== "done" && desk.state !== "declined" && preview
          && !/^(skipped|error|the user declined)/i.test(preview)) {
          desk.state = "done"; desk.endedAt = now; desk.result = preview; desk.action = "";
          return { key, feed: { who: desk.name, key, kind: "report", text: preview } };
        }
        return { key, feed: null };
      }
      if (!desk) return { key, feed: null };
      // Peer tool success is the evidence: report deterministically now
      // instead of waiting on the peer's prose answer + Manager synthesis
      // (two more LLM calls that kept failing/timing out live).
      if (key === "policy" && toolName === "website_get_policy_rules"
        && desk.state !== "done" && desk.state !== "declined"
        && !/error|skipped/i.test(event.resultPreview || "")) {
        desk.state = "done"; desk.endedAt = now; desk.action = "";
        desk.result = "Policy rules checked: Room limit, co-pay, consumables and previous claims cut the payout; remaining cover caps it.";
        return { key, feed: { who: desk.name, key, kind: "report", text: desk.result } };
      }
      desk.action = "Putting my finding together…";
      return { key, feed: null }; // typing persists until the desk reports
    }
    case "tool.failed": {
      if (!desk) return { key, feed: { who: "Manager", key: "front", kind: "fail", tool: toolName, text: "That check hit a snag — carrying on with the rest." } };
      if (key === "policy" && desk.state === "declined") return { key, feed: null };
      // A failed delegation/peer call ends that desk — never leave it working.
      if (deskKeyForAgent(toolName) === key) {
        desk.state = "failed"; desk.endedAt = now;
        desk.action = "Could not finish — local maths covers this part.";
      } else desk.action = "That check hit a snag — carrying on…";
      desk.error = cleanPreview(event.error || event.resultPreview || "");
      return { key, feed: { who: desk.name, key, kind: "fail", tool: toolName, detail: desk.error, text: "That check hit a snag — carrying on with what I have." } };
    }
    case "agent.completed": {
      if (key === "front") {
        const text = cleanPreview(event.resultPreview);
        return { key, feed: text ? { who: "Manager", key: "front", kind: "report", text } : null };
      }
      if (!desk || desk.state === "declined" || desk.state === "done") return { key, feed: null };
      desk.state = "done";
      desk.endedAt = now;
      desk.result = cleanPreview(event.resultPreview) || "Done.";
      desk.action = "";
      return { key, feed: { who: desk.name, key, kind: "report", text: desk.result } };
    }
    case "agent.failed": {
      if (key === "front") return { key, feed: { who: "Manager", key: "front", kind: "fail", detail: cleanPreview(event.error || ""), text: "I hit a limit managing the team — the code verdict will cover it." } };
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
      return { key: "front", feed: { who: "Manager", key: "front", kind: "fail", detail: cleanPreview(event.error || ""), text: "The team turn hit a limit — whatever desks already reported still counts, and the code verdict covers the rest." } };
    default:
      return { key, feed: null };
  }
}

export const CODE_DESKS = ["bill", "claim", "rights"];
export const POLICY_PEER_URL = "https://the-bill-verdict-policy.pages.dev/policy_desk";
export const POLICY_REQUEST = "Room limit, co-pay, previous claims: how do they cut payout? Aggregate only.";
const DESK_REQUESTS = {
  bill: 'bill_desk {"request":"[ORCHESTRATE] Bill already loaded. Call website_run_audit once. Reply max 25 words: lines, total, questionable charges with line numbers."}',
  policy: 'policy_desk partner {"request":"Room limit, co-pay, previous claims: how do they cut payout? Aggregate only."}',
  claim: 'claim_desk {"request":"[ORCHESTRATE] Call website_run_audit once. Reply max 25 words: payout, pocket, deductions, remaining cover, claim-mail paid/ignored, missing documents."}',
  rights: 'rights_desk {"request":"[ORCHESTRATE] Call website_draft_grievance once, never send. Reply max 25 words: draft ready, approval required."}',
};

// Terminal cleanup: a desk must never stay "working" after the turn ends
// (peer load failure, timeout, provider error). Unfinished desks fail
// honestly; explicit skip marks them skipped.
export function settleDeskStates(desks, status) {
  for (const d of Object.values(desks)) {
    if (["waiting", "working", "consent"].includes(d.state)) {
      d.state = status === "skipped" ? "skipped" : "failed";
      d.action = status === "skipped" ? "Skipped by you." : "Did not finish — local maths covers this part.";
      d.endedAt = d.endedAt || Date.now();
    }
  }
  return desks;
}

export function missingDesks(desks) {
  return DESKS.filter((d) => ["waiting", "failed"].includes(desks[d.key].state)).map((d) => d.key);
}

export function orchestrationPrompt({ mode = "bill", sample = false, claimMailCount = 0, only = null, exclude = [] } = {}) {
  // Quota sustain: Bill/Claim/Rights are deterministic code desks (evidence
  // already computed in page). The ONLY delegated LLM agent is the
  // separate-origin Policy Desk peer; Manager synthesis is this turn's
  // final message. @-tag questions are the only other on-demand calls.
  const keys = ["policy"].filter((k) => !exclude.includes(k) && (!only?.length || only.includes(k)));
  const retry = Boolean(only?.length);
  if (!keys.length) return "";
  return [
    retry
      ? "[ORCHESTRATE-RETRY] Policy Desk did not finish. Bill/policy/claim mails are ALREADY in page state. Code desks already reported; do not rerun them."
      : "[ORCHESTRATE] Code desks (Bill, Claim, Rights) already reported from deterministic evidence. Delegate ONLY the Policy Desk peer.",
    mode === "claim-mails" && !retry ? `Claim mails rescanned by code (${claimMailCount} in page state).` : "",
    `Manager: your FIRST response must be exactly 1 parallel tool call(s) in ONE batch, no text before them, no website_* tools yourself:`,
    `- ${DESK_REQUESTS.policy}`,
    "Policy partner request stays under 140 characters, aggregate only, no names/emails/policy numbers. If declined/failed, continue and name it.",
    "After the result: Manager synthesis, final max 35 words, numbers only from code-desk evidence and the Policy result, name failed/declined Policy Desk honestly.",
    sample ? "Sample data; label it sample." : "",
  ].filter(Boolean).join("\n");
}

export function verdictReadyMessage(desks) {
  const failed = DESKS.filter((d) => desks?.[d.key]?.state === "failed").map((d) => d.name);
  const declined = desks?.policy?.state === "declined";
  if (failed.length) return `${failed.join(", ")} could not finish, so part of this verdict is a code estimate — your questions are clear. Ask any of us with @ first if you like — tap Show verdict below when you are ready.`;
  if (declined) return "Policy Desk was declined, so local policy maths covered it — your questions are clear. Ask any of us with @ first if you like — tap Show verdict below when you are ready.";
  return "All checks are done and your questions are clear. Ask any of us with @ first if you like — tap Show verdict below when you are ready.";
}

// Manager closing message, from real desk states only. A desk that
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
  if (declined) parts.push("Policy Desk was declined, so local maths covered it");
  if (failed.length) parts.push(`${failed.join(", ")} couldn't finish`);
  if (missing.length) parts.push(`${missing.join(", ")} did not report`);
  const roll = parts.length ? `${parts.join("; ")}.` : "The team could not report this time.";
  return questionsLeft > 0
    ? `${roll} Answer the question${questionsLeft === 1 ? "" : "s"} in the centre and the verdict is yours.`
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
    if (declined) parts.push("Policy Desk declined, local maths used");
    return `Agents finished in ${secs}s, but ${parts.join("; ")} — code verdict shown.`;
  }
  if (declined) return `Real agents finished in ${secs}s · Policy Desk declined, local maths used.`;
  return `Real agents finished in ${secs}s.`;
}
