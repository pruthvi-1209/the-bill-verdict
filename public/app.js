// The Bill Verdict page logic. Manual flow works without any model: bill in, verdict out.
// The agent runtime calls these same operations through site-actions.js.
import { parseBill, parsePolicy, parseClaimMails, computeAudit, draftGrievance, TERMS, findTerms } from "./audit.js?v=20261228ae";
import { DESKS, TEAM, TEAM_INTRO, initialDeskState, applyAgentEvent, orchestrationPrompt, agentOutcome, missingDesks, settleDeskStates, gateProgress, deskChipMark, CODE_DESKS, POLICY_PEER_URL, POLICY_REQUEST, verdictReadyMessage, resolveOutcome, teamClosing, teamMember, botAvatar, botStateFor } from "./agent-orchestration.js?v=20261228ae";

const SAMPLE_POLICY = { sumInsured: 500000, roomRentLimitPerDay: 5000, coPayPercent: 10, consumablesCovered: false };

export class App {
  static state = {
    version: 0, billText: "", claimMailsText: "", claimMails: null, policy: null, definitions: {}, notes: {}, flags: {},
    audit: null, grievance: "", sentLog: [], consentLog: [], activeTab: "Review action",
    workRun: 0, animateVerdict: false, sourceLabel: "", agentOutcome: "", deskStates: null, suppressRender: false, agentRunning: false,
    consentWaiting: false, consentReceipt: "", dismissedQuestions: {}, lastAgentContext: null, hospitalEmailOverride: "",
    gateActive: false, gateTotal: 0, gateSeen: {}, fallbackChosen: false, agentTurnEnded: false,
    verdictReady: false, verdictShown: false, teamTranscript: "",
    policyDeclined: false, billFingerprint: "", runStartedAt: 0, quotaExhausted: false, agentRunInFlight: null, pageFlowDepth: 0,
  };

  static withPageFlow(fn) {
    App.state.pageFlowDepth++;
    try { return fn(); } finally { App.state.pageFlowDepth--; }
  }
  static auditLocked() {
    return !App.state.pageFlowDepth && !!App.state.audit?.computedTotal
      && (App.state.agentRunning || App.state.gateActive || App.state.verdictReady || App.state.verdictShown);
  }

  static page = {
    // Compact summary for agents: evidence + numbers, no category/savings/
    // document prose. Keeps each desk's model call small and fast.
    auditSummary() {
      const a = App.state.audit;
      if (!a) return null;
      const ins = a.insurance || {};
      return {
        lines: a.lines?.length, computedTotal: a.computedTotal, statedTotal: a.statedTotal,
        questionable: a.questionable, confidence: a.confidence, hospitalEmail: a.hospitalEmail || null,
        findings: (a.findings || []).map((f) => ({
          kind: f.kind, verdict: f.verdict, amount: f.amount,
          lineIds: f.lineIds?.length > 3 ? `${f.lineIds[0]}-${f.lineIds[f.lineIds.length - 1]}` : f.lineIds,
          title: f.title,
        })),
        insurance: {
          expectedPayout: ins.expectedPayout, pocket: ins.pocket,
          remainingSumInsured: ins.remainingSumInsured, roomExcess: ins.roomExcess,
          consumables: ins.consumables, coPay: ins.coPay,
        },
        policy: a.policy ? {
          sumInsured: a.policy.sumInsured, roomRentLimitPerDay: a.policy.roomRentLimitPerDay,
          coPayPercent: a.policy.coPayPercent, consumablesCovered: a.policy.consumablesCovered,
          previousClaimsTotal: a.policy.previousClaimsTotal || 0,
        } : null,
        claimMailsPaid: (a.policy?.claimMails || []).map((c) => ({ id: c.id, amount: c.amount })),
        claimMailsIgnored: (a.policy?.claimMailsIgnored || []).map((m) => ({ id: m.id, reason: m.reason })),
        documentsMissing: (a.documents || []).filter((d) => d.status !== "have").map((d) => d.name || d.label || d.id),
        documentsReady: `${(a.documents || []).filter((d) => d.status === "have").length}/${(a.documents || []).length}`,
      };
    },
    getState() {
      const s = App.state;
      return {
        version: s.version, hasBill: !!s.billText, hasPolicy: !!s.policy,
        audit: App.page.auditSummary(),
        notesCount: Object.keys(s.notes).length, flagsCount: Object.keys(s.flags).length,
        grievanceReady: !!s.grievance, sampleData: true,
      };
    },
    parseBill(args = {}) {
      const text = String(args.billText || "").trim();
      if (text.length < 20) return { ok: false, reason: "Paste the hospital bill text first, or use the sample bill." };
      if (App.auditLocked()) return { ok: true, preserved: true, version: App.state.version, note: "Current verdict preserved; agent tool calls cannot replace the bill during/after the team run. Use Upload bill or Try sample for a new bill.", audit: App.page.auditSummary() };
      // Guard: a chat tool call must never replace a revealed verdict with a
      // question/short text parsed as an empty bill. Only a real itemised
      // bill (>=3 charge lines, positive total) may replace it; the page's
      // own upload/sample flow sets billText before calling this.
      const existing = App.state.audit;
      if (existing?.computedTotal > 0 && !App.state.agentRunning) {
        const probe = parseBill(text);
        const probeTotal = probe.lines.reduce((sum, l) => sum + (l.amount || 0), 0);
        if (probe.lines.length < 3 || probeTotal <= 0) {
          return { ok: false, reason: "That does not look like a new itemised bill, so the current verdict is unchanged. Answer from website_get_audit_state evidence.", audit: App.page.auditSummary() };
        }
      }
      App.state.billText = text;
      App.state.claimMailsText = String(args.claimMailsText || "");
      App.state.claimMails = App.state.claimMailsText ? parseClaimMails(App.state.claimMailsText) : null;
      const parsed = parseBill(text);
      const extractedPolicy = parsePolicy(`${text}
${App.state.claimMailsText}`);
      const suppliedPolicy = args.policy && typeof args.policy === "object" ? args.policy : {};
      const mergedPolicy = { ...extractedPolicy, ...suppliedPolicy };
      if (Object.keys(mergedPolicy).length) App.state.policy = mergedPolicy;
      App.state.version++;
      return { ok: true, version: App.state.version, lineCount: parsed.lines.length, statedTotal: parsed.statedTotal, hospitalEmail: parsed.hospitalEmail, policy: App.state.policy, claimMails: App.state.claimMails, unclearLines: parsed.lines.filter((l) => l.unclear).map((l) => ({ id: l.id, label: l.label, amount: l.amount })) };
    },
    runAudit() {
      if (App.auditLocked()) return { ok: true, preserved: true, version: App.state.version, note: "Current verdict preserved; agent tool calls cannot recompute it with different inputs.", ...App.page.auditSummary() };
      if (!App.state.billText) return { ok: false, reason: "No bill yet. Paste a bill or load the sample bill first." };
      const audit = computeAudit(parseBill(App.state.billText), App.state.policy || {}, App.state.definitions);
      // Guard: never overwrite a revealed verdict with an empty/zero audit
      // (e.g. a chat desk re-running tools on a question, not a bill).
      const existing = App.state.audit;
      if (existing?.computedTotal > 0 && !(audit.computedTotal > 0) && !App.state.agentRunning) {
        return { ok: true, version: App.state.version, preserved: true, note: "Current verdict preserved; empty audit ignored.", ...App.page.auditSummary() };
      }
      App.state.audit = audit;
      if (typeof window !== "undefined") window.__billVerdictAudit = audit; // chips share verdict context
      App.state.version++;
      if (typeof document !== "undefined" && !App.state.suppressRender) App.render();
      return { ok: true, version: App.state.version, ...App.page.auditSummary() };
    },
    explainTerm(args = {}) {
      const key = String(args.term || "").toLowerCase();
      const term = TERMS[key] || Object.values(TERMS).find((t) => t.title.toLowerCase().includes(key));
      if (!term) return { ok: false, reason: `We cannot verify "${args.term}". We do not invent definitions. Ask the hospital what it means.` };
      return { ok: true, term };
    },
    draftGrievance() {
      if (!App.state.audit) { const r = App.page.runAudit(); if (!r.ok) return r; }
      const notes = Object.values(App.state.notes);
      App.state.grievance = draftGrievance(App.state.audit, notes);
      App.state.version++;
      if (typeof document !== "undefined" && !App.state.suppressRender && !App.state.agentRunning) App.render();
      return { ok: true, version: App.state.version, draftReady: true, draftShownOnPage: "Review action", questionable: App.state.audit.questionable, hospitalEmail: App.state.audit.hospitalEmail || null, approvalRequired: true, note: "Exact letter is in Review action for visitor approval. Nothing sent." };
    },
    checkSendGrievance(args = {}) {
      const email = String(args.hospitalEmail || App.state.audit?.hospitalEmail || "").trim();
      if (!/^[\w.+-]+@[\w-]+\.[\w.]+$/.test(email)) return { ok: false, reason: "Hospital email is missing. It must come from the bill or from you; we never guess an email address." };
      if (!App.state.grievance) return { ok: false, reason: "Draft the grievance first and read it before sending." };
      return { ok: true, hospitalEmail: email };
    },
    sendGrievance(args = {}) {
      const check = App.page.checkSendGrievance(args);
      if (!check.ok) return check;
      const mailto = `mailto:${check.hospitalEmail}?subject=${encodeURIComponent("Request to review and correct hospital bill charges")}&body=${encodeURIComponent(App.state.grievance)}`;
      App.state.sentLog.push({ at: new Date().toISOString(), to: check.hospitalEmail, via: "user mail app (mailto draft)" });
      App.state.version++;
      if (typeof document !== "undefined") App.render(mailto);
      return { ok: true, version: App.state.version, status: "draft_ready", to: check.hospitalEmail, mailto, note: "The Bill Verdict did not send email itself. Your mail app opens with the exact approved text; you press send." };
    },
    addNoteFlag(args = {}) {
      const target = String(args.target || "general");
      if (args.note) App.state.notes[target] = String(args.note).slice(0, 500);
      if (args.flag) App.state.flags[target] = true;
      if (args.definition) App.state.definitions[target] = { text: String(args.definition).slice(0, 300), category: args.category || "Miscellaneous" };
      App.state.version++;
      return { ok: true, version: App.state.version, notes: App.state.notes, flags: App.state.flags };
    },
  };

  static inr(n) { return "₹" + Math.round(n).toLocaleString("en-IN"); }
  static esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

  static termLinks(label) {
    let html = App.esc(label);
    for (const t of findTerms(label)) {
      html = html.replace(new RegExp(`(${t})`, "i"), `<button class="term" data-term="${t}">$1</button>`);
    }
    return html;
  }

  // Evidence-based desk outputs: every line below is read from the actual
  // parsed bill / policy / claim mails, never canned sample copy.
  static deskWork(a, context = {}) {
    const q = a.findings.filter((f) => f.verdict === "questionable");
    const dup = a.findings.find((f) => f.kind === "duplicate");
    const unclear = a.lines.filter((l) => l.unclear);
    const gstQ = a.findings.filter((f) => f.kind === "gst" && f.verdict === "questionable");
    const gstOk = a.findings.filter((f) => f.kind === "gst" && f.verdict === "correct");
    const mismatch = a.findings.find((f) => f.kind === "total-mismatch");
    const billChips = [
      dup ? `Duplicate · line ${dup.lineIds.join(" & ")} · ${App.inr(dup.amount)}` : null,
      ...unclear.map((l) => `${l.label} · line ${l.id} · ${App.inr(l.amount)}`),
      ...gstQ.map((f) => `GST? · line ${f.lineIds.join(", ")} · ${App.inr(f.amount)}`),
      ...gstOk.map((f) => `GST ✓ · line ${f.lineIds.join(", ")}`),
      mismatch ? `Total mismatch · ${App.inr(mismatch.amount)}` : null,
    ].filter(Boolean);

    const p = a.policy;
    const hasPolicy = !!context.hasPolicy;
    const previous = p.previousClaimsTotal || 0;
    const claimMails = p.claimMails || [];
    const ignored = p.claimMailsIgnored || [];
    const mailOutcomes = [
      ...claimMails.map((c) => ({ label: `${c.id || "Claim"} · paid ${App.inr(c.amount)}`, ok: true })),
      ...ignored.map((m) => ({
        label: `${m.id || "Mail"} · ${/duplicate/.test(m.reason) ? "duplicate — ignored" : /rejected/.test(m.reason) ? "rejected — ignored" : /pre-author/.test(m.reason) ? "pre-auth — not settlement" : `${m.reason} — ignored`}`,
        ok: false,
      })),
    ];
    const docsHave = a.documents.filter((d) => d.status === "have").length;
    const deductions = [
      a.insurance.roomExcess ? `Room excess ${App.inr(a.insurance.roomExcess)}` : null,
      a.insurance.consumables ? `Consumables ${App.inr(a.insurance.consumables)}` : null,
      a.insurance.coPay ? `Co-pay ${App.inr(a.insurance.coPay)}` : null,
    ].filter(Boolean);

    return [
      {
        key: "bill", name: "Bill Desk", label: "Bill Desk",
        action: `Reading ${a.lines.length} bill lines…`,
        result: `${a.lines.length} lines · ${App.inr(a.computedTotal)} · ${q.length} to question (${App.inr(a.questionable)})`,
        chips: billChips.length ? billChips : ["No questionable lines"],
      },
      {
        key: "policy", name: "Policy Desk", label: "Policy Desk",
        action: hasPolicy ? "Checking policy terms…" : "Looking for policy…",
        result: hasPolicy
          ? `Cover ${App.inr(p.sumInsured)} · room ${App.inr(p.roomRentLimitPerDay)}/day · co-pay ${p.coPayPercent}%`
          : "No policy yet — using sample terms, confidence lower",
        chips: hasPolicy
          ? [`Remaining cover ${App.inr(a.insurance.remainingSumInsured)}`, previous ? `Previous claims ${App.inr(previous)}` : "No previous claims supplied", p.consumablesCovered ? "Consumables covered" : "Consumables not covered"]
          : ["Add policy to sharpen"],
      },
      {
        key: "claim", name: "Claim Desk", label: "Claim Desk",
        action: mailOutcomes.length ? `Scanning ${mailOutcomes.length} claim mails…` : "Checking claim readiness…",
        result: mailOutcomes.length
          ? `${claimMails.length} paid (${App.inr(previous)}) · ${ignored.length} ignored · payout capped ${App.inr(a.insurance.expectedPayout)}`
          : `Payout ${App.inr(a.insurance.expectedPayout)} · ${docsHave}/${a.documents.length} documents ready`,
        chips: mailOutcomes.length ? [`Remaining cover ${App.inr(a.insurance.remainingSumInsured)}`] : (deductions.length ? deductions : ["No deductions found"]),
        substeps: mailOutcomes,
      },
      {
        key: "rights", name: "Rights Desk", label: "Rights Desk",
        action: "Preparing your action…",
        result: q.length
          ? `Grievance drafted for ${q.length} charge(s) · ${a.hospitalEmail ? a.hospitalEmail : "hospital email needed from you"}`
          : "No grievance needed · escalation route ready",
        chips: ["You approve before anything sends", "Hospital → Insurer → IRDAI → Ombudsman"],
      },
    ];
  }

