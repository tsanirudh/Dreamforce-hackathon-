const JWT_AUDIENCE_DEFAULT = "https://login.salesforce.com";

export type SalesforceAuthConfig = {
  loginUrl?: string;
  clientId?: string;
  username?: string;
  privateKey?: string;
  apiVersion?: string;
};

export type NormalizedSalesforceAuthConfig = {
  loginUrl: string;
  clientId: string;
  username: string;
  privateKey: string;
  apiVersion: string;
};

export type SalesforceToken = {
  accessToken: string;
  instanceUrl: string;
  issuedAt: number;
  expiresIn?: number;
};

type CachedToken = {
  key: string;
  token: SalesforceToken;
};

let cachedToken: CachedToken | null = null;

function base64UrlEncode(input: Uint8Array): string {
  let binary = "";
  input.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  const base64 = btoa(binary);
  return base64.replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function utf8Encode(input: string): Uint8Array {
  return new TextEncoder().encode(input);
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const sanitized = pem.replace(/-----BEGIN [^-]+-----/, "")
    .replace(/-----END [^-]+-----/, "")
    .replace(/\s+/g, "");
  const binary = atob(sanitized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function buildConfigKey(config: NormalizedSalesforceAuthConfig): string {
  return [config.loginUrl, config.clientId, config.username].join("|");
}

async function signJwt(config: NormalizedSalesforceAuthConfig): Promise<string | null> {
  const header = {
    alg: "RS256",
    typ: "JWT",
  };

  const issuedAt = Math.floor(Date.now() / 1000);
  const payload = {
    iss: config.clientId,
    sub: config.username,
    aud: config.loginUrl,
    exp: issuedAt + 3 * 60,
  };

  const headerSegment = base64UrlEncode(utf8Encode(JSON.stringify(header)));
  const payloadSegment = base64UrlEncode(utf8Encode(JSON.stringify(payload)));
  const unsignedToken = `${headerSegment}.${payloadSegment}`;

  try {
    const keyData = pemToArrayBuffer(config.privateKey);
    const cryptoKey = await crypto.subtle.importKey(
      "pkcs8",
      keyData,
      {
        name: "RSASSA-PKCS1-v1_5",
        hash: "SHA-256",
      },
      false,
      ["sign"],
    );

    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      utf8Encode(unsignedToken),
    );

    const signedSegment = base64UrlEncode(new Uint8Array(signature));
    return `${unsignedToken}.${signedSegment}`;
  } catch (error) {
    console.error("Failed to sign Salesforce JWT", error);
    return null;
  }
}

export function normalizeSalesforceAuthConfig(
  raw: SalesforceAuthConfig,
): NormalizedSalesforceAuthConfig | null {
  const loginUrl = raw.loginUrl && raw.loginUrl.trim().length > 0
    ? raw.loginUrl
    : JWT_AUDIENCE_DEFAULT;
  const clientId = raw.clientId?.trim();
  const username = raw.username?.trim();
  const privateKey = raw.privateKey?.trim();
  const apiVersion = raw.apiVersion?.trim() ?? "v58.0";

  if (!clientId || !username || !privateKey) {
    console.error("Salesforce connected app credentials missing");
    return null;
  }

  return {
    loginUrl,
    clientId,
    username,
    privateKey,
    apiVersion,
  };
}

export async function getSalesforceToken(
  config: NormalizedSalesforceAuthConfig,
  forceRefresh = false,
): Promise<SalesforceToken | null> {
  const cacheKey = buildConfigKey(config);

  if (!forceRefresh && cachedToken?.key === cacheKey) {
    const now = Date.now();
    const expiresAt = cachedToken.token.issuedAt + (cachedToken.token.expiresIn ?? 600) * 1000;
    if (expiresAt - now > 30_000) {
      return cachedToken.token;
    }
  }

  console.log("Requesting Salesforce access token", {
    login_url: config.loginUrl,
    username: config.username,
    force_refresh: forceRefresh,
  });

  const assertion = await signJwt(config);
  if (!assertion) return null;

  const params = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });

  try {
    const response = await fetch(`${config.loginUrl}/services/oauth2/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params,
    });

    if (!response.ok) {
      const errorBody = await response.text();
      console.error("Salesforce JWT token request failed", {
        status: response.status,
        login_url: config.loginUrl,
        username: config.username,
        body: errorBody,
      });
      return null;
    }

    const json = await response.json() as {
      access_token?: string;
      instance_url?: string;
      issued_at?: string;
      expires_in?: number;
    };

    if (!json.access_token || !json.instance_url) {
      console.error("Salesforce token response missing fields", json);
      return null;
    }

    const issuedAt = json.issued_at ? Number(json.issued_at) : Date.now();
    const token: SalesforceToken = {
      accessToken: json.access_token,
      instanceUrl: json.instance_url,
      issuedAt,
      expiresIn: json.expires_in,
    };

    cachedToken = { key: cacheKey, token };
    console.log("Obtained Salesforce access token", {
      instance_url: token.instanceUrl,
      api_version: config.apiVersion,
      expires_in: token.expiresIn,
    });
    return token;
  } catch (error) {
    console.error("Salesforce token fetch threw", {
      login_url: config.loginUrl,
      username: config.username,
      error,
    });
    return null;
  }
}

export function getSalesforceApiVersion(config: NormalizedSalesforceAuthConfig): string {
  return config.apiVersion;
}
