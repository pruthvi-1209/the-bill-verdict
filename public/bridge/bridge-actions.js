// Reads The Bill Verdict shares with other agent sites through its action bridge.
// Only public glossary information; no visitor bill, note or state is shared.
import { TERMS } from "../audit.js";

class BridgeActions {
  static registerActions(actions) {
    actions.register({
      name: "explain_term",
      description: "Explain one medical or insurance term in plain English from The Bill Verdict's public glossary.",
      effect: "read",
      availability: "bridge",
      callerOrigins: ["*"],
      inputSchema: { type: "object", properties: { term: { type: "string" } }, required: ["term"], additionalProperties: false },
      execute: (args) => {
        const term = TERMS[String(args.term || "").toLowerCase()];
        return term ? { ok: true, term } : { ok: false, reason: "Cannot verify this term; The Bill Verdict does not invent definitions." };
      },
    });
  }
}
export const registerActions = BridgeActions.registerActions;
