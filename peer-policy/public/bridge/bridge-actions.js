import { App, SAMPLE_RULES } from "../policy.js";
class BridgeActions {
  static registerActions(actions) {
    actions.register({
      name: "get_policy_rules", description: "Read The Bill Verdict Policy Desk sample policy rules.",
      effect: "read", availability: "bridge", callerOrigins: ["*"],
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => ({ ok: true, rules: SAMPLE_RULES }),
    });
    actions.register({
      name: "explain_policy_term", description: "Explain one insurance term in plain English.",
      effect: "read", availability: "bridge", callerOrigins: ["*"],
      inputSchema: { type: "object", properties: { term: { type: "string" } }, required: ["term"], additionalProperties: false },
      execute: (a) => App.page.explainPolicyTerm(a),
    });
  }
}
export const registerActions = BridgeActions.registerActions;