  // Real agent orchestration. Code has already parsed/computed the audit
  // (exact maths + fallback); this starts ONE real runtime turn and drives
  // the desk cards only from its stream/consent events. No staged waits.
  static async assistantEngine(timeoutMs = 8000) {
    if (typeof window === "undefined") return null;
    const slot = window.BillVerdictAssistant;
    if (slot?.engine) return slot.engine;
    if (!slot?.ready) return null;
    return Promise.race([
      slot.ready,
      new Promise((resolve) => setTimeout(() => resolve(window.BillVerdictAssistant?.engine || null), timeoutMs)),
    ]);
  }

  static runRealAgents(a, context = {}) {
    // Single-flight: retry clicks / duplicate calls join the same run
    // instead of spawning competing turns that report "assistant busy".
    if (App.state.agentRunInFlight) return App.state.agentRunInFlight;
    const promise = App.runRealAgentsInner(a, context).finally(() => {
      if (App.state.agentRunInFlight === promise) App.state.agentRunInFlight = null;
    });
    App.state.agentRunInFlight = promise;
    return promise;
  }

  static async runRealAgentsInner(a, context = {}) {
    const out = document.querySelector("#result");
    if (!out) return { status: "unavailable" };
    const run = ++App.state.workRun;
    const only = context.only?.length ? context.only : null;
    const desks = initialDeskState();
    if (only && App.state.deskStates) {
      // Retry failed desks only: desks that already reported keep their
      // state/result and are never rerun.
      for (const key of Object.keys(desks)) {
        if (!only.includes(key) && App.state.deskStates[key]) desks[key] = { ...App.state.deskStates[key] };
      }
    }
    App.state.agentRunning = true;
    App.state.consentWaitMs = 0; App.state.consentWaitingSince = 0; App.state.agentBudgetResetAt = 0;
    App.state.agentTurnEnded = false;
    App.state.fallbackChosen = false;
    App.state.verdictReady = false;
    document.body.classList.remove("team-paused"); // retry/work never inherits pause dim
    if (App.state.policyDeclined) {
      desks.policy.state = "declined";
      desks.policy.action = "Declined earlier for this bill — local policy maths used.";
      desks.policy.result = "Policy Desk declined by you; local maths used.";
    }
    const evidence = Object.fromEntries(App.deskWork(a, context).map((d) => [d.key, d]));
    const started = Date.now();
    App.state.runStartedAt = started;
    const previousFeed = only ? out.querySelector("#team-chat-feed")?.innerHTML || "" : "";
    const title = context.mode === "claim-mails" ? "Your bill team · claim mails"
      : context.sample ? "Your bill team · Sample" : "Your bill team";
    out.innerHTML = `
    <div class="work-shell" role="status" aria-label="Your bill team working">
      <div class="work-head"><div><h2>${context.mode === "claim-mails" ? "Claim Desk is rescanning your mails." : "Your team is on it."}</h2></div>
      <div class="work-head-side"><span id="work-elapsed" class="work-elapsed">0s</span>
      <button type="button" id="work-skip" class="text-link">Skip agents ›</button></div></div>
      ${App.statusStrip()}
      <section class="inline-question" id="inline-question" aria-label="Question from your team"></section>
      <ol id="team-chat-feed" class="agent-room-feed team-chat-feed" aria-live="polite" aria-label="Team chat"></ol>
      ${App.teamComposer()}
      <p class="work-note">Numbers are code-decided; the team explains with evidence.</p>
    </div>`;
    App.bindTeamComposer(out);
    if (window.matchMedia("(max-width: 820px)").matches) App.setView("verdict");

    // Left rail becomes the team chat: same real events, presented as a
    // team working together. The Manager, coordinates from the right, desks
    // report from the left, typing shows only while a desk truly runs.
    App.setVerdictRevealed(false);
    document.body.classList.add("agent-room-on");
    document.body.classList.add("questions-gate");
    App.state.gateActive = true;
    if (!only) App.state.dismissedQuestions.retry = false; // retry-only keeps its card dismissed
    App.state.quotaExhausted = false;
    document.querySelector(".sharpen")?.removeAttribute("open");
    App.syncGate();
    const room = document.querySelector(".agent-room");
    const roomFeed = out.querySelector("#team-chat-feed"); // center screen is the full team chat during work
    const roomStatus = document.querySelector("#agent-room-status");
    const roomElapsed = document.querySelector("#agent-room-elapsed");
    if (room) room.hidden = false;
    if (roomFeed && only && previousFeed) roomFeed.innerHTML = previousFeed; // retry keeps the audit-trail chat, never a blank box
    if (roomStatus) roomStatus.textContent = "Your team is working.";
    App.resetTeamRoom();
    const frontLine = out.querySelector("#work-front");
    const elapsedEl = out.querySelector("#work-elapsed");
    const timer = setInterval(() => {
      if (run === App.state.workRun) {
        const secs = `${Math.floor((Date.now() - started) / 1000)}s`;
        if (elapsedEl) elapsedEl.textContent = secs;
        if (roomElapsed) roomElapsed.textContent = secs;
      }
    }, 500);
    let lastSender = "";
    const seenFeed = new Set();
    const memberOf = (key) => teamMember(key);
    const scrollChat = () => { if (roomFeed) roomFeed.scrollTop = roomFeed.scrollHeight; };
    // Typing bubbles sit at the bottom, only for desks whose real state is
    // working/consent right now.
    const syncTyping = () => {
      if (!roomFeed) return;
      roomFeed.querySelectorAll(".chat-typing").forEach((el) => el.remove());
      for (const d of DESKS) {
        const state = desks[d.key].state;
        if (state !== "working" && state !== "consent") continue;
        const li = document.createElement("li");
        li.className = "chat-msg chat-typing";
        li.dataset.key = d.key;
        li.setAttribute("aria-label", state === "consent" ? `${d.name} waiting for your OK` : `${d.name} is working`);
        li.innerHTML = `<span class="team-avatar" data-key="${d.key}" data-bot-state="${state === "consent" ? "consent" : "talking"}" aria-hidden="true">${botAvatar(d.key)}</span>
          <div class="chat-bubble typing-bubble"><span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span>${state === "consent" ? `<span class="typing-note">waiting for your OK</span>` : ""}</div>`;
        roomFeed.appendChild(li);
      }
      scrollChat();
    };
    const syncTeam = () => {
      for (const d of DESKS) {
        const state = desks[d.key].state;
        document.querySelectorAll(`[data-member="${d.key}"]`).forEach((member) => {
          member.dataset.state = state;
          const av = member.querySelector(".team-avatar"); if (av) av.dataset.botState = botStateFor(state);
        });
        const check = document.querySelector(`[data-check="${d.key}"]`);
        if (check) {
          check.dataset.state = state;
          const mark = { done: "✓", failed: "✕", declined: "— declined", skipped: "— skipped", consent: "? your OK", working: "…", waiting: "…" }[state] || "…";
          check.textContent = `${d.label} ${mark}`;
        }
      }
      const fronts = document.querySelectorAll('[data-member="front"]');
      if (fronts.length) {
        const frontState = App.state.agentTurnEnded ? "done" : "working";
        fronts.forEach((front) => {
          front.dataset.state = frontState;
          const av = front.querySelector(".team-avatar");
          if (av) av.dataset.botState = frontState;
        });
        const check = document.querySelector('[data-check="front"]');
        if (check) {
          check.dataset.state = frontState;
          check.textContent = `Manager ${App.state.agentTurnEnded ? "✓" : "…"}`;
        }
      }
      syncTyping();
    };
    const addFeed = (item, extra = {}) => {
      if (!item || run !== App.state.workRun) return;
      const sig = item.kind === "fail" ? "fail-once" : `${item.key}|${item.kind || ""}|${item.to || ""}|${item.text}`;
      if (seenFeed.has(sig)) return; // duplicate assignment/report/limit events: one fail bubble per run
      seenFeed.add(sig);
      if (item.key === "front" && frontLine) frontLine.textContent = item.text;
      if (!roomFeed) return;
      roomFeed.querySelectorAll(".chat-typing").forEach((el) => el.remove());
      const key = item.key || "front";
      const member = memberOf(key);
      const grouped = lastSender === key;
      lastSender = key;
      const secs = Math.floor((Date.now() - started) / 1000);
      const chips = (extra.chips || []).map((c) => `<span class="chat-chip">${App.esc(c)}</span>`).join("");
      const substeps = (extra.substeps || []).map((step) =>
        `<p class="chat-mail ${step.ok ? "ok" : "ignored"}">${step.ok ? "✓" : "—"} ${App.esc(step.label)}</p>`).join("");
      const details = item.tool || item.detail
        ? `<details class="chat-details"><summary>details</summary>${item.tool ? `<code>${App.esc(item.tool)}</code>` : ""}${item.detail ? `<p>${App.esc(item.detail)}</p>` : ""}</details>`
        : "";
      const li = document.createElement("li");
      li.className = `chat-msg from-${key === "front" ? "front" : "desk"} kind-${item.kind || "step"}${grouped ? " grouped" : ""}`;
      li.dataset.key = key;
      const talkState = item.kind === "fail" ? "failed" : item.kind === "pause" ? "consent" : "talking";
      li.innerHTML = `<span class="team-avatar" data-key="${key}" data-bot-state="${talkState}" aria-hidden="true">${botAvatar(key)}</span>
        <div class="chat-main">
          <p class="chat-meta"><strong>${App.esc(item.who)}</strong><span class="chat-role">${App.esc(member.role)}</span><time>${secs}s</time>${item.kind === "assign" && item.to ? `<span class="chat-to">Manager → ${App.esc(memberOf(item.to).label)}</span>` : ""}</p>
          <div class="chat-bubble"><p>${App.esc(item.text)}</p>${substeps}${chips ? `<div class="chat-chips">${chips}</div>` : ""}${details}</div>
        </div>`;
      roomFeed.appendChild(li);
      // Talking while the message is fresh, then settle to the bot's real
      // state (done/working/listening/failed) — history never keeps talking.
      setTimeout(() => {
        if (run !== App.state.workRun || !li.isConnected) return;
        const av = li.querySelector(".team-avatar");
        if (!av) return;
        av.dataset.botState = key === "front"
          ? (item.kind === "fail" ? "failed" : App.state.agentTurnEnded ? "done" : "working")
          : botStateFor(desks[key]?.state || "waiting");
      }, 2400);
      syncTyping();
      scrollChat();
    };
    const paintDesk = (key) => {
      const d = desks[key];
      const card = out.querySelector(`[data-desk="${key}"]`);
      if (!d || !card) return;
      card.dataset.state = d.state;
      const wav = card.querySelector(".work-avatar");
      if (wav) wav.dataset.botState = botStateFor(d.state);
      const labels = { waiting: "Waiting", working: "Working", consent: "Consent?", done: "Done ✓", failed: "Failed", declined: "Declined", skipped: "Skipped" };
      card.querySelector(".work-status").textContent = labels[d.state] || d.state;
      const action = card.querySelector(".work-action");
      action.textContent = d.action || "";
      action.hidden = !d.action;
      card.querySelector(".work-tools").innerHTML = d.tools.length
        ? `<details class="chat-details"><summary>details</summary>${d.tools.map((t) => `<code>${App.esc(t)}</code>`).join("")}</details>` : "";
      const result = card.querySelector(".work-result");
      if (d.result) { result.textContent = d.result; result.hidden = false; }
      // Code evidence appears only once the real desk has finished/declined:
      // it is the tool substrate the agent reported from, not a timed reveal.
      if (["done", "declined", "failed"].includes(d.state)) {
        const ev = evidence[key];
        card.querySelector(".work-chips").innerHTML = (ev?.chips || []).map((c) => `<span>${App.esc(c)}</span>`).join("");
        if (key === "claim" && ev?.substeps?.length) {
          card.querySelector(".work-substeps").innerHTML = ev.substeps
            .map((step) => `<p class="work-mail ${step.ok ? "ok" : "ignored"}">${step.ok ? "✓" : "—"} ${App.esc(step.label)}</p>`).join("");
        }
      }
    };
    if (desks.policy.state === "declined") paintDesk("policy");
    if (only) for (const key of Object.keys(desks)) if (!only.includes(key)) paintDesk(key);
    syncTeam();
    if (only?.length) addFeed({ who: "Manager", key: "front", kind: "step",
      text: `Retrying ${only.map((k) => memberOf(k).label).join(", ")} only — the other reports stand.` });
    addFeed({ who: "Manager", key: "front", kind: "intro", text: "Team, we have a bill to check. I'll manage — everyone report back with evidence, please." });
    // Deterministic code desks report instantly from evidence — no LLM
    // call burned per desk. Only the Policy peer uses AI (direct delegation).
    for (const key of CODE_DESKS) {
      if (only && !only.includes(key)) continue;
      if (desks[key].state === "done") continue;
      desks[key].state = "done"; desks[key].endedAt = Date.now();
      desks[key].result = evidence[key]?.result || "Code check done.";
      desks[key].action = "";
      addFeed({ who: memberOf(key).label, key, kind: "report", text: desks[key].result },
        { chips: evidence[key]?.chips || [], substeps: key === "claim" ? evidence[key]?.substeps || [] : [] });
      paintDesk(key);
    }
    syncTeam();
    const handleEvent = (event) => {
      // Debug ring buffer (no prompts/secrets): parent/browser verify can
      // read window.__billVerdictAgentLog to see exact runtime events.
      const log = window.__billVerdictAgentLog ||= [];
      log.push({ type: event.type, agent: event.source?.agent || "", tool: event.tool?.name || "",
        preview: String(event.resultPreview || "").slice(0, 120),
        error: String(event.error || "").slice(0, 160), at: Date.now() });
      if (log.length > 80) log.splice(0, log.length - 80);
      if (terminalReleased) return; // background zombie events never mutate a released verdict
      // One provider's quota event is not exhaustion: proxy fallbacks may
      // still answer. Quota is set only on terminal turn failure.
      const { key, feed: item } = applyAgentEvent(desks, event);
      if (key && key !== "front") paintDesk(key);
      // Evidence chips ride on the desk's own report bubble, from the same
      // code substrate the agent reported from.
      const extra = (event.type === "agent.completed" || (event.type === "tool.completed" && key === "policy")) && key && key !== "front"
        ? { chips: evidence[key]?.chips || [], substeps: key === "claim" ? evidence[key]?.substeps || [] : [] }
        : {};
      addFeed(item, extra);
      syncTeam();
      checkTerminal();
    };
    const onConsent = (e) => {
      const detail = e.detail || {};
      if (detail.phase === "waiting") App.state.consentWaitingSince = Date.now();
      else {
        if (App.state.consentWaitingSince) App.state.consentWaitMs = (App.state.consentWaitMs || 0) + (Date.now() - App.state.consentWaitingSince);
        App.state.consentWaitingSince = 0;
        // After Allow, Policy gets the full agent budget again: time spent
        // before/during the consent pause never eats its working time.
        if (detail.decision === "allow" || detail.decision === "always") App.state.agentBudgetResetAt = Date.now();
      }
      App.state.consentWaiting = detail.phase === "waiting";
      if (typeof window !== "undefined") window.__billVerdictConsentWaiting = App.state.consentWaiting;
      if (detail.phase !== "waiting" && detail.decision === "decline") App.state.policyDeclined = true;
      if (detail.phase !== "waiting") {
        App.state.consentReceipt = detail.decision === "decline"
          ? "Policy Desk declined — local maths used."
          : "Policy Desk consent given.";
      }
      if (detail.phase !== "waiting") document.querySelectorAll("#ns-msgs .ns-consent").forEach((el) => { el.hidden = true; });
      // Chat order: Allow bubble + Policy thanks land before any
      // post-consent runtime feed, whichever consent surface was clicked.
      if (detail.phase !== "waiting" && detail.decision) App.appendConsentOutcome(detail.decision);
      App.renderNeedsYou();
      if (App.state.agentTurnEnded && App.state.gateActive) App.maybeReveal();
      handleEvent(detail.phase === "waiting"
        ? { type: "consent.waiting" }
        : { type: "consent.decision", decision: detail.decision });
      if (detail.phase === "waiting") {
        // Consent pauses inline in the centre team chat only; the right
        // panel stays hidden until the verdict/Manager.
        if (window.matchMedia("(max-width: 820px)").matches) App.setView("verdict");
      } else if (window.matchMedia("(max-width: 820px)").matches) {
        App.setView("verdict");
      }
    };
    window.addEventListener("billverdict:consent", onConsent);

    let skipped = false;
    let resolveSkip;
    const skipPromise = new Promise((resolve) => { resolveSkip = resolve; });
    out.querySelector("#work-skip")?.addEventListener("click", () => { skipped = true; App.state.fallbackChosen = true; resolveSkip("skipped"); });

    const lockChat = (lock) => {
      const input = document.querySelector("#ns-input");
      const send = document.querySelector("#ns-send");
      const fresh = document.querySelector("#ns-newchat");
      if (input) { input.disabled = lock; input.placeholder = lock ? "Manager and the team are working…" : "Ask Manager…"; }
      if (send) send.disabled = lock;
      if (fresh) fresh.disabled = lock;
    };

    // Fail-fast terminal release: once every requested desk is done/failed/
    // declined, the UI must not wait for Manager's optional final summary
    // (the zombie turn that kept chat disabled to the 55s/90s caps).
    let terminalReleased = false;
    let resolveTerminal;
    const terminalPromise = new Promise((resolve) => { resolveTerminal = resolve; });
    const requestedKeys = only?.length ? only : DESKS.map((d) => d.key);
    const checkTerminal = () => {
      if (terminalReleased) return;
      // A failed Policy Desk inside the retry window is NOT terminal: the
      // turn's own retry (below) reruns it, and releasing here settled the
      // verdict failed while that retry's success events were then ignored
      // as "zombie" events — the live Policy-failed defect after the
      // policy_desk_agent mapping fix. Wait for turn/retry/deadline instead.
      const retryEligible = desks.policy?.state === "failed" && !App.state.quotaExhausted
        && Date.now() - started - (App.state.consentWaitMs || 0) < 22000;
      if (retryEligible) return;
      if (requestedKeys.every((k) => ["done", "failed", "declined", "skipped"].includes(desks[k]?.state))) {
        terminalReleased = true;
        resolveTerminal("terminal");
      }
    };
    let outcome;
    try {
      const policyNeeded = !App.state.policyDeclined && (!only || only.includes("policy"));
      const engine = policyNeeded ? await Promise.race([App.assistantEngine(), skipPromise.then(() => "skipped")]) : null;
      if (!policyNeeded) outcome = { status: "completed" };
      else
      if (engine === "skipped" || skipped) {
        outcome = { status: "skipped" };
      } else if (!engine || typeof engine.streamTurn !== "function") {
        outcome = { status: "unavailable", error: "assistant did not load" };
        addFeed({ who: "Manager", key: "front", kind: "fail", text: "I couldn't reach the team just now — showing the code verdict instead." });
      } else {
        // Queue behind a chat turn the visitor already started.
        const queueDeadline = Date.now() + (only ? 12000 : 8000); // bounded queue; never assistant-busy for minutes
        while (engine.isBusy?.() && !skipped && Date.now() < queueDeadline) {
          if (frontLine) frontLine.textContent = only ? "Waiting for the previous team turn to settle, then retrying only the failed desk…" : "Waiting for the current Ask turn to finish…";
          await Promise.race([new Promise((r) => setTimeout(r, 500)), skipPromise]);
        }
        if (skipped) {
          outcome = { status: "skipped" };
        } else if (engine.isBusy?.()) {
          outcome = { status: "failed", error: "assistant busy" };
        } else {
          lockChat(true);
          engine.__billVerdictSuppressManagerState = true; // App owns Manager terminal state
          App.state.agentRunning = true;
          App.state.suppressRender = true;
          const claimMailCount = (a.policy.claimMails?.length || 0) + (a.policy.claimMailsIgnored?.length || 0);
          // One parallel delegation turn; if desks are missing/failed and time
          // remains, exactly one retry turn for those desks only. Real events
          // drive the same cards throughout. Overall budget 75s.
          const runTurn = async (only) => {
            // Direct peer delegation: no Manager delegate/synthesis LLM
            // calls. Fall back to the Manager turn only on an old runtime.
            const stream = typeof engine.streamDirectPeer === "function"
              ? engine.streamDirectPeer(POLICY_PEER_URL, POLICY_REQUEST, { label: "Policy Desk (separate origin)" })
              : engine.streamTurn(orchestrationPrompt({ mode: context.mode, sample: context.sample, claimMailCount, only, exclude: App.state.policyDeclined ? ["policy"] : [] }));
            let result = null;
            for await (const event of stream) {
              handleEvent(event);
              if (event.type === "turn.completed") result = event.result;
              if (event.type === "turn.failed") throw new Error(event.error || "agent turn failed");
            }
            if (!result) throw new Error("agent turn ended without a result");
            return result;
          };
          const turn = (async () => {
            try { await runTurn(only); } catch (error) {
              if (/free-models-per-day|daily quota|quota|resource_exhausted|rate.?limit/i.test(String(error?.message || error))) App.state.quotaExhausted = true;
              if (App.state.quotaExhausted || !missingDesks(desks).length) throw error;
              addFeed({ who: "Manager", key: "front", kind: "fail", text: "That round hit a limit — asking the desks that didn't report once more." });
            }
            const missing = missingDesks(desks).filter((k) => !only || only.includes(k));
            if (missing.length && !skipped && !App.state.quotaExhausted && Date.now() - started - (App.state.consentWaitMs || 0) < 22000) { // daily quota: retrying only burns calls
              addFeed({ who: "Manager", key: "front", kind: "assign", text: `${missing.map((k) => memberOf(k).name).join(", ")}, you didn't report — one more try, please.` });
              for (const key of missing) { desks[key].state = "waiting"; desks[key].action = "Retrying…"; paintDesk(key); }
              await runTurn(missing);
            }
          })();
          // Keep consuming after skip/timeout so history/busy state settle and
          // tool renders stay suppressed; the verdict is already revealed.
          turn.catch(() => {}).finally(() => {
            engine.__billVerdictSuppressManagerState = false;
            if (run === App.state.workRun && !terminalReleased) {
              App.state.agentRunning = false;
              App.state.suppressRender = false;
              lockChat(false);
            }
          });
          // 40s of agent work, not wall time: consent pause truly pauses
          // the deadline while the user decides.
          const deadline = new Promise((resolve) => {
            let activeMs = 0; let last = Date.now(); let resetSeen = App.state.agentBudgetResetAt || 0;
            const tick = setInterval(() => {
              const now = Date.now();
              if ((App.state.agentBudgetResetAt || 0) > resetSeen) { resetSeen = App.state.agentBudgetResetAt; activeMs = 0; last = now; return; }
              if (!App.state.consentWaiting && !window.__billVerdictConsentWaiting) activeMs += now - last;
              last = now;
              if (activeMs >= 40000) { clearInterval(tick); resolve("timeout"); }
            }, 250);
            turn.finally(() => clearInterval(tick));
          });
          const raced = await Promise.race([
            turn.then(() => "completed", (error) => ({ error })),
            skipPromise,
            terminalPromise,
            deadline,
          ]);
          if (raced === "terminal") outcome = App.state.quotaExhausted
            ? { status: "failed", error: "Free AI quota ran out" }
            : { status: "completed" };
          else if (raced === "completed") outcome = { status: "completed" };
          else if (raced === "skipped") outcome = { status: "skipped" };
          else if (raced === "timeout") outcome = { status: "timeout" };
          else outcome = { status: "failed", error: String(raced.error?.message || raced.error || "agent turn failed") };
        }
      }
    } catch (error) {
      outcome = { status: "failed", error: String(error?.message || error) };
    } finally {
      clearInterval(timer);
      window.removeEventListener("billverdict:consent", onConsent);
      // Terminal/timeout/quota/skip releases the UI immediately even if the
      // runtime turn is still settling in the background.
      App.state.agentRunning = false;
      App.state.suppressRender = false;
      lockChat(false);
    }

    // No desk may stay "working" after the turn ends (peer failure/timeout).
    settleDeskStates(desks, outcome.status);
    for (const key of Object.keys(desks)) paintDesk(key);
    if (/free-models-per-day|daily quota|quota|resource_exhausted|rate.?limit/i.test(outcome.error || "")) App.state.quotaExhausted = true;
    outcome = { ...outcome, status: resolveOutcome(desks, outcome.status) };
    App.state.agentTurnEnded = true;
    App.state.agentRunning = false;
    if (App.state.quotaExhausted || ["timeout", "skipped", "failed"].includes(outcome.status)) App.state.fallbackChosen = true;
    App.state.consentWaiting = false;
    document.querySelectorAll("#ns-msgs .ns-consent").forEach((el) => { el.hidden = true; });
    window.dispatchEvent(new CustomEvent("billverdict:manager-state", {
      detail: { state: DESKS.some((d) => desks[d.key].state === "failed") ? "failed" : "done" },
    }));
    App.state.deskStates = desks;
    const elapsedMs = Math.max(0, Date.now() - started - (App.state.consentWaitMs || 0));
    const finalSecs = `${Math.round(elapsedMs / 1000)}s`;
    if (elapsedEl) elapsedEl.textContent = finalSecs;
    if (roomElapsed) roomElapsed.textContent = finalSecs;
    App.state.agentOutcome = agentOutcome(desks, { ...outcome, elapsedMs });
    addFeed({ who: "Manager", key: "front", kind: "summary",
      text: teamClosing(desks, { status: outcome.status, questionsLeft: App.requiredQuestions().length }) });
    if (run === App.state.workRun) syncTeam();
    if (roomStatus) roomStatus.textContent = App.state.agentOutcome;
    App.state.lastAgentContext = context;
    App.syncGate();
    App.renderNeedsYou();
    if (App.state.agentTurnEnded && App.state.gateActive) App.maybeReveal(); // fallback/quota: Show verdict bar must appear
    return outcome;
  }

