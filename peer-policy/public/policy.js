// Policy Desk peer: public sample policy rules only. No patient data, no keys.
export const SAMPLE_RULES = {
  label: "Sample policy terms for demonstration. Real terms come from the visitor's policy document.",
  roomRentLimitPerDay: 5000, coPayPercent: 10, consumablesCovered: false, sumInsured: 500000,
  waitingPeriod: "Check the policy schedule; pre-existing disease waiting periods vary by policy.",
  exclusions: ["Consumables in this sample policy", "Charges above room rent limit", "Non-medical items"],
  previousClaims: "Remaining cover = sum insured minus claims already paid this policy year.",
  roadmap: "Bima Sugam/PIR: roadmap, not live.",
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
  const rulesEl = document.querySelector("#rules");
  if (rulesEl) rulesEl.textContent = JSON.stringify(SAMPLE_RULES, null, 2);
}
