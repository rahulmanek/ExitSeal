import type { AdminRole } from "./schema";

export type Permission =
  | "runs:read"
  | "runs:initiate"
  | "runs:remediate"
  | "runs:cancel"
  | "runs:approve"
  | "runs:dual_control_approve"
  | "runs:break_glass"
  | "employees:read"
  | "employees:write"
  | "integrations:read"
  | "integrations:write"
  | "discovery:read"
  | "discovery:scan"
  | "discovery:revoke"
  | "devices:read"
  | "devices:lock_wipe"
  | "devices:return_verify"
  | "legal_hold:read"
  | "legal_hold:manage"
  | "audit:read"
  | "audit:verify"
  | "audit:export"
  | "security:manage"
  | "api_keys:manage"
  | "tenant:switch";

const ROLE_PERMISSIONS: Record<AdminRole, ReadonlySet<Permission>> = {
  OWNER: new Set<Permission>([
    "runs:read",
    "runs:initiate",
    "runs:remediate",
    "runs:cancel",
    "runs:approve",
    "runs:dual_control_approve",
    "runs:break_glass",
    "employees:read",
    "employees:write",
    "integrations:read",
    "integrations:write",
    "discovery:read",
    "discovery:scan",
    "discovery:revoke",
    "devices:read",
    "devices:lock_wipe",
    "devices:return_verify",
    "legal_hold:read",
    "legal_hold:manage",
    "audit:read",
    "audit:verify",
    "audit:export",
    "security:manage",
    "api_keys:manage",
    "tenant:switch",
  ]),
  ADMIN: new Set<Permission>([
    "runs:read",
    "runs:initiate",
    "runs:remediate",
    "runs:cancel",
    "runs:approve",
    "runs:dual_control_approve",
    "runs:break_glass",
    "employees:read",
    "employees:write",
    "integrations:read",
    "integrations:write",
    "discovery:read",
    "discovery:scan",
    "discovery:revoke",
    "devices:read",
    "devices:lock_wipe",
    "devices:return_verify",
    "legal_hold:read",
    "legal_hold:manage",
    "audit:read",
    "audit:verify",
    "audit:export",
    "security:manage",
    "api_keys:manage",
    "tenant:switch",
  ]),
  OPERATOR: new Set<Permission>([
    "runs:read",
    "runs:initiate",
    "runs:remediate",
    "employees:read",
    "employees:write",
    "integrations:read",
    "discovery:read",
    "discovery:scan",
    "devices:read",
    "devices:return_verify",
    "legal_hold:read",
    "audit:read",
    "audit:verify",
  ]),
  APPROVER: new Set<Permission>([
    "runs:read",
    "runs:approve",
    "runs:dual_control_approve",
    "employees:read",
    "discovery:read",
    "devices:read",
    "legal_hold:read",
    "audit:read",
  ]),
  AUDITOR: new Set<Permission>([
    "runs:read",
    "employees:read",
    "integrations:read",
    "discovery:read",
    "devices:read",
    "legal_hold:read",
    "audit:read",
    "audit:verify",
    "audit:export",
  ]),
};

export function hasPermission(role: AdminRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

export function listPermissions(role: AdminRole): Permission[] {
  return Array.from(ROLE_PERMISSIONS[role] ?? []);
}