  // Compact horizontal status strip at the top of the team chat:
  // bot + role + status dot. No left rail during work or verdict.
  static statusStrip() {
    const states = App.state.deskStates || {};
    return `<ul class="team-strip" aria-label="Team status">${TEAM.map((m) => {
      const state = m.key === "front"
        ? (App.state.agentTurnEnded ? "done" : App.state.agentRunning ? "working" : "waiting")
        : (states[m.key]?.state || "waiting");
      return `<li data-member="${m.key}" data-state="${state}"><span class="team-avatar" data-key="${m.key}" data-bot-state="${botStateFor(state)}" aria-hidden="true">${botAvatar(m.key)}<i class="strip-dot" aria-hidden="true"></i></span><span class="team-member-name">${m.label}</span></li>`;
    }).join("")}</ul>`;
  }

  static requiredQuestions() {
    const a = App.state.audit;
    const ids = [];
    if (App.state.consentWaiting) ids.push("consent");
    if (a) {
      for (const l of a.lines.filter((x) => x.unclear && !App.state.definitions[x.id] && !App.state.flags[`line-${x.id}`])) ids.push(`unclear-${l.id}`);
      if (!App.state.quotaExhausted && !App.state.fallbackChosen && /could not finish|did not run|failed/.test(App.state.agentOutcome || "") && !App.state.dismissedQuestions.retry && App.state.agentTurnEnded && !App.state.consentWaiting) ids.push("retry");
    }
    return ids;
  }

  static syncGate() {
    const ids = App.requiredQuestions();
    const progress = gateProgress(App.state.gateSeen, ids);
    App.state.gateTotal = progress.total;
    return { ids, ...progress };
  }

  static renderWaiting() {
    App.setVerdictRevealed(false);
    const out = document.querySelector("#result");
    if (!out) return;
    const { total, cleared } = App.syncGate();
    if (!out.querySelector(".work-shell")) {
      out.innerHTML = `<div class="work-shell waiting-shell" role="status">
        <h2>Your team is on it.</h2>
        ${App.statusStrip()}
        <p class="waiting-copy">${cleared} of ${total} cleared. Answer in the team chat; then tap Show verdict when you are ready.</p>
        <section class="inline-question" id="inline-question" aria-label="Question from your team"></section>
        <ol id="team-chat-feed" class="agent-room-feed team-chat-feed" aria-live="polite" aria-label="Team chat"></ol>
        ${App.teamComposer()}
      </div>`;
    }
    App.bindTeamComposer(out);
    App.renderNeedsYou();
  }

  // Full verification done + required queue empty does NOT auto-show the
  // verdict: stay in team chat, Manager offers Show verdict, visitor can
  // @ tag / interact with agents first. Only the click reveals.
  static maybeReveal() {
    if (App.state.agentRunning && !App.state.fallbackChosen) { App.renderNeedsYou(); return false; }
    const { ids: required } = App.syncGate();
    if (required.length) {
      App.state.verdictReady = false;
      App.state.gateActive = true;
      document.body.classList.add("questions-gate");
      App.renderWaiting();
      return false;
    }
    if (App.state.verdictShown) {
      App.state.gateActive = false;
      App.state.gateTotal = 0;
      App.state.gateSeen = {};
      document.body.classList.remove("questions-gate", "team-paused");
      App.render();
      return true;
    }
    App.state.verdictReady = true;
    App.state.gateActive = true; // chat phase until visitor taps Show verdict
    document.body.classList.remove("team-paused");
    App.renderVerdictReady();
    return false;
  }

  static renderVerdictReady() {
    App.setVerdictRevealed(false);
    const out = document.querySelector("#result");
    if (!out) return;
    if (!out.querySelector(".work-shell")) App.renderWaiting();
    const feed = document.querySelector("#team-chat-feed");
    if (feed && !feed.querySelector(".verdict-ready-msg")) {
      const li = document.createElement("li");
      li.className = "chat-msg from-front verdict-ready-msg";
      li.dataset.key = "front";
      li.innerHTML = `<span class="team-avatar" data-key="front" data-bot-state="done" aria-hidden="true">${botAvatar("front")}</span>
        <div class="chat-main">
          <p class="chat-meta"><strong>Manager</strong></p>
          <div class="chat-bubble"><p>${App.esc(verdictReadyMessage(App.state.deskStates))}</p></div>
        </div>`;
      feed.appendChild(li);
    }
    // Sticky verdict bar above the chat input: stays while chatting/@ tagging.
    const composer = out.querySelector(".team-composer");
    if (composer && !out.querySelector(".verdict-ready-bar")) {
      const bar = document.createElement("div");
      bar.className = "verdict-ready-bar";
      bar.innerHTML = `<span class="verdict-ready-label">✓ Verdict ready</span><button type="button" class="cta show-verdict-btn" data-show-verdict>Show verdict</button>`;
      composer.parentNode.insertBefore(bar, composer);
    }
    const btn = document.querySelector("[data-show-verdict]");
    if (btn && !btn.dataset.bound) {
      btn.dataset.bound = "1";
      btn.addEventListener("click", () => App.showVerdict());
    }
    if (feed) feed.scrollTop = feed.scrollHeight;
    App.bindTeamComposer(out);
    App.renderNeedsYou();
  }

