import {
  classifyHttpFailure,
  connectorFetch,
  requireCredentials,
  resolveBaseUrl,
  signAwsSigV4,
} from "../http";
import type {
  ConnectorActionName,
  ConnectorAdapter,
  ConnectorContext,
  ConnectorEmployeeTarget,
  DiscoveredAssetCandidate,
  ResidualAccountFinding,
} from "../types";

async function callAwsIamQuery(
  ctx: ConnectorContext,
  creds: Record<string, string>,
  params: Record<string, string>
) {
  const region = String(ctx.config.awsRegion ?? "us-east-1");
  const url = resolveBaseUrl(ctx, "https://iam.amazonaws.com") + "/";
  const body = new URLSearchParams({
    Version: "2010-05-08",
    ...params,
  }).toString();

  const headers = signAwsSigV4({
    method: "POST",
    url,
    region,
    service: "iam",
    accessKeyId: creds.accessKeyId!,
    secretAccessKey: creds.secretAccessKey!,
    sessionToken: creds.sessionToken,
    body,
    contentType: "application/x-www-form-urlencoded",
  });

  return connectorFetch<Record<string, unknown>>(url, {
    method: "POST",
    headers,
    body,
  });
}

async function callAwsIdentityStore(
  ctx: ConnectorContext,
  creds: Record<string, string>,
  targetAction: string,
  payload: Record<string, unknown>
) {
  const region = String(ctx.config.awsRegion ?? "us-east-1");
  const url = resolveBaseUrl(ctx, `https://identitystore.${region}.amazonaws.com`) + "/";
  const body = JSON.stringify(payload);
  const headers = signAwsSigV4({
    method: "POST",
    url,
    region,
    service: "identitystore",
    accessKeyId: creds.accessKeyId!,
    secretAccessKey: creds.secretAccessKey!,
    sessionToken: creds.sessionToken,
    body,
    contentType: "application/x-amz-json-1.1",
    amzTarget: `AWSIdentityStore.${targetAction}`,
  });

  return connectorFetch<Record<string, unknown>>(url, {
    method: "POST",
    headers,
    body,
  });
}

