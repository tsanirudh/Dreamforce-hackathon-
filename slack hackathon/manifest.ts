import { Manifest } from "deno-slack-sdk/mod.ts";
import { HitlWorkflow } from "./workflows/hitl_workflow.ts";
import { EntityLinksDatastore } from "./datastores/entity_links.ts";

export default Manifest({
  name: "The Human Factor",
  description: "Rewrite Slack drafts, link phrases to trusted sources, and keep humans in control.",
  icon: "assets/default_new_app_icon.png",
  workflows: [HitlWorkflow],
  outgoingDomains: ["salesforce.com", "force.com", "tableau.com", "api.openai.com"],
  datastores: [EntityLinksDatastore],
  botScopes: [
    "chat:write",
    "chat:write.public",
    "commands",
    "datastore:read",
    "datastore:write",
    "triggers:write",
    "links:read",
  ],
});
