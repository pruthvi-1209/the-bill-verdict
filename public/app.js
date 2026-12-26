// The Bill Verdict page logic. Manual flow works without any model: bill in, verdict out.
// The agent runtime calls these same operations through site-actions.js.
import { parseBill, parsePolicy, parseClaimMails, computeAudit, draftGrievance, TERMS, findTerms } from "./audit.js";

const SAMPLE_POLICY = { sumInsured: 500000, roomRentLimitPerDay: 5000, coPayPercent: 10, consumablesCovered: false };

export class App {
  static state = {
    version: 0, billText: "", claimMailsText: "", claimMails: null, policy: null, definitions: {}, notes: {}, flags: {},
    audit: null, grievance: "", sentLog: [], consentLog: [], activeTab: "Findings",
    workRun: 0, animateVerdict: false, sourceLabel: "",
  };

  static page = {
    getState() {
      const s = App.state;
      return {
        version: s.version, hasBill: !!s.billText, hasPolicy: !!s.policy, claimMails: s.claimMails,
        audit: s.audit ? {
          computedTotal: s.audit.computedTotal, statedTotal: s.audit.statedTotal,
          questionable: s.audit.questionable, confidence: s.audit.confidence,
          findings: s.audit.findings, categories: s.audit.categories,
          insurance: s.audit.insurance, documents: s.audit.documents,
          hospitalEmail: s.audit.hospitalEmail, savings: s.audit.savings,
        } : null,
        notes: s.notes, flags: s.flags, grievanceReady: !!s.grievance,
        sampleData: true,
      };
    },
    parseBill(args = {}) {
      const text = String(args.billText || "").trim();
      if (text.length < 20) return { ok: false, reason: "Paste the hospital bill text first, or use the sample bill." };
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
      return { ok: true, version: App.state.version, lineCount: parsed.lines.length, statedTotal: parsed.statedTotal, hospitalEmail: parsed.hospitalEmail, policy: App.state.policy, claimMails: App.state.claimMails, unclearLines: parsed.lines.filter((l) => l.unclear) };
    },
    runAudit() {
      if (!App.state.billText) return { ok: false, reason: "No bill yet. Paste a bill or load the sample bill first." };
      const audit = computeAudit(parseBill(App.state.billText), App.state.policy || {}, App.state.definitions);
      App.state.audit = audit;
      App.state.version++;
      if (typeof document !== "undefined") App.render();
      return { ok: true, version: App.state.version, ...App.page.getState().audit };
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
      if (typeof document !== "undefined") App.render();
      return { ok: true, version: App.state.version, draft: App.state.grievance, hospitalEmail: App.state.audit.hospitalEmail };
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
        key: "bill", name: "Bill Desk", initial: "B",
        action: `Reading ${a.lines.length} bill lines…`,
        result: `${a.lines.length} lines · ${App.inr(a.computedTotal)} · ${q.length} to question (${App.inr(a.questionable)})`,
        chips: billChips.length ? billChips : ["No questionable lines"],
      },
      {
        key: "policy", name: "Policy Desk", initial: "P",
        action: hasPolicy ? "Checking policy terms…" : "Looking for policy…",
        result: hasPolicy
          ? `Cover ${App.inr(p.sumInsured)} · room ${App.inr(p.roomRentLimitPerDay)}/day · co-pay ${p.coPayPercent}%`
          : "No policy yet — using sample terms, confidence lower",
        chips: hasPolicy
          ? [`Remaining cover ${App.inr(a.insurance.remainingSumInsured)}`, previous ? `Previous claims ${App.inr(previous)}` : "No previous claims supplied", p.consumablesCovered ? "Consumables covered" : "Consumables not covered"]
          : ["Add policy to sharpen"],
      },
      {
        key: "claim", name: "Claim Desk", initial: "C",
        action: mailOutcomes.length ? `Scanning ${mailOutcomes.length} claim mails…` : "Checking claim readiness…",
        result: mailOutcomes.length
          ? `${claimMails.length} paid (${App.inr(previous)}) · ${ignored.length} ignored · payout capped ${App.inr(a.insurance.expectedPayout)}`
          : `Payout ${App.inr(a.insurance.expectedPayout)} · ${docsHave}/${a.documents.length} documents ready`,
        chips: mailOutcomes.length ? [`Remaining cover ${App.inr(a.insurance.remainingSumInsured)}`] : (deductions.length ? deductions : ["No deductions found"]),
        substeps: mailOutcomes,
      },
      {
        key: "rights", name: "Rights Desk", initial: "R",
        action: "Preparing your action…",
        result: q.length
          ? `Grievance drafted for ${q.length} charge(s) · ${a.hospitalEmail ? a.hospitalEmail : "hospital email needed from you"}`
          : "No grievance needed · escalation route ready",
        chips: ["You approve before anything sends", "Hospital → Insurer → IRDAI → Ombudsman"],
      },
    ];
  }

  static async showDeskWork(a, context = {}) {
    const out = document.querySelector("#result");
    if (!out) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const run = ++App.state.workRun;
    let desks = App.deskWork(a, context);
    if (context.mode === "claim-mails") desks = [desks[2], desks[1], desks[0], desks[3]];
    const title = context.mode === "claim-mails" ? "Rescanning claim mails"
      : context.sample ? "Desks at work · Sample" : "Desks at work";
    out.innerHTML = `
    <div class="work-shell" role="status" aria-label="Agents working">
      <div class="work-head"><div><p class="work-eyebrow">${App.esc(title)}</p>
      <h2>${context.mode === "claim-mails" ? "Claim Desk is rescanning." : "Four desks. One verdict."}</h2></div>
      <button type="button" id="work-skip" class="text-link">Skip ›</button></div>
      <div class="work-desks">
        ${desks.map((d) => `<article class="work-desk" data-desk="${d.key}" data-state="waiting">
          <span class="work-avatar" aria-hidden="true">${d.initial}</span>
          <div class="work-desk-main">
            <div class="work-desk-top"><strong>${d.name}</strong><span class="work-status">Waiting</span></div>
            <p class="work-action">${App.esc(d.action)}</p>
            <div class="work-progress"><i></i></div>
            <div class="work-substeps"></div>
            <p class="work-result" hidden></p>
            <div class="work-chips"></div>
          </div>
        </article>`).join("")}
      </div>
      <ol class="work-feed" aria-live="polite"></ol>
    </div>`;
    if (window.matchMedia("(max-width: 820px)").matches) App.setView("verdict");

    let skipped = false;
    out.querySelector("#work-skip")?.addEventListener("click", () => { skipped = true; });
    const wait = async (ms) => {
      const end = Date.now() + ms;
      while (!skipped && run === App.state.workRun && Date.now() < end) {
        await new Promise((r) => setTimeout(r, Math.min(50, end - Date.now())));
      }
    };
    const feed = out.querySelector(".work-feed");
    const durations = { bill: 650, policy: 550, claim: 500, rights: 500 };

    for (const desk of desks) {
      if (run !== App.state.workRun) return;
      const card = out.querySelector(`[data-desk="${desk.key}"]`);
      const status = card.querySelector(".work-status");
      card.dataset.state = "working";
      status.textContent = "Working";
      if (desk.substeps?.length) {
        const box = card.querySelector(".work-substeps");
        for (const step of desk.substeps) {
          await wait(210);
          if (run !== App.state.workRun) return;
          const row = document.createElement("p");
          row.className = `work-mail ${step.ok ? "ok" : "ignored"}`;
          row.textContent = `${step.ok ? "✓" : "—"} ${step.label}`;
          box.appendChild(row);
        }
        await wait(240);
      } else {
        await wait(durations[desk.key] || 550);
      }
      if (run !== App.state.workRun) return;
      card.dataset.state = "done";
      status.textContent = "Done ✓";
      const result = card.querySelector(".work-result");
      result.textContent = desk.result;
      result.hidden = false;
      card.querySelector(".work-chips").innerHTML = desk.chips.map((c) => `<span>${App.esc(c)}</span>`).join("");
      const item = document.createElement("li");
      item.innerHTML = `<strong>${App.esc(desk.name)}</strong> ${App.esc(desk.result)}`;
      feed.appendChild(item);
      feed.scrollTop = feed.scrollHeight;
    }
    await wait(320);
  }

  static animateCounts() {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    document.querySelectorAll("[data-count]").forEach((el) => {
      const target = Number(el.dataset.count || 0);
      const start = performance.now();
      const tick = (now) => {
        const t = Math.min(1, (now - start) / 650);
        el.textContent = App.inr(target * (1 - Math.pow(1 - t, 3)));
        if (t < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }

  static render(mailto) {
    const a = App.state.audit;
    const out = document.querySelector("#result");
    if (!a || !out) return;
    const conf = a.confidence;
    const tabs = ["Findings", "Bill", "Insurance", "Claim", "Action"];
    if (!tabs.includes(App.state.activeTab)) App.state.activeTab = "Findings";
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

    out.innerHTML = `
    <div class="verdict-shell" role="region" aria-label="The Bill Verdict result">
      <div class="verdict-hero">
        <div class="card-top"><span>${a.questionable ? "Question before you pay" : "All clear"}</span><span class="confidence-chip">${App.state.sourceLabel ? `${App.esc(App.state.sourceLabel)} · ` : ""}${conf}% confidence</span></div>
        <p class="card-label">Questionable</p>
        <p class="card-hero-number ${a.questionable ? "bad" : "good"}" data-count="${a.questionable}">${App.inr(a.questionable)}</p>
        <div class="card-stats">
          <div><span>Insurance may pay</span><strong data-count="${a.insurance.expectedPayout}">${App.inr(a.insurance.expectedPayout)}</strong></div>
          <div><span>From your pocket</span><strong data-count="${a.insurance.pocket}">${App.inr(a.insurance.pocket)}</strong></div>
          <div><span>Total bill</span><strong data-count="${a.computedTotal}">${App.inr(a.computedTotal)}</strong></div>
        </div>
        <div class="card-desks"><span>Bill ✓</span><span>Policy ${previousClaims ? "✓" : "·"}</span><span>Claim ✓</span><span>Rights ${App.state.grievance ? "✓" : "·"}</span><span class="desk-note">${questionableCount} to question · ${documentsHave}/${a.documents.length} docs</span></div>
        ${(a.advanceReceived || a.preauthorisedAmount || a.netPayable) ? `<p class="hero-foot">${[a.advanceReceived ? `Advance ${App.inr(a.advanceReceived)}` : "", a.preauthorisedAmount ? `Pre-approved ${App.inr(a.preauthorisedAmount)}` : "", a.netPayable ? `Net on bill ${App.inr(a.netPayable)}` : ""].filter(Boolean).join(" · ")}</p>` : ""}
      </div>

      <div class="tabs" role="tablist" aria-label="Verdict sections">
        ${tabs.map((t) => `<button role="tab" data-tab="${t}" aria-selected="${t === activeTab}">${t}</button>`).join("")}
      </div>

      <section class="tab-panel" tabindex="0" data-panel="Findings" ${activeTab === "Findings" ? "" : "hidden"}>
        <div class="section-head"><h3>Question these</h3><span class="section-badge">${App.inr(a.questionable)}</span></div>
        ${a.findings.map((f, index) => `<details class="finding ${f.verdict.replace(" ", "-")}" id="finding-${f.id}">
          <summary><span><strong>${App.termLinks(f.title)}</strong><small>Bill line ${f.lineIds.join(" & ")}</small></span><span class="finding-amount">${f.amount ? App.inr(f.amount) : "—"}<em class="pill">${f.verdict}</em></span></summary>
          <div class="finding-body"><p>${App.esc(f.why)}</p>
          <button class="text-link" data-evidence="${f.lineIds.join(",")}">See line ${f.lineIds.join(" & ")} ›</button>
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

      <section class="tab-panel" tabindex="0" data-panel="Bill" ${activeTab === "Bill" ? "" : "hidden"}>
        <div class="section-head"><h3>Bill</h3><span class="section-badge">${a.lines.length} lines</span></div>
        <p id="evidence-banner" class="evidence-banner" hidden></p>
        <ol class="bill-lines">${a.lines.map((l) => `<li id="bill-line-${l.id}" class="${l.unclear ? "unclear" : ""}">
          <span class="line-main"><small>Line ${l.id} · ${App.esc(l.category)}</small><strong>${App.termLinks(l.label)}</strong>${l.userDefinition ? `<em>You defined: ${App.esc(l.userDefinition)}</em>` : ""}</span>
          <strong class="line-amount">${App.inr(l.amount)}</strong>
          ${l.unclear ? `<div class="define"><p><strong>What is this?</strong> We won’t guess.</p>
            <div class="chip-row" aria-label="Quick definitions">
              ${[["Pharmacy item", "Pharmacy"], ["Doctor charge", "Doctor charges"], ["Lab test", "Lab & diagnostics"], ["Consumable", "Consumables"], ["Room / nursing", "Nursing"]].map(([label, category]) => `<button type="button" data-define-chip="${l.id}" data-category="${category}" data-label="${label}">${label}</button>`).join("")}
            </div>
            <input id="define-${l.id}" placeholder="Your words" aria-label="Define unclear line">
            <div class="row"><button data-define="${l.id}">Save</button>
            <button data-flagline="${l.id}">Not mine — flag</button></div></div>` : App.noteFlag(`line-${l.id}`)}
        </li>`).join("")}</ol>
      </section>

      <section class="tab-panel" tabindex="0" data-panel="Insurance" ${activeTab === "Insurance" ? "" : "hidden"}>
        <div class="section-head"><h3>Insurance</h3><span class="section-badge">${App.inr(a.insurance.expectedPayout)}</span></div>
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
          ${ignoredMails.length ? `<details class="ignored-mails"><summary>Ignored ${ignoredMails.length} mail(s) — duplicate / rejected / pre-authorisation</summary><ul>${ignoredMails.map((m) => `<li><strong>${App.esc(m.id || "Mail")}</strong> — ${App.esc(m.reason)}<br><small>${App.esc(m.subject || "")}</small></li>`).join("")}</ul></details>` : ""}` : `<p class="muted">+ Add claim mails to sharpen this.</p>`}
        <p class="muted small">Policy Desk asks consent before contact.</p>
      </section>

      <section class="tab-panel" tabindex="0" data-panel="Claim" ${activeTab === "Claim" ? "" : "hidden"}>
        <div class="section-head"><h3>Claim</h3><span class="section-badge">${documentsHave}/${a.documents.length} ready</span></div>
        
        <div class="document-list">${a.documents.map((d, i) => `<article class="document ${d.status}">
          <span class="doc-status">${d.status === "have" ? "✓" : "○"}</span>
          <div><strong>${App.esc(d.name)}</strong>${App.noteFlag(`document-${i + 1}`)}</div>
          <em>${d.status}</em></article>`).join("")}</div>
        <h3 class="fold-h">Words, simply</h3>
        <div class="glossary-grid">${glossaryKeys.map((key) => `<button type="button" class="glossary-card term" data-term="${key}"><strong>${App.esc(TERMS[key].title)}</strong><span>›</span></button>`).join("")}</div>
      </section>

      <section class="tab-panel" tabindex="0" data-panel="Action" ${activeTab === "Action" ? "" : "hidden"}>
        <div class="section-head"><h3>Action</h3><span class="section-badge">You approve first</span></div>
        <details class="fold"><summary>Your notes & flags (${auditTrail.length})</summary>
        ${auditTrail.length ? `<ul class="audit-trail">${auditTrail.map((item) => `<li><strong>${App.esc(item.kind)}</strong><span>${App.esc(item.target)}</span><p>${App.esc(item.text)}</p></li>`).join("")}</ul>` : `<p class="muted">None yet.</p>`}</details>
        <h3 class="fold-h">Grievance</h3>
        <label>Hospital email <input id="hospital-email" type="email" value="${App.esc(a.hospitalEmail || "")}"></label>
        <textarea id="grievance" rows="9">${App.esc(App.state.grievance || "")}</textarea>
        <label class="approval-check"><input type="checkbox" id="grievance-approved"> I approve this exact letter.</label>
        <div class="row"><button id="draft-btn">Redraft</button>
        <button id="send-btn" class="cta" disabled>Open my mail app</button></div>
        ${mailto ? `<p><a href="${mailto}">Open draft ›</a></p>` : ""}
        <details class="fold"><summary>If they don’t fix it</summary>
        <ol class="escalation"><li><strong>1 Hospital</strong></li><li><strong>2 Insurer</strong></li><li><strong>3 IRDAI Bima Bharosa</strong></li><li><strong>4 Ombudsman</strong></li></ol>
        </details><details class="fold"><summary>Privacy receipt</summary>
        <ul class="privacy-receipt">
          <li>Bill parsing, claim-mail parsing and maths ran in your browser.</li>
          <li>Assistant messages go to the model provider you choose, or the site default free-model proxy.</li>
          <li>Policy Desk peer: only after consent; private context fields named in the network file only.</li>
          <li>Notes: ${Object.keys(App.state.notes).length}, flags: ${Object.keys(App.state.flags).length}, definitions: ${Object.keys(App.state.definitions).length}. Sent log: ${App.state.sentLog.length} mail draft(s), no silent sending.</li>
        </ul></details>
      </section>
    </div>`;
    if (window.matchMedia("(max-width: 820px)").matches) App.setView("verdict");
    App.wireResult();
    if (App.state.animateVerdict) { App.state.animateVerdict = false; App.animateCounts(); }
  }

  static noteFlag(target) {
    const note = App.state.notes[target] || "";
    const flagged = App.state.flags[target];
    return `<span class="noteflag"><input data-note="${target}" placeholder="Note" value="${App.esc(note)}" aria-label="Note for ${target}">
      <button data-savenote="${target}">Save</button>
      <button data-flag="${target}" aria-pressed="${!!flagged}">${flagged ? "⚑ Flagged" : "⚑ Flag"}</button></span>`;
  }

  static wireResult() {
    const tabButtons = [...document.querySelectorAll("[data-tab]")];
    tabButtons.forEach((b, index) => {
      b.onclick = () => {
        App.state.activeTab = b.dataset.tab;
        tabButtons.forEach((x) => x.setAttribute("aria-selected", x === b));
        document.querySelectorAll("[data-panel]").forEach((p) => p.hidden = p.dataset.panel !== b.dataset.tab);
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
      document.querySelector('[data-tab="Bill"]').click();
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
      App.state.activeTab = "Bill";
      App.page.runAudit();
      App.page.draftGrievance();
    });
    document.querySelectorAll("[data-flagline]").forEach((b) => b.onclick = () => { App.page.addNoteFlag({ target: `line-${b.dataset.flagline}`, flag: true }); App.render(); });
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

  static init() {
    document.querySelectorAll("[data-view-btn]").forEach((b) => b.onclick = () => App.setView(b.dataset.viewBtn));
    const roadmap = document.querySelector("#roadmap-dialog");
    document.querySelector("#roadmap-btn")?.addEventListener("click", () => roadmap?.showModal());
    if (window.matchMedia("(max-width: 1020px) and (min-width: 821px)").matches) document.body.classList.add("assistant-hidden");
    const assistantToggle = document.querySelector("#assistant-toggle");
    const syncAssistantToggle = () => assistantToggle?.setAttribute("aria-expanded", String(!document.body.classList.contains("assistant-hidden")));
    assistantToggle?.addEventListener("click", () => {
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

    const runFromPage = async ({ silent = false, mode = "bill", sample = false } = {}) => {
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
      const parsed = App.page.parseBill({ billText: billBox.value, claimMailsText, policy });
      if (!parsed.ok) {
        if (!silent) alert(parsed.reason);
        return false;
      }
      // Compute first (exact code maths), then reveal desk-by-desk with the
      // real intermediate results before the verdict hero appears.
      const audit = computeAudit(parseBill(App.state.billText), App.state.policy || {}, App.state.definitions);
      App.state.audit = audit;
      App.state.grievance = draftGrievance(audit, Object.values(App.state.notes));
      App.state.sourceLabel = sample ? "Sample" : "";
      App.state.version += 2;
      setBillStatus(mode === "claim-mails" ? "Claim Desk rescanning mails…" : "Desks working…");
      await App.showDeskWork(audit, { mode, sample, hasPolicy });
      App.state.animateVerdict = false;
      App.render();
      return true;
    };

    document.querySelector("#sample-btn").onclick = async () => {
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
      App.state.activeTab = "Findings";
      if (await runFromPage({ sample: true })) setBillStatus("Sample verdict ready.");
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
        if (await runFromPage()) setBillStatus("Verdict ready.");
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

    document.querySelector("#run-btn").onclick = async () => { if (await runFromPage()) setBillStatus("Verdict ready."); };
  }
}

if (typeof document !== "undefined") App.init();
