import { Trigger } from "deno-slack-sdk/types.ts";
import { HitlWorkflow } from "../workflows/hitl_workflow.ts";

const HitlLinkTrigger: Trigger<typeof HitlWorkflow.definition> = {
  type: "shortcut",
  name: "Human-in-the-loop",
  description: "Rewrite and annotate Slack drafts before posting",
  workflow: `#/workflows/${HitlWorkflow.definition.callback_id}`,
  inputs: {
    interactivity: {
      value: "{{data.interactivity}}",
    },
  },
  shortcut: {
    button_text: "Open Human-in-the-loop",
    type: "link",
  },
};

export default HitlLinkTrigger;
