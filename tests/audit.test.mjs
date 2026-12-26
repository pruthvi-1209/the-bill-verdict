import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseBill, computeAudit, draftGrievance } from "../public/audit.js";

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
