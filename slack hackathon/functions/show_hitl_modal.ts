import { DefineFunction, Schema, SlackFunction } from "deno-slack-sdk/mod.ts";
import {
  analyzeDraftWithSalesforce,
  buildSalesforceContext,
  NormalizedSalesforceAiConfig,
  normalizeSalesforceAiConfig,
} from "../services/salesforce_ai.ts";
import { NormalizedSalesforceAuthConfig, normalizeSalesforceAuthConfig } from "../services/salesforce_auth.ts";
import { fetchTableauNextAssets } from "../services/tableau_next.ts";

type Fact = {
  id: string;
  text: string;
  keywords: string[];
};

type Visual = {
  id: string;
  title: string;
  url: string;
  description?: string;
  keywords?: string[];
};

type Suggestion = {
  id: string;
  title: string;
  url: string;
  description?: string;
  keywords?: string[];
};

type RuntimeEnv = Record<string, string | undefined>;

type SlackViewClient = {
  views: {
    open: (args: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
    update: (args: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  };
  chat: {
    postMessage: (args: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  };
};

type EditState = Record<
  string,
  Record<string, { value?: string; selected_channel?: string; selected_conversation?: string }>
>;

type PreviewState = Record<string, Record<string, { selected_options?: Array<{ value: string }> }>>;

type PreviewMetadata = {
  channel_id: string;
  draft: string;
  enriched_draft?: string;
  suggestions: Suggestion[];
  visualizations: Visual[];
  insights: string[];
  summary?: string;
};

type OpenAiConfig = {
  apiKey: string;
  model: string;
};

type AiAnalysis = {
  summary?: string;
  fact_ids?: string[];
  suggestion_ids?: string[];
  visualization_ids?: string[];
  facts?: string[];
  suggestions?: Suggestion[];
  visualizations?: Visual[];
};

const EDIT_MODAL_CALLBACK = "hitl_edit_modal";
const PREVIEW_MODAL_CALLBACK = "hitl_preview_modal";
const BACK_ACTION_ID = "hitl_back_to_edit";
const ANALYZE_ACTION_ID = "hitl_analyze_message";
const VISUALIZATIONS_BLOCK_ID = "visualizations_block";
const VISUALIZATIONS_ACTION_ID = "visualizations";
const ESCALATION_CHANNEL_ENV = "ESCALATION_CHANNEL";
const MOCK_CREATE_CANVAS_ACTION_ID = "mock_create_canvas";
const MOCK_SCHEDULE_FOLLOW_UP_ACTION_ID = "mock_schedule_follow_up";
const MOCK_ESCALATE_ACTION_ID = "mock_escalate_routing";

type MockActionKey = "canvas" | "followup" | "escalate";

const MOCK_ACTION_CONFIGS: Record<
  MockActionKey,
  {
    action_id: string;
    text: string;
    style?: "primary" | "danger";
  }
> = {
  canvas: {
    action_id: MOCK_CREATE_CANVAS_ACTION_ID,
    text: "Create Canvas",
    style: "primary",
  },
  followup: {
    action_id: MOCK_SCHEDULE_FOLLOW_UP_ACTION_ID,
    text: "Schedule Follow-up",
  },
  escalate: {
    action_id: MOCK_ESCALATE_ACTION_ID,
    text: "Escalate Case",
    style: "danger",
  },
};

const SEVERITY_SCENARIOS: Array<{
  level: string;
  emoji: string;
  actions: MockActionKey[];
}> = [
  { level: "Informational", emoji: ":information_source:", actions: ["canvas"] },
  { level: "Important", emoji: ":warning:", actions: ["canvas", "followup"] },
  {
    level: "Critical",
    emoji: ":rotating_light:",
    actions: ["canvas", "followup", "escalate"],
  },
];

const FALLBACK_FACTS: Fact[] = [
  {
    id: "pipeline-coverage",
    text: "Pipeline coverage is at 105% of target.",
    keywords: ["pipeline", "coverage", "target"],
  },
  {
    id: "q3-forecast",
    text: "Q3 forecast remains on track for +8% YoY.",
    keywords: ["q3", "forecast", "yoY"],
  },
  {
    id: "acme-arr",
    text: "ACME Corp ARR is trending up 5% quarter over quarter.",
    keywords: ["acme", "arr", "quarter"],
  },
];

const FALLBACK_VISUALIZATIONS: Visual[] = [
  {
    id: "pipeline-visualization",
    title: "Sales Pipeline Dashboard",
    url: "https://orgfarm-9958428489.lightning.force.com/tableau/visualization/Open_Pipeline_by_Bucket_and_Stage/view",
    description: "Live Tableau Next view of pipeline health",
    keywords: ["pipeline", "coverage", "health"],
  },
  //pipeline performane trend
  {
    id: "performance-trend",
    title: "Sales Performance Trend",
    url: "https://orgfarm-9958428489.lightning.force.com/tableau/visualization/Pipeline_Performance_Trend/view",
    description: "Tableau Next view of sales performance over time",
    keywords: ["performance", "trend", "sales"],
  },
  //Open Opportunities by Stage
  {
    id: "open-opportunities-stage",
    title: "Open Opportunities by Stage",
    url: "https://orgfarm-9958428489.lightning.force.com/tableau/visualization/Open_Opportunities_by_Stage/view",
    description: "Tableau Next view of open opportunities categorized by stage",
    keywords: ["opportunities", "stage", "sales"],
  },
];

const FALLBACK_DASHBOARDS: Suggestion[] = [
  {
    id: "sales-cloud-dashboard",
    title: "Sales cloud Dashboard",
    url: "https://orgfarm-9958428489.lightning.force.com/tableau/dashboard/Sales_Cloud_Dashboard/view",
    description: "Comprehensive sales cloud performance overview",
    keywords: ["pipeline", "coverage", "health", "performance", "trend", "sales", "opportunities", "stage"],
  },
];

function loadOpenAiConfig(env: RuntimeEnv): OpenAiConfig | null {
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!apiKey) return null;
  return {
    apiKey,
    model: env.OPENAI_MODEL?.trim() ?? "gpt-4o-mini",
  };
}

async function analyzeDraftWithOpenAi(
  draft: string,
  facts: Fact[],
  dashboards: Suggestion[],
  visuals: Visual[],
  config: OpenAiConfig | null
): Promise<AiAnalysis | null> {
  if (!config) return null;

  const systemPrompt =
    "You are a sales enablement assistant. Given a message draft, pick relevant fact IDs, dashboard IDs, and visualization IDs, then write a concise summary.";

  const factCatalog = facts.map((fact) => `${fact.id}: ${fact.text}`).join("\n");
  const dashboardCatalog = dashboards.map((dash) => `${dash.id}: ${dash.title} — ${dash.description ?? ""}`).join("\n");
  const visualizationCatalog = visuals
    .map((visual) => `${visual.id}: ${visual.title} — ${visual.description ?? ""}`)
    .join("\n");

  const userPrompt = `Message draft:\n"""${draft}"""\n\nAvailable facts:\n${factCatalog}\n\nAvailable dashboards:\n${dashboardCatalog}\n\nAvailable visualizations:\n${visualizationCatalog}\n\nRespond as JSON with keys summary, fact_ids, suggestion_ids, visualization_ids.`;

  try {
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        response_format: { type: "json_object" },
      }),
    });

    if (!response.ok) {
      console.error("OpenAI analysis failed", await response.text());
      return null;
    }

    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = json.choices?.[0]?.message?.content;
    if (!content) return null;

    try {
      const parsed = JSON.parse(content) as AiAnalysis;
      return parsed;
    } catch (error) {
      console.error("Failed to parse OpenAI JSON", error, content);
      return null;
    }
  } catch (error) {
    console.error("OpenAI request threw", error);
    return null;
  }
}