  static showVerdict() {
    const feed = document.querySelector("#team-chat-feed");
    if (feed) App.state.teamTranscript = feed.innerHTML;
    App.state.verdictShown = true;
    App.state.verdictReady = false;
    App.state.gateActive = false;
    App.state.gateTotal = 0;
    App.state.gateSeen = {};
    document.body.classList.remove("questions-gate", "team-paused");
    App.render();
    document.querySelector(".verdict-shell")?.scrollIntoView({ block: "start" });
  }

  // Right rail question queue: cards only when a real decision/input is
  // needed. Answers write to the same App state/audit trail.
  // Premium C: chat lives below verdict; assistant panel never overlays.
  // Manager is the manager with the full verdict; Manager routes desks internally.
  static syncAssistantHead() {
    const revealed = !!App.state.audit && App.state.verdictShown;
    // Landing: no Ask/Manager panel open. Gate: Needs-you only. Verdict: Manager.
    const mode = revealed ? "verdict" : (App.state.gateActive || App.state.agentRunning || App.state.verdictReady ? "gate" : "landing");
    if (App.state.assistantMode !== mode) {
      App.state.assistantMode = mode;
      document.body.classList.toggle("assistant-hidden", mode === "landing");
      document.querySelector("#assistant-toggle")?.setAttribute("aria-expanded", String(mode !== "landing"));
    }
    const heading = document.querySelector("#assistant-heading");
    if (heading) heading.textContent = revealed ? "Manager" : "Needs you";
    const avatar = document.querySelector("#manager-head-avatar");
    if (avatar) avatar.hidden = !revealed;
    const subtitle = document.querySelector("#assistant-subtitle");
    if (subtitle) subtitle.hidden = !revealed;
    const chips = document.querySelector("#manager-chips");
    if (chips) {
      chips.hidden = !revealed;
      const q = chips.querySelector('[data-manager-q="questionable"]');
      if (q && App.state.audit) q.textContent = `Why ${App.inr(App.state.audit.questionable)} questionable?`;
    }
  }

  static setVerdictRevealed(revealed) {
    if (typeof document === "undefined") return;
    document.body.classList.toggle("verdict-revealed", !!revealed);
    if (revealed) document.body.classList.remove("show-assistant-settings");
    if (!revealed) document.body.classList.remove("documents-open");
    const topNew = document.querySelector("#top-new-bill-btn");
    if (topNew) topNew.hidden = !revealed;
    if (revealed) {
      const roomStatus = document.querySelector("#agent-room-status");
      if (roomStatus) roomStatus.textContent = "Verdict ready.";
    }
  }

  static openDocuments() {
    if (typeof document === "undefined") return;
    const details = document.querySelector(".sharpen");
    const summary = document.querySelector("#sharpen-summary");
    const close = document.querySelector("#close-documents-btn");
    if (summary) summary.textContent = "Add documents";
    if (close) close.hidden = false;
    if (details) details.open = true;
    document.body.classList.add("documents-open");
    document.querySelector("#claim-mail-files")?.focus();
  }

  static closeDocuments() {
    if (typeof document === "undefined") return;
    document.body.classList.remove("documents-open");
    const details = document.querySelector(".sharpen");
    if (details) details.open = false;
    const summary = document.querySelector("#sharpen-summary");
    if (summary) summary.textContent = "+ Sharpen verdict";
    const close = document.querySelector("#close-documents-btn");
    if (close) close.hidden = true;
  }

  // Chat with Manager header bot: listening idle, working while Manager answers,
  // talking as the reply streams, done check after, failed on error.
  // Driven by real stream events dispatched from site.js trackTurns.
  static initManagerState() {
    const set = (state) => {
      const avatar = document.querySelector("#manager-head-avatar");
      if (avatar) {
        avatar.dataset.botState = state;
        avatar.setAttribute("aria-label", `Manager — ${state}`);
      }
      const subtitle = document.querySelector("#assistant-subtitle");
      if (subtitle && !subtitle.hidden) {
        subtitle.textContent = {
          listening: "Manager · Listening — ask me anything",
          working: "Manager · Working on it…",
          talking: "Manager · Talking…",
          done: "Manager · Done — I have the full verdict",
          failed: "Manager · Hit a limit — verdict still stands",
        }[state] || "Manager · I have the full verdict";
      }
    };
    window.addEventListener("billverdict:manager-state", (e) => set(e.detail?.state || "listening"));
    // Visitor typing/focusing = Manager listening attentively (not while busy).
    document.addEventListener("focusin", (e) => {
      if (e.target?.id === "ns-input" && !e.target.disabled) set("listening");
    });
    document.addEventListener("input", (e) => {
      if (e.target?.id === "ns-input" && !e.target.disabled) set("listening");
    });
    set("listening");
  }

  // Suggestion chips answer locally from code evidence: never a dead click,
  // never blocked by provider quota or a settling background turn.
  static managerLocalAnswer(kind) {
    let a = App.state.audit || (typeof window !== "undefined" ? window.__billVerdictAudit : null);
    if (!a && typeof sessionStorage !== "undefined") {
      try { a = JSON.parse(sessionStorage.getItem("billVerdictAudit") || "null"); } catch {}
    }
    if (!a) return "Upload a bill first — then I can answer from its evidence.";
    if (kind === "questionable") {
      const q = a.findings.filter((f) => f.verdict === "questionable");
      if (!q.length) return `Nothing is questionable: all ${a.lines.length} lines totalling ${App.inr(a.computedTotal)} look clean.`;
      return `${App.inr(a.questionable)} is questionable: ` + q.map((f) =>
        `${f.title || f.kind} ${App.inr(f.amount)}${f.lineIds?.length ? ` (line ${f.lineIds.join(" & ")})` : ""}`).join("; ") + ".";
    }
    if (kind === "payout") {
      const i = a.insurance;
      const cuts = [
        a.questionable ? `questionable ${App.inr(a.questionable)}` : null,
        i.roomExcess ? `room-rent excess ${App.inr(i.roomExcess)}` : null,
        i.consumables ? `consumables ${App.inr(i.consumables)}` : null,
        i.coPay ? `co-pay ${App.inr(i.coPay)}` : null,
      ].filter(Boolean);
      const policyFailed = App.state.deskStates?.policy?.state === "failed";
      return `Bill ${App.inr(a.computedTotal)}${cuts.length ? ` minus ${cuts.join(", ")}` : ""} = ${policyFailed ? "estimated payout (code estimate from your bill and policy terms; Policy Desk could not finish, so this is not an insurer approval or sign-off)" : "insurance may pay"} ${App.inr(i.expectedPayout)}; ${policyFailed ? "estimated " : ""}from your pocket ${App.inr(i.pocket ?? Math.max(0, a.computedTotal - i.expectedPayout))}. Remaining cover ${App.inr(i.remainingSumInsured)}.`;
    }
    return a.questionable > 0
      ? `Next: review the ${App.inr(a.questionable)} questionable charges in Review action, then approve the exact grievance letter there. Nothing sends without your approval.`
      : "Next: keep the bill and discharge summary ready for the claim; no grievance is needed for these charges.";
  }

  static initManagerChips() {
    document.querySelectorAll("[data-manager-q]").forEach((chip) => {
      if (chip.dataset.managerBound) return; // one answer per click, never duplicate bubbles
      chip.dataset.managerBound = "1";
      chip.addEventListener("click", () => {
        const input = document.querySelector("#ns-input");
        if (input) { input.disabled = false; input.placeholder = "Ask Manager…"; }
        const send = document.querySelector("#ns-send"); if (send) send.disabled = false;
        const msgs = document.querySelector("#ns-msgs");
        const question = chip.textContent.trim();
        const answer = App.managerLocalAnswer(chip.dataset.managerQ);
        if (msgs) {
          const user = document.createElement("div"); user.className = "ns-msg user"; user.textContent = question;
          const bot = document.createElement("div"); bot.className = "ns-msg bot"; bot.textContent = answer;
          msgs.append(user, bot); msgs.scrollTop = msgs.scrollHeight;
        }
        window.dispatchEvent(new CustomEvent("billverdict:manager-state", { detail: { state: "talking" } }));
        setTimeout(() => window.dispatchEvent(new CustomEvent("billverdict:manager-state", { detail: { state: "done" } })), 900);
      });
    });
  }

  static teamComposer() {
    return `<form class="team-composer" data-tag-composer>
      <label class="sr-only" for="team-tag-input">Message your team. Type @ to tag an agent.</label>
      <input id="team-tag-input" data-tag-input data-agent-check="input" autocomplete="off" placeholder="Message your team… type @ to tag an agent">
      <button type="submit" class="cta team-send" data-agent-check="send">Send</button>
      <div class="tag-pills" aria-label="Tag an agent">${TEAM.map((m) => `<button type="button" data-tag-pill="${m.key}">@${m.label}</button>`).join("")}</div>
    </form>`;
  }

  static parseTaggedQuestion(text) {
    const raw = String(text || "").trim();
    const match = raw.match(/^@(Manager|Bill Desk|Policy Desk|Claim Desk|Rights Desk)\b\s*:?\s*([\s\S]*)$/i);
    if (!match) return null;
    const member = TEAM.find((m) => m.label.toLowerCase() === match[1].toLowerCase()) || TEAM[0];
    return { member, question: match[2].trim() || "What did you find?" };
  }

  static localAgentAnswer(key, question = "") {
    const member = teamMember(key);
    const a = App.state.audit || (typeof window !== "undefined" ? window.__billVerdictAudit : null);
    if (!a) return `${member.label} here. Upload the hospital bill first, then I can answer from its evidence.`;
    if (key === "front") return App.managerLocalAnswer(/pay|insurance|payout|cover/i.test(question) ? "payout" : /next|do|action|grievance/i.test(question) ? "next" : "questionable");
    const desk = App.deskWork(a, { hasPolicy: !!a.policy?.sumInsured }).find((d) => d.key === key);
    const state = App.state.deskStates?.[key]?.state;
    const status = App.state.agentRunning ? ` I am still ${state || "working"}; this is the code evidence so far.` : "";
    return `${desk.result}. Evidence: ${desk.chips.join("; ")}.${status}`;
  }

  static async routeTaggedQuestion(member, question) {
    const local = App.localAgentAnswer(member.key, question);
    if (App.state.audit || App.state.agentRunning || App.state.quotaExhausted) return local; // code evidence only; model paraphrase flipped verdict maths live
    const engine = await App.assistantEngine(2500);
    if (!engine?.streamTurn || engine.isBusy?.()) return local;
    const agentName = member.key === "front" ? "bill_verdict_assistant" : DESKS.find((d) => d.key === member.key)?.agent;
    const prompt = `The visitor tagged @${member.label}. Route this question specifically to ${agentName} (${member.label}, ${member.role}). Answer as ${member.label} in first person, only from website audit/verdict evidence and code numbers. Do not invent amounts. Question: ${question}`;
    let text = "";
    try {
      const turn = engine.streamTurn(prompt);
      const deadline = Date.now() + 20000;
      for await (const event of turn) {
        if (Date.now() > deadline) break;
        if (event.type === "agent.output.delta" && event.text) text += event.text;
        if (event.type === "agent.completed" && event.output) text = String(event.output);
        if (/quota|rate.?limit|429/i.test(JSON.stringify(event))) return local;
      }
    } catch { return local; }
    text = text.replace(/\s+/g, " ").trim();
    return text.length >= 20 ? text.slice(0, 1200) : local;
  }

  static taggedReplyHtml(member, answer) {
    return `<span class="tagged-reply-head"><span class="team-avatar" data-key="${member.key}" data-bot-state="talking" aria-hidden="true">${botAvatar(member.key)}</span><span><strong>${App.esc(member.label)}</strong><small>${App.esc(member.role)}</small></span></span><span>${App.esc(answer)}</span>`;
  }

  static attachTagPicker(input) {
    if (!input || input.dataset.tagPickerBound) return;
    input.dataset.tagPickerBound = "1";
    input.setAttribute("aria-haspopup", "listbox");
    input.setAttribute("aria-expanded", "false");
    const wrap = document.createElement("span"); wrap.className = "tag-input-wrap";
    input.parentNode.insertBefore(wrap, input); wrap.appendChild(input);
    const menu = document.createElement("div");
    menu.className = "tag-picker"; menu.hidden = true; menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-label", "Tag an agent");
    wrap.appendChild(menu);
    let options = [], active = 0, start = -1;
    const close = () => { menu.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); };
    const choose = (member) => {
      const caret = input.selectionStart ?? input.value.length;
      input.value = `${input.value.slice(0, start)}@${member.label} ${input.value.slice(caret)}`;
      const next = start + member.label.length + 2;
      input.focus(); input.setSelectionRange(next, next); close();
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const render = () => {
      const caret = input.selectionStart ?? input.value.length;
      const before = input.value.slice(0, caret);
      const match = before.match(/(^|\s)@([\w ]*)$/);
      if (!match) return close();
      start = caret - match[2].length - 1;
      const query = match[2].trim().toLowerCase();
      options = TEAM.filter((m) => m.label.toLowerCase().includes(query));
      if (!options.length) return close();
      active = Math.min(active, options.length - 1);
      menu.innerHTML = options.map((m, i) => `<button type="button" id="tag-option-${input.id || "chat"}-${m.key}" role="option" aria-selected="${i === active}" class="${i === active ? "active" : ""}" data-tag-key="${m.key}"><span class="team-avatar" data-key="${m.key}" data-bot-state="listening" aria-hidden="true">${botAvatar(m.key)}</span><span><strong>@${m.label}</strong><small>${m.role}</small></span></button>`).join("");
      menu.hidden = false; input.setAttribute("aria-expanded", "true");
      input.setAttribute("aria-activedescendant", `tag-option-${input.id || "chat"}-${options[active].key}`);
      menu.querySelectorAll("[data-tag-key]").forEach((b) => b.addEventListener("mousedown", (e) => { e.preventDefault(); choose(teamMember(b.dataset.tagKey)); }));
    };
    input.addEventListener("input", render);
    input.addEventListener("click", render);
    input.addEventListener("blur", () => setTimeout(close, 120));
    input.addEventListener("keydown", (e) => {
      if (menu.hidden) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault(); active = (active + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length; render();
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault(); e.stopImmediatePropagation(); choose(options[active]);
      } else if (e.key === "Escape") { e.preventDefault(); close(); }
    }, true);
  }

