// The Bill Verdict page logic. Manual flow works without any model: bill in, verdict out.
// The agent runtime calls these same operations through site-actions.js.
import { parseBill, parsePolicy, parseClaimMails, computeAudit, draftGrievance, TERMS, findTerms } from "./audit.js";

const SAMPLE_POLICY = { sumInsured: 500000, roomRentLimitPerDay: 5000, coPayPercent: 10, consumablesCovered: false };

export class App {
  static state = {
    version: 0, billText: "", claimMailsText: "", claimMails: null, policy: null, definitions: {}, notes: {}, flags: {},
    audit: null, grievance: "", sentLog: [], consentLog: [], activeTab: "Findings",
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

  static render(mailto) {
    const a = App.state.audit;
    const out = document.querySelector("#result");
    if (!a || !out) return;
    const conf = a.confidence;
    const tabs = ["Findings", "Your bill", "Insurance", "Claim & words", "Action"];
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
    const deskCards = [
      {
        name: "Bill Desk", status: "Done", icon: "▦",
        headline: `${a.lines.length} bill lines checked`,
        detail: questionableCount ? `${questionableCount} questionable finding(s) worth ${App.inr(a.questionable)}.` : "No questionable charges found.",
      },
      {
        name: "Policy Desk", status: previousClaims ? "Done" : "Needs claims", icon: "◈",
        headline: `${App.inr(a.insurance.remainingSumInsured)} cover remaining`,
        detail: previousClaims ? `Previous paid claims ${App.inr(previousClaims)}${claimMails.length ? ` read from ${claimMails.length} claim mail(s)` : ""}.` : "Add policy / claim mails to validate remaining cover.",
      },
      {
        name: "Claim Desk", status: "Done", icon: "✓",
        headline: `${App.inr(a.insurance.expectedPayout)} expected payout`,
        detail: `${documentsHave}/${a.documents.length} claim documents ready. Estimate, not a guarantee.`,
      },
      {
        name: "Rights Desk", status: App.state.grievance ? "Ready" : "Draft next", icon: "⚖",
        headline: a.hospitalEmail ? "Grievance route ready" : "Hospital email needed",
        detail: a.hospitalEmail ? `Draft can go to ${a.hospitalEmail} only after your exact approval.` : "We never guess the hospital email; add it in Action.",
      },
    ];

    out.innerHTML = `
    <div class="verdict-shell" role="region" aria-label="The Bill Verdict result">
      <div class="verdict-head">
        <div>
          <p class="verdict-kicker">The Bill Verdict · synthetic/sample data labelled</p>
          <h3>${a.questionable ? "Do not pay blindly — question these charges first." : "No questionable charges found in this bill."}</h3>
          <p>Four desks checked the bill, policy, claim readiness and your escalation route. Code decided every number; evidence links back to exact bill lines.</p>
        </div>
        <div class="verdict-stamp" aria-label="Verdict stamp"><span>VERDICT</span><strong>${a.questionable ? "QUESTION" : "CLEAR"}</strong><small>${conf}% confidence</small></div>
      </div>

      <div class="desk-grid" aria-label="Four desk status">
        ${deskCards.map((d) => `<article class="desk-card">
          <div class="desk-top"><span class="desk-icon" aria-hidden="true">${d.icon}</span><strong>${d.name}</strong><span class="status-pill">${d.status}</span></div>
          <h4>${App.esc(d.headline)}</h4><p>${App.esc(d.detail)}</p>
        </article>`).join("")}
      </div>

      <div class="verdict" aria-label="Verdict summary">
        <div class="metric"><span>Total bill (lines)</span><strong>${App.inr(a.computedTotal)}</strong><small>${a.statedTotal !== null && a.statedTotal !== undefined ? `Bill states ${App.inr(a.statedTotal)}` : "No stated total found"}</small></div>
        <div class="metric danger"><span>Questionable</span><strong class="bad">${App.inr(a.questionable)}</strong><small>${questionableCount} finding(s) to question</small></div>
        <div class="metric good-card"><span>Expected insurance payout</span><strong class="good">${App.inr(a.insurance.expectedPayout)}</strong><small>Capped by remaining cover ${App.inr(a.insurance.remainingSumInsured)}</small></div>
        <div class="metric"><span>You may pay from pocket</span><strong>${App.inr(a.insurance.pocket)}</strong><small>Room limit, co-pay and excluded items. Estimate only.</small></div>
        <div class="confidence metric"><span>Confidence ${conf}%</span><div class="confidence-bar" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${conf}"><i style="width:${conf}%"></i></div><small>${a.undefinedAmount ? `${App.inr(a.undefinedAmount)} is still undefined, so confidence is lower. ` : ""}Policy + claim mails sharpen the verdict.</small></div>
      </div>
      ${(a.advanceReceived || a.preauthorisedAmount || a.netPayable) ? `<div class="bill-summary-strip">
        ${a.advanceReceived ? `<span>Advance received <strong>${App.inr(a.advanceReceived)}</strong></span>` : ""}
        ${a.preauthorisedAmount ? `<span>Insurance pre-authorised <strong>${App.inr(a.preauthorisedAmount)}</strong></span>` : ""}
        ${a.netPayable ? `<span>Net payable on bill <strong>${App.inr(a.netPayable)}</strong></span>` : ""}
      </div>` : ""}

      <div class="tabs" role="tablist" aria-label="Verdict sections">
        ${tabs.map((t) => `<button role="tab" data-tab="${t}" aria-selected="${t === activeTab}">${t}</button>`).join("")}
      </div>

      <section class="tab-panel" data-panel="Findings" ${activeTab === "Findings" ? "" : "hidden"}>
        <div class="section-head"><div><h3>Findings with evidence</h3><p>Open a finding, jump to the exact bill line, add your note or flag only where judgement is needed.</p></div><span class="section-badge">${App.inr(a.questionable)} questionable</span></div>
        ${a.findings.map((f, index) => `<details class="finding ${f.verdict.replace(" ", "-")}" id="finding-${f.id}" ${index === 0 ? "open" : ""}>
          <summary><span><strong>${App.termLinks(f.title)}</strong><small>Bill line ${f.lineIds.join(" & ")}</small></span><span class="finding-amount">${f.amount ? App.inr(f.amount) : "—"}<em class="pill">${f.verdict}</em></span></summary>
          <div class="finding-body"><p>${App.esc(f.why)}</p>
          <button data-evidence="${f.lineIds.join(",")}">See bill line ${f.lineIds.join(" & ")}</button>
          ${App.noteFlag(`finding-${f.id}`)}</div>
        </details>`).join("") || "<p>No questionable charges found.</p>"}

        <h3>Category sub-bills</h3>
        <p class="muted">The full bill split into small bills, so one big total does not hide where the money went.</p>
        <div class="cats">${a.categories.map((c) => {
          const share = a.computedTotal ? Math.max(0, Math.round(c.subtotal / a.computedTotal * 100)) : 0;
          return `<article class="cat"><div class="cat-top"><strong>${App.esc(c.name)}</strong><span>${share}%</span></div>
            <div class="share-bar"><i style="width:${Math.min(100, share)}%"></i></div>
            <div class="cat-amounts"><span>${App.inr(c.subtotal)}</span>${c.flagged ? `<em>${App.inr(c.flagged)} flagged</em>` : `<small>No flag</small>`}</div>
            <small>Bill lines ${c.lineIds.join(", ")}</small></article>`;
        }).join("")}</div>

        <h3>Savings checks</h3>
        <div class="savings-grid">${a.savings.map((s) => `<article class="mini-card"><strong>₹</strong><p>${App.esc(s)}</p></article>`).join("")}</div>
      </section>

      <section class="tab-panel" data-panel="Your bill" ${activeTab === "Your bill" ? "" : "hidden"}>
        <div class="section-head"><div><h3>Your bill, line by line</h3><p>Evidence from findings highlights the exact lines here. Unclear lines stop the verdict and ask you — we never guess.</p></div><span class="section-badge">${a.lines.length} lines</span></div>
        <p id="evidence-banner" class="evidence-banner" hidden></p>
        <ol class="bill-lines">${a.lines.map((l) => `<li id="bill-line-${l.id}" class="${l.unclear ? "unclear" : ""}">
          <span class="line-main"><small>Line ${l.id} · ${App.esc(l.category)}</small><strong>${App.termLinks(l.label)}</strong>${l.userDefinition ? `<em>You defined: ${App.esc(l.userDefinition)}</em>` : ""}</span>
          <strong class="line-amount">${App.inr(l.amount)}</strong>
          ${l.unclear ? `<div class="define"><p><strong>We do not recognise this line. What is it?</strong> Guessing could cost you money, so we stop and ask.</p>
            <div class="chip-row" aria-label="Quick definitions">
              ${[["Pharmacy item", "Pharmacy"], ["Doctor charge", "Doctor charges"], ["Lab test", "Lab & diagnostics"], ["Consumable", "Consumables"], ["Room / nursing", "Nursing"]].map(([label, category]) => `<button type="button" data-define-chip="${l.id}" data-category="${category}" data-label="${label}">${label}</button>`).join("")}
            </div>
            <input id="define-${l.id}" placeholder="Describe it in your own words" aria-label="Define unclear line">
            <div class="row"><button data-define="${l.id}">Save definition</button>
            <button data-flagline="${l.id}">Not mine — flag it for the hospital</button></div></div>` : App.noteFlag(`line-${l.id}`)}
        </li>`).join("")}</ol>
      </section>

      <section class="tab-panel" data-panel="Insurance" ${activeTab === "Insurance" ? "" : "hidden"}>
        <div class="section-head"><div><h3>Insurance verdict</h3><p>Policy terms, previous claims and the payout maths in one place.</p></div><span class="section-badge">${App.inr(a.insurance.expectedPayout)} expected</span></div>
        <div class="insurance-grid">
          <article class="mini-card"><span>Sum insured</span><strong>${App.inr(a.policy.sumInsured)}</strong></article>
          <article class="mini-card"><span>Previous paid claims</span><strong>${App.inr(previousClaims)}</strong><small>${a.policy.previousClaimsSource === "claim-mails" ? "Source: claim mails" : previousClaims ? "Source: policy / manual" : "Not supplied yet"}</small></article>
          <article class="mini-card"><span>Remaining cover</span><strong>${App.inr(a.insurance.remainingSumInsured)}</strong></article>
          <article class="mini-card"><span>Room rent limit</span><strong>${App.inr(a.policy.roomRentLimitPerDay)}/day</strong><small>Excess in this bill: ${App.inr(a.insurance.roomExcess)}</small></article>
          <article class="mini-card"><span>Co-pay</span><strong>${a.policy.coPayPercent}%</strong><small>${App.inr(a.insurance.coPay)} in this claim</small></article>
          <article class="mini-card"><span>Consumables</span><strong>${a.policy.consumablesCovered ? "Covered" : "Not covered"}</strong><small>${App.inr(a.insurance.consumables)} excluded</small></article>
        </div>
        <h3>Insurance maths, step by step</h3>
        <div class="maths-card"><table>${a.insurance.steps.map((s) => `<tr><td>${App.termLinks(s.label)}</td><td>${s.amount < 0 ? "−" : ""}${App.inr(Math.abs(s.amount))}</td></tr>`).join("")}</table></div>
        ${claimMails.length ? `<h3>Previous claims read from claim mails</h3>
          <div class="claim-mail-list">${claimMails.map((c) => `<article class="claim-mail"><span>✓</span><div><strong>${App.esc(c.id || "Claim")}</strong><p>${App.inr(c.amount)} paid${c.date ? ` on ${App.esc(c.date)}` : ""}</p><small>${App.esc(c.subject || "Claim settlement mail")}</small></div></article>`).join("")}</div>
          ${ignoredMails.length ? `<details class="ignored-mails"><summary>Ignored ${ignoredMails.length} mail(s) — duplicate / rejected / pre-authorisation</summary><ul>${ignoredMails.map((m) => `<li><strong>${App.esc(m.id || "Mail")}</strong> — ${App.esc(m.reason)}<br><small>${App.esc(m.subject || "")}</small></li>`).join("")}</ul></details>` : ""}` : `<div class="notice-card"><strong>No claim mails read yet.</strong><p>Upload claim settlement mails in the optional section. Final paid settlements will validate remaining cover; duplicate, rejected, pending and pre-authorisation mails are ignored.</p></div>`}
        <p class="muted">Policy Desk is a separate-origin agent. It is contacted only after you approve the consent card in the assistant panel. Only named fields (audit id, confidence level) can pass as private context; your key never goes to the peer.</p>
      </section>

      <section class="tab-panel" data-panel="Claim & words" ${activeTab === "Claim & words" ? "" : "hidden"}>
        <div class="section-head"><div><h3>Claim readiness & plain-English words</h3><p>Documents to keep ready, and the medical/insurance words in this bill explained simply.</p></div><span class="section-badge">${documentsHave}/${a.documents.length} ready</span></div>
        <h3>Claim documents</h3>
        <div class="document-list">${a.documents.map((d, i) => `<article class="document ${d.status}">
          <span class="doc-status">${d.status === "have" ? "✓" : "○"}</span>
          <div><strong>${App.esc(d.name)}</strong><p>${d.status === "have" ? "Ready from the documents supplied." : "Still needed before final claim submission."}</p>${App.noteFlag(`document-${i + 1}`)}</div>
          <em>${d.status}</em></article>`).join("")}</div>
        <h3>Words in this bill</h3>
        <p class="muted">Tap a word for meaning, why it is usually needed, typical cost context and source note. General information only, not medical advice.</p>
        <div class="glossary-grid">${glossaryKeys.map((key) => `<button type="button" class="glossary-card term" data-term="${key}"><strong>${App.esc(TERMS[key].title)}</strong><span>${App.esc(TERMS[key].meaning)}</span></button>`).join("")}</div>
      </section>

      <section class="tab-panel" data-panel="Action" ${activeTab === "Action" ? "" : "hidden"}>
        <div class="section-head"><div><h3>Action with your approval</h3><p>Nothing is sent silently. Read the exact grievance, approve it, then your own mail app opens.</p></div><span class="section-badge">Approval gated</span></div>
        <h3>Your audit trail — notes & flags</h3>
        ${auditTrail.length ? `<ul class="audit-trail">${auditTrail.map((item) => `<li><strong>${App.esc(item.kind)}</strong><span>${App.esc(item.target)}</span><p>${App.esc(item.text)}</p></li>`).join("")}</ul>` : `<p class="muted">No notes or flags yet. Add them only at judgement points: findings, bill lines, claim documents and unclear entries.</p>`}
        <h3>Grievance letter</h3>
        <p>Hospital email: <strong>${App.esc(a.hospitalEmail || "not on bill — enter it below, we never guess")}</strong></p>
        <label>Hospital email <input id="hospital-email" type="email" value="${App.esc(a.hospitalEmail || "")}"></label>
        <textarea id="grievance" rows="14">${App.esc(App.state.grievance || "")}</textarea>
        <label class="approval-check"><input type="checkbox" id="grievance-approved"> I approve this exact letter and hospital email.</label>
        <div class="row"><button id="draft-btn">Draft grievance</button>
        <button id="send-btn" class="cta" disabled>Approve exact letter & open my mail app</button></div>
        ${mailto ? `<p><a href="${mailto}">Open mail draft</a> — nothing was sent by The Bill Verdict.</p>` : ""}
        <h3>Escalation route</h3>
        <ol class="escalation"><li><strong>Hospital billing team</strong><span>Send evidence-linked questions first.</span></li><li><strong>Insurer grievance cell</strong><span>Use if the claim is cut or delayed.</span></li><li><strong>IRDAI Bima Bharosa</strong><span>Escalate with bill, policy and claim mails.</span></li><li><strong>Insurance Ombudsman</strong><span>Final route if still unresolved.</span></li></ol>
        <h3>Privacy receipt</h3>
        <ul class="privacy-receipt">
          <li>Bill parsing, claim-mail parsing and maths ran in your browser.</li>
          <li>Assistant messages go to the model provider you choose, or the site default free-model proxy.</li>
          <li>Policy Desk peer: only after consent; private context fields named in the network file only.</li>
          <li>Notes: ${Object.keys(App.state.notes).length}, flags: ${Object.keys(App.state.flags).length}, definitions: ${Object.keys(App.state.definitions).length}. Sent log: ${App.state.sentLog.length} mail draft(s), no silent sending.</li>
        </ul>
      </section>
    </div>`;
    if (window.matchMedia("(max-width: 820px)").matches) App.setView("verdict");
    App.wireResult();
  }

  static noteFlag(target) {
    const note = App.state.notes[target] || "";
    const flagged = App.state.flags[target];
    return `<span class="noteflag"><input data-note="${target}" placeholder="Add note" value="${App.esc(note)}" aria-label="Note for ${target}">
      <button data-savenote="${target}">Save note</button>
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
      document.querySelector('[data-tab="Your bill"]').click();
      const ids = b.dataset.evidence.split(",");
      document.querySelectorAll(".bill-lines li").forEach((li) => li.classList.remove("highlight"));
      ids.forEach((id) => document.querySelector(`#bill-line-${id}`)?.classList.add("highlight"));
      const banner = document.querySelector("#evidence-banner");
      banner.hidden = false; banner.textContent = `Evidence: bill line ${ids.join(" & ")} highlighted below.`;
      const panel = document.querySelector('[data-panel="Your bill"]');
      const line = document.querySelector(`#bill-line-${ids[ids.length - 1]}`);
      if (panel && line) panel.scrollTo({ top: Math.max(0, line.offsetTop - panel.offsetTop - 70), behavior: "smooth" });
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
      App.state.activeTab = "Your bill";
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

    const runFromPage = ({ silent = false } = {}) => {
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
      const parsed = App.page.parseBill({ billText: billBox.value, claimMailsText, policy });
      if (!parsed.ok) {
        if (!silent) alert(parsed.reason);
        return false;
      }
      App.page.runAudit();
      App.page.draftGrievance();
      return true;
    };

    document.querySelector("#sample-btn").onclick = async () => {
      setBillStatus("Reading synthetic sample bill, policy and claim mails…");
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
      if (runFromPage()) setBillStatus("Synthetic sample read: realistic bill + policy + claim mails. Verdict is ready.");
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
        if (runFromPage()) setBillStatus(`Bill read: ${f.name}. Verdict is ready — no text conversion needed from you.`);
        else setBillStatus(`Bill read: ${f.name}. Press “Run the four desks” for the verdict.`);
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
        if (billBox.value.trim().length >= 20 && runFromPage({ silent: true })) {
          setBillStatus("Claim mails read. Verdict updated.");
        }
      } catch {
        alert("These claim mail files could not be read. Paste the claim settlement emails instead.");
      }
    };

    document.querySelector("#run-btn").onclick = () => runFromPage();
  }
}

if (typeof document !== "undefined") App.init();
