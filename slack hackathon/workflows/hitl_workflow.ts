import { DefineWorkflow, Schema } from "deno-slack-sdk/mod.ts";
import { ShowHitlModalFunctionDefinition } from "../functions/show_hitl_modal.ts";

export const HitlWorkflow = DefineWorkflow({
  callback_id: "hitl_workflow",
  title: "HITL Drafting",
  description: "Preview and post messages without leaving the modal",
  input_parameters: {
    properties: {
      interactivity: {
        type: Schema.slack.types.interactivity,
      },
    },
    required: ["interactivity"],
  },
});

HitlWorkflow.addStep(ShowHitlModalFunctionDefinition, {
  interactivity: HitlWorkflow.inputs.interactivity,
});

export default HitlWorkflow;