async function resolveChannelId(client: SlackViewClient, provided: string | undefined): Promise<string | undefined> {
  if (!provided || provided.trim().length === 0) return undefined;
  const trimmed = provided.trim();
  if (/^[CG][A-Z0-9]+$/i.test(trimmed)) {
    return trimmed;
  }

  if (!client.conversations?.list) return undefined;

  const targetName = trimmed.replace(/^#/, "").toLowerCase();
  let cursor: string | undefined;
  try {
    do {
      const response = await client.conversations.list({
        cursor,
        limit: 200,
        types: "public_channel,private_channel",
      });
      if (!response.ok || !response.channels) {
        console.warn("Failed to resolve channel name", response.error);
        return undefined;
      }

      const match = response.channels.find((channel) => {
        const names = [channel.name, channel.name_normalized].filter(Boolean).map((name) => name!.toLowerCase());
        return names.includes(targetName);
      });
      if (match?.id) {
        return match.id;
      }

      cursor = response.response_metadata?.next_cursor;
    } while (cursor && cursor.length > 0);
  } catch (error) {
    console.error("Error resolving channel name", error);
  }

  return undefined;
}

type IntegrationConfigs = {
  salesforceAuth: NormalizedSalesforceAuthConfig | null;
  salesforceAi: NormalizedSalesforceAiConfig | null;
  openAi: OpenAiConfig | null;
};

function buildIntegrationConfigs(env: RuntimeEnv | undefined): IntegrationConfigs {
  const runtimeEnv = env ?? {};
  const hasSalesforceAuthValues = [
    runtimeEnv.SALESFORCE_CONNECTED_APP_CLIENT_ID,
    runtimeEnv.SALESFORCE_CONNECTED_APP_USERNAME,
    runtimeEnv.SALESFORCE_CONNECTED_APP_PRIVATE_KEY,
  ].some((value) => value && value.trim().length > 0);

  const salesforceAuth = hasSalesforceAuthValues
    ? normalizeSalesforceAuthConfig({
        loginUrl: runtimeEnv.SALESFORCE_LOGIN_URL,
        clientId: runtimeEnv.SALESFORCE_CONNECTED_APP_CLIENT_ID,
        username: runtimeEnv.SALESFORCE_CONNECTED_APP_USERNAME,
        privateKey: runtimeEnv.SALESFORCE_CONNECTED_APP_PRIVATE_KEY,
        apiVersion: runtimeEnv.SALESFORCE_API_VERSION,
      })
    : null;

  const salesforceAi = runtimeEnv.SALESFORCE_AI_PATH
    ? normalizeSalesforceAiConfig({
        aiPath: runtimeEnv.SALESFORCE_AI_PATH,
        model: runtimeEnv.SALESFORCE_AI_MODEL,
      })
    : null;

  const openAi = loadOpenAiConfig(runtimeEnv);

  return {
    salesforceAuth,
    salesforceAi,
    openAi,
  };
}

async function generateAiAnalysis(
  draft: string,
  facts: Fact[],
  dashboards: Suggestion[],
  visuals: Visual[],
  configs: IntegrationConfigs
): Promise<AiAnalysis | null> {
  const contextObject = buildSalesforceContext({ facts, dashboards, visualizations: visuals });

  if (configs.salesforceAuth && configs.salesforceAi) {
    try {
      const salesforceAnalysis = await analyzeDraftWithSalesforce(
        draft,
        contextObject,
        configs.salesforceAuth,
        configs.salesforceAi
      );
      if (salesforceAnalysis) {
        return salesforceAnalysis as AiAnalysis;
      }
    } catch (error) {
      console.error("Salesforce analysis failed, falling back", error);
    }
  }

  return analyzeDraftWithOpenAi(draft, facts, dashboards, visuals, configs.openAi);
}

export const ShowHitlModalFunctionDefinition = DefineFunction({
  callback_id: "show_hitl_modal",
  title: "Show HITL modal",
  description: "Preview a message inside the modal and post on confirmation",
  source_file: "functions/show_hitl_modal.ts",
  input_parameters: {
    properties: {
      interactivity: {
        type: Schema.slack.types.interactivity,
      },
    },
    required: ["interactivity"],
  },
  output_parameters: {
    properties: {},
    required: [],
  },
});

function buildEditView(channelId?: string, draft?: string, summaryOverride?: string) {
  return {
    type: "modal",
    callback_id: EDIT_MODAL_CALLBACK,
    title: { type: "plain_text", text: "Human-in-the-loop" },
    submit: { type: "plain_text", text: "Preview" },
    close: { type: "plain_text", text: "Cancel" },
    blocks: [
      {
        type: "input",
        block_id: "channel_block",
        element: {
          type: "channels_select",
          action_id: "channel",
          initial_channel: channelId,
        },
        label: { type: "plain_text", text: "Channel" },
      },
      {
        type: "input",
        block_id: "draft_block",
        element: {
          type: "plain_text_input",
          action_id: "draft",
          multiline: true,
          initial_value: draft,
        },
        label: { type: "plain_text", text: "Message" },
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: ANALYZE_ACTION_ID,
            text: { type: "plain_text", text: "Analyze message" },
            value: "analyze",
          },
        ],
      },
      {
        type: "section",
        block_id: "summary_block",
        text: {
          type: "mrkdwn",
          text:
            summaryOverride ??
            (draft && draft.trim().length > 0 ? `*Summary:*\n${draft}` : "_No message to summarize yet._"),
        },
      },
    ],
  };
}

