import { DefineDatastore, Schema } from "deno-slack-sdk/mod.ts";

export const EntityLinksDatastore = DefineDatastore({
  name: "entity_links",
  primary_key: "phrase",
  attributes: {
    phrase: {
      type: Schema.types.string,
      description: "Canonical phrase users can search for",
    },
    label: {
      type: Schema.types.string,
      description: "User-friendly label exposed in the UI",
    },
    url: {
      type: Schema.types.string,
      description: "Deep link to the source of truth",
    },
    system: {
      type: Schema.types.string,
      description: "Source system such as Salesforce or Tableau",
    },
    notes: {
      type: Schema.types.string,
      description: "Optional context rendered in previews",
    },
  },
});
