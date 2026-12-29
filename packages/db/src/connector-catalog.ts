export interface ConnectorCatalogEntry {
  provider: string;
  displayName: string;
  category:
    | "idp"
    | "saas"
    | "cloud"
    | "mdm"
    | "vault"
    | "hris"
    | "chatops"
    | "ticketing";
  planTier: string;
  capabilities: {
    supportsApiDeactivate: boolean;
    supportsSessionRevoke: boolean;
    supportsOAuthRevoke: boolean;
    supportsDataTransfer: boolean;
    supportsDeviceWipe: boolean;
    rateLimitRps?: number;
    manualFallbackReason?: string;
  };
}

export const DEFAULT_CONNECTOR_CATALOG: ConnectorCatalogEntry[] = [
  {
    provider: "entra_id",
    displayName: "Microsoft Entra ID / M365",
    category: "idp",
    planTier: "m365_e3_e5",
    capabilities: {
      supportsApiDeactivate: true,
      supportsSessionRevoke: true,
      supportsOAuthRevoke: true,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
      rateLimitRps: 10,
      manualFallbackReason:
        "Shared mailbox conversion requires Exchange Online PowerShell (Set-Mailbox -Type Shared); unsupported in Graph API.",
    },
  },
  {
    provider: "google_workspace",
    displayName: "Google Workspace",
    category: "idp",
    planTier: "enterprise_plus",
    capabilities: {
      supportsApiDeactivate: true,
      supportsSessionRevoke: true,
      supportsOAuthRevoke: true,
      supportsDataTransfer: true,
      supportsDeviceWipe: false,
      rateLimitRps: 5,
      manualFallbackReason:
        "Shared Drive ownership transfer is skipped by Drive API; Gmail external forwarding requires verification unless Admin routing is used.",
    },
  },
  {
    provider: "okta",
    displayName: "Okta Workforce Identity",
    category: "idp",
    planTier: "lifecycle_management",
    capabilities: {
      supportsApiDeactivate: true,
      supportsSessionRevoke: true,
      supportsOAuthRevoke: true,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
      rateLimitRps: 10,
    },
  },
  {
    provider: "slack",
    displayName: "Slack (SCIM & Admin API)",
    category: "saas",
    planTier: "enterprise_grid",
    capabilities: {
      supportsApiDeactivate: true,
      supportsSessionRevoke: true,
      supportsOAuthRevoke: true,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
      rateLimitRps: 2,
      manualFallbackReason:
        "SCIM deactivation requires Business+/Enterprise Grid and cannot deactivate Primary Org Owners; Free/Pro workspaces require manual UI deactivation.",
    },
  },
  {
    provider: "github",
    displayName: "GitHub Enterprise / Org",
    category: "saas",
    planTier: "enterprise",
    capabilities: {
      supportsApiDeactivate: true,
      supportsSessionRevoke: true,
      supportsOAuthRevoke: true,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
      rateLimitRps: 5,
      manualFallbackReason:
        "Org owners can revoke Fine-Grained PATs via GitHub App endpoints, not Classic PATs; local git clones persist.",
    },
  },
  {
    provider: "gitlab",
    displayName: "GitLab Groups & Projects",
    category: "saas",
    planTier: "ultimate",
    capabilities: {
      supportsApiDeactivate: true,
      supportsSessionRevoke: true,
      supportsOAuthRevoke: false,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
      rateLimitRps: 5,
    },
  },
  {
    provider: "zoom",
    displayName: "Zoom Workplace",
    category: "saas",
    planTier: "business_enterprise",
    capabilities: {
      supportsApiDeactivate: true,
      supportsSessionRevoke: true,
      supportsOAuthRevoke: false,
      supportsDataTransfer: true,
      supportsDeviceWipe: false,
      rateLimitRps: 5,
      manualFallbackReason:
        "Free Zoom plans lack deactivation APIs; deleting users with cloud recordings requires transfer_email.",
    },
  },
  {
    provider: "salesforce",
    displayName: "Salesforce CRM (SCIM/REST)",
    category: "saas",
    planTier: "enterprise",
    capabilities: {
      supportsApiDeactivate: true,
      supportsSessionRevoke: true,
      supportsOAuthRevoke: false,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
      rateLimitRps: 5,
      manualFallbackReason:
        "Active users cannot be hard-deleted; SCIM deactivation mangles usernames and open Opportunities require manual/owner reassignment.",
    },
  },
  {
    provider: "atlassian",
    displayName: "Atlassian Guard (Jira & Confluence)",
    category: "saas",
    planTier: "guard_standard",
    capabilities: {
      supportsApiDeactivate: true,
      supportsSessionRevoke: true,
      supportsOAuthRevoke: false,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
      rateLimitRps: 5,
      manualFallbackReason:
        "When managed by IdP SCIM (Atlassian Guard), direct API deactivation is overwritten by next IdP sync—deactivate upstream IdP first.",
    },
  },
  {
    provider: "aws_iam",
    displayName: "AWS IAM & IAM Identity Center",
    category: "cloud",
    planTier: "aws_org",
    capabilities: {
      supportsApiDeactivate: true,
      supportsSessionRevoke: true,
      supportsOAuthRevoke: false,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
      rateLimitRps: 5,
    },
  },
  {
    provider: "onepassword",
    displayName: "1Password Business (SCIM Bridge)",
    category: "vault",
    planTier: "business_scim",
    capabilities: {
      supportsApiDeactivate: true,
      supportsSessionRevoke: true,
      supportsOAuthRevoke: false,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
      rateLimitRps: 5,
      manualFallbackReason:
        "SCIM Bridge suspends users only; permanent deletion requires a 1Password Owner in the web console.",
    },
  },
  {
    provider: "intune",
    displayName: "Microsoft Intune MDM",
    category: "mdm",
    planTier: "intune_p1",
    capabilities: {
      supportsApiDeactivate: false,
      supportsSessionRevoke: false,
      supportsOAuthRevoke: false,
      supportsDataTransfer: false,
      supportsDeviceWipe: true,
      rateLimitRps: 5,
      manualFallbackReason:
        "Remote wipe returns HTTP 403 when Multi-Admin Approval (MAA) is enabled in Intune, routing to MAA exception queue.",
    },
  },
  {
    provider: "jamf",
    displayName: "Jamf Pro MDM",
    category: "mdm",
    planTier: "jamf_pro",
    capabilities: {
      supportsApiDeactivate: false,
      supportsSessionRevoke: false,
      supportsOAuthRevoke: false,
      supportsDataTransfer: false,
      supportsDeviceWipe: true,
      rateLimitRps: 5,
    },
  },
  {
    provider: "bamboohr",
    displayName: "BambooHR (HRIS Trigger)",
    category: "hris",
    planTier: "pro",
    capabilities: {
      supportsApiDeactivate: false,
      supportsSessionRevoke: false,
      supportsOAuthRevoke: false,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
    },
  },
  {
    provider: "workday",
    displayName: "Workday RaaS / BP Webhook",
    category: "hris",
    planTier: "enterprise",
    capabilities: {
      supportsApiDeactivate: false,
      supportsSessionRevoke: false,
      supportsOAuthRevoke: false,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
    },
  },
  {
    provider: "rippling",
    displayName: "Rippling HR Webhook",
    category: "hris",
    planTier: "enterprise",
    capabilities: {
      supportsApiDeactivate: false,
      supportsSessionRevoke: false,
      supportsOAuthRevoke: false,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
    },
  },
  {
    provider: "slack_chatops",
    displayName: "Slack ChatOps Approvals",
    category: "chatops",
    planTier: "standard",
    capabilities: {
      supportsApiDeactivate: false,
      supportsSessionRevoke: false,
      supportsOAuthRevoke: false,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
    },
  },
  {
    provider: "teams_chatops",
    displayName: "Microsoft Teams Adaptive Cards",
    category: "chatops",
    planTier: "standard",
    capabilities: {
      supportsApiDeactivate: false,
      supportsSessionRevoke: false,
      supportsOAuthRevoke: false,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
    },
  },
  {
    provider: "jira_ticketing",
    displayName: "Jira ITSM Fallback Tickets",
    category: "ticketing",
    planTier: "standard",
    capabilities: {
      supportsApiDeactivate: false,
      supportsSessionRevoke: false,
      supportsOAuthRevoke: false,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
    },
  },
  {
    provider: "servicenow",
    displayName: "ServiceNow ITSM Fallback",
    category: "ticketing",
    planTier: "enterprise",
    capabilities: {
      supportsApiDeactivate: false,
      supportsSessionRevoke: false,
      supportsOAuthRevoke: false,
      supportsDataTransfer: false,
      supportsDeviceWipe: false,
    },
  },
];