function buildPreviewView(metadata: PreviewMetadata) {
  const { channel_id, draft, enriched_draft, suggestions, visualizations, insights, summary } = metadata;
  const blocks: Array<Record<string, unknown>> = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text:
          enriched_draft && enriched_draft.length > 0 ? enriched_draft : draft.length > 0 ? draft : "(Empty message)",
      },
    },
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `Channel: <#${channel_id}>`,
        },
      ],
    },
  ];

  if (summary && summary.trim().length > 0) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*AI Summary*\n${summary}`,
      },
    });
  }

  if (insights.length > 0) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*Key Facts*\n${insights.map((line) => `• ${line}`).join("\n")}`,
      },
    });
  }

  if (suggestions.length > 0) {
    blocks.push({
      type: "input",
      block_id: "suggestions_block",
      optional: true,
      label: { type: "plain_text", text: "Suggested links (leave blank to include all)" },
      element: {
        type: "checkboxes",
        action_id: "suggestions",
        options: suggestions.map((suggestion) => ({
          text: { type: "plain_text", text: suggestion.title },
          description: suggestion.description ? { type: "plain_text", text: suggestion.description } : undefined,
          value: suggestion.id,
        })),
      },
    });
  }

  if (visualizations.length > 0) {
    blocks.push({
      type: "input",
      block_id: VISUALIZATIONS_BLOCK_ID,
      optional: true,
      label: { type: "plain_text", text: "Suggested visualizations (leave blank to include all)" },
      element: {
        type: "checkboxes",
        action_id: VISUALIZATIONS_ACTION_ID,
        options: visualizations.map((visual) => ({
          text: { type: "plain_text", text: visual.title },
          description: visual.description ? { type: "plain_text", text: visual.description } : undefined,
          value: visual.id,
        })),
      },
    });
  }

  blocks.push({
    type: "actions",
    elements: [
      {
        type: "button",
        action_id: BACK_ACTION_ID,
        text: { type: "plain_text", text: "Back" },
        value: JSON.stringify(metadata),
      },
    ],
  });

  return {
    type: "modal",
    callback_id: PREVIEW_MODAL_CALLBACK,
    private_metadata: JSON.stringify(metadata),
    title: { type: "plain_text", text: "Preview" },
    submit: { type: "plain_text", text: "Post" },
    close: { type: "plain_text", text: "Cancel" },
    blocks,
  };
}

