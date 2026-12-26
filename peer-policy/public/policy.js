// Policy Desk peer: public sample policy rules only. No patient data, no keys.
export const SAMPLE_RULES = {
  label: "Sample policy terms for demonstration. Real terms come from the visitor's policy document.",
  roomRentLimitPerDay: 5000, coPayPercent: 10, consumablesCovered: false, sumInsured: 500000,
  waitingPeriod: "Check the policy schedule; pre-existing disease waiting periods vary by policy.",
  exclusions: ["Consumables in this sample policy", "Charges above room rent limit", "Non-medical items"],
  previousClaims: "Remaining sum insured falls by claims already paid in the policy year; no-claim bonus can be lost after a claim. Validate from settlement letters or, in future, Bima Sugam / Public Insurance Registry with consent.",
  roadmap: "Roadmap, not live: IRDAI Bima Sugam and the proposed Public Insurance Registry aim to give one Bima Pehchaan ID for policies and claims history.",
};
export class App {
  static page = {
    getState() { return { rules: SAMPLE_RULES }; },
    getPolicyRules() { return { ok: true, rules: SAMPLE_RULES }; },
    explainPolicyTerm(args = {}) {
      const t = String(args.term || "").toLowerCase();
      const map = {
        "room rent limit": "Maximum room charge per day the policy pays for; excess comes from your pocket and can reduce linked charges.",
        "co-pay": "Your share of the approved claim, for example 10%.",
        "waiting period": "Time after buying the policy before some illnesses are covered.",
        "sub-limit": "A cap on one category, such as cataract or room rent, inside the sum insured.",
        "no-claim bonus": "Extra sum insured for claim-free years; a claim can reduce it.",
      };
      return map[t] ? { ok: true, term: t, meaning: map[t], source: "General information only, not insurance advice." }
        : { ok: false, reason: "Cannot verify this term; do not invent a definition." };
    },
  };
}
if (typeof document !== "undefined") {
  document.querySelector("#rules").textContent = JSON.stringify(SAMPLE_RULES, null, 2);
}
