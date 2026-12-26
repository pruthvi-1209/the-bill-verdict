// The Bill Verdict audit engine. Pure code decides every number; the model only explains.
// Works in the browser and in Node tests. Synthetic/sample data only in this repo.

export const TERMS = {
  "cholecystectomy": { title: "Lap cholecystectomy", meaning: "Keyhole surgery to remove the gallbladder, usually for gallstones.", why: "It is usually done when gallstones cause pain, infection or blockage.", typical: "Package rates vary widely by city and hospital; compare with the hospital package rate.", source: "General information only, not medical advice." },
  "anaesthesia": { title: "Anaesthesia", meaning: "Medicine that stops pain during surgery, given and monitored by an anaesthetist.", why: "Needed so surgery can be done safely without pain.", typical: "Often billed as a share of the surgeon fee.", source: "General information only, not medical advice." },
  "icu": { title: "ICU / special care", meaning: "Intensive care unit: close monitoring and support after major surgery or in serious illness.", why: "Used when the patient needs constant observation.", typical: "Charged per day, higher than a normal room.", source: "General information only, not medical advice." },
  "histopathology": { title: "Histopathology", meaning: "Lab examination of removed tissue under a microscope.", why: "Confirms the diagnosis and rules out unexpected disease.", typical: "A one-time lab charge.", source: "General information only, not medical advice." },
  "cbc": { title: "CBC", meaning: "Complete blood count: measures red cells, white cells and platelets.", why: "A basic safety check before and after surgery.", typical: "A routine low-cost lab test.", source: "General information only, not medical advice." },
  "lft": { title: "LFT", meaning: "Liver function tests: blood tests showing how the liver is working.", why: "Important before gallbladder surgery.", typical: "A routine lab panel.", source: "General information only, not medical advice." },
  "rft": { title: "RFT", meaning: "Renal (kidney) function tests.", why: "Checks kidneys can handle anaesthesia and medicines.", typical: "A routine lab panel.", source: "General information only, not medical advice." },
  "consumables": { title: "Consumables", meaning: "Single-use items such as gloves, syringes and dressings.", why: "Used during care and thrown away after use.", typical: "Many policies do not cover consumables; check your policy.", source: "General information only, not insurance advice." },
  "co-pay": { title: "Co-pay", meaning: "The share of the approved claim you pay yourself, for example 10%.", why: "It is a policy condition agreed when buying the policy.", typical: "Applied after other deductions.", source: "General information only, not insurance advice." },
  "room rent limit": { title: "Room rent limit", meaning: "The maximum room charge per day your policy pays for.", why: "Choosing a room above the limit can reduce other payments too.", typical: "The excess above the limit comes from your pocket.", source: "General information only, not insurance advice." },
  "gst": { title: "GST", meaning: "Goods and Services Tax charged on some hospital services and goods.", why: "Healthcare services are generally exempt, but some charges, such as room rent above a threshold, can attract GST.", typical: "Verify each GST line against the current notification.", source: "Verify at cbic.gov.in; this demo labels sample verdicts." },
};

const CATEGORY_RULES = [
  ["Taxes", /\bgst\b|\btax\b/i],
  ["Room rent", /room rent|bed charge/i],
  ["Special care / ICU", /\bicu\b|special care|hdu/i],
  ["Doctor charges", /doctor|consultant|surgeon|anaesthesia|anesthesia|physician/i],
  ["Nursing", /nursing/i],
  ["Pharmacy", /pharmacy|medicine|drug/i],
  ["Lab & diagnostics", /\blab\b|cbc|lft|rft|histopath|scan|x-ray|mri|ct\b|ultrasound|diagnostic/i],
  ["Procedures / surgery", /surgery|procedure|operation|lap\b|endoscopy/i],
  ["Consumables", /consumable|gloves|syringe|dressing|kit/i],
  ["Discounts & packages", /discount|package/i],
];

export function parseAmount(text) {
  const m = String(text).replace(/₹/g, "").match(/-?[\d,]+(?:\.\d+)?\s*\)?\s*$/);
  if (!m) return null;
  const n = Number(m[0].replace(/[,)]/g, ""));
  return Number.isFinite(n) ? n : null;
}