function pickFactsByIds(ids: string[] | undefined, facts: Fact[]): string[] {
  if (!ids || ids.length === 0) return [];
  const catalog = new Map(facts.map((fact) => [fact.id, fact.text] as const));
  return ids.flatMap((id) => (catalog.get(id) ? [catalog.get(id)!] : []));
}

function pickDashboardsByIds(ids: string[] | undefined, dashboards: Suggestion[]): Suggestion[] {
  if (!ids || ids.length === 0) return [];
  const catalog = new Map(dashboards.map((dash) => [dash.id, dash] as const));
  return ids.flatMap((id) => (catalog.get(id) ? [catalog.get(id)!] : []));
}

function pickVisualsByIds(ids: string[] | undefined, visuals: Visual[]): Visual[] {
  if (!ids || ids.length === 0) return [];
  const catalog = new Map(visuals.map((visual) => [visual.id, visual] as const));
  return ids.flatMap((id) => (catalog.get(id) ? [catalog.get(id)!] : []));
}

function heuristicFactMatches(draft: string, facts: Fact[]): string[] {
  const lowered = draft.toLowerCase();
  return facts
    .filter((fact) => fact.keywords.some((kw) => lowered.includes(kw.toLowerCase())))
    .map((fact) => fact.text);
}

function heuristicDashboardMatches(draft: string, dashboards: Suggestion[]): Suggestion[] {
  const lowered = draft.toLowerCase();
  const matches = dashboards.filter((dash) => {
    const tokens = [dash.title, dash.description ?? "", ...(dash.keywords ?? [])].join(" ").toLowerCase();
    return lowered.split(/\W+/).some((word) => word && tokens.includes(word));
  });
  return matches.length > 0 ? matches : dashboards.slice(0, 1);
}

