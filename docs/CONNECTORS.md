# Integration Connectors & Real-World API Constraints

ExitSeal never fakes connector execution or silently ignores API limitations. Every connector records its real capability profile and transparently falls back to `manual_required` tasks when a vendor API or plan tier lacks support.

| Provider | Automated Capabilities | Real-World Constraints & Honest Fallbacks |
| :--- | :--- | :--- |
| **Microsoft Entra ID / M365** | `accountEnabled=false`, `revokeSignInSessions`, license removal, `oauth2PermissionGrants` deletion, group delta (Mover), account delete | **Shared Mailbox conversion (`Set-Mailbox -Type Shared`) is unsupported in Microsoft Graph API** and generates an Exchange Online PowerShell manual task. Short-lived access tokens remain valid until expiry unless Continuous Access Evaluation (CAE) is active. |
| **Google Workspace** | `suspended=true`, `signOut`, Admin Data Transfer (Drive), Gmail delegation (DWD), `/tokens` OAuth delete, Reports activity discovery, delete | Suspends **before** Drive/Gmail transfer so Domain-Wide Delegation remains valid. Drive `transferOwnership` skips Shared Drives (`driveId`). Gmail API caps programmatic delegates at 25; external forwarding requires destination verification unless Workspace Admin routing is used. |
| **Okta** | `/lifecycle/deactivate`, `/lifecycle/activate` (Rehire/LOA), `/sessions` delete | Propagates SCIM deprovisioning to downstream connected apps. |
| **Slack** | Enterprise Grid / Business+ SCIM deactivation (`active=false`), channel removal (`conversations.kick`, 2 req/s) | **Free/Pro Slack workspaces have NO user deactivation API** (`manual_required`). Primary Workspace/Org Owners cannot be deactivated via SCIM (`manual_required`). |
| **GitHub** | Org membership removal (`DELETE /orgs/{org}/members/{username}`), team mover delta, Fine-Grained PAT revocation | Org owners can revoke **Fine-Grained PATs** via GitHub App auth, **not Classic PATs** unless org PAT policy restricts them. Local git clones on developer endpoints persist. |
| **GitLab** | User block/unblock, root group membership removal | — |
| **Zoom** | S2S OAuth deactivation, `disassociate` / `delete` with `transfer_email` | Free Zoom tiers lack User deactivation APIs (`manual_required`). Transfers scheduled meetings & cloud recordings when `delegateEmail` is provided. |
| **Salesforce** | SCIM v2 deactivation (`active=false`) | Active Salesforce users cannot be hard-deleted; SCIM deactivation mangles usernames; open Opportunities/Accounts/Cases require Mass Transfer Records (`manual_required`). |
| **Atlassian Guard** | Org Admin `suspend-access`, managed account deletion | If **Atlassian Guard SCIM** is active, upstream IdP deactivation must execute first so IdP SCIM sync does not re-enable the account. Deletion has a 14-day grace period. |
| **AWS IAM & Identity Center** | Real SigV4 signing: `DeleteLoginProfile`, `UpdateAccessKey Inactive`, `IdentityStore.UpdateUser active=false` | Supports both IAM Users and AWS IAM Identity Center. |
| **1Password Business** | SCIM Bridge suspension (`active=false`) and reactivation | SCIM Bridge **suspends users only**; permanent deletion and private vault recovery require a 1Password Owner in the web console (`manual_required`). |
| **Microsoft Intune** | Graph `remoteLock`, `retire`, `wipe` | Returns HTTP 403 when **Multi-Admin Approval (MAA)** is enabled, routing device into `maa_blocked` / `manual_required` queue. |
| **Jamf Pro** | Modern v1 `/computer-inventory/{id}/erase` with 6-digit PIN + v2 `DEVICE_LOCK` | Uses modern v1/v2 APIs rather than deprecated Classic `EraseDevice`. |
| **BambooHR / Workday / Rippling** | HMAC-verified HRIS webhooks + RaaS/Directory verification | Deduplicated via `inbound_webhook_events` + idempotency keys. |
| **Slack / Teams / Jira / ServiceNow** | Interactive Slack Block Kit approvals (`X-Slack-Signature` verified), Teams Adaptive Cards, Jira/ServiceNow fallback tickets | — |