function amountInLine(line) {
  const matches = [...String(line).replace(/₹/g, "").matchAll(/[\d,]+(?:\.\d+)?/g)];
  if (!matches.length) return null;
  const n = Number(matches[matches.length - 1][0].replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

// Read previous paid claims from claim settlement emails. This is the source
// of truth when claim mails are supplied: duplicate mails for the same claim,
// rejected claims, pending/intimation mails and current pre-authorisations
// are ignored, so they cannot reduce the remaining sum insured twice.
export function parseClaimMails(text) {
  const source = String(text || "");
  const empty = { claims: [], ignored: [], previousClaimsTotal: 0 };
  if (!/^(from|subject):/im.test(source) || !/claim|pre-authorisation|pre-authorization/i.test(source)) return empty;

  const chunks = source.split(/\n(?=From:\s)/i).map((c) => c.trim())
    .filter((c) => /^(from|subject):/im.test(c));
  const claimsById = new Map();
  const ignored = [];

  for (const chunk of chunks) {
    const subject = chunk.match(/^Subject:\s*(.+)$/im)?.[1]?.trim() || "Claim email";
    const id = chunk.match(/(?:claim\s*(?:id|number|no\.?)|pre-authorisation\s*id|pre-authorization\s*id)\s*[:#]?\s*([A-Z0-9][A-Z0-9/-]+)/i)?.[1]?.toUpperCase() || null;
    const date = chunk.match(/(?:payment|settlement)\s*date\s*:\s*([^\n]+)/i)?.[1]?.trim() || null;
    const paidMatch = chunk.match(/(?:amount\s*paid|paid\s*amount|settlement\s*amount|amount\s*credited|reimbursement\s*amount)\s*[:\-]?\s*(?:INR|Rs\.?|₹)?\s*([\d,]+(?:\.\d+)?)/i);
    const amount = paidMatch ? Number(paidMatch[1].replace(/,/g, "")) : null;

    let reason = null;
    if (/status\s*:\s*(rejected|denied)|claim[^\n]*(rejected|denied)/i.test(chunk)) reason = "rejected claim";
    else if (/pre-authorisation|pre-authorization/i.test(chunk) && !paidMatch) reason = "pre-authorisation, not final settlement";
    else if (/status\s*:\s*(pending|under review|intimated|registered)|claim intimation/i.test(chunk)) reason = "not settled yet";
    else if (!amount || amount <= 0) reason = "no paid amount found";
    else if (id && claimsById.has(id)) reason = "duplicate mail for same claim";

    if (reason) {
      ignored.push({ id, subject, reason });
      continue;
    }
    const key = id || `${amount}|${date || subject}`;
    claimsById.set(key, { id, amount, date, subject, status: "paid" });
  }

  const claims = [...claimsById.values()];
  return {
    claims,
    ignored,
    previousClaimsTotal: claims.reduce((sum, claim) => sum + claim.amount, 0),
  };
}

// Extract the policy terms the audit maths needs from a policy schedule or
// pasted policy text. Only fields actually present are returned; nothing is
// guessed. The visitor can still override any term in the policy JSON box.
export function parsePolicy(text) {
  const policy = {};
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    if (policy.sumInsured === undefined && /sum insured/i.test(line) &&
        !/remaining|room rent|icu|1%|2%/i.test(line)) {
      const n = amountInLine(line);
      if (n && n >= 10000) policy.sumInsured = n;
    }
    if (policy.roomRentLimitPerDay === undefined && /room rent limit/i.test(line)) {
      const n = amountInLine(line);
      if (n) policy.roomRentLimitPerDay = n;
    }
    if (policy.coPayPercent === undefined && /co-pay/i.test(line)) {
      const m = line.match(/(\d+(?:\.\d+)?)\s*%/);
      if (m) policy.coPayPercent = Number(m[1]);
    }
    if (policy.consumablesCovered === undefined && /consumables/i.test(line)) {
      if (/not covered|excluded|not admissible/i.test(line)) policy.consumablesCovered = false;
      else if (/\bcovered\b/i.test(line)) policy.consumablesCovered = true;
    }
    if (policy.previousClaimsTotal === undefined && /^\s*previous claim\b/i.test(line) && !/no claim bonus/i.test(line)) {
      const paid = line.match(/paid[^0-9]*([\d,]+(?:\.\d+)?)/i);
      const n = paid ? Number(paid[1].replace(/,/g, "")) : amountInLine(line);
      if (n !== null && n !== undefined && Number.isFinite(n)) {
        policy.previousClaimsTotal = n;
        policy.previousClaimsDeclared = true;
      }
    }
  }
  const claimMails = parseClaimMails(text);
  if (claimMails.claims.length) {
    policy.previousClaimsTotal = claimMails.previousClaimsTotal;
    policy.previousClaimsDeclared = true;
    policy.previousClaimsSource = "claim-mails";
    policy.claimMails = claimMails.claims;
    policy.claimMailsIgnored = claimMails.ignored;
  }
  return policy;
}

export function classify(label) {
  for (const [name, re] of CATEGORY_RULES) if (re.test(label)) return name;
  return "Miscellaneous";
}

const METADATA_RE = /phone:|toll free|registered office|road no\.|gstin|uhid|ip no\.|ward \/ room|bill no|bill date|patient name|age \/ sex|admission|discharge|diagnosis:|procedure:|amount in words|authorised signatory|synthetic test document|page \d+ of \d+|hospital email|sample hospital bill/i;

function cleanTableLabel(label) {
  let out = label.replace(/\s{2,}/g, " ").trim();
  // Real bills print S.No, service code, qty and rate around the description.
  // Evidence should show the description, and duplicate detection must not be
  // defeated by a different serial number on the repeated row.
  out = out.replace(/^\d+\s+[A-Z][A-Z0-9]*-[A-Z0-9]+\s+/, "");
  out = out.replace(/\s+\d+(?:\.\d+)?\s+-?[\d,]+(?:\.\d+)?$/, "");
  return out.trim();
}

export function parseBill(text) {
  const lines = [];
  let statedTotal = null;
  let advanceReceived = null;
  let preauthorisedAmount = null;
  let netPayable = null;
  const emailMatch = String(text).match(/[\w.+-]+@[\w-]+\.[\w.]+/);
  let inPolicySection = false;
  String(text).split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    if (/insurance policy schedule|policy schedule and member summary|sample policy|key policy terms/i.test(line)) {
      inPolicySection = true;
      return;
    }
    if (inPolicySection) return;
    if (/sum insured|room rent limit:|co-pay:/i.test(line)) return;

    const amount = parseAmount(line);
    if (amount === null) return;
    const rawLabel = line.replace(/-?[\d,]+(?:\.\d+)?\s*\)?\s*$/, "").trim().replace(/\s{2,}/g, " ");

    // Summary lines are not charges. Capture the figures the verdict needs
    // and keep advance / pre-authorisation / payable out of the line total.
    if (/gross bill amount|total bill amount|grand total|bill total|^total\b/i.test(rawLabel)) {
      statedTotal = amount;
      return;
    }
    if (/advance received|advance paid|deposit received/i.test(rawLabel)) {
      advanceReceived = amount;
      return;
    }
    if (/less:.*(insurance|pre-authorisation|pre-authorization)|insurance pre-authorisation/i.test(rawLabel)) {
      preauthorisedAmount = amount;
      return;
    }
    if (/net amount payable|amount payable|balance payable|payable by patient/i.test(rawLabel)) {
      netPayable = amount;
      return;
    }
    if (/^less:/i.test(rawLabel)) return;
    if (METADATA_RE.test(line)) return;
    if (/^consultant\s+dr\./i.test(line)) return;
    if (/pre-authorisation:|approved amount:/i.test(line)) return;
    if (/^payment:/i.test(line)) return;

    const label = cleanTableLabel(rawLabel);
    if (!label || /^(s\.no|service code|description|qty|rate|amount)\b/i.test(label)) return;
    const category = classify(label);
    const unclear = category === "Miscellaneous" || /\bmisc[-\s]?\d+/i.test(label);
    lines.push({ id: lines.length + 1, sourceLine: i + 1, label, amount, category, unclear });
  });
  return {
    lines, statedTotal, advanceReceived, preauthorisedAmount, netPayable,
    hospitalEmail: emailMatch ? emailMatch[0] : null,
    policy: parsePolicy(text),
  };
}

