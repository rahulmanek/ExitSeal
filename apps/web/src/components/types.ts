export type AdminRole = "OWNER" | "ADMIN" | "OPERATOR" | "APPROVER" | "AUDITOR";

export type WorkflowType =
  | "planned_resignation"
  | "immediate_termination"
  | "contractor_expiration"
  | "internal_transfer"
  | "leave_of_absence"
  | "rehire_reassemble"
  | "legal_hold_freeze";

export interface SessionInfo {
  user: {
    id: string;
    email: string;
    name: string;
    role: AdminRole;
    mfaCompleted: boolean;
    mfaEnrolled: boolean;
    requireMfaEnrollment: boolean;
    permissions: string[];
  };
  activeTenant: {
    id: string;
    slug: string;
    name: string;
    dataRegion: string;
    plan: string;
    deploymentMode: string;
    requireAdminMfa: boolean;
    breakGlassEnabled: boolean;
    ipAllowlist: string[];
    defaultHoldingPeriodDays: number;
    rehireWindowDays: number;
    auditRetentionDays: number;
    dekKeyVersion: number;
  };
  accessibleTenants: Array<{
    id: string;
    slug: string;
    name: string;
    dataRegion: string;
  }>;
}

export interface EmployeeRow {
  id: string;
  employeeNumber: string | null;
  email: string;
  fullName: string;
  department: string;
  title: string;
  employmentType: string;
  status: string;
  managerEmail: string | null;
  timezone: string;
  hrSource: string;
  isPrivileged: boolean;
  isFirstUserOrOwner: boolean;
  riskLevel: string;
  hasActiveLegalHold?: boolean;
  snapshotCount?: number;
  externalIdentities: Record<string, { externalId?: string; username?: string; status?: string; roles?: string[]; managedByIdp?: boolean }>;
}

export interface TaskRow {
  id: string;
  phase: string;
  stepKey: string;
  name: string;
  connectorProvider: string | null;
  actionType: string;
  isDestructive: boolean;
  requiresDualControl: boolean;
  dependsOn: string[];
  status: string;
  attemptCount: number;
  maxAttempts: number;
  manualInstructions: string | null;
  remediationNote: string | null;
  resultPayload: Record<string, unknown> | null;
  errorMessage: string | null;
  completedAt: string | null;
}

export interface ApprovalRow {
  id: string;
  runId: string;
  taskId: string | null;
  approvalType: string;
  title: string;
  description: string;
  requiredApprovals: number;
  status: string;
  approvals: Array<{
    approverId: string;
    approverEmail: string;
    role: string;
    decision: string;
    comment?: string;
    channel: string;
    decidedAt: string;
  }>;
  createdAt: string;
}

export interface RunRow {
  id: string;
  employeeId: string;
  workflowType: WorkflowType;
  status: string;
  triggerSource: string;
  hrVerified: boolean;
  breakGlassUsed: boolean;
  riskScore: number;
  riskFactors: string[];
  delegateEmail: string | null;
  targetTimezone: string;
  scheduledCutoffAt: string | null;
  holdingPeriodEndsAt: string | null;
  certificateHash: string | null;
  initiatedByActor: string;
  createdAt: string;
  completedAt: string | null;
  employee?: EmployeeRow | null;
  tasks: TaskRow[];
  approvals: ApprovalRow[];
  residualChecks: Array<{
    id: string;
    overallStatus: string;
    scanTriggeredAt: string;
    findings: Array<{
      provider: string;
      findingType: string;
      severity: string;
      detail: string;
      remediationHint: string;
    }>;
  }>;
}

export interface IntegrationRow {
  id: string | null;
  provider: string;
  displayName: string;
  category: string;
  enabled: boolean;
  mode: "live" | "read_only_discovery" | "sandbox";
  planTier: string;
  config: Record<string, unknown>;
  credentialsKeyVersion: number;
  credentialsHint: string | null;
  capabilities: {
    supportsApiDeactivate: boolean;
    supportsSessionRevoke: boolean;
    supportsOAuthRevoke: boolean;
    supportsDataTransfer: boolean;
    supportsDeviceWipe: boolean;
    rateLimitRps?: number;
    manualFallbackReason?: string;
  };
  lastTestedAt: string | null;
  lastStatus: string;
  lastError: string | null;
}

export interface DiscoveredAssetRow {
  id: string;
  employeeId: string | null;
  assetType: string;
  appName: string;
  sourceProvider: string;
  externalRef: string | null;
  scopesOrPermissions: string[];
  riskSeverity: string;
  status: string;
  ownerShiftTarget: string | null;
  discoveredAt: string;
  employee?: EmployeeRow | null;
}

export interface DeviceRow {
  id: string;
  employeeId: string | null;
  mdmProvider: "intune" | "jamf" | "manual";
  mdmDeviceId: string | null;
  serialNumber: string;
  hostname: string;
  platform: string;
  model: string;
  lockState: string;
  returnStatus: string;
  returnTrackingNumber: string | null;
  lastCommandId: string | null;
  employee?: EmployeeRow | null;
}

export interface LegalHoldRow {
  id: string;
  employeeId: string;
  caseReference: string;
  matterName: string;
  reason: string;
  custodianEmail: string;
  status: "active" | "released";
  exportManifest: {
    exportedAt?: string;
    archiveLocation?: string;
    sha256Checksum?: string;
    artifacts?: Array<{ source: string; itemCount: number; sizeBytes: number; sha256: string }>;
  };
  chainOfCustody: Array<{
    timestamp: string;
    actor: string;
    action: string;
    checksum?: string;
    notes?: string;
  }>;
  placedAt: string;
  releasedAt: string | null;
  employee?: EmployeeRow | null;
}

export interface AuditLogRow {
  id: string;
  sequenceNum: number;
  runId: string | null;
  actorType: string;
  actorLabel: string;
  action: string;
  objectType: string;
  objectId: string;
  ipAddress: string | null;
  metadata: Record<string, unknown>;
  prevHash: string;
  payloadHash: string;
  hmacSignature: string;
  createdAtIso: string;
}