function heuristicVisualizationMatches(draft: string, visuals: Visual[]): Visual[] {
  const lowered = draft.toLowerCase();
  const matches = visuals.filter((visual) => {
    const tokens = [visual.title, visual.description ?? "", ...(visual.keywords ?? [])].join(" ").toLowerCase();
    return lowered.split(/\W+/).some((word) => word && tokens.includes(word));
  });
  return matches.length > 0 ? matches : visuals.slice(0, 1);
}

async function getInsightsAndSuggestions(
  draft: string,
  configs: IntegrationConfigs
): Promise<{
  summary?: string;
  insights: string[];
  suggestions: Suggestion[];
  visualizations: Visual[];
}> {
  const facts = FALLBACK_FACTS;

  const tableauAssets = configs.salesforceAuth
    ? await fetchTableauNextAssets(draft, configs.salesforceAuth).catch((error) => {
        console.error("Tableau Next asset lookup failed", error);
        return null;
      })
    : null;

  const availableDashboards = tableauAssets?.dashboards?.length
    ? tableauAssets.dashboards.map((asset) => ({
        id: asset.id,
        title: asset.title,
        url: asset.url,
        description: asset.description,
        keywords: asset.keywords,
      }))
    : FALLBACK_DASHBOARDS;

  const availableVisuals = tableauAssets?.visualizations?.length
    ? tableauAssets.visualizations.map((asset) => ({
        id: asset.id,
        title: asset.title,
        url: asset.url,
        description: asset.description,
        keywords: asset.keywords,
      }))
    : FALLBACK_VISUALIZATIONS;

  const analysis = await generateAiAnalysis(draft, facts, availableDashboards, availableVisuals, configs);

  const analysisFacts = analysis?.facts ?? [];
  const factMatchesFromIds = pickFactsByIds(analysis?.fact_ids, facts);
  const combinedFacts = analysisFacts.length > 0 ? analysisFacts : factMatchesFromIds;
  const finalInsights = combinedFacts.length > 0 ? combinedFacts : heuristicFactMatches(draft, facts);

  const suggestionsFromIds = pickDashboardsByIds(analysis?.suggestion_ids, availableDashboards);
  const analysisSuggestions = analysis?.suggestions ?? [];
  const finalSuggestions =
    analysisSuggestions.length > 0
      ? analysisSuggestions
      : suggestionsFromIds.length > 0
      ? suggestionsFromIds
      : heuristicDashboardMatches(draft, availableDashboards);

  const visualsFromIds = pickVisualsByIds(analysis?.visualization_ids, availableVisuals);
  const analysisVisuals = analysis?.visualizations ?? [];
  const finalVisuals =
    analysisVisuals.length > 0
      ? analysisVisuals
      : visualsFromIds.length > 0
      ? visualsFromIds
      : heuristicVisualizationMatches(draft, availableVisuals);

  return {
    summary: analysis?.summary,
    insights: finalInsights,
    suggestions: finalSuggestions,
    visualizations: finalVisuals,
  };
}

/**
 * Enriches the draft by:
 * 1) Auto-linking up to two known suggestion titles if they appear in the text.
 * 2) Auto-linking the SECOND WORD of the message to the FIRST suggestion's URL (or a fallback) if present.
 * 3) Appending a generic AI summary insight if no summary text is provided.
 */
function enrichDraftWithAnalysis(
  draft: string,
  suggestions: Suggestion[],
  insights: string[],
  summary?: string
): string {
  let enriched = draft.trim();
  if (!enriched) {
    enriched = "Empty message";
  }

  // Helper: hyperlink the second word to a given URL
  function hyperlinkSecondWord(text: string, url: string): string {
    // Matches: [leading & first token][second token][rest...]
    const m = text.match(/^(\s*\S+\s+)(\S+)([\s\S]*)$/);
    if (!m) return text; // fewer than 2 tokens
    const [, before, second, after] = m;
    // If already a Slack link, skip
    if (/^<[^>\|]+\|[^>]+>$/.test(second)) return text;
    return `${before}<${url}|${second}>${after}`;
  }

  // 1) Link suggestion titles found in the text (first two suggestions)
  const firstSuggestions = suggestions.slice(0, 2);
  firstSuggestions.forEach((suggestion) => {
    const pattern = new RegExp(`\\b${suggestion.title.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}\\b`, "i");
    if (pattern.test(enriched)) {
      enriched = enriched.replace(pattern, `<${suggestion.url}|${suggestion.title}>`);
    }
  });

  // 2) Also link the second word to the first suggestion (or fallback)
  if (suggestions.length > 0) {
    enriched = hyperlinkSecondWord(enriched, suggestions[0].url);
  } else {
    enriched = hyperlinkSecondWord(enriched, "https://example.com");
  }

  // 3) Add a mock "AI Summary" insight once
  if (!summary && !insights.some((line) => line.startsWith("AI Summary:"))) {
    insights.push("This draft reads clearly and highlights positive momentum (mock analysis).");
  }

  return enriched;
}