export function findTerms(label) {
  const lower = label.toLowerCase();
  return Object.keys(TERMS).filter((t) => lower.includes(t));
}

export function computeAudit(bill, policy = {}, definitions = {}) {
  const p = {
    sumInsured: 500000, roomRentLimitPerDay: 5000, coPayPercent: 10,
    consumablesCovered: false, previousClaimsTotal: 0, ...policy,
  };
  const lines = bill.lines.map((l) => {
    const def = definitions[l.id];
    return def ? { ...l, unclear: false, category: def.category || l.category, userDefinition: def.text } : l;
  });
  const computedTotal = lines.reduce((s, l) => s + l.amount, 0);
  const findings = [];
  const add = (kind, title, amount, lineIds, why, verdict = "questionable") =>
    findings.push({ id: findings.length + 1, kind, title, amount, lineIds, why, verdict });

  // Duplicates: same normalised label (without the word duplicate) and same amount.
  const seen = new Map();
  for (const l of lines) {
    const key = l.label.toLowerCase().replace(/\(duplicate[^)]*\)/g, "").trim() + "|" + l.amount;
    if (seen.has(key) && l.amount > 0) {
      add("duplicate", `Possible duplicate charge: ${l.label}`, l.amount, [seen.get(key), l.id],
        "The same charge appears twice for the same amount. Ask the hospital to prove both were given.");
    } else seen.set(key, l.id);
  }
  for (const l of lines) {
    if (l.unclear) add("unclear", `Unclear entry: ${l.label}`, l.amount, [l.id],
      "We do not recognise this line, so we stop and ask you. We never guess what it means.");
    if (/\bgst\b/i.test(l.label) && /pharmacy|medicine/i.test(l.label)) {
      add("gst", `GST on pharmacy needs proof: ${l.label}`, l.amount, [l.id],
        "Medicine prices usually include tax in the printed price. Ask for the tax invoice breakup. Sample verdict; verify against the current GST notification.");
    } else if (/\bgst\b/i.test(l.label) && /room/i.test(l.label)) {
      findings.push({ id: findings.length + 1, kind: "gst", title: `GST on room rent looks correct: ${l.label}`, amount: 0, lineIds: [l.id], verdict: "correct",
        why: "Room rent above the exempt threshold can attract 5% GST. Sample verdict; verify against the current GST notification." });
    } else if (/\bgst\b|\btax\b/i.test(l.label)) {
      findings.push({ id: findings.length + 1, kind: "gst", title: `Tax line cannot verify: ${l.label}`, amount: 0, lineIds: [l.id], verdict: "cannot verify",
        why: "No source matched this tax line, so we do not guess a verdict." });
    }
  }
  if (bill.statedTotal !== null && Math.abs(bill.statedTotal - computedTotal) > 1) {
    add("total-mismatch", "Bill total does not match the lines", Math.abs(computedTotal - bill.statedTotal),
      [], // whole-bill finding: never tag every line
      `Lines add up to ₹${computedTotal.toLocaleString("en-IN")} but the bill states ₹${bill.statedTotal.toLocaleString("en-IN")}. Ask for a corrected bill.`);
  }
  const discount = lines.filter((l) => l.amount < 0).reduce((s, l) => s + l.amount, 0);
  const savings = [];
  if (discount < 0) savings.push(`Package discount of ₹${Math.abs(discount).toLocaleString("en-IN")} was applied. Check it matches your package terms.`);
  else savings.push("No package discount is visible. Ask whether a surgery or insurer network package could lower this bill.");
  savings.push("With your consent, The Bill Verdict can check your email for hospital offers or promotional codes. Nothing is checked without consent.");

  const questionable = findings.filter((f) => f.verdict === "questionable").reduce((s, f) => s + f.amount, 0);

  // Category sub-bills.
  const categories = {};
  for (const l of lines) {
    categories[l.category] ||= { name: l.category, subtotal: 0, flagged: 0, lineIds: [] };
    categories[l.category].subtotal += l.amount;
    categories[l.category].lineIds.push(l.id);
  }
  for (const f of findings) if (f.verdict === "questionable") {
    for (const id of f.lineIds.slice(-1)) {
      const line = lines.find((l) => l.id === id);
      if (line && categories[line.category]) categories[line.category].flagged += f.amount;
    }
  }

  // Insurance maths, step by step. Code decides; the model only explains.
  const roomLine = lines.find((l) => l.category === "Room rent");
  const roomDaysMatch = roomLine?.label.match(/(\d+)\s*days?/i);
  const roomDays = roomDaysMatch ? Number(roomDaysMatch[1]) : 1;
  const roomPerDay = roomLine ? roomLine.amount / roomDays : 0;
  const roomExcess = Math.max(0, (roomPerDay - p.roomRentLimitPerDay) * roomDays);
  const consumables = p.consumablesCovered ? 0 :
    lines.filter((l) => l.category === "Consumables").reduce((s, l) => s + l.amount, 0);
  const base = Math.max(0, computedTotal - questionable);
  const afterRoom = Math.max(0, base - roomExcess);
  const afterExclusions = Math.max(0, afterRoom - consumables);
  const coPay = Math.round(afterExclusions * p.coPayPercent / 100);
  const remainingSumInsured = Math.max(0, p.sumInsured - p.previousClaimsTotal);
  const expectedPayout = Math.min(remainingSumInsured, Math.max(0, afterExclusions - coPay));
  const pocket = Math.max(0, computedTotal - expectedPayout);
  const insuranceSteps = [
    { label: "Bill lines total (computed by code)", amount: computedTotal },
    { label: "Minus questionable charges (evidence in findings)", amount: -questionable },
    { label: `Minus room rent above limit (₹${roomPerDay.toLocaleString("en-IN")}/day vs ₹${p.roomRentLimitPerDay.toLocaleString("en-IN")}/day limit, ${roomDays} days)`, amount: -roomExcess },
    { label: p.consumablesCovered ? "Consumables covered by policy" : "Minus consumables (not covered in this policy)", amount: -consumables },
    { label: `Minus co-pay (${p.coPayPercent}%)`, amount: -coPay },
    { label: `Capped by remaining sum insured (₹${remainingSumInsured.toLocaleString("en-IN")} after previous claims)`, amount: expectedPayout },
  ];

  const undefinedAmount = lines.filter((l) => l.unclear).reduce((s, l) => s + l.amount, 0);
  let confidence = 55;
  if (policy && Object.keys(policy).length) confidence += 25;
  if (p.previousClaimsTotal > 0 || policy?.previousClaimsDeclared) confidence += 10;
  if (undefinedAmount > 0) confidence -= 15;
  confidence = Math.max(20, Math.min(95, confidence));

  const documents = [
    { name: "Itemised hospital bill", status: lines.length ? "have" : "missing" },
    { name: "Discharge summary", status: "missing" },
    { name: "Policy document / health card", status: policy && Object.keys(policy).length ? "have" : "missing" },
    { name: "Previous claim settlement letters", status: p.previousClaimsTotal > 0 ? "have" : "missing" },
    { name: "Lab reports and prescriptions", status: "missing" },
    { name: "Payment receipts", status: "missing" },
  ];

  return {
    lines, computedTotal, statedTotal: bill.statedTotal, hospitalEmail: bill.hospitalEmail,
    advanceReceived: bill.advanceReceived ?? null,
    preauthorisedAmount: bill.preauthorisedAmount ?? null,
    netPayable: bill.netPayable ?? null,
    findings, questionable, categories: Object.values(categories), savings,
    insurance: { steps: insuranceSteps, expectedPayout, pocket, roomExcess, consumables, coPay, remainingSumInsured },
    confidence, undefinedAmount, documents, policy: p,
  };
}

export function draftGrievance(audit, notes = []) {
  const flagged = audit.findings.filter((f) => f.verdict === "questionable");
  const lines = [
    "Subject: Request to review and correct hospital bill charges",
    "",
    "Dear Hospital Billing Team,",
    "",
    `I request a line-by-line review of my bill. The lines add up to ₹${audit.computedTotal.toLocaleString("en-IN")}.`,
    `Questionable charges total ₹${audit.questionable.toLocaleString("en-IN")}:`,
    ...flagged.map((f) => `- ${f.title}: ₹${f.amount.toLocaleString("en-IN")} (bill line ${f.lineIds.join(", ")}). ${f.why}`),
    ...notes.map((n) => `- My note: ${n}`),
    "",
    "Please share the supporting records or issue a corrected bill. I will pay the verified amount.",
    "",
    "Thank you.",
  ];
  return lines.join("\n");
}
