import {
  getSalesforceApiVersion,
  getSalesforceToken,
  NormalizedSalesforceAuthConfig,
} from "./salesforce_auth.ts";

export type TableauAsset = {
  id: string;
  title: string;
  url: string;
  description?: string;
  keywords?: string[];
};

type WaveDashboard = {
  id: string;
  name?: string;
  label?: string;
  description?: string;
  url?: string;
  type?: string;
  createdBy?: {
    name?: string;
  };
};

type WaveLens = {
  id: string;
  name?: string;
  label?: string;
  description?: string;
  url?: string;
  visualizationType?: string;
  createdBy?: {
    name?: string;
  };
};

function uniqueById(assets: TableauAsset[]): TableauAsset[] {
  const seen = new Map<string, TableauAsset>();
  for (const asset of assets) {
    if (!seen.has(asset.id)) {
      seen.set(asset.id, asset);
    }
  }
  return Array.from(seen.values());
}

function buildAssetUrl(instanceUrl: string, relativeUrl = ""): string {
  return relativeUrl ? new URL(relativeUrl, instanceUrl).toString() : instanceUrl;
}

function normalizeDashboards(
  instanceUrl: string,
  dashboards: WaveDashboard[],
): TableauAsset[] {
  return dashboards.map((dashboard) => ({
    id: dashboard.id,
    title: dashboard.label ?? dashboard.name ?? dashboard.id,
    url: buildAssetUrl(instanceUrl, dashboard.url ?? `/analytics/dashboard/${dashboard.id}`),
    description: dashboard.description ?? dashboard.createdBy?.name,
    keywords: [dashboard.type ?? "dashboard"],
  }));
}

function normalizeLenses(
  instanceUrl: string,
  lenses: WaveLens[],
): TableauAsset[] {
  return lenses.map((lens) => ({
    id: lens.id,
    title: lens.label ?? lens.name ?? lens.id,
    url: buildAssetUrl(instanceUrl, lens.url ?? `/analytics/lens/${lens.id}`),
    description: lens.description ?? lens.createdBy?.name,
    keywords: [lens.visualizationType ?? "lens"],
  }));
}

export async function fetchTableauNextAssets(
  draft: string,
  authConfig: NormalizedSalesforceAuthConfig,
): Promise<{ dashboards: TableauAsset[]; visualizations: TableauAsset[] } | null> {
  const token = await getSalesforceToken(authConfig);
  if (!token) return null;

  const apiVersion = getSalesforceApiVersion(authConfig);

  try {
    const [dashboardsResp, lensesResp] = await Promise.all([
      fetch(`${token.instanceUrl}/services/data/${apiVersion}/wave/dashboards`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token.accessToken}`,
          Accept: "application/json",
        },
      }),
      fetch(`${token.instanceUrl}/services/data/${apiVersion}/wave/lenses`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token.accessToken}`,
          Accept: "application/json",
        },
      }),
    ]);

    if (!dashboardsResp.ok) {
      console.error(
        "Salesforce dashboards request failed",
        dashboardsResp.status,
        await dashboardsResp.text(),
      );
      return null;
    }
    if (!lensesResp.ok) {
      console.error("Salesforce lenses request failed", lensesResp.status, await lensesResp.text());
      return null;
    }

    const dashboardsJson = await dashboardsResp.json() as { dashboards?: WaveDashboard[] };
    const lensesJson = await lensesResp.json() as { lenses?: WaveLens[] };

    const dashboards = normalizeDashboards(token.instanceUrl, dashboardsJson.dashboards ?? []);
    const visualizations = normalizeLenses(token.instanceUrl, lensesJson.lenses ?? []);

    if (draft.trim().length === 0) {
      return {
        dashboards: dashboards.slice(0, 5),
        visualizations: visualizations.slice(0, 5),
      };
    }

    const lowered = draft.toLowerCase();
    const matchesText = (asset: TableauAsset) =>
      asset.title.toLowerCase().includes(lowered) ||
      (asset.description && asset.description.toLowerCase().includes(lowered)) ||
      (asset.keywords ?? []).some((kw) => kw.toLowerCase().includes(lowered));

    const matchedDashboards = dashboards.filter(matchesText);
    const matchedVisuals = visualizations.filter(matchesText);

    return {
      dashboards: uniqueById([...matchedDashboards.slice(0, 5), ...dashboards.slice(0, 2)]),
      visualizations: uniqueById([...matchedVisuals.slice(0, 5), ...visualizations.slice(0, 3)]),
    };
  } catch (error) {
    console.error("Salesforce Tableau Next request threw", error);
    return null;
  }
}