const ShowHitlModal = SlackFunction(ShowHitlModalFunctionDefinition, async ({ inputs, client }) => {
  await (client as SlackViewClient).views.open({
    interactivity_pointer: inputs.interactivity.interactivity_pointer,
    view: buildEditView(),
  });

  return { completed: false };
});

// Submit on Edit: go to Preview modal (precomputes enriched_draft)
ShowHitlModal.addViewSubmissionHandler(EDIT_MODAL_CALLBACK, async ({ view, env }) => {
  const state = view.state.values as EditState;
  const draft = state.draft_block?.draft?.value ?? "";
  const channelId =
    state.channel_block?.channel?.selected_conversation || state.channel_block?.channel?.selected_channel || "";

  if (!channelId) {
    return {
      response_action: "errors",
      errors: {
        channel_block: "Pick a channel",
      },
    };
  }

  const integrationConfigs = buildIntegrationConfigs(env);
  const { summary, insights, suggestions, visualizations } = await getInsightsAndSuggestions(draft, integrationConfigs);
  const enriched_draft = enrichDraftWithAnalysis(draft, suggestions, [...insights], summary);

  return {
    response_action: "update",
    view: buildPreviewView({
      channel_id: channelId,
      draft,
      enriched_draft,
      suggestions,
      visualizations,
      insights,
      summary,
    }),
  };
});

// Back button in Preview: return to Edit
ShowHitlModal.addBlockActionsHandler(BACK_ACTION_ID, async ({ body, client }) => {
  const value = body.actions?.[0]?.value;
  if (!value || !body.view) return;
  const metadata = JSON.parse(value) as PreviewMetadata;

  await (client as SlackViewClient).views.update({
    view_id: body.view.id,
    hash: body.view.hash,
    view: buildEditView(metadata.channel_id, metadata.draft),
  });
});

// Analyze in Edit: enrich message, add Suggestions + Insights in summary_block (remain on Edit)
ShowHitlModal.addBlockActionsHandler(ANALYZE_ACTION_ID, async ({ body, client, env }) => {
  if (!body.view) return;

  const state = body.view.state?.values as EditState | undefined;
  const draft = state?.draft_block?.draft?.value ?? "";
  const channelId =
    state?.channel_block?.channel?.selected_conversation || state?.channel_block?.channel?.selected_channel || "";

  const integrationConfigs = buildIntegrationConfigs(env);
  const { summary, insights, suggestions, visualizations } = await getInsightsAndSuggestions(draft, integrationConfigs);
  const updatedInsights = [...insights];
  const enrichedDraft = enrichDraftWithAnalysis(draft, suggestions, updatedInsights, summary);

  const suggestionsMd = suggestions.length
    ? `\n*Suggestions:*\n${suggestions
        .map((s) => `• <${s.url}|${s.title}>${s.description ? ` — ${s.description}` : ""}`)
        .join("\n")}`
    : "";
  const insightsMd = updatedInsights.length ? `\n*Facts:*\n${updatedInsights.map((i) => `• ${i}`).join("\n")}` : "";
  const aiSummaryMd = summary ? `\n*AI Summary:*\n${summary}` : "";
  const visualsMd = visualizations.length
    ? `\n*Visualizations:*\n${visualizations
        .map((v) => `• <${v.url}|${v.title}>${v.description ? ` — ${v.description}` : ""}`)
        .join("\n")}`
    : "";
  const summaryMd = `*Summary (AI-enriched):*\n${enrichedDraft}${aiSummaryMd}${suggestionsMd}${visualsMd}${insightsMd}`;

  await (client as SlackViewClient).views.update({
    view_id: body.view.id,
    hash: body.view.hash,
    view: buildEditView(channelId, draft, summaryMd),
  });
});

