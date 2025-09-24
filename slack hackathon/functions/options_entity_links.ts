import { DefineFunction, Schema, SlackFunction } from "deno-slack-sdk/mod.ts";
import { EntityLinksDatastore } from "../datastores/entity_links.ts";
import type { SlackDatastoreClient } from "./annotate.ts";

export const OptionsEntityLinksFunction = DefineFunction({
  callback_id: "options_entity_links",
  title: "Entity Link Options",
  description: "Provide datastore-backed options for phrase links",
  source_file: "functions/options_entity_links.ts",
  input_parameters: {
    properties: {
      query: {
        type: Schema.types.string,
        description: "User supplied query string",
      },
      limit: {
        type: Schema.types.number,
        description: "Maximum number of options to return",
      },
    },
    required: [],
  },
  output_parameters: {
    properties: {
      options: {
        type: Schema.types.array,
        items: { type: Schema.slack.types.option },
      },
    },
    required: ["options"],
  },
});

type OptionRecord = {
  phrase: string;
  label: string;
  url: string;
  system?: string;
  notes?: string;
};

export type EntityLinkOption = {
  encoded: string;
  label: string;
  description?: string;
};

type FetchOptionsConfig = {
  limit?: number;
  includeFallback?: boolean;
};

const DEFAULT_LIMIT = 10;

function normalizeQuery(raw: string): { normalized: string; sanitized: string } {
  const normalized = (raw ?? "").trim();
  return {
    normalized,
    sanitized: normalized.replace(/^#+/, "").toLowerCase(),
  };
}

export async function fetchEntityLinkOptions(
  client: SlackDatastoreClient,
  rawQuery: string,
  config: FetchOptionsConfig = {},
): Promise<EntityLinkOption[]> {
  const { normalized, sanitized } = normalizeQuery(rawQuery);
  const limit = config.limit && config.limit > 0 ? Math.min(config.limit, 25) : DEFAULT_LIMIT;

  if (!sanitized) {
    return [];
  }

  const response = await client.apps.datastore.query<OptionRecord>({
    datastore: EntityLinksDatastore.name,
    limit,
    expression: sanitized
      ? {
        filter: {
          operator: "OR",
          inputs: [
            { operator: "CONTAINS", attribute: "phrase", value: sanitized },
            { operator: "CONTAINS", attribute: "label", value: sanitized },
            { operator: "CONTAINS", attribute: "system", value: sanitized },
          ],
        },
      }
      : undefined,
  });

  if (!response.ok) {
    const message = response.error ?? "Unknown datastore error";
    console.error("entity_links datastore query failed", message);
    throw new Error(message);
  }

  const options: EntityLinkOption[] = (response.items ?? []).map((item) => ({
    encoded: JSON.stringify({
      phrase: item.phrase,
      label: item.label || item.phrase,
      url: item.url,
      system: item.system,
      notes: item.notes,
    }),
    label: item.label || item.phrase,
    description: [item.system, item.notes].filter(Boolean).join(" • ") || undefined,
  }));

  if (config.includeFallback && normalized && options.length === 0) {
    options.push({
      encoded: JSON.stringify({
        phrase: normalized,
        label: normalized,
        url: normalized,
        system: "Custom",
      }),
      label: `Use “${normalized}” as a custom link`,
      description: "Paste a URL after selecting this option",
    });
  }

  return options;
}

export default SlackFunction(OptionsEntityLinksFunction, async ({ inputs, client }) => {
  try {
    const options = await fetchEntityLinkOptions(
      client as SlackDatastoreClient,
      inputs.query ?? "",
      {
        limit: inputs.limit && inputs.limit > 0 ? inputs.limit : DEFAULT_LIMIT,
        includeFallback: true,
      },
    );

    return {
      outputs: {
        options: options.map((option) => ({
          value: option.encoded,
          label: option.label,
          description: option.description,
        })),
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : `${error}`;
    return {
      error: `Unable to load saved links. ${message}`,
    };
  }
});