  static bindTeamComposer(root = document) {
    const form = root.querySelector?.("[data-tag-composer]");
    if (!form || form.dataset.bound) return;
    form.dataset.bound = "1";
    const input = form.querySelector("[data-tag-input]");
    App.attachTagPicker(input);
    form.querySelectorAll("[data-tag-pill]").forEach((b) => b.addEventListener("click", () => {
      const member = teamMember(b.dataset.tagPill);
      input.value = `@${member.label} `;
      input.focus(); input.setSelectionRange(input.value.length, input.value.length);
    }));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const raw = input.value.trim(); if (!raw) return;
      const tagged = App.parseTaggedQuestion(raw) || { member: TEAM[0], question: raw };
      input.value = "";
      const feed = document.querySelector("#team-chat-feed");
      if (feed) {
        const user = document.createElement("li");
        user.className = "chat-msg from-user tagged-user";
        user.innerHTML = `<div class="chat-bubble">${App.esc(raw)}</div>`;
        const reply = document.createElement("li");
        reply.className = `chat-msg from-${tagged.member.key} tagged-reply`;
        reply.innerHTML = `<div class="chat-bubble">${App.taggedReplyHtml(tagged.member, "Checking the evidence…")}</div>`;
        feed.querySelectorAll(".chat-typing").forEach((el) => el.remove());
    feed.append(user, reply); feed.scrollTop = feed.scrollHeight;
    App.state.teamTranscript = feed.innerHTML;
        const answer = await App.routeTaggedQuestion(tagged.member, tagged.question);
        reply.innerHTML = `<div class="chat-bubble">${App.taggedReplyHtml(tagged.member, answer)}</div>`;
        feed.scrollTop = feed.scrollHeight;
      }
    });
  }

  static initManagerTagging() {
    const bind = () => {
      const input = document.querySelector("#ns-input");
      if (!input || input.dataset.tagSendBound) return;
      input.dataset.tagSendBound = "1";
      input.placeholder = "Ask Manager… type @ to tag an agent";
      App.attachTagPicker(input);
      const sendTagged = async (e) => {
        const tagged = App.parseTaggedQuestion(input.value);
        if (!tagged) return;
        e.preventDefault(); e.stopImmediatePropagation();
        const raw = input.value.trim(); input.value = "";
        const msgs = document.querySelector("#ns-msgs");
        if (!msgs) return;
        const user = document.createElement("div"); user.className = "ns-msg user"; user.textContent = raw;
        const bot = document.createElement("div"); bot.className = "ns-msg bot tagged-reply";
        bot.innerHTML = App.taggedReplyHtml(tagged.member, "Checking the evidence…");
        msgs.append(user, bot); msgs.scrollTop = msgs.scrollHeight;
        bot.innerHTML = App.taggedReplyHtml(tagged.member, await App.routeTaggedQuestion(tagged.member, tagged.question));
        msgs.scrollTop = msgs.scrollHeight;
      };
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") sendTagged(e); }, true);
      document.querySelector("#ns-send")?.addEventListener("click", sendTagged, true);
    };
    bind();
    new MutationObserver(bind).observe(document.querySelector("#agent-app") || document.body, { childList: true, subtree: true });
  }


  static appendQuestionOutcome(text) {
    const feed = document.querySelector("#team-chat-feed");
    if (!feed) return;
    const user = document.createElement("li");
    user.className = "chat-msg from-user question-outcome";
    user.innerHTML = `<div class="chat-main"><div class="chat-meta"><strong>You</strong></div><div class="chat-bubble"><p>${App.esc(text)}</p></div></div>`;
    feed.appendChild(user); feed.scrollTop = feed.scrollHeight;
    App.state.teamTranscript = feed.innerHTML;
  }

  static refreshDeskCounts() {
    const a = App.state.audit; if (!a) return;
    const work = Object.fromEntries(App.deskWork(a, App.state.lastAgentContext || {}).map((d) => [d.key, d]));
    for (const key of ["bill", "rights"]) {
      if (App.state.deskStates?.[key] && work[key]) App.state.deskStates[key].result = work[key].result;
      document.querySelectorAll(`#team-chat-feed .chat-msg[data-key="${key}"] .chat-bubble p`).forEach((el) => {
        if (/to question|Grievance drafted/.test(el.textContent)) el.textContent = work[key].result;
      });
    }
    const feed = document.querySelector("#team-chat-feed");
    if (feed) App.state.teamTranscript = feed.innerHTML;
  }

  static appendConsentOutcome(want) {
    const feed = document.querySelector("#team-chat-feed");
    if (!feed || feed.querySelector("[data-consent-outcome]")) return;
    const label = want === "always" ? "Always allow ✓" : want === "decline" ? "Decline" : "Allow once ✓";
    const user = document.createElement("li");
    user.className = "chat-msg from-user"; user.dataset.consentOutcome = want;
    user.innerHTML = `<div class="chat-main"><div class="chat-meta"><strong>You</strong></div><div class="chat-bubble"><p>${label}</p></div></div>`;
    const reply = document.createElement("li");
    reply.className = "chat-msg from-desk from-policy";
    const text = want === "decline"
      ? "Understood. I will stay out; the team will use local policy maths instead."
      : "Thanks. Checking room limit, co-pay and previous claims now…";
    reply.innerHTML = `<div class="chat-main"><div class="chat-meta"><strong>Policy Desk</strong></div><div class="chat-bubble"><p>${text}</p></div></div>`;
    feed.querySelectorAll(".chat-typing").forEach((el) => el.remove());
    feed.append(user, reply); feed.scrollTop = feed.scrollHeight;
    App.state.teamTranscript = feed.innerHTML;
  }

  static renderNeedsYou() {
    App.syncAssistantHead();
    const host = document.querySelector("#needs-you");
    if (!host) return;
    const a = App.state.audit;
    const dismissed = App.state.dismissedQuestions;
    const cards = [];
    if (App.state.consentWaiting) cards.push({ id: "consent", asker: "policy", title: "Can I check your policy?",
      why: "I work from a separate site. Aggregate amounts only, no personal details. The team continues after your answer.",
      body: `<div class="q-actions">
        <button type="button" class="cta" data-consent-proxy="allow">Allow once</button>
        <button type="button" data-consent-proxy="always">Always allow</button>
        <button type="button" data-consent-proxy="decline">Decline</button></div>
` });
    if (a) {
      for (const l of a.lines.filter((x) => x.unclear && !App.state.definitions[x.id] && !App.state.flags[`line-${x.id}`])) {
        cards.push({ id: `unclear-${l.id}`, asker: "bill", title: `What is “${App.esc(l.label)}”?`,
          why: `Bill Desk found line ${l.id} · ${App.inr(l.amount)}. It won't guess — your words go in the audit trail.`,
          body: `<div class="chip-row">${[["Pharmacy item","Pharmacy"],["Doctor charge","Doctor charges"],["Lab test","Lab & diagnostics"],["Consumable","Consumables"],["Room / nursing","Nursing"]].map(([label,cat]) => `<button type="button" data-q-chip="${l.id}" data-category="${cat}" data-label="${label}">${label}</button>`).join("")}</div>
            <input data-q-input="${l.id}" placeholder="Your words" aria-label="Define unclear line">
            <div class="q-actions"><button type="button" class="cta" data-q-define="${l.id}">Save definition</button>
            <button type="button" data-q-flag="${l.id}">Not mine — flag</button></div>` });
      }
      const email = App.state.hospitalEmailOverride || a.hospitalEmail;
      if (!App.state.gateActive && a.questionable > 0 && !email && !dismissed.email) cards.push({ id: "email", title: "Hospital email?",
        why: "Needed to open your mail app with the grievance. We never guess it.",
        body: `<input data-q-email-input type="email" placeholder="billing@hospital.example" aria-label="Hospital email">
          <div class="q-actions"><button type="button" class="cta" data-q-email>Save email</button>
          <button type="button" data-q-dismiss="email">Not now</button></div>` });
      const noPolicy = !a.policy?.sumInsured;
      const noPrev = !a.policy?.previousClaimsDeclared && !(a.policy?.claimMails?.length);
      if (!App.state.gateActive && (noPolicy || noPrev) && !dismissed.sharpen) cards.push({ id: "sharpen", title: (noPolicy ? "Add your policy?" : "Previous claims?") + " (optional)",
        why: noPolicy ? "Policy terms sharpen payout maths beyond sample terms." : "Paid claim mails validate remaining cover.",
        body: `<div class="q-actions"><button type="button" class="cta" data-q-sharpen>Add claim mails / policy</button>
          <button type="button" data-q-dismiss="sharpen">Not now</button></div>` });
      if (!App.state.gateActive && App.state.agentTurnEnded && !App.state.agentRunning && App.state.deskStates && a.questionable > 0 && email && !dismissed.approval) cards.push({ id: "approval", asker: "rights", title: "Approve the grievance letter?",
        why: App.state.deskStates?.rights?.state === "done" ? "Rights Desk prepared it. Nothing sends without your exact approval in Review action." : "Rights Desk did not report, so the code draft is ready instead. Nothing sends without your exact approval in Review action.",
        body: `<div class="q-actions"><button type="button" class="cta" data-q-review>Review exact letter</button>
          <button type="button" data-q-dismiss="approval">Not now</button></div>` });
      if (/could not finish|did not run|failed/.test(App.state.agentOutcome || "") && !dismissed.retry && !App.state.fallbackChosen && App.state.agentTurnEnded && (!App.state.quotaExhausted || !App.state.gateActive)) {
        cards.push(App.state.quotaExhausted
          ? { id: "retry", title: "Free AI quota used up today",
              why: "Free AI quota ran out across the fallback providers, so some desks could not report — retrying would not help. The verdict shown is a code estimate from your bill and the policy terms provided — not an insurer approval or sign-off. Add your own free key in Model settings, or try again tomorrow. Note: Gemini free-tier prompts may be used by Google to improve its products; we send audit summaries, not your raw bill file.",
              body: `<div class="q-actions"><button type="button" class="cta" data-q-byok>Add your own key</button>
                <button type="button" data-q-dismiss="retry">Not now</button></div>` }
          : { id: "retry", title: "Agents didn't finish. Retry?",
              why: App.esc(App.state.agentOutcome),
              body: `<div class="q-actions"><button type="button" class="cta" data-q-retry>Retry failed desks</button>
                <button type="button" data-q-dismiss="retry">Not now</button></div>` });
      }
    }
    const receipt = App.state.consentReceipt ? `<p class="q-receipt">✓ ${App.esc(App.state.consentReceipt)}</p>` : "";
    // Inline pause card in the centre team chat: consent/unclear/retry
    // questions pause the team visibly where the conversation is.
    const inline = document.querySelector("#inline-question");
    const requiredCard = cards.find((c) => c.id === "consent" || c.id.startsWith("unclear-") || (c.id === "retry" && !App.state.quotaExhausted));
    const paused = !!requiredCard && (App.state.consentWaiting || (App.state.agentTurnEnded && !App.state.agentRunning));
    document.body.classList.toggle("team-paused", paused);
    if (inline) {
      inline.innerHTML = requiredCard ? `<article class="q-card inline-q-card">${requiredCard.asker ? `<p class="q-asker"><span class="team-avatar" data-key="${requiredCard.asker}" data-bot-state="consent" aria-hidden="true">${botAvatar(requiredCard.asker)}</span><span>${teamMember(requiredCard.asker).name} asks</span></p>` : ""}<h3>${requiredCard.title}</h3><p class="q-why">${requiredCard.why}</p>${requiredCard.body}</article>` : "";
    }
    if (!cards.length) {
      host.innerHTML = (App.state.agentRunning && !App.state.agentTurnEnded)
        ? `${receipt}<p class="q-empty">Agents working — any question for you will appear here. The verdict stays gated until they finish.</p>`
        : App.state.gateActive
          ? `${receipt}<p class="q-empty">Answer the required question to see your verdict.</p>`
        : `${receipt}<p class="q-empty">Nothing needs you.</p>`;
      return;
    }
    const [first, ...rest] = cards;
    const gate = App.syncGate();
    const progress = App.state.gateActive
      ? `${gate.cleared} of ${gate.total} cleared · ${gate.left} required left`
      : `1 of ${cards.length} needs you`;
    // Required questions show ONLY inline in the centre chat during work;
    // the right-panel copy stays hidden (its buttons remain the wiring
    // target for the inline card) until verdict/Manager.
    const inlineOnly = !!requiredCard && (App.state.gateActive || App.state.agentRunning || App.state.consentWaiting);
    host.innerHTML = `<p class="q-progress">${progress}</p>${inlineOnly ? '<div hidden aria-hidden="true">' : ""}
      <article class="q-card">${first.asker ? `<p class="q-asker"><span class="team-avatar" data-key="${first.asker}" data-bot-state="${first.id === "consent" ? "consent" : "listening"}" aria-hidden="true">${botAvatar(first.asker)}</span><span>${teamMember(first.asker).name} asks</span></p>` : ""}<h3>${first.title}</h3><p class="q-why">${first.why}</p>${first.body}</article>
      ${rest.length ? `<p class="q-next">Next: ${rest.map((c) => c.title).join(" · ")}</p>` : ""}${inlineOnly ? "</div>" : ""}${receipt}`;
    host.querySelectorAll("[data-consent-proxy]").forEach((b) => b.onclick = () => {
      const want = b.dataset.consentProxy;
      const buttons = [...document.querySelectorAll("#ns-msgs .ns-consent-actions button")];
      const match = buttons.filter((x) => {
        const t = (x.textContent || "").trim().toLowerCase();
        return want === "always" ? t.includes("always") : want === "decline" ? t.includes("decline") : (t.includes("allow") && !t.includes("always"));
      }).pop();
      if (match) { App.appendConsentOutcome(want); match.click(); }
      else document.querySelector("#ns-msgs .ns-consent")?.scrollIntoView({ block: "center" });
    });
    host.querySelectorAll("[data-q-chip]").forEach((b) => b.onclick = () => {
      const input = host.querySelector(`[data-q-input="${b.dataset.qChip}"]`);
      input.value = b.dataset.label; input.dataset.category = b.dataset.category; input.focus();
    });
    host.querySelectorAll("[data-q-define]").forEach((b) => b.onclick = () => {
      const input = host.querySelector(`[data-q-input="${b.dataset.qDefine}"]`);
      if (!input.value.trim()) return;
      App.appendQuestionOutcome(`Defined line ${b.dataset.qDefine}: ${input.value.trim()}`);
      App.page.addNoteFlag({ target: b.dataset.qDefine, definition: input.value.trim(), category: input.dataset.category || "Miscellaneous" });
      App.state.suppressRender = true; App.withPageFlow(() => App.page.runAudit()); App.page.draftGrievance(); App.state.suppressRender = false;
      App.refreshDeskCounts(); // Bill/Rights counts must not stay stale after MISC
      App.maybeReveal();
    });
    host.querySelectorAll("[data-q-flag]").forEach((b) => b.onclick = () => {
      if (b.disabled) return;
      b.disabled = true; b.textContent = "Flagged ✓"; b.setAttribute("aria-pressed", "true");
      App.appendQuestionOutcome(`Line ${b.dataset.qFlag}: not mine — flagged for the hospital.`);
      App.page.addNoteFlag({ target: `line-${b.dataset.qFlag}`, flag: true }); App.maybeReveal();
    });
    const emailBtn = host.querySelector("[data-q-email]");
    if (emailBtn) emailBtn.onclick = () => {
      const value = host.querySelector("[data-q-email-input]").value.trim();
      if (!/^[\w.+-]+@[\w-]+\.[\w.]+$/.test(value)) return;
      App.state.hospitalEmailOverride = value;
      if (App.state.audit) App.state.audit.hospitalEmail = value;
      App.render();
    };
    host.querySelectorAll("[data-q-dismiss]").forEach((b) => b.onclick = () => {
      App.state.dismissedQuestions[b.dataset.qDismiss] = true;
      if (b.dataset.qDismiss === "retry") { App.state.fallbackChosen = true; App.maybeReveal(); }
      else App.renderNeedsYou();
    });
    const sharpen = host.querySelector("[data-q-sharpen]");
    if (sharpen) sharpen.onclick = () => App.openDocuments();
    const review = host.querySelector("[data-q-review]");
    if (review) review.onclick = () => {
      App.state.activeTab = "Review action"; App.state.reviewLetterOpen = true; App.render();
      if (window.matchMedia("(max-width: 820px)").matches) App.setView("verdict");
      document.querySelector("#grievance")?.focus();
    };
    const byok = host.querySelector("[data-q-byok]");
    if (byok) byok.onclick = () => {
      App.state.dismissedQuestions.retry = true;
      App.state.fallbackChosen = true;
      App.maybeReveal();
      document.body.classList.remove("assistant-hidden");
      const settings = document.querySelector(".assistant-settings");
      if (settings) { settings.open = true; settings.scrollIntoView({ block: "center" }); }
      document.querySelector(".ns-settings")?.setAttribute("open", "");
    };
    if (inline && requiredCard) {
      inline.querySelectorAll("button").forEach((b) => {
        b.onclick = () => {
          // Sync inline definition text into the Needs-you card, then press
          // the same real action there (one wiring path, two surfaces).
          const inlineInput = inline.querySelector("[data-q-input]");
          const hostInput = host.querySelector("[data-q-input]");
          if (inlineInput && hostInput) { hostInput.value = inlineInput.value; hostInput.dataset.category = inlineInput.dataset.category || ""; }
          const attrs = ["data-consent-proxy", "data-q-chip", "data-q-define", "data-q-flag", "data-q-retry", "data-q-dismiss"];
          for (const attr of attrs) {
            const value = b.getAttribute(attr);
            if (value === null) continue;
            const match = [...host.querySelectorAll(`[${attr}]`)].find((x) => x.getAttribute(attr) === value && (attr !== "data-q-chip" || x.dataset.label === b.dataset.label));
            if (attr === "data-q-chip" && inlineInput) { inlineInput.value = b.dataset.label; inlineInput.dataset.category = b.dataset.category; inlineInput.focus(); return; }
            if (attr === "data-q-flag") {
              if (b.disabled) return;
              b.disabled = true; b.textContent = "Flagged ✓"; b.setAttribute("aria-pressed", "true");
            }
            match?.click();
            return;
          }
        };
      });
    }
    const retry = host.querySelector("[data-q-retry]");
    if (retry) retry.onclick = async () => {
      if (!App.state.audit) return;
      const failed = DESKS.map((d) => d.key).filter((k) => ["failed", "waiting"].includes(App.state.deskStates?.[k]?.state));
      if (!failed.length) return;
      App.state.dismissedQuestions.retry = true;
      document.body.classList.remove("team-paused");
      retry.disabled = true;
      // Only the failed desks rerun (e.g. Policy Desk); done desks keep
      // their reports. If the prior turn is still settling, runRealAgents
      // queues behind it instead of failing assistant-busy.
      await App.runRealAgents(App.state.audit, { ...(App.state.lastAgentContext || {}), only: failed });
      App.maybeReveal();
    };
  }

  static render(mailto) {
    if (App.state.agentRunning && !App.state.fallbackChosen) return;
    if (!App.state.verdictShown && App.state.audit && (App.state.verdictReady || App.state.agentTurnEnded || App.state.fallbackChosen)) {
      if (!App.requiredQuestions().length) { App.state.verdictReady = true; App.renderVerdictReady(); }
      else App.renderWaiting();
      return;
    }
    if (App.state.gateActive && App.requiredQuestions().length) { App.renderWaiting(); return; }
    if (App.state.gateActive) { App.state.gateActive = false; App.state.gateSeen = {}; document.body.classList.remove("questions-gate"); }
    const a = App.state.audit;
    const out = document.querySelector("#result");
    if (!a || !out) return;
    App.setVerdictRevealed(true);
    if (typeof window !== "undefined") {
      window.__billVerdictAudit = a;
      try { sessionStorage.setItem("billVerdictAudit", JSON.stringify(a)); } catch {}
    }
    App.initManagerChips(); // rebind if DOM was replaced; idempotent
    const policyState = App.state.deskStates?.policy?.state;
    const conf = policyState === "failed" ? Math.min(a.confidence, 70)
      : policyState === "declined" ? Math.min(a.confidence, 75) : a.confidence;
    const tabs = ["Review action", "See bill", "Insurance"];
    const tabPanels = { "Review action": ["Findings", "Action"], "See bill": ["Bill"], "Insurance": ["Insurance", "Claim"] };
    if (!tabs.includes(App.state.activeTab)) App.state.activeTab = "Review action";
    const activeTab = App.state.activeTab;
    const questionableCount = a.findings.filter((f) => f.verdict === "questionable").length;
    const documentsHave = a.documents.filter((d) => d.status === "have").length;
    const previousClaims = a.policy.previousClaimsTotal || 0;
    const claimMails = a.policy.claimMails || [];
    const ignoredMails = a.policy.claimMailsIgnored || [];
    const glossaryKeys = [...new Set([
      ...a.lines.flatMap((l) => findTerms(l.label)),
      "co-pay", "room rent limit", "consumables", "gst",
    ])].filter((key) => TERMS[key]);
    const auditTrail = [
      ...Object.entries(App.state.notes).filter(([, v]) => v).map(([target, note]) => ({ target, text: note, kind: "Note" })),
      ...Object.keys(App.state.flags).filter((target) => App.state.flags[target]).map((target) => ({ target, text: "Flagged for the hospital / insurer to explain.", kind: "Flag" })),
      ...Object.entries(App.state.definitions).map(([target, def]) => ({ target: `bill line ${target}`, text: `You defined this as: ${def.text}`, kind: "Definition" })),
    ];

    const policyFailed = App.state.deskStates?.policy?.state === "failed";
    out.innerHTML = `
    ${App.statusStrip()}
    <div class="verdict-shell" role="region" aria-label="The Bill Verdict result">
      <div class="verdict-hero premium-hero">
        <p class="hero-kicker">${a.questionable ? "Do not pay yet" : "All clear"}</p>
        <p class="card-hero-number ${a.questionable ? "bad" : "good"}" data-count="${a.questionable}">${App.inr(a.questionable)}</p>
        <p class="hero-copy">${a.questionable ? "Question the hospital first.<br>Your grievance is ready." : "No questionable charges found in this bill."}</p>
        <p><span class="insurance-pill">${policyFailed ? "Estimated payout — code estimate" : "Insurance may pay"} ${App.inr(a.insurance.expectedPayout)}</span></p>
        <div class="hero-split">
          <div><span>${policyFailed ? "Estimated from your pocket" : "From your pocket"}</span><strong data-count="${a.insurance.pocket}">${App.inr(a.insurance.pocket)}</strong></div>
          <div><span>Total bill</span><strong data-count="${a.computedTotal}">${App.inr(a.computedTotal)}</strong></div>
        </div>
        <p class="hero-meta">${App.state.sourceLabel ? `${App.esc(App.state.sourceLabel)} · ` : ""}${conf}% confidence · ${questionableCount} to question · ${documentsHave}/${a.documents.length} docs</p>
        <div class="card-desks">${DESKS.map((d) => `<span>${d.desk} ${deskChipMark(App.state.deskStates?.[d.key]?.state)}</span>`).join("")}</div>
        ${policyFailed ? `<p class="policy-fallback-caveat"><strong>Policy Desk could not finish</strong>${App.state.quotaExhausted ? " (free AI quota / limit)" : ""}, so this payout is an <strong>estimate calculated by code from your bill and the policy terms provided</strong> — not an insurer approval or sign-off. The insurer's final settlement can differ.</p>` : ""}
        ${App.state.quotaExhausted ? `<p class="quota-note">Free AI quota used up today — some desks could not report, so this is a code-checked verdict. Retrying will not help today; add your own free key or try again tomorrow. <button type="button" class="text-link" data-byok-hero>Add your own key</button></p>` : App.state.agentOutcome ? `<p class="agent-outcome">${App.esc(App.state.agentOutcome)}</p>` : ""}
        ${(a.advanceReceived || a.preauthorisedAmount || a.netPayable) ? `<p class="hero-foot">${[a.advanceReceived ? `Advance ${App.inr(a.advanceReceived)}` : "", a.preauthorisedAmount ? `Pre-approved ${App.inr(a.preauthorisedAmount)}` : "", a.netPayable ? `Net on bill ${App.inr(a.netPayable)}` : ""].filter(Boolean).join(" · ")}</p>` : ""}
      </div>

      <div class="tabs" role="tablist" aria-label="Verdict sections">
        ${tabs.map((t) => `<button role="tab" data-tab="${t}" aria-selected="${t === activeTab}">${t}</button>`).join("")}
      </div>

      <section class="tab-panel" tabindex="0" data-panel="Findings" ${tabPanels[activeTab].includes("Findings") ? "" : "hidden"}>
        <div class="section-head"><h3>Question these</h3><span class="section-badge">${App.inr(a.questionable)}</span></div>
        ${a.findings.map((f, index) => `<details class="finding ${f.verdict.replace(" ", "-")}" id="finding-${f.id}">
          <summary><span><strong>${App.termLinks(f.title)}</strong><small>${f.lineIds.length ? `Bill line ${f.lineIds.join(" & ")}` : "Whole bill total"}</small></span><span class="finding-amount">${f.amount ? App.inr(f.amount) : "—"}<em class="pill">${f.verdict}</em></span></summary>
          <div class="finding-body"><p>${App.esc(f.why)}</p>
          ${f.lineIds.length ? `<button class="text-link" data-evidence="${f.lineIds.join(",")}">See line ${f.lineIds.join(" & ")} ›</button>` : ""}
          ${App.noteFlag(`finding-${f.id}`)}</div>
        </details>`).join("") || "<p>No questionable charges found.</p>"}

        <details class="fold"><summary>Where the money went</summary>
        <div class="cats">${a.categories.map((c) => {
          const share = a.computedTotal ? Math.max(0, Math.round(c.subtotal / a.computedTotal * 100)) : 0;
          return `<article class="cat"><div class="cat-top"><strong>${App.esc(c.name)}</strong><span>${share}%</span></div>
            <div class="share-bar"><i style="width:${Math.min(100, share)}%"></i></div>
            <div class="cat-amounts"><span>${App.inr(c.subtotal)}</span>${c.flagged ? `<em>${App.inr(c.flagged)} flagged</em>` : `<small>No flag</small>`}</div>
            <small>Bill lines ${c.lineIds.join(", ")}</small></article>`;
        }).join("")}</div>

        <h3 class="fold-h">Save more</h3>
        <div class="savings-grid">${a.savings.map((s) => `<article class="mini-card"><strong>₹</strong><p>${App.esc(s)}</p></article>`).join("")}</div></details>
      </section>

      <section class="tab-panel" tabindex="0" data-panel="Bill" ${tabPanels[activeTab].includes("Bill") ? "" : "hidden"}>
        <div class="section-head"><h3>Bill</h3><span class="section-badge">${a.lines.length} lines</span></div>
        <p id="evidence-banner" class="evidence-banner" hidden></p>
        <ol class="bill-lines">${a.lines.map((l) => `<li id="bill-line-${l.id}" class="${l.unclear ? "unclear" : ""}">
          <span class="line-main"><small>Line ${l.id} · ${App.esc(l.category)}</small><strong>${App.termLinks(l.label)}</strong>${a.findings.filter((f) => f.verdict === "questionable" && f.kind !== "total-mismatch" && f.lineIds.includes(l.id)).map((f) => `<span class="evidence-badge">${App.esc(f.title)} · ${App.inr(f.amount)}</span>`).join("")}${App.state.flags[`line-${l.id}`] ? `<span class="evidence-badge">Flagged by you — not mine</span>` : ""}${l.userDefinition ? `<em>You defined: ${App.esc(l.userDefinition)}</em>` : ""}</span>
          <strong class="line-amount">${App.inr(l.amount)}</strong>
          ${l.unclear && !App.state.definitions[l.id] && !App.state.flags[`line-${l.id}`] ? `<div class="define"><p><strong>What is this?</strong> We won’t guess.</p>
            <div class="chip-row" aria-label="Quick definitions">
              ${[["Pharmacy item", "Pharmacy"], ["Doctor charge", "Doctor charges"], ["Lab test", "Lab & diagnostics"], ["Consumable", "Consumables"], ["Room / nursing", "Nursing"]].map(([label, category]) => `<button type="button" data-define-chip="${l.id}" data-category="${category}" data-label="${label}">${label}</button>`).join("")}
            </div>
            <input id="define-${l.id}" placeholder="Your words" aria-label="Define unclear line">
            <div class="row"><button data-define="${l.id}">Save</button>
            <button data-flagline="${l.id}">Not mine — flag</button></div></div>` : App.noteFlag(`line-${l.id}`)}
        </li>`).join("")}</ol>
      </section>

      <section class="tab-panel" tabindex="0" data-panel="Insurance" ${tabPanels[activeTab].includes("Insurance") ? "" : "hidden"}>
        <div class="section-head"><h3>Insurance</h3><span class="section-actions"><button type="button" class="text-link add-documents" data-add-documents>Add documents</button><span class="section-badge">${App.inr(a.insurance.expectedPayout)}</span></span></div>
        <div class="insurance-grid">
          <article class="mini-card"><span>Sum insured</span><strong>${App.inr(a.policy.sumInsured)}</strong></article>
          <article class="mini-card"><span>Previous paid claims</span><strong>${App.inr(previousClaims)}</strong><small>${a.policy.previousClaimsSource === "claim-mails" ? "Source: claim mails" : previousClaims ? "Source: policy / manual" : "Not supplied yet"}</small></article>
          <article class="mini-card"><span>Remaining cover</span><strong>${App.inr(a.insurance.remainingSumInsured)}</strong></article>
          <article class="mini-card"><span>Room rent limit</span><strong>${App.inr(a.policy.roomRentLimitPerDay)}/day</strong><small>Excess in this bill: ${App.inr(a.insurance.roomExcess)}</small></article>
          <article class="mini-card"><span>Co-pay</span><strong>${a.policy.coPayPercent}%</strong><small>${App.inr(a.insurance.coPay)} in this claim</small></article>
          <article class="mini-card"><span>Consumables</span><strong>${a.policy.consumablesCovered ? "Covered" : "Not covered"}</strong><small>${App.inr(a.insurance.consumables)} excluded</small></article>
        </div>
        <details class="fold"><summary>How we got there</summary><div class="maths-card"><table>${a.insurance.steps.map((s) => `<tr><td>${App.termLinks(s.label)}</td><td>${s.amount < 0 ? "−" : ""}${App.inr(Math.abs(s.amount))}</td></tr>`).join("")}</table></div></details>
        ${claimMails.length ? `<h3 class="fold-h">From your claim mails</h3>
          <div class="claim-mail-list">${claimMails.map((c) => `<article class="claim-mail"><span>✓</span><div><strong>${App.esc(c.id || "Claim")}</strong><p>${App.inr(c.amount)} paid${c.date ? ` on ${App.esc(c.date)}` : ""}</p><small>${App.esc(c.subject || "Claim settlement mail")}</small></div></article>`).join("")}</div>
          ${ignoredMails.length ? `<details class="ignored-mails"><summary>Ignored ${ignoredMails.length} mail(s) — duplicate / rejected / pre-authorisation</summary><ul>${ignoredMails.map((m) => `<li><strong>${App.esc(m.id || "Mail")}</strong> — ${App.esc(m.reason)}<br><small>${App.esc(m.subject || "")}</small></li>`).join("")}</ul></details>` : ""}` : `<p class="muted">Claim mails not added yet.</p>`}
        <p class="muted small">Policy Desk asks consent before contact.</p>
      </section>

      <section class="tab-panel" tabindex="0" data-panel="Claim" ${tabPanels[activeTab].includes("Claim") ? "" : "hidden"}>
        <div class="section-head"><h3>Claim</h3><span class="section-badge">${documentsHave}/${a.documents.length} ready</span></div>
        
        <div class="document-list">${a.documents.map((d, i) => `<article class="document ${d.status}">
          <span class="doc-status">${d.status === "have" ? "✓" : "○"}</span>
          <div><strong>${App.esc(d.name)}</strong>${App.noteFlag(`document-${i + 1}`)}</div>
          <em>${d.status}</em></article>`).join("")}</div>
        <h3 class="fold-h">Words, simply</h3>
        <div class="glossary-grid">${glossaryKeys.map((key) => `<button type="button" class="glossary-card term" data-term="${key}"><strong>${App.esc(TERMS[key].title)}</strong><span>›</span></button>`).join("")}</div>
      </section>

      <section class="tab-panel" tabindex="0" data-panel="Action" ${tabPanels[activeTab].includes("Action") ? "" : "hidden"}>
        <div class="section-head"><h3>Action</h3><span class="section-badge">You approve first</span></div>
        <details class="fold"><summary>Your notes & flags (${auditTrail.length})</summary>
        ${auditTrail.length ? `<ul class="audit-trail">${auditTrail.map((item) => `<li><strong>${App.esc(item.kind)}</strong><span>${App.esc(item.target)}</span><p>${App.esc(item.text)}</p></li>`).join("")}</ul>` : `<p class="muted">None yet.</p>`}</details>
        <h3 class="fold-h">Grievance</h3>
        <div class="grievance-summary">
          ${a.findings.filter((f) => f.verdict === "questionable").map((f) => `<div class="summary-row"><span>${App.esc(f.title)}<small>${f.lineIds.length ? `Bill line ${f.lineIds.join(" & ")}` : "Whole bill total"}</small></span><strong>${App.inr(f.amount)}</strong></div>`).join("") || "<p>No questionable charges — no grievance needed.</p>"}
          <div class="summary-row total"><span>Total questioned</span><strong>${App.inr(a.questionable)}</strong></div>
          <p class="muted">Nothing sends without your approval.</p>
          <button type="button" class="cta" data-review-letter>Review before sending</button>
        </div>
        <div id="letter-review" ${App.state.reviewLetterOpen ? "" : "hidden"}>
        <h3 class="fold-h">Review before sending</h3>
        <label>Hospital email <input id="hospital-email" type="email" value="${App.esc(App.state.hospitalEmailOverride || a.hospitalEmail || "")}"></label>
        <textarea id="grievance" rows="9">${App.esc(App.state.grievance || "")}</textarea>
        <div class="action-footer">
        <label class="approval-check"><input type="checkbox" id="grievance-approved"> I approve this exact letter</label>
        <div class="row"><button id="send-btn" class="cta" disabled>Approve &amp; send</button>
        <button type="button" id="edit-letter-btn">Edit letter</button>
        <button id="draft-btn">Redraft</button></div>
        <p class="muted small">Approve &amp; send stays disabled until you tick approval. It opens your mail app with this exact letter — you press send there.</p>
        </div>
        </div>
        ${mailto ? `<p><a href="${mailto}">Open draft ›</a></p>` : ""}
        <details class="fold"><summary>If they don’t fix it</summary>
        <ol class="escalation"><li><strong>1 Hospital</strong></li><li><strong>2 Insurer</strong></li><li><strong>3 IRDAI Bima Bharosa</strong></li><li><strong>4 Ombudsman</strong></li></ol>
        </details><details class="fold"><summary>Privacy receipt</summary>
        <ul class="privacy-receipt">
          <li>Bill parsing, claim-mail parsing and maths ran in your browser.</li>
          <li>Assistant messages go to the model provider you choose, or the site default free-model proxy.</li>
          <li>Policy Desk (Policy Desk peer): only after consent; private context fields named in the network file only.</li>
          <li>Notes: ${Object.keys(App.state.notes).length}, flags: ${Object.keys(App.state.flags).length}, definitions: ${Object.keys(App.state.definitions).length}. Sent log: ${App.state.sentLog.length} mail draft(s), no silent sending.</li>
        </ul></details>
      </section>

      <section class="verdict-chat" aria-label="Chat with your team">
        <ol id="team-chat-feed" class="agent-room-feed team-chat-feed verdict-chat-feed" aria-live="polite" aria-label="Team chat">
          ${App.state.teamTranscript || ""}
          <li class="chat-msg from-front"><div class="chat-main"><p class="chat-meta"><strong>Manager</strong></p><div class="chat-bubble"><p>I have the full verdict. Ask me, or tag any desk with @.</p></div></div></li>
        </ol>
        ${App.teamComposer()}
      </section>
    </div>`;
    if (window.matchMedia("(max-width: 820px)").matches) App.setView("verdict");
    App.wireResult();
    App.renderNeedsYou();
    
  }

  static noteFlag(target) {
    const note = App.state.notes[target] || "";
    const flagged = App.state.flags[target];
    return `<span class="noteflag"><input data-note="${target}" placeholder="Note" value="${App.esc(note)}" aria-label="Note for ${target}">
      <button data-savenote="${target}">Save</button>
      <button data-flag="${target}" aria-pressed="${!!flagged}">${flagged ? "⚑ Flagged" : "⚑ Flag"}</button></span>`;
  }

  static wireResult() {
    App.bindTeamComposer(document); // chat access under every verdict tab
    document.querySelector("[data-add-documents]")?.addEventListener("click", () => App.openDocuments());
    document.querySelector("[data-review-letter]")?.addEventListener("click", () => {
      App.state.reviewLetterOpen = true;
      const letter = document.querySelector("#letter-review");
      if (letter) { letter.hidden = false; letter.scrollIntoView({ block: "start" }); }
      document.querySelector("#grievance-approved")?.focus();
    });
    document.querySelector("[data-byok-hero]")?.addEventListener("click", () => {
      document.body.classList.add("show-assistant-settings");
      document.body.classList.remove("assistant-hidden");
      const settings = document.querySelector(".assistant-settings");
      if (settings) { settings.open = true; settings.scrollIntoView({ block: "center" }); }
    });
    const tabButtons = [...document.querySelectorAll("[data-tab]")];
    tabButtons.forEach((b, index) => {
      b.onclick = () => {
        App.state.activeTab = b.dataset.tab;
        tabButtons.forEach((x) => x.setAttribute("aria-selected", x === b));
        const map = { "Review action": ["Findings", "Action"], "See bill": ["Bill"], "Insurance": ["Insurance", "Claim"] }; document.querySelectorAll("[data-panel]").forEach((p) => p.hidden = !(map[b.dataset.tab] || []).includes(p.dataset.panel));
      };
      b.onkeydown = (event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === "Home" ? 0 : event.key === "End" ? tabButtons.length - 1
          : (index + (event.key === "ArrowRight" ? 1 : -1) + tabButtons.length) % tabButtons.length;
        tabButtons[next].focus(); tabButtons[next].click();
      };
    });
    document.querySelectorAll("[data-evidence]").forEach((b) => b.onclick = () => {
      document.querySelector('[data-tab="See bill"]').click();
      const ids = b.dataset.evidence.split(",");
      document.querySelectorAll(".bill-lines li").forEach((li) => li.classList.remove("highlight"));
      ids.forEach((id) => document.querySelector(`#bill-line-${id}`)?.classList.add("highlight"));
      const banner = document.querySelector("#evidence-banner");
      banner.hidden = false; banner.textContent = `Line ${ids.join(" & ")} ↓`;
      const panel = document.querySelector('[data-panel="Bill"]');
      const first = document.querySelector(`#bill-line-${ids[0]}`);
      const last = document.querySelector(`#bill-line-${ids[ids.length - 1]}`);
      if (panel && first && last) requestAnimationFrame(() => {
        const panelRect = panel.getBoundingClientRect();
        const firstTop = panel.scrollTop + first.getBoundingClientRect().top - panelRect.top;
        const lastBottom = panel.scrollTop + last.getBoundingClientRect().bottom - panelRect.top;
        const pairHeight = lastBottom - firstTop;
        const top = pairHeight <= panel.clientHeight
          ? firstTop - Math.max(12, (panel.clientHeight - pairHeight) / 2)
          : firstTop - 12;
        panel.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
      });
    });
    document.querySelectorAll(".term").forEach((b) => b.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      App.showTerm(b.dataset.term);
    });
    document.querySelectorAll("[data-savenote]").forEach((b) => b.onclick = () => {
      App.page.addNoteFlag({ target: b.dataset.savenote, note: document.querySelector(`[data-note="${b.dataset.savenote}"]`).value });
      App.page.draftGrievance();
    });
    document.querySelectorAll("[data-flag]").forEach((b) => b.onclick = () => { App.page.addNoteFlag({ target: b.dataset.flag, flag: true }); App.render(); });
    document.querySelectorAll("[data-define-chip]").forEach((b) => b.onclick = () => {
      const input = document.querySelector(`#define-${b.dataset.defineChip}`);
      input.value = b.dataset.label;
      input.dataset.category = b.dataset.category;
      document.querySelectorAll(`[data-define-chip="${b.dataset.defineChip}"]`).forEach((chip) => chip.classList.toggle("selected", chip === b));
      input.focus();
    });
    document.querySelectorAll("[data-define]").forEach((b) => b.onclick = () => {
      const id = b.dataset.define;
      const input = document.querySelector(`#define-${id}`);
      const text = input.value.trim();
      if (!text) return;
      App.page.addNoteFlag({ target: id, definition: text, category: input.dataset.category || "Miscellaneous" });
      App.state.activeTab = "See bill";
      App.withPageFlow(() => App.page.runAudit());
      App.page.draftGrievance();
    });
    document.querySelectorAll("[data-flagline]").forEach((b) => b.onclick = () => { App.page.addNoteFlag({ target: `line-${b.dataset.flagline}`, flag: true }); App.render(); });
    const editLetter = document.querySelector("#edit-letter-btn");
    if (editLetter) editLetter.onclick = () => {
      const approvalEl = document.querySelector("#grievance-approved");
      if (approvalEl) approvalEl.checked = false;
      const sendEl = document.querySelector("#send-btn"); if (sendEl) sendEl.disabled = true;
      document.querySelector("#grievance")?.focus();
    };
    const draft = document.querySelector("#draft-btn");
    if (draft) draft.onclick = () => App.page.draftGrievance();
    const approval = document.querySelector("#grievance-approved");
    const send = document.querySelector("#send-btn");
    const grievance = document.querySelector("#grievance");
    const hospitalEmail = document.querySelector("#hospital-email");
    const syncApproval = () => { if (send && approval) send.disabled = !approval.checked; };
    if (approval) approval.onchange = syncApproval;
    [grievance, hospitalEmail].forEach((field) => {
      if (field) field.oninput = () => { if (approval) approval.checked = false; syncApproval(); };
    });
    syncApproval();
    if (send) send.onclick = () => {
      App.state.grievance = grievance.value;
      const email = hospitalEmail.value;
      if (!approval?.checked) { alert("Approve the exact letter first."); return; }
      if (!confirm(`Open your mail app to ${email} with exactly this letter? The Bill Verdict does not send it.`)) return;
      const r = App.page.sendGrievance({ hospitalEmail: email });
      if (!r.ok) alert(r.reason); else window.location.href = r.mailto;
    };
  }

  static showTerm(key) {
    const t = TERMS[key];
    if (!t) return;
    const d = document.querySelector("#term-dialog");
    d.innerHTML = `<h3>${App.esc(t.title)}</h3><p><strong>What it means:</strong> ${App.esc(t.meaning)}</p>
      <p><strong>Why it is usually needed:</strong> ${App.esc(t.why)}</p><p><strong>Typical cost:</strong> ${App.esc(t.typical)}</p>
      <p><small>${App.esc(t.source)}</small></p><form method="dialog"><button>Close</button></form>`;
    d.showModal();
  }

  static setView(view) {
    document.body.dataset.view = view;
    document.querySelectorAll("[data-view-btn]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.viewBtn === view)));
  }

  // Per-bill question state: a fresh bill/sample must re-ask unclear lines,
  // consent and failure questions even without a page reload.
  static resetQuestionState() {
    const s = App.state;
    s.definitions = {}; s.notes = {}; s.flags = {}; s.dismissedQuestions = {};
    s.consentWaiting = false; s.consentReceipt = ""; s.policyDeclined = false;
    s.gateSeen = {}; s.gateTotal = 0; s.fallbackChosen = false; s.verdictReady = false; s.verdictShown = false; s.teamTranscript = "";
    s.agentOutcome = ""; s.deskStates = null; s.hospitalEmailOverride = "";
    s.grievance = ""; s.sentLog = []; s.consentLog = []; s.activeTab = "Review action";
  }

  // Team header/checklist back to waiting; chat feed cleared by caller.
  static resetTeamRoom() {
    if (typeof document === "undefined") return;
    document.querySelectorAll("[data-member]").forEach((el) => {
      el.dataset.state = "waiting";
      const av = el.querySelector(".team-avatar"); if (av) av.dataset.botState = "listening";
    });
    const managerAvatar = document.querySelector("#manager-head-avatar");
    if (managerAvatar) managerAvatar.dataset.botState = "listening";
    document.querySelectorAll("[data-check]").forEach((el) => {
      el.dataset.state = "waiting";
      el.textContent = `${teamMember(el.dataset.check).label} …`;
    });
  }

  static resetSession() {
    const s = App.state;
    s.workRun++; // invalidate any in-flight run's feed/timer
    App.resetQuestionState();
    s.billText = ""; s.claimMailsText = ""; s.claimMails = null; s.policy = null;
    s.audit = null; if (typeof window !== "undefined") window.__billVerdictAudit = null; try { sessionStorage.removeItem("billVerdictAudit"); } catch {} s.sourceLabel = ""; s.lastAgentContext = null;
    s.agentRunning = false; s.agentTurnEnded = false; s.suppressRender = false;
    s.gateActive = false; s.billFingerprint = ""; s.runStartedAt = 0; s.quotaExhausted = false; s.assistantMode = null;
    if (typeof document === "undefined") return;
    App.setVerdictRevealed(false);
    App.closeDocuments();
    document.body.classList.remove("agent-room-on", "questions-gate", "team-paused", "verdict-revealed", "documents-open");
    document.body.classList.add("assistant-hidden");
    const toggle = document.querySelector("#assistant-toggle");
    if (toggle) { toggle.hidden = false; toggle.setAttribute("aria-expanded", "false"); }
    const room = document.querySelector(".agent-room");
    if (room) room.hidden = true;
    const feed = document.querySelector("#team-chat-feed");
    if (feed) feed.innerHTML = "";
    const inlineQ = document.querySelector("#inline-question");
    if (inlineQ) inlineQ.innerHTML = "";
    const roomStatus = document.querySelector("#agent-room-status");
    if (roomStatus) roomStatus.textContent = "Starting…";
    const roomElapsed = document.querySelector("#agent-room-elapsed");
    if (roomElapsed) roomElapsed.textContent = "0s";
    App.resetTeamRoom();
    App.resetTeamIntro?.();
    const result = document.querySelector("#result");
    if (result) result.innerHTML = "";
    for (const sel of ["#bill-text", "#claim-mails", "#policy-json"]) {
      const el = document.querySelector(sel); if (el) el.value = "";
    }
    const prev = document.querySelector("#previous-claims"); if (prev) prev.value = "0";
    for (const sel of ["#bill-file", "#claim-mail-files"]) {
      const el = document.querySelector(sel); if (el) el.value = "";
    }
    const emailConsent = document.querySelector("#email-consent");
    if (emailConsent) emailConsent.checked = false;
    document.querySelectorAll(".sharpen, .advanced").forEach((d) => { d.open = false; });
    const ask = document.querySelector("#ns-input");
    if (ask) { ask.value = ""; ask.disabled = false; ask.placeholder = "Ask Manager…"; }
    const send = document.querySelector("#ns-send"); if (send) send.disabled = false;
    const fresh = document.querySelector("#ns-newchat");
    if (fresh) { fresh.disabled = false; fresh.click(); } // clears chat + consent receipts
    document.querySelectorAll("#ns-msgs .ns-consent").forEach((el) => { el.hidden = true; });
    window.dispatchEvent(new CustomEvent("billverdict:manager-state", { detail: { state: "listening" } }));
    const needsYou = document.querySelector("#needs-you");
    if (needsYou) needsYou.innerHTML = ""; // no stale grievance card after New bill
    App.renderNeedsYou();
  }

  // Landing team intro: network first; tap a bot and the whole team moves
  // to a side rail while the selected bot introduces itself large.
  // Static role copy only — no agent runs until a bill is uploaded.
  static initTeamIntro() {
    const members = [...document.querySelectorAll("[data-intro]")];
    const chips = [...document.querySelectorAll("[data-intro-q]")];
    const root = document.querySelector("#team-intro");
    const panel = document.querySelector("#intro-panel");
    const back = document.querySelector("#intro-back");
    if (!members.length || !root) return;
    let current = "front";
    const speak = (key, topic = "intro") => {
      current = key;
      root.dataset.mode = "intro";
      if (panel) panel.hidden = false;
      if (back) back.hidden = false;
      const member = TEAM.find((m) => m.key === key) || TEAM[0];
      members.forEach((b) => {
        b.setAttribute("aria-pressed", String(b.dataset.intro === key));
        const av = b.querySelector(".team-avatar");
        if (av) av.dataset.botState = "listening";
      });
      const stage = document.querySelector("#team-stage");
      if (stage) stage.dataset.selected = key;
      chips.forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.introQ === topic)));
      const avatar = document.querySelector("#intro-avatar");
      if (avatar) {
        avatar.dataset.key = key; avatar.innerHTML = botAvatar(key);
        avatar.setAttribute("aria-label", `${member.desk} bot avatar`);
        avatar.dataset.botState = "talking";
        avatar.classList.remove("intro-hero-pop"); void avatar.offsetWidth;
        avatar.classList.add("intro-hero-pop");
        clearTimeout(App._introTalkTimer);
        App._introTalkTimer = setTimeout(() => { avatar.dataset.botState = "listening"; }, 3200);
      }
      const speaker = document.querySelector("#intro-speaker");
      if (speaker) speaker.textContent = member.name;
      const role = document.querySelector("#intro-speaker-role");
      if (role) role.textContent = member.role;
      const text = document.querySelector("#intro-text");
      if (text) {
        text.textContent = TEAM_INTRO[key][topic];
        text.classList.remove("intro-pop"); void text.offsetWidth;
        text.classList.add("intro-pop");
      }
    };
    const exitIntro = () => {
      current = "front";
      root.dataset.mode = "network";
      if (panel) panel.hidden = true;
      if (back) back.hidden = true;
      members.forEach((b) => b.setAttribute("aria-pressed", "false"));
      chips.forEach((c) => c.setAttribute("aria-pressed", "false"));
      const stage = document.querySelector("#team-stage");
      if (stage) stage.dataset.selected = "front"; // no stale blue connector after Back/New bill
      clearTimeout(App._introTalkTimer);
    };
    members.forEach((b) => b.addEventListener("click", () => speak(b.dataset.intro)));
    chips.forEach((c) => c.addEventListener("click", () => speak(current, c.dataset.introQ)));
    back?.addEventListener("click", exitIntro);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && root.dataset.mode === "intro") exitIntro();
    });
    App.resetTeamIntro = exitIntro;
    exitIntro();
  }

  static hydrateBotAvatars() {
    document.querySelectorAll(".team-avatar[data-key]").forEach((el) => {
      const status = el.querySelector("i")?.outerHTML || "";
      el.innerHTML = botAvatar(el.dataset.key) + status;
    });
  }

  static init() {
    if (App._initialized) return;
    App._initialized = true;
    App.hydrateBotAvatars();
    requestAnimationFrame(() => document.body.classList.remove("booting")); // no old-layout flash
    App.initTeamIntro();
    App.initManagerChips();
    App.initManagerTagging();
    document.querySelector("#landing-chat")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const landing = document.querySelector("#landing-chat-input");
      const text = landing?.value.trim(); if (!text) return;
      const input = document.querySelector("#ns-input");
      const send = document.querySelector("#ns-send");
      if (input && send) { input.value = text; landing.value = ""; document.body.classList.remove("assistant-hidden"); send.click(); }
    });
    App.initManagerState();
    App.renderNeedsYou();
    document.querySelectorAll("[data-view-btn]").forEach((b) => b.onclick = () => App.setView(b.dataset.viewBtn));
    document.querySelector(".brand")?.addEventListener("click", (e) => { e.preventDefault(); App.resetSession(); App.setView("check"); });
    const roadmap = document.querySelector("#roadmap-dialog");
    document.querySelector("#roadmap-btn")?.addEventListener("click", () => roadmap?.showModal());
    if (window.matchMedia("(max-width: 1020px) and (min-width: 821px)").matches) document.body.classList.add("assistant-hidden");
    const assistantToggle = document.querySelector("#assistant-toggle");
    const syncAssistantToggle = () => assistantToggle?.setAttribute("aria-expanded", String(!document.body.classList.contains("assistant-hidden")));
    assistantToggle?.addEventListener("click", () => {
      if (document.body.classList.contains("verdict-revealed")) { document.querySelector(".verdict-chat")?.scrollIntoView({block:"start"}); document.querySelector(".verdict-chat .team-composer input")?.focus(); return; }
      if (window.matchMedia("(max-width: 820px)").matches) App.setView("assistant");
      else { document.body.classList.toggle("assistant-hidden"); syncAssistantToggle(); }
    });
    document.querySelector("#assistant-close")?.addEventListener("click", () => {
      if (window.matchMedia("(max-width: 820px)").matches) App.setView("check");
      else { document.body.classList.add("assistant-hidden"); syncAssistantToggle(); }
    });
    const billBox = document.querySelector("#bill-text");
    const billStatus = document.querySelector("#bill-status");
    const setBillStatus = (text) => { if (billStatus) billStatus.textContent = text; };

    const runFromPage = async ({ silent = false, mode = "bill", sample = false, fresh = false } = {}) => {
      App.closeDocuments();
      let policy = null;
      const raw = document.querySelector("#policy-json").value.trim();
      if (raw) {
        try { policy = JSON.parse(raw); }
        catch {
          if (!silent) alert("Policy JSON is not valid. Fix it or clear it; the bill verdict still works without policy.");
          return false;
        }
      }
      const claimMailsText = document.querySelector("#claim-mails")?.value || "";
      const claimMails = claimMailsText ? parseClaimMails(claimMailsText) : null;
      if (claimMails?.claims.length) {
        policy = policy || {};
        policy.previousClaimsTotal = claimMails.previousClaimsTotal;
        policy.previousClaimsDeclared = true;
        policy.previousClaimsSource = "claim-mails";
        policy.claimMails = claimMails.claims;
        policy.claimMailsIgnored = claimMails.ignored;
        document.querySelector("#previous-claims").value = claimMails.previousClaimsTotal;
      } else {
        const prev = Number(document.querySelector("#previous-claims").value || 0);
        if (policy && prev) { policy.previousClaimsTotal = prev; policy.previousClaimsDeclared = true; }
      }
      const hasPolicy = !!(policy && (policy.sumInsured || policy.roomRentLimitPerDay || policy.coPayPercent !== undefined));
      const fingerprint = `${billBox.value.length}:${billBox.value.slice(0, 120)}:${billBox.value.slice(-120)}`;
      if (mode !== "claim-mails" && (fresh || (App.state.billFingerprint && fingerprint !== App.state.billFingerprint))) {
        App.resetQuestionState();
      }
      if (mode !== "claim-mails") App.state.billFingerprint = fingerprint;
      const parsed = App.withPageFlow(() => App.page.parseBill({ billText: billBox.value, claimMailsText, policy }));
      if (!parsed.ok) {
        if (!silent) alert(parsed.reason);
        return false;
      }
      // Compute first (exact code maths + fallback), then run ONE real agent
      // turn; desk cards follow its stream events before verdict reveal.
      const audit = computeAudit(parseBill(App.state.billText), App.state.policy || {}, App.state.definitions);
      App.state.audit = audit;
      window.__billVerdictAudit = audit; // Manager chips bind to this verdict
      App.state.grievance = draftGrievance(audit, Object.values(App.state.notes));
      App.state.sourceLabel = sample ? "Sample" : "";
      App.state.version += 2;
      setBillStatus(mode === "claim-mails" ? "Claim Desk rescanning mails…" : "Real agents working…");
      await App.runRealAgents(audit, { mode, sample, hasPolicy });
      App.state.animateVerdict = false;
      App.maybeReveal();
      return true;
    };

    document.querySelector("#room-sample-btn")?.addEventListener("click", () => document.querySelector("#sample-btn")?.click());
    document.querySelector("#top-new-bill-btn")?.addEventListener("click", () => document.querySelector("#new-bill-btn")?.click());
    document.querySelector("#close-documents-btn")?.addEventListener("click", () => App.closeDocuments());
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && document.body.classList.contains("documents-open")) App.closeDocuments();
    });
    document.querySelector("#new-bill-btn")?.addEventListener("click", () => {
      App.resetSession();
      setBillStatus("PDF stays in your browser.");
      App.setView("check");
    });
    document.querySelector("#sample-btn").onclick = async () => {
      App.resetQuestionState(); // no stale grievance/approval card on a fresh sample
      App.state.gateActive = true;
      App.renderNeedsYou();
      setBillStatus("Fetching sample bill + claim mails…");
      const [billText, claimText] = await Promise.all([
        fetch("./sample-realistic-bill.txt").then((r) => r.text()),
        fetch("./sample-claim-mails.txt").then((r) => r.text()),
      ]);
      billBox.value = billText;
      const claimBox = document.querySelector("#claim-mails");
      if (claimBox) claimBox.value = claimText;
      const policy = parsePolicy(`${billText}\n${claimText}`);
      document.querySelector("#policy-json").value = JSON.stringify(policy, null, 2);
      document.querySelector("#previous-claims").value = policy.previousClaimsTotal || 0;
      App.state.activeTab = "Review action";
      if (await runFromPage({ sample: true, fresh: true })) setBillStatus("Team done — tap Show verdict in the chat.");
    };

    document.querySelector("#bill-file").onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        setBillStatus(`Reading ${f.name}…`);
        if (/\.pdf$/i.test(f.name) || f.type === "application/pdf") {
          const { extractPdfText } = await import("./pdf-text.js");
          billBox.value = await extractPdfText(f);
        } else {
          billBox.value = await f.text();
        }
        const policy = parsePolicy(billBox.value);
        if (Object.keys(policy).length) {
          document.querySelector("#policy-json").value = JSON.stringify(policy, null, 2);
          if (policy.previousClaimsTotal) document.querySelector("#previous-claims").value = policy.previousClaimsTotal;
        }
        if (await runFromPage({ fresh: true })) setBillStatus("Team done — tap Show verdict in the chat.");
        else setBillStatus("Tap Update verdict.");
      } catch (error) {
        billBox.value = "";
        setBillStatus("This bill could not be read.");
        alert(error?.message || "This file could not be read. Paste the bill text instead.");
      }
    };

    const claimMailFiles = document.querySelector("#claim-mail-files");
    if (claimMailFiles) claimMailFiles.onchange = async (e) => {
      const files = [...e.target.files];
      if (!files.length) return;
      try {
        const texts = [];
        for (const f of files) texts.push(await f.text());
        const claimBox = document.querySelector("#claim-mails");
        claimBox.value = texts.join("\n\n");
        const claimMails = parseClaimMails(claimBox.value);
        if (claimMails.claims.length) {
          document.querySelector("#previous-claims").value = claimMails.previousClaimsTotal;
          const policyBox = document.querySelector("#policy-json");
          let policy = {};
          try { policy = policyBox.value.trim() ? JSON.parse(policyBox.value) : {}; } catch { policy = {}; }
          policy.previousClaimsTotal = claimMails.previousClaimsTotal;
          policy.previousClaimsDeclared = true;
          policy.previousClaimsSource = "claim-mails";
          policy.claimMails = claimMails.claims;
          policy.claimMailsIgnored = claimMails.ignored;
          policyBox.value = JSON.stringify(policy, null, 2);
        }
        if (billBox.value.trim().length >= 20) {
          if (await runFromPage({ silent: true, mode: "claim-mails" })) setBillStatus("Verdict updated.");
        } else {
          setBillStatus(`${files.length} mail(s) scanned · ${claimMails.claims.length} paid · ${claimMails.ignored.length} ignored. Upload bill.`);
        }
      } catch {
        alert("These claim mail files could not be read. Paste the claim settlement emails instead.");
      }
    };

    document.querySelector("#run-btn").onclick = async () => { if (await runFromPage()) setBillStatus("Team done — tap Show verdict in the chat."); };
  }
}

if (typeof document !== "undefined") App.init();
