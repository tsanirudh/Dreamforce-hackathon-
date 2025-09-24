import {
  getSalesforceApiVersion,
  getSalesforceToken,
  NormalizedSalesforceAuthConfig,
} from "./salesforce_auth.ts";

export type SalesforceAiConfig = {
  aiPath?: string;
  model?: string;
};

export type NormalizedSalesforceAiConfig = {
  aiPath: string;
  model?: string;
};

type SalesforceAiPayload = {
  prompt: string;
  model?: string;
  context?: Record<string, unknown>;
};

type SalesforceAiResult = {
  summary?: string;
  facts?: string[];
  fact_ids?: string[];
  suggestions?: Array<{
    id: string;
    title: string;
    url: string;
    description?: string;
    keywords?: string[];
  }>;
  suggestion_ids?: string[];
  visualizations?: Array<{
    id: string;
    title: string;
    url: string;
    description?: string;
    keywords?: string[];
  }>;
  visualization_ids?: string[];
};

type SalesforceAiError = {
  error?: string;
  error_description?: string;
};

export type SalesforceAnalysis = SalesforceAiResult;

export function normalizeSalesforceAiConfig(
  raw: SalesforceAiConfig,
): NormalizedSalesforceAiConfig | null {
  if (!raw.aiPath || raw.aiPath.trim().length === 0) {
    console.error("Salesforce AI endpoint is not configured");
    return null;
  }

  return {
    aiPath: raw.aiPath.trim(),
    model: raw.model?.trim(),
  };
}

export async function analyzeDraftWithSalesforce(
  draft: string,
  context: SalesforceAiPayload["context"],
  authConfig: NormalizedSalesforceAuthConfig,
  aiConfig: NormalizedSalesforceAiConfig,
): Promise<SalesforceAnalysis | null> {
  const salesforceToken = await getSalesforceToken(authConfig);
  if (!salesforceToken) {
    return null;
  }

  const payload: SalesforceAiPayload = {
    prompt: draft,
    model: aiConfig.model,
    context,
  };

  const url = aiConfig.aiPath.startsWith("http")
    ? aiConfig.aiPath
    : new URL(aiConfig.aiPath, salesforceToken.instanceUrl).toString();

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${salesforceToken.accessToken}`,
        "Content-Type": "application/json",
        "Sforce-Call-Options": `client=slack-hitl;api=${getSalesforceApiVersion(authConfig)}`,
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      let details: SalesforceAiError | string = await response.text();
      try {
        details = JSON.parse(details);
      } catch {
        // ignore JSON parse failures
      }
      console.error("Salesforce AI request failed", response.status, details);
      if (response.status === 401 || response.status === 403) {
        await getSalesforceToken(authConfig, true);
      }
      return null;
    }

    const result = (await response.json()) as SalesforceAiResult;
    return result;
  } catch (error) {
    console.error("Salesforce AI request threw", error);
    return null;
  }
}

export function buildSalesforceContext(input: {
  facts?: Array<{ id: string; text: string; keywords?: string[] }>;
  dashboards?: Array<
    { id: string; title: string; url: string; description?: string; keywords?: string[] }
  >;
  visualizations?: Array<
    { id: string; title: string; url: string; description?: string; keywords?: string[] }
  >;
}): Record<string, unknown> {
  return {
    facts: input.facts?.map((fact) => ({ id: fact.id, text: fact.text })),
    dashboards: input.dashboards?.map((dash) => ({
      id: dash.id,
      title: dash.title,
      url: dash.url,
      description: dash.description,
    })),
    visualizations: input.visualizations?.map((visual) => ({
      id: visual.id,
      title: visual.title,
      url: visual.url,
      description: visual.description,
    })),
  };
}