async function sendMockAck(client: SlackViewClient, userId: string, channelId: string | undefined, text: string) {
  if (!channelId || !client.chat.postEphemeral) return;
  await client.chat.postEphemeral({
    channel: channelId,
    user: userId,
    text,
  });
}

ShowHitlModal.addBlockActionsHandler(MOCK_CREATE_CANVAS_ACTION_ID, async ({ body, client }) => {
  const actionValue = body.actions?.[0]?.value;
  const payload = actionValue ? (JSON.parse(actionValue) as Record<string, string>) : {};
  const channelId = payload.channel_id ?? body.container?.channel_id;
  await sendMockAck(
    client as SlackViewClient,
    body.user.id,
    channelId,
    `Mock automation: would create a Slack Canvas summarizing this ${payload.severity ?? "update"}.`
  );
});

ShowHitlModal.addBlockActionsHandler(MOCK_SCHEDULE_FOLLOW_UP_ACTION_ID, async ({ body, client }) => {
  const actionValue = body.actions?.[0]?.value;
  const payload = actionValue ? (JSON.parse(actionValue) as Record<string, string>) : {};
  const channelId = payload.channel_id ?? body.container?.channel_id;
  await sendMockAck(
    client as SlackViewClient,
    body.user.id,
    channelId,
    `Mock automation: would schedule a follow-up session for this ${payload.severity ?? "update"}.`
  );
});

ShowHitlModal.addBlockActionsHandler(MOCK_ESCALATE_ACTION_ID, async ({ body, client }) => {
  const actionValue = body.actions?.[0]?.value;
  const payload = actionValue ? (JSON.parse(actionValue) as Record<string, string>) : {};
  const channelId = payload.channel_id ?? body.container?.channel_id;
  const target = payload.escalation_target ? `<#${payload.escalation_target}>` : "the escalation channel";
  await sendMockAck(
    client as SlackViewClient,
    body.user.id,
    channelId,
    `Mock automation: would escalate this ${payload.severity ?? "update"} to ${target}.`
  );
});

