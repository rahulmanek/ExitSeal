export type ConnectorCategory =
  | "idp"
  | "saas"
  | "cloud"
  | "mdm"
  | "vault"
  | "hris"
  | "chatops"
  | "ticketing";

export type ConnectorMode = "live" | "read_only_discovery" | "sandbox";

export interface ConnectorCapabilities {
  supportsApiDeactivate: boolean;
  supportsSessionRevoke: boolean;
  supportsOAuthRevoke: boolean;
  supportsDataTransfer: boolean;
  supportsDeviceWipe: boolean;
  supportsReactivate?: boolean;
  rateLimitRps?: number;
  requiredScopes?: string[];
  licensingRequirements?: string;
  manualFallbackReason?: string;
}

export interface ConnectorContext {
  tenantId: string;
  provider: string;
  mode: ConnectorMode;
  planTier: string;
  config: Record<string, unknown>;
  credentials: Record<string, unknown> | null;
}

export interface ConnectorEmployeeTarget {
  employeeId: string;
  email: string;
  fullName: string;
  delegateEmail?: string | null;
  externalIdentity?: {
    externalId?: string;
    username?: string;
    managedByIdp?: boolean;
    roles?: string[];
  };
  moverGroups?: {
    removeGroups?: string[];
    addGroups?: string[];
    removeChannels?: string[];
    addChannels?: string[];
  };
  deviceSerial?: string;
  mdmDeviceId?: string;
  wipePin?: string;
}

export type ConnectorActionOutcome =
  | {
      outcome: "succeeded";
      summary: string;
      details: Record<string, unknown>;
    }
  | {
      outcome: "manual_required";
      summary: string;
      manualInstructions: string;
      details: Record<string, unknown>;
    }
  | {
      outcome: "retryable_error";
      error: string;
      retryAfterMs?: number;
      details?: Record<string, unknown>;
    }
  | {
      outcome: "fatal_error";
      error: string;
      details?: Record<string, unknown>;
    };

export interface DiscoveredAssetCandidate {
  assetType:
    | "shadow_saas"
    | "personal_email_signup"
    | "ai_tool"
    | "oauth_grant"
    | "user_api_key"
    | "service_account"
    | "shared_role_account"
    | "first_user_owner";
  appName: string;
  sourceProvider: string;
  externalRef?: string;
  scopesOrPermissions: string[];
  riskSeverity: "low" | "medium" | "high" | "critical";
  ownerShiftTarget?: string;
  metadata?: Record<string, unknown>;
}

export interface ResidualAccountFinding {
  provider: string;
  findingType: string;
  severity: "low" | "medium" | "high" | "critical";
  detail: string;
  remediationHint: string;
}

export type ConnectorActionName =
  | "disable_user"
  | "reactivate_user"
  | "revoke_sessions"
  | "remove_licenses"
  | "transfer_data"
  | "email_routing"
  | "revoke_oauth"
  | "remove_from_org"
  | "update_groups_mover"
  | "delete_account"
  | "lock_device"
  | "wipe_device"
  | "send_approval_prompt"
  | "create_fallback_ticket";

export interface ConnectorAdapter {
  readonly provider: string;
  readonly displayName: string;
  readonly category: ConnectorCategory;
  readonly defaultCapabilities: ConnectorCapabilities;

  getCapabilities(ctx: ConnectorContext): ConnectorCapabilities;
  testConnection(
    ctx: ConnectorContext
  ): Promise<{ ok: boolean; status: "connected" | "degraded" | "error" | "unconfigured" | "read_only"; message: string; details?: Record<string, unknown> }>;

  executeAction(
    ctx: ConnectorContext,
    action: ConnectorActionName,
    target: ConnectorEmployeeTarget
  ): Promise<ConnectorActionOutcome>;

  discoverAssets?(
    ctx: ConnectorContext,
    target: ConnectorEmployeeTarget
  ): Promise<DiscoveredAssetCandidate[]>;

  checkResidualAccess?(
    ctx: ConnectorContext,
    target: ConnectorEmployeeTarget
  ): Promise<ResidualAccountFinding[]>;
}
