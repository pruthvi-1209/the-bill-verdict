// The Bill Verdict page logic. Manual flow works without any model: bill in, verdict out.
// The agent runtime calls these same operations through site-actions.js.
import { parseBill, parsePolicy, parseClaimMails, computeAudit, draftGrievance, TERMS, findTerms } from "./audit.js";

const SAMPLE_POLICY = { sumInsured: 500000, roomRentLimitPerDay: 5000, coPayPercent: 10, consumablesCovered: false };

export class App {
  static state = {
    version: 0, billText: "", claimMailsText: "", claimMails: null, policy: null, definitions: {}, notes: {}, flags: {},
    audit: null, grievance: "", sentLog: [], consentLog: [],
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
    out.innerHTML = `
    <div class="verdict" role="region" aria-label="Verdict">
      <div><span>Total bill (lines)</span><strong>${App.inr(a.computedTotal)}</strong></div>
      <div><span>Questionable</span><strong class="bad">${App.inr(a.questionable)}</strong></div>
      <div><span>Expected insurance payout</span><strong class="good">${App.inr(a.insurance.expectedPayout)}</strong></div>
      <div><span>You may pay from pocket</span><strong>${App.inr(a.insurance.pocket)}</strong><small>Main reason: room rent limit, co-pay and excluded items. Estimate, not a guarantee.</small></div>
      <div class="confidence"><span>Confidence ${conf}%</span><meter min="0" max="100" value="${conf}"></meter><small>${a.undefinedAmount ? "Lower while an entry is undefined. " : ""}Add policy and previous claims to sharpen it.</small></div>
    </div>
    <div class="tabs" role="tablist">
      ${["Findings", "Your bill", "Insurance", "Action"].map((t, i) => `<button role="tab" data-tab="${t}" aria-selected="${i === 0}">${t}</button>`).join("")}
    </div>
    <section data-panel="Findings">
      ${a.findings.map((f) => `<article class="finding ${f.verdict.replace(" ", "-")}" id="finding-${f.id}">
        <h3>${App.termLinks(f.title)}</h3><p>${App.esc(f.why)}</p>
        <p><strong>${f.amount ? App.inr(f.amount) : ""}</strong> <span class="pill">${f.verdict}</span></p>
        <button data-evidence="${f.lineIds.join(",")}">See bill line ${f.lineIds.join(" & ")}</button>
        ${App.noteFlag(`finding-${f.id}`)}
      </article>`).join("") || "<p>No questionable charges found.</p>"}
      <h3>Bill split</h3><div class="cats">${a.categories.map((c) => `<div class="cat"><strong>${App.esc(c.name)}</strong><span>${App.inr(c.subtotal)}</span>${c.flagged ? `<em>${App.inr(c.flagged)} flagged</em>` : ""}<small>${a.computedTotal ? Math.round(c.subtotal / a.computedTotal * 100) : 0}% of bill</small></div>`).join("")}</div>
      <h3>Savings checks</h3><ul>${a.savings.map((s) => `<li>${App.esc(s)}</li>`).join("")}</ul>
    </section>
    <section data-panel="Your bill" hidden>
      <p id="evidence-banner" hidden></p>
      <ol class="bill-lines">${a.lines.map((l) => `<li id="bill-line-${l.id}" class="${l.unclear ? "unclear" : ""}">
        <span>${App.termLinks(l.label)}${l.userDefinition ? ` <em>(you defined: ${App.esc(l.userDefinition)})</em>` : ""}</span>
        <strong>${App.inr(l.amount)}</strong><small>${App.esc(l.category)}</small>
        ${l.unclear ? `<div class="define"><p><strong>We do not recognise this line. What is it?</strong> Guessing could cost you money, so we stop and ask.</p>
          <input id="define-${l.id}" placeholder="Describe it in your own words" aria-label="Define unclear line">
          <button data-define="${l.id}">Save definition</button>
          <button data-flagline="${l.id}">Not mine — flag it for the hospital</button></div>` : App.noteFlag(`line-${l.id}`)}
      </li>`).join("")}</ol>
    </section>
    <section data-panel="Insurance" hidden>
      <h3>Insurance maths, step by step</h3>
      <table>${a.insurance.steps.map((s) => `<tr><td>${App.termLinks(s.label)}</td><td>${App.inr(s.amount)}</td></tr>`).join("")}</table>
      <h3>Claim documents</h3><ul>${a.documents.map((d) => `<li>${d.status === "have" ? "✓" : "○"} ${App.esc(d.name)} — ${d.status}</li>`).join("")}</ul>
      ${a.policy.claimMails?.length ? `<h3>Previous claims read from claim mails</h3><ul>${a.policy.claimMails.map((c) => `<li>${App.esc(c.id || "Claim")} — ${App.inr(c.amount)} paid${c.date ? ` on ${App.esc(c.date)}` : ""}</li>`).join("")}</ul><p>Ignored ${a.policy.claimMailsIgnored?.length || 0} mail(s): duplicate, rejected, pending or pre-authorisation mails do not reduce remaining sum insured.</p>` : ""}
      <p>Policy Desk is a separate-origin agent. It is contacted only after you approve the consent card in the assistant below. Only named fields (audit id, confidence level) can pass as private context; your key never goes to the peer.</p>
    </section>
    <section data-panel="Action" hidden>
      <h3>Grievance letter</h3>
      <p>Hospital email: <strong>${App.esc(a.hospitalEmail || "not on bill — enter it below, we never guess")}</strong></p>
      <label>Hospital email <input id="hospital-email" type="email" value="${App.esc(a.hospitalEmail || "")}"></label>
      <textarea id="grievance" rows="14">${App.esc(App.state.grievance || "")}</textarea>
      <div class="row"><button id="draft-btn">Draft grievance</button>
      <button id="send-btn">Approve exact letter & open my mail app</button></div>
      ${mailto ? `<p><a href="${mailto}">Open mail draft</a> — nothing was sent by The Bill Verdict.</p>` : ""}
      <h3>Escalation</h3><ol><li>Hospital billing team first, with evidence.</li><li>Insurer grievance cell if the claim is cut.</li><li>IRDAI Bima Bharosa, then Insurance Ombudsman if unresolved.</li></ol>
      <h3>Privacy receipt</h3><ul>
        <li>Bill parsing and maths ran in your browser.</li>
        <li>Assistant messages go to the model provider you choose, or the site default free-model proxy.</li>
        <li>Policy Desk peer: only after consent; private context fields named in the network file only.</li>
        <li>Notes: ${Object.keys(App.state.notes).length}, flags: ${Object.keys(App.state.flags).length}. Sent log: ${App.state.sentLog.length} mail draft(s), no silent sending.</li></ul>
    </section>`;
    out.scrollIntoView({ behavior: "smooth", block: "start" });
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
    document.querySelectorAll("[data-tab]").forEach((b) => b.onclick = () => {
      document.querySelectorAll("[data-tab]").forEach((x) => x.setAttribute("aria-selected", x === b));
      document.querySelectorAll("[data-panel]").forEach((p) => p.hidden = p.dataset.panel !== b.dataset.tab);
    });
    document.querySelectorAll("[data-evidence]").forEach((b) => b.onclick = () => {
      document.querySelector('[data-tab="Your bill"]').click();
      const ids = b.dataset.evidence.split(",");
      document.querySelectorAll(".bill-lines li").forEach((li) => li.classList.remove("highlight"));
      ids.forEach((id) => document.querySelector(`#bill-line-${id}`)?.classList.add("highlight"));
      const banner = document.querySelector("#evidence-banner");
      banner.hidden = false; banner.textContent = `Evidence: bill line ${ids.join(" & ")} highlighted below.`;
      document.querySelector(`#bill-line-${ids[ids.length - 1]}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    document.querySelectorAll(".term").forEach((b) => b.onclick = () => App.showTerm(b.dataset.term));
    document.querySelectorAll("[data-savenote]").forEach((b) => b.onclick = () => {
      App.page.addNoteFlag({ target: b.dataset.savenote, note: document.querySelector(`[data-note="${b.dataset.savenote}"]`).value });
      App.page.draftGrievance();
    });
    document.querySelectorAll("[data-flag]").forEach((b) => b.onclick = () => { App.page.addNoteFlag({ target: b.dataset.flag, flag: true }); App.render(); });
    document.querySelectorAll("[data-define]").forEach((b) => b.onclick = () => {
      const id = b.dataset.define;
      const text = document.querySelector(`#define-${id}`).value.trim();
      if (!text) return;
      App.page.addNoteFlag({ target: id, definition: text });
      App.page.runAudit();
    });
    document.querySelectorAll("[data-flagline]").forEach((b) => b.onclick = () => { App.page.addNoteFlag({ target: `line-${b.dataset.flagline}`, flag: true }); App.render(); });
    const draft = document.querySelector("#draft-btn");
    if (draft) draft.onclick = () => App.page.draftGrievance();
    const send = document.querySelector("#send-btn");
    if (send) send.onclick = () => {
      App.state.grievance = document.querySelector("#grievance").value;
      const email = document.querySelector("#hospital-email").value;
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

  static init() {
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
      setBillStatus("Reading sample bill…");
      billBox.value = await (await fetch("./sample-bill.txt")).text();
      document.querySelector("#policy-json").value = JSON.stringify(SAMPLE_POLICY, null, 2);
      const claimBox = document.querySelector("#claim-mails");
      if (claimBox) claimBox.value = "";
      document.querySelector("#previous-claims").value = 0;
      if (runFromPage()) setBillStatus("Sample bill read. Verdict is ready below.");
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
        if (runFromPage()) setBillStatus(`Bill read: ${f.name}. Verdict is ready below — no text conversion needed from you.`);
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
          setBillStatus("Claim mails read. Verdict updated below.");
        }
      } catch {
        alert("These claim mail files could not be read. Paste the claim settlement emails instead.");
      }
    };

    document.querySelector("#run-btn").onclick = () => runFromPage();
  }
}

if (typeof document !== "undefined") App.init();
