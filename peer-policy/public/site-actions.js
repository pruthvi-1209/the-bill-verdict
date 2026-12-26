import { App } from "./policy.js";
const DEFS = [
  { name: "get_policy_rules", effect: "read", description: "Read the sample policy rules this Policy Desk publishes: room rent limit, co-pay, exclusions, previous-claims validation and Bima Sugam roadmap. Label them sample.", inputSchema: { type: "object", properties: {}, additionalProperties: false }, execute: () => App.page.getPolicyRules() },
  { name: "explain_policy_term", effect: "read", description: "Explain one insurance term in plain English. If ok false, say cannot verify.", inputSchema: { type: "object", properties: { term: { type: "string" } }, required: ["term"], additionalProperties: false }, execute: (a) => App.page.explainPolicyTerm(a) },
];
export function registerActions(actions) { for (const d of DEFS) actions.register(d); }
