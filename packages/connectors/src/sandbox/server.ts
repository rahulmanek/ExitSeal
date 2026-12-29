import http from "node:http";

export type SandboxFaultMode =
  | "none"
  | "rate_limit_429_once"
  | "transient_500_once"
  | "intune_maa_403"
  | "slack_primary_owner";

export interface SandboxState {
  requests: Array<{ method: string; url: string; body?: unknown }>;
  faults: Map<string, SandboxFaultMode>;
  entraUsers: Map<string, { id: string; email: string; accountEnabled: boolean; oauthGrants: string[]; licenses: string[] }>;
  googleUsers: Map<string, { email: string; suspended: boolean; tokens: Array<{ clientId: string; displayText: string; scopes: string[] }>; delegates: string[] }>;
  oktaUsers: Map<string, { id: string; email: string; status: "ACTIVE" | "DEPROVISIONED" }>;
  slackUsers: Map<string, { id: string; email: string; active: boolean; isPrimaryOwner?: boolean }>;
  githubMembers: Map<string, { org: string; username: string; pats: Array<{ id: number; name: string }> }>;
  awsKeys: Map<string, Array<{ AccessKeyId: string; Status: "Active" | "Inactive" }>>;
  zoomUsers: Map<string, { id: string; email: string; status: "active" | "inactive" | "deleted" }>;
  salesforceUsers: Map<string, { id: string; email: string; active: boolean; userName: string }>;
  atlassianUsers: Map<string, { account_id: string; email: string; account_status: "active" | "suspended" }>;
  onepasswordUsers: Map<string, { id: string; email: string; active: boolean }>;
  intuneDevices: Map<string, { id: string; serial: string; actionLog: string[] }>;
  jamfDevices: Map<string, { id: string; serial: string; actionLog: string[] }>;
}

export function createInitialSandboxState(): SandboxState {
  const state: SandboxState = {
    requests: [],
    faults: new Map(),
    entraUsers: new Map(),
    googleUsers: new Map(),
    oktaUsers: new Map(),
    slackUsers: new Map(),
    githubMembers: new Map(),
    awsKeys: new Map(),
    zoomUsers: new Map(),
    salesforceUsers: new Map(),
    atlassianUsers: new Map(),
    onepasswordUsers: new Map(),
    intuneDevices: new Map(),
    jamfDevices: new Map(),
  };

  // Seed canonical sandbox employees matching seed emails
  const seedUsers = [
    { email: "marcus.vance@acmecloud.io", gh: "mvance-acme", aws: "marcus.vance", entraId: "entra-marcus-1042", slackId: "U04MARCUS" },
    { email: "sarah.chen@acmecloud.io", gh: "schen-acme", aws: "sarah.chen", entraId: "entra-sarah-1089", slackId: "U04SARAH" },
    { email: "devon.brooks@acmecloud.io", gh: "dbrooks-sec", aws: "devon.contractor", entraId: "entra-devon-0211", slackId: "U04DEVON" },
  ];

  for (const u of seedUsers) {
    state.entraUsers.set(u.email, {
      id: u.entraId,
      email: u.email,
      accountEnabled: true,
      oauthGrants: [`grant-${u.slackId}`],
      licenses: ["sku-m365-e5"],
    });
    state.googleUsers.set(u.email, {
      email: u.email,
      suspended: false,
      tokens: [
        {
          clientId: "client_notion_89123.apps.googleusercontent.com",
          displayText: "Notion AI Connector",
          scopes: ["https://www.googleapis.com/auth/drive.readonly"],
        },
        {
          clientId: "client_chatgpt_991.apps.googleusercontent.com",
          displayText: "OpenAI ChatGPT Workspace",
          scopes: ["email", "profile"],
        },
      ],
      delegates: [],
    });
    state.oktaUsers.set(u.email, { id: `00u-${u.slackId}`, email: u.email, status: "ACTIVE" });
    state.slackUsers.set(u.email, { id: u.slackId, email: u.email, active: true });
    state.githubMembers.set(u.gh, {
      org: "acme-cloud",
      username: u.gh,
      pats: [{ id: 99120, name: "infra-deploy-bot" }],
    });
    state.awsKeys.set(u.aws, [{ AccessKeyId: "AKIAIOSFODNN7EXAMPLE", Status: "Active" }]);
    state.zoomUsers.set(u.email, { id: `zoom-${u.slackId}`, email: u.email, status: "active" });
    state.salesforceUsers.set(u.email, {
      id: `005-${u.slackId}`,
      email: u.email,
      active: true,
      userName: u.email,
    });
    state.atlassianUsers.set(u.email, {
      account_id: `atl-${u.slackId}`,
      email: u.email,
      account_status: "active",
    });
    state.onepasswordUsers.set(u.email, {
      id: `1p-${u.slackId}`,
      email: u.email,
      active: true,
    });
  }

  state.intuneDevices.set("intune-dev-8812", { id: "intune-dev-8812", serial: "PF3X99K12LEN", actionLog: [] });
  state.jamfDevices.set("jamf-comp-409", { id: "jamf-comp-409", serial: "FVFF302PQ6L4", actionLog: [] });
  state.jamfDevices.set("jamf-comp-512", { id: "jamf-comp-512", serial: "C02HX821MD6R", actionLog: [] });

  return state;
}

function readJsonBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>) {
  res.writeHead(status, { "Content-Type": "application/json", ...extraHeaders });
  res.end(JSON.stringify(body));
}

export async function startSandboxServer(port = Number(process.env.SANDBOX_PORT ?? 4010)): Promise<{
  server: http.Server;
  state: SandboxState;
  url: string;
  stop: () => Promise<void>;
}> {
  const state = createInitialSandboxState();

  const server = http.createServer(async (req, res) => {
    const rawBody = await readJsonBody(req);
    let parsedBody: unknown = rawBody;
    try {
      parsedBody = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      parsedBody = rawBody;
    }

    const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = urlObj.pathname;
    const method = req.method ?? "GET";
    state.requests.push({ method, url: pathname, body: parsedBody });

    const segments = pathname.split("/").filter(Boolean);
    const provider = segments[0] ?? "";
    const subPath = "/" + segments.slice(1).join("/");

    // Fault injection check (consumes one-shot faults)
    const fault = state.faults.get(provider);
    if (fault === "rate_limit_429_once") {
      state.faults.delete(provider);
      return sendJson(res, 429, { error: "rate_limited" }, { "Retry-After": "1" });
    }
    if (fault === "transient_500_once") {
      state.faults.delete(provider);
      return sendJson(res, 500, { error: "upstream_transient_failure" });
    }

    // Health endpoint
    if (pathname === "/health") {
      return sendJson(res, 200, { ok: true, mode: "sandbox_test_harness", requestsRecorded: state.requests.length });
    }

    // OAuth token issuance endpoints across Microsoft / Google / Zoom / Jamf
    if (
      subPath.endsWith("/oauth2/v2.0/token") ||
      subPath === "/token" ||
      subPath === "/oauth/token" ||
      subPath === "/api/oauth/token"
    ) {
      return sendJson(res, 200, { access_token: `sandbox-token-${provider}`, expires_in: 3600 });
    }

    // 1. Entra ID
    if (provider === "entra_id") {
      if (subPath === "/v1.0/organization") {
        return sendJson(res, 200, { value: [{ id: "org-sandbox", displayName: "Sandbox Entra Tenant" }] });
      }
      const userMatch = subPath.match(/^\/v1\.0\/users\/([^/]+)(\/.*)?$/);
      if (userMatch) {
        const key = decodeURIComponent(userMatch[1]!);
        const tail = userMatch[2] ?? "";
        const user =
          state.entraUsers.get(key) ??
          Array.from(state.entraUsers.values()).find((u) => u.id === key);
        if (!user) return sendJson(res, 404, { error: { code: "ResourceNotFound" } });

        if (tail === "" && method === "GET") return sendJson(res, 200, user);
        if (tail === "" && method === "PATCH") {
          const b = parsedBody as { accountEnabled?: boolean };
          if (typeof b.accountEnabled === "boolean") user.accountEnabled = b.accountEnabled;
          return sendJson(res, 204, {});
        }
        if (tail === "" && method === "DELETE") {
          state.entraUsers.delete(user.email);
          return sendJson(res, 204, {});
        }
        if (tail === "/revokeSignInSessions" && method === "POST") {
          return sendJson(res, 200, { value: true });
        }
        if (tail === "/licenseDetails") {
          return sendJson(res, 200, { value: user.licenses.map((skuId) => ({ skuId })) });
        }
        if (tail === "/assignLicense" && method === "POST") {
          const b = parsedBody as { removeLicenses?: string[] };
          user.licenses = user.licenses.filter((s) => !(b.removeLicenses ?? []).includes(s));
          return sendJson(res, 200, user);
        }
        if (tail === "/oauth2PermissionGrants") {
          return sendJson(res, 200, {
            value: user.oauthGrants.map((id) => ({ id, clientId: "app-client-1", scope: "Files.ReadWrite.All" })),
          });
        }
      }
      const grantDel = subPath.match(/^\/v1\.0\/oauth2PermissionGrants\/([^/]+)$/);
      if (grantDel && method === "DELETE") {
        const grantId = decodeURIComponent(grantDel[1]!);
        for (const u of state.entraUsers.values()) {
          u.oauthGrants = u.oauthGrants.filter((g) => g !== grantId);
        }
        return sendJson(res, 204, {});
      }
      if (subPath.startsWith("/v1.0/groups/")) {
        return sendJson(res, 204, {});
      }
    }

    // 2. Google Workspace
    if (provider === "google_workspace") {
      if (subPath === "/admin/directory/v1/users" && method === "GET") {
        return sendJson(res, 200, { users: Array.from(state.googleUsers.values()) });
      }
      const tokenDelMatch = subPath.match(/^\/admin\/directory\/v1\/users\/([^/]+)\/tokens\/([^/]+)$/);
      if (tokenDelMatch && method === "DELETE") {
        const uKey = decodeURIComponent(tokenDelMatch[1]!);
        const cId = decodeURIComponent(tokenDelMatch[2]!);
        const u = state.googleUsers.get(uKey);
        if (u) u.tokens = u.tokens.filter((t) => t.clientId !== cId);
        return sendJson(res, 204, {});
      }
      const tokenListMatch = subPath.match(/^\/admin\/directory\/v1\/users\/([^/]+)\/tokens$/);
      if (tokenListMatch && method === "GET") {
        const uKey = decodeURIComponent(tokenListMatch[1]!);
        const u = state.googleUsers.get(uKey);
        if (!u) return sendJson(res, 404, { error: "not_found" });
        return sendJson(res, 200, { items: u.tokens });
      }
      const signOutMatch = subPath.match(/^\/admin\/directory\/v1\/users\/([^/]+)\/signOut$/);
      if (signOutMatch && method === "POST") {
        return sendJson(res, 204, {});
      }
      const gUserMatch = subPath.match(/^\/admin\/directory\/v1\/users\/([^/]+)$/);
      if (gUserMatch) {
        const uKey = decodeURIComponent(gUserMatch[1]!);
        const u = state.googleUsers.get(uKey);
        if (!u) return sendJson(res, 404, { error: "not_found" });
        if (method === "GET") return sendJson(res, 200, u);
        if (method === "PATCH") {
          const b = parsedBody as { suspended?: boolean };
          if (typeof b.suspended === "boolean") u.suspended = b.suspended;
          return sendJson(res, 200, u);
        }
        if (method === "DELETE") {
          state.googleUsers.delete(uKey);
          return sendJson(res, 204, {});
        }
      }
      if (subPath === "/admin/datatransfer/v1/transfers" && method === "POST") {
        return sendJson(res, 200, { id: `dt-${Date.now()}`, overallTransferStatusCode: "completed" });
      }
      if (subPath === "/gmail/v1/users/me/settings/delegates" && method === "POST") {
        return sendJson(res, 200, { verificationStatus: "accepted" });
      }
      if (subPath.includes("/admin/reports/v1/activity/")) {
        return sendJson(res, 200, {
          items: [
            {
              events: [
                {
                  parameters: [
                    { name: "app_name", value: "Perplexity Enterprise" },
                    { name: "client_id", value: "perplexity_shadow_01" },
                  ],
                },
              ],
            },
          ],
        });
      }
    }

    // 3. Okta
    if (provider === "okta") {
      if (subPath === "/api/v1/users" && method === "GET") {
        const search = urlObj.searchParams.get("search") ?? "";
        const users = Array.from(state.oktaUsers.values()).filter((u) =>
          search ? search.toLowerCase().includes(u.email.toLowerCase()) : true
        );
        return sendJson(res, 200, users);
      }
      const oktaAct = subPath.match(/^\/api\/v1\/users\/([^/]+)\/lifecycle\/(deactivate|activate)$/);
      if (oktaAct && method === "POST") {
        const id = decodeURIComponent(oktaAct[1]!);
        const u = Array.from(state.oktaUsers.values()).find((x) => x.id === id);
        if (!u) return sendJson(res, 404, { error: "not_found" });
        u.status = oktaAct[2] === "deactivate" ? "DEPROVISIONED" : "ACTIVE";
        return sendJson(res, 200, {});
      }
      const oktaSess = subPath.match(/^\/api\/v1\/users\/([^/]+)\/sessions$/);
      if (oktaSess && method === "DELETE") return sendJson(res, 204, {});
    }

    // 4. Slack SCIM + ChatOps
    if (provider === "slack") {
      if (subPath === "/scim/v2/Users" && method === "GET") {
        const filter = urlObj.searchParams.get("filter") ?? "";
        const list = Array.from(state.slackUsers.values()).filter((u) =>
          filter ? filter.toLowerCase().includes(u.email.toLowerCase()) : true
        );
        return sendJson(res, 200, { Resources: list });
      }
      const slackPatch = subPath.match(/^\/scim\/v2\/Users\/([^/]+)$/);
      if (slackPatch && method === "PATCH") {
        const id = decodeURIComponent(slackPatch[1]!);
        const u = Array.from(state.slackUsers.values()).find((x) => x.id === id);
        if (!u) return sendJson(res, 404, { detail: "not_found" });
        if (fault === "slack_primary_owner" || u.isPrimaryOwner) {
          return sendJson(res, 403, { detail: "cannot_deactivate_primary_owner" });
        }
        const opVal = (parsedBody as { Operations?: Array<{ value?: { active?: boolean } }> })
          .Operations?.[0]?.value?.active;
        if (typeof opVal === "boolean") u.active = opVal;
        return sendJson(res, 200, u);
      }
      if (subPath.startsWith("/api/conversations.")) {
        return sendJson(res, 200, { ok: true });
      }
    }

    if (provider === "slack_chatops") {
      if (subPath === "/api/auth.test") return sendJson(res, 200, { ok: true, team: "Acme Sandbox" });
      if (subPath === "/api/chat.postMessage") return sendJson(res, 200, { ok: true, ts: `${Date.now()}.001` });
    }

    // 5. GitHub
    if (provider === "github") {
      if (subPath.match(/^\/orgs\/[^/]+$/) && method === "GET") {
        return sendJson(res, 200, { login: "acme-cloud" });
      }
      const patList = subPath.match(/^\/orgs\/[^/]+\/personal-access-tokens$/);
      if (patList && method === "GET") {
        const owner = urlObj.searchParams.get("owner") ?? "";
        const m = state.githubMembers.get(owner);
        return sendJson(
          res,
          200,
          (m?.pats ?? []).map((p) => ({
            id: p.id,
            token_name: p.name,
            owner: { login: owner },
            permissions: { contents: "write" },
          }))
        );
      }
      const patRevoke = subPath.match(/^\/orgs\/[^/]+\/personal-access-tokens\/(\d+)$/);
      if (patRevoke && method === "POST") {
        const patId = Number(patRevoke[1]);
        for (const m of state.githubMembers.values()) {
          m.pats = m.pats.filter((p) => p.id !== patId);
        }
        return sendJson(res, 204, {});
      }
      const memMatch = subPath.match(/^\/orgs\/[^/]+\/members\/([^/]+)$/);
      if (memMatch) {
        const uname = decodeURIComponent(memMatch[1]!);
        if (method === "GET") {
          return state.githubMembers.has(uname)
            ? sendJson(res, 204, {})
            : sendJson(res, 404, { message: "Not a member" });
        }
        if (method === "DELETE") {
          state.githubMembers.delete(uname);
          return sendJson(res, 204, {});
        }
      }
    }

    // 6. AWS IAM
    if (provider === "aws_iam") {
      const form = new URLSearchParams(rawBody);
      const act = form.get("Action");
      const user = form.get("UserName") ?? "";
      if (act === "GetAccountSummary") return sendJson(res, 200, { SummaryMap: { Users: state.awsKeys.size } });
      if (act === "DeleteLoginProfile") return sendJson(res, 200, { Deleted: true });
      if (act === "ListAccessKeys") {
        return sendJson(res, 200, { AccessKeyMetadata: state.awsKeys.get(user) ?? [] });
      }
      if (act === "UpdateAccessKey") {
        const keyId = form.get("AccessKeyId");
        const status = form.get("Status") as "Active" | "Inactive";
        const keys = state.awsKeys.get(user) ?? [];
        for (const k of keys) {
          if (k.AccessKeyId === keyId) k.Status = status;
        }
        return sendJson(res, 200, { Updated: true });
      }
      if (act === "DeleteUser") {
        state.awsKeys.delete(user);
        return sendJson(res, 200, { Deleted: true });
      }
    }

    // 7. Zoom
    if (provider === "zoom") {
      if (subPath === "/v2/users" && method === "GET") {
        return sendJson(res, 200, { users: Array.from(state.zoomUsers.values()) });
      }
      const zoomStat = subPath.match(/^\/v2\/users\/([^/]+)\/status$/);
      if (zoomStat && method === "PUT") {
        const key = decodeURIComponent(zoomStat[1]!);
        const u =
          state.zoomUsers.get(key) ??
          Array.from(state.zoomUsers.values()).find((x) => x.id === key);
        if (!u) return sendJson(res, 404, { code: 1001 });
        u.status = "inactive";
        return sendJson(res, 204, {});
      }
      const zoomUser = subPath.match(/^\/v2\/users\/([^/]+)$/);
      if (zoomUser) {
        const key = decodeURIComponent(zoomUser[1]!);
        const u =
          state.zoomUsers.get(key) ??
          Array.from(state.zoomUsers.values()).find((x) => x.id === key);
        if (!u) return sendJson(res, 404, { code: 1001 });
        if (method === "GET") return sendJson(res, 200, u);
        if (method === "DELETE") {
          u.status = "deleted";
          return sendJson(res, 204, {});
        }
      }
    }

    // 8. Salesforce
    if (provider === "salesforce") {
      if (subPath === "/services/scim/v2/Users" && method === "GET") {
        const filter = urlObj.searchParams.get("filter") ?? "";
        const list = Array.from(state.salesforceUsers.values()).filter((u) =>
          filter ? filter.toLowerCase().includes(u.email.toLowerCase()) : true
        );
        return sendJson(res, 200, { Resources: list });
      }
      const sfPatch = subPath.match(/^\/services\/scim\/v2\/Users\/([^/]+)$/);
      if (sfPatch && method === "PATCH") {
        const id = decodeURIComponent(sfPatch[1]!);
        const u = Array.from(state.salesforceUsers.values()).find((x) => x.id === id);
        if (!u) return sendJson(res, 404, { detail: "not_found" });
        u.active = false;
        u.userName = `deact_${id}_${u.email}`;
        return sendJson(res, 200, u);
      }
    }

    // 9. Atlassian
    if (provider === "atlassian") {
      if (subPath.match(/^\/admin\/v1\/orgs\/[^/]+\/users$/) && method === "GET") {
        return sendJson(res, 200, { data: Array.from(state.atlassianUsers.values()) });
      }
      const susp = subPath.match(/^\/admin\/v1\/orgs\/[^/]+\/directory\/users\/([^/]+)\/suspend-access$/);
      if (susp && method === "POST") {
        const accId = decodeURIComponent(susp[1]!);
        const u = Array.from(state.atlassianUsers.values()).find((x) => x.account_id === accId);
        if (u) u.account_status = "suspended";
        return sendJson(res, 204, {});
      }
    }

    // 10. 1Password SCIM Bridge
    if (provider === "onepassword") {
      if (subPath === "/scim/Users" && method === "GET") {
        const filter = urlObj.searchParams.get("filter") ?? "";
        const list = Array.from(state.onepasswordUsers.values()).filter((u) =>
          filter ? filter.toLowerCase().includes(u.email.toLowerCase()) : true
        );
        return sendJson(res, 200, { Resources: list });
      }
      const opPatch = subPath.match(/^\/scim\/Users\/([^/]+)$/);
      if (opPatch && method === "PATCH") {
        const id = decodeURIComponent(opPatch[1]!);
        const u = Array.from(state.onepasswordUsers.values()).find((x) => x.id === id);
        if (!u) return sendJson(res, 404, { detail: "not_found" });
        u.active = false;
        return sendJson(res, 200, u);
      }
    }

    // 11. Intune MDM
    if (provider === "intune") {
      if (subPath === "/v1.0/deviceManagement/managedDevices") {
        return sendJson(res, 200, { value: Array.from(state.intuneDevices.values()) });
      }
      const intuneCmd = subPath.match(/^\/v1\.0\/deviceManagement\/managedDevices\/([^/]+)\/(wipe|retire|remoteLock)$/);
      if (intuneCmd && method === "POST") {
        if (fault === "intune_maa_403") {
          return sendJson(res, 403, { error: { code: "MultiAdminApprovalRequired" } });
        }
        const dev = state.intuneDevices.get(decodeURIComponent(intuneCmd[1]!));
        if (!dev) return sendJson(res, 404, { error: "not_found" });
        dev.actionLog.push(intuneCmd[2]!);
        return sendJson(res, 204, {});
      }
    }

    // 12. Jamf Pro MDM
    if (provider === "jamf") {
      if (subPath === "/api/v1/computers-inventory") {
        return sendJson(res, 200, { results: Array.from(state.jamfDevices.values()) });
      }
      const jamfErase = subPath.match(/^\/api\/v1\/computer-inventory\/([^/]+)\/erase$/);
      if (jamfErase && method === "POST") {
        const dev = state.jamfDevices.get(decodeURIComponent(jamfErase[1]!));
        if (!dev) return sendJson(res, 404, { error: "not_found" });
        dev.actionLog.push("erase");
        return sendJson(res, 202, { commandUuid: `jamf-erase-${Date.now()}` });
      }
      if (subPath === "/api/v2/mdm/commands" && method === "POST") {
        return sendJson(res, 201, { commandUuid: `jamf-lock-${Date.now()}` });
      }
    }

    // 13. HRIS + Ticketing
    if (provider === "bamboohr" && subPath === "/v1/employees/directory") {
      return sendJson(res, 200, {
        employees: [
          { workEmail: "marcus.vance@acmecloud.io", status: "Terminated" },
          { workEmail: "sarah.chen@acmecloud.io", status: "Active" },
        ],
      });
    }
    if (provider === "jira_ticketing" && subPath === "/rest/api/3/issue" && method === "POST") {
      return sendJson(res, 201, { key: `IT-${Math.floor(1000 + Math.random() * 9000)}` });
    }

    return sendJson(res, 404, { error: `Sandbox route not matched: ${method} ${pathname}` });
  });

  await new Promise<void>((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve());
  });

  return {
    server,
    state,
    url: `http://127.0.0.1:${port}`,
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startSandboxServer().then((h) => {
    console.log(`[sandbox] Local connector test harness listening at ${h.url}`);
  });
}