export const awsIamConnector: ConnectorAdapter = {
  provider: "aws_iam",
  displayName: "AWS IAM & IAM Identity Center",
  category: "cloud",
  defaultCapabilities: {
    supportsApiDeactivate: true,
    supportsSessionRevoke: true,
    supportsOAuthRevoke: false,
    supportsDataTransfer: false,
    supportsDeviceWipe: false,
    rateLimitRps: 5,
    requiredScopes: [
      "iam:DeleteLoginProfile",
      "iam:ListAccessKeys",
      "iam:UpdateAccessKey",
      "iam:RemoveUserFromGroup",
      "identitystore:UpdateUser",
    ],
  },

  getCapabilities() {
    return this.defaultCapabilities;
  },

  async testConnection(ctx) {
    if (!ctx.credentials) {
      return {
        ok: false,
        status: "unconfigured",
        message: "AWS IAM / STS Role credentials not configured",
      };
    }
    const check = requireCredentials(ctx, ["accessKeyId", "secretAccessKey"]);
    if (!check.ok) {
      return { ok: false, status: "error", message: "Missing AWS accessKeyId/secretAccessKey" };
    }
    const res = await callAwsIamQuery(ctx, check.creds, { Action: "GetAccountSummary" });
    if (!res.ok) {
      return { ok: false, status: "error", message: `AWS IAM returned HTTP ${res.status}` };
    }
    return {
      ok: true,
      status: ctx.mode === "read_only_discovery" ? "read_only" : "connected",
      message: "Connected to AWS IAM & Identity Center (SigV4 verified)",
    };
  },

  async executeAction(ctx, action: ConnectorActionName, target: ConnectorEmployeeTarget) {
    const check = requireCredentials(ctx, ["accessKeyId", "secretAccessKey"]);
    if (!check.ok) return check.outcome;

    const iamUserName = target.externalIdentity?.username || target.email.split("@")[0]!;
    const identityStoreId =
      typeof ctx.config.identityStoreId === "string" ? ctx.config.identityStoreId : undefined;

    if (action === "disable_user" || action === "revoke_sessions") {
      // 1. Delete IAM console login profile (404/NoSuchEntity is fine)
      const delLogin = await callAwsIamQuery(ctx, check.creds, {
        Action: "DeleteLoginProfile",
        UserName: iamUserName,
      });
      if (!delLogin.ok && delLogin.status !== 404) {
        return classifyHttpFailure("aws_iam", delLogin, "DeleteLoginProfile");
      }

      // 2. List & deactivate all IAM access keys
      const listKeys = await callAwsIamQuery(ctx, check.creds, {
        Action: "ListAccessKeys",
        UserName: iamUserName,
      });
      const keys = Array.isArray(listKeys.data?.AccessKeyMetadata)
        ? (listKeys.data.AccessKeyMetadata as Array<{ AccessKeyId: string; Status: string }>)
        : [];

      for (const key of keys) {
        if (key.Status === "Active") {
          const upd = await callAwsIamQuery(ctx, check.creds, {
            Action: "UpdateAccessKey",
            UserName: iamUserName,
            AccessKeyId: key.AccessKeyId,
            Status: "Inactive",
          });
          if (!upd.ok) return classifyHttpFailure("aws_iam", upd, "UpdateAccessKey");
        }
      }

      // 3. Also disable AWS IAM Identity Center user if identityStoreId is configured
      if (identityStoreId && target.externalIdentity?.externalId) {
        const ssoRes = await callAwsIdentityStore(ctx, check.creds, "UpdateUser", {
          IdentityStoreId: identityStoreId,
          UserId: target.externalIdentity.externalId,
          Operations: [{ AttributePath: "active", AttributeValue: false }],
        });
        if (!ssoRes.ok && ssoRes.status !== 404) {
          return classifyHttpFailure("aws_iam", ssoRes, "IdentityStore.UpdateUser");
        }
      }

      return {
        outcome: "succeeded",
        summary: `Removed IAM login profile and deactivated ${keys.length} AWS access key(s) for ${iamUserName}`,
        details: {
          iamUserName,
          deactivatedKeys: keys.map((k) => k.AccessKeyId),
          identityCenterUpdated: Boolean(identityStoreId),
        },
      };
    }

    if (action === "delete_account") {
      const delRes = await callAwsIamQuery(ctx, check.creds, {
        Action: "DeleteUser",
        UserName: iamUserName,
      });
      if (!delRes.ok && delRes.status !== 404) {
        return classifyHttpFailure("aws_iam", delRes, "DeleteUser");
      }
      return {
        outcome: "succeeded",
        summary: `Deleted AWS IAM user ${iamUserName}`,
        details: { iamUserName },
      };
    }

    return {
      outcome: "manual_required",
      summary: `AWS action ${action} requires manual review`,
      manualInstructions: `Inspect AWS IAM/Organizations permissions for ${iamUserName}.`,
      details: { action },
    };
  },

  async discoverAssets(ctx, target): Promise<DiscoveredAssetCandidate[]> {
    const check = requireCredentials(ctx, ["accessKeyId", "secretAccessKey"]);
    if (!check.ok) return [];
    const iamUserName = target.externalIdentity?.username || target.email.split("@")[0]!;
    const listKeys = await callAwsIamQuery(ctx, check.creds, {
      Action: "ListAccessKeys",
      UserName: iamUserName,
    });
    if (!listKeys.ok || !Array.isArray(listKeys.data?.AccessKeyMetadata)) return [];
    return (listKeys.data.AccessKeyMetadata as Array<{ AccessKeyId: string; Status: string }>)
      .filter((k) => k.Status === "Active")
      .map((k) => ({
        assetType: "user_api_key",
        appName: `AWS IAM Access Key (${iamUserName})`,
        sourceProvider: "aws_iam",
        externalRef: k.AccessKeyId,
        scopesOrPermissions: ["aws_api_access"],
        riskSeverity: "critical",
      }));
  },

  async checkResidualAccess(ctx, target): Promise<ResidualAccountFinding[]> {
    const check = requireCredentials(ctx, ["accessKeyId", "secretAccessKey"]);
    if (!check.ok) return [];
    const iamUserName = target.externalIdentity?.username || target.email.split("@")[0]!;
    const listKeys = await callAwsIamQuery(ctx, check.creds, {
      Action: "ListAccessKeys",
      UserName: iamUserName,
    });
    if (!listKeys.ok || !Array.isArray(listKeys.data?.AccessKeyMetadata)) return [];
    const activeKeys = (
      listKeys.data.AccessKeyMetadata as Array<{ AccessKeyId: string; Status: string }>
    ).filter((k) => k.Status === "Active");
    if (activeKeys.length === 0) return [];
    return [
      {
        provider: "aws_iam",
        findingType: "active_aws_access_keys",
        severity: "critical",
        detail: `${activeKeys.length} active AWS IAM access key(s) still enabled for ${iamUserName}`,
        remediationHint: "Set AWS access keys Inactive and delete them",
      },
    ];
  },
};