// Submit on Preview: post the final message (preserve links + include all suggestions if none selected)
ShowHitlModal.addViewSubmissionHandler(PREVIEW_MODAL_CALLBACK, async ({ view, body, client, env }) => {
  const metadata = JSON.parse(view.private_metadata || "{}");
  let {
    channel_id: channelId,
    draft,
    enriched_draft,
    suggestions,
    visualizations,
    insights,
    summary,
  } = metadata as PreviewMetadata;

  if (!channelId) {
    return {
      response_action: "errors",
      errors: {
        channel_block: "Pick a channel",
      },
    };
  }

  const integrationConfigs = buildIntegrationConfigs(env);
  const slackClient = client as SlackViewClient;

  // Safety net: recompute enriched_draft if missing
  if (!enriched_draft || enriched_draft.trim().length === 0) {
    const aiData = await getInsightsAndSuggestions(draft, integrationConfigs);
    summary = summary ?? aiData.summary;
    insights = insights ?? aiData.insights;
    suggestions = suggestions ?? aiData.suggestions;
    visualizations = visualizations ?? aiData.visualizations;
    enriched_draft = enrichDraftWithAnalysis(draft, suggestions, [...(insights ?? [])], summary);
  }

  const state = view.state.values as PreviewState;
  const selectedOptions = state.suggestions_block?.suggestions?.selected_options ?? [];
  const selectedIds = new Set(selectedOptions.map((option) => option.value));
  const selectedVisualOptions = state[VISUALIZATIONS_BLOCK_ID]?.[VISUALIZATIONS_ACTION_ID]?.selected_options ?? [];
  const selectedVisualIds = new Set(selectedVisualOptions.map((option) => option.value));

  // Default behavior: if nothing selected, include ALL suggestions
  let chosenSuggestions: Suggestion[] = [];
  if (selectedIds.size > 0) {
    chosenSuggestions = (suggestions ?? []).filter((s: Suggestion) => selectedIds.has(s.id));
  } else {
    chosenSuggestions = suggestions ?? [];
  }

  let chosenVisualizations: Visual[] = [];
  if (selectedVisualIds.size > 0) {
    chosenVisualizations = (visualizations ?? []).filter((v: Visual) => selectedVisualIds.has(v.id));
  } else {
    chosenVisualizations = visualizations ?? [];
  }

  // Use enriched message so hyperlinks persist
  let finalMessage = (enriched_draft || draft || "").trim();
  if (!finalMessage) {
    finalMessage = "Empty message";
  }

  if (summary && summary.trim().length > 0) {
    finalMessage += `\n\nAI summary:\n${summary}`;
  }

  if (insights && insights.length > 0) {
    finalMessage += `\n\nKey facts:\n${insights.map((line: string) => `• ${line}`).join("\n")}`;
  }

  if (chosenSuggestions.length > 0) {
    const linksText = chosenSuggestions
      .map((s: Suggestion) => `• <${s.url}|${s.title}>${s.description ? ` — ${s.description}` : ""}`)
      .join("\n");
    finalMessage += `\n\nSuggested links:\n${linksText}`;
  }

  if (chosenVisualizations.length > 0) {
    const visualsText = chosenVisualizations
      .map((v: Visual) => `• <${v.url}|${v.title}>${v.description ? ` — ${v.description}` : ""}`)
      .join("\n");
    finalMessage += `\n\nSuggested visualizations:\n${visualsText}`;
  }

  const severityScenario = SEVERITY_SCENARIOS[Math.floor(Math.random() * SEVERITY_SCENARIOS.length)];
  finalMessage += `\n\nSeverity: ${severityScenario.emoji} ${severityScenario.level}`;

  const escalationEnv = env?.ENV?.[ESCALATION_CHANNEL_ENV] ?? env?.[ESCALATION_CHANNEL_ENV];
  let resolvedEscalationTarget = await resolveChannelId(slackClient, escalationEnv ?? channelId);
  if (!resolvedEscalationTarget) {
    resolvedEscalationTarget = (await resolveChannelId(slackClient, "general")) ?? channelId;
  }

  const messageBlocks: Array<Record<string, unknown>> = [];
  const enrichedSection = (enriched_draft || draft || "").trim() || "(Empty message)";
  messageBlocks.push({
    type: "section",
    text: { type: "mrkdwn", text: enrichedSection },
  });

  messageBlocks.push({
    type: "context",
    elements: [
      { type: "mrkdwn", text: `Posted in <#${channelId}>` },
      { type: "mrkdwn", text: `${severityScenario.emoji} *Severity:* ${severityScenario.level}` },
    ],
  });

  if (summary && summary.trim().length > 0) {
    messageBlocks.push({
      type: "section",
      text: { type: "mrkdwn", text: `*AI Summary*\n${summary}` },
    });
  }

  if (insights && insights.length > 0) {
    messageBlocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*Key facts*\n${insights.map((line: string) => `• ${line}`).join("\n")}`,
      },
    });
  }

  if (chosenSuggestions.length > 0) {
    const linksText = chosenSuggestions
      .map((s: Suggestion) => `• <${s.url}|${s.title}>${s.description ? ` — ${s.description}` : ""}`)
      .join("\n");
    messageBlocks.push({
      type: "section",
      text: { type: "mrkdwn", text: `*Suggested links*\n${linksText}` },
    });
  }

  if (chosenVisualizations.length > 0) {
    const visualsText = chosenVisualizations
      .map((v: Visual) => `• <${v.url}|${v.title}>${v.description ? ` — ${v.description}` : ""}`)
      .join("\n");
    messageBlocks.push({
      type: "section",
      text: { type: "mrkdwn", text: `*Suggested visualizations*\n${visualsText}` },
    });
  }

  const actionButtons = severityScenario.actions.map((key) => {
    const config = MOCK_ACTION_CONFIGS[key];
    return {
      type: "button",
      action_id: config.action_id,
      text: { type: "plain_text", text: config.text },
      style: config.style,
      value: JSON.stringify({
        channel_id: channelId,
        severity: severityScenario.level,
        escalation_target: resolvedEscalationTarget ?? channelId,
      }),
    };
  });

  if (actionButtons.length > 0) {
    messageBlocks.push({
      type: "actions",
      elements: actionButtons,
    });
  }

  const postResult = await slackClient.chat.postMessage({
    channel: channelId,
    text: finalMessage,
    blocks: messageBlocks,
  });

  if (!postResult.ok) {
    return {
      response_action: "errors",
      errors: {
        draft_block: postResult.error ?? "Failed to post message",
      },
    };
  }

  return { response_action: "clear" };
});

export default ShowHitlModal;
