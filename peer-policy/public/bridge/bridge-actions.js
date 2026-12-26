import { SAMPLE_RULES } from "../policy.js";
class BridgeActions {
  static registerActions(actions) {
    actions.register({
      name: "get_policy_rules", description: "Read The Bill Verdict Policy Desk sample policy rules.",
      effect: "read", availability: "bridge", callerOrigins: ["*"],
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => ({ ok: true, rules: SAMPLE_RULES }),
    });
  }
}
export const registerActions = BridgeActions.registerActions;
