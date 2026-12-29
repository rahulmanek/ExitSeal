#!/usr/bin/env node
import { Command } from "commander";

function getConfig() {
  const baseUrl = (
    process.env.EXITSEAL_API_URL ??
    process.env.OFFBOARD_API_URL ??
    "http://127.0.0.1:3000"
  ).replace(/\/+$/, "");
  const apiKey =
    process.env.EXITSEAL_API_KEY ?? process.env.OFFBOARD_API_KEY ?? "";
  return { baseUrl, apiKey };
}

async function apiRequest<T>(
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  const { baseUrl, apiKey } = getConfig();
  if (!apiKey) {
    throw new Error(
      "EXITSEAL_API_KEY environment variable is required (create one in Security Settings)"
    );
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": apiKey,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new Error(
      `API HTTP ${res.status}: ${data.error ?? data.message ?? text}`
    );
  }
  return data as T;
}

const program = new Command();
program
  .name("exitseal")
  .description("ExitSeal CLI — Zero-Trust Employee Offboarding Automation")
  .version("1.0.0");

program
  .command("health")
  .description("Check ExitSeal API server health")
  .action(async () => {
    const { baseUrl } = getConfig();
    const res = await fetch(`${baseUrl}/api/health`);
    console.log(JSON.stringify(await res.json(), null, 2));
  });

const employeesCmd = program.command("employees").description("Manage directory employees");
employeesCmd
  .command("list")
  .description("List employees in the active tenant")
  .action(async () => {
    const data = await apiRequest("GET", "/api/v1/employees");
    console.log(JSON.stringify(data, null, 2));
  });

const runCmd = program.command("run").description("Trigger and inspect offboarding workflows");
runCmd
  .command("trigger")
  .requiredOption("--employee-id <id>", "Employee UUID")
  .option(
    "--type <workflowType>",
    "planned_resignation | immediate_termination | contractor_expiration | internal_transfer | leave_of_absence | rehire_reassemble | legal_hold_freeze",
    "planned_resignation"
  )
  .option("--delegate <email>", "Manager / data handoff delegate email")
  .option("--date <iso>", "Target departure / contract end date (YYYY-MM-DD)")
  .option("--cutoff <hhmm>", "Local cutoff wall-clock time (e.g. 09:00)")
  .option("--break-glass <reason>", "Emergency break-glass justification")
  .action(async (opts) => {
    const data = await apiRequest("POST", "/api/v1/runs", {
      employeeId: opts.employeeId,
      workflowType: opts.type,
      delegateEmail: opts.delegate,
      scheduledDateIso: opts.date,
      cutoffLocalTime: opts.cutoff,
      triggerSource: "cli",
      breakGlassUsed: Boolean(opts.breakGlass),
      breakGlassJustification: opts.breakGlass,
    });
    console.log(JSON.stringify(data, null, 2));
  });

runCmd
  .command("get")
  .argument("<runId>", "Offboarding Run UUID")
  .description("Inspect a workflow run and its step statuses")
  .action(async (runId: string) => {
    const data = await apiRequest("GET", `/api/v1/runs/${encodeURIComponent(runId)}`);
    console.log(JSON.stringify(data, null, 2));
  });

const auditCmd = program.command("audit").description("Verify and export tamper-evident audit logs");
auditCmd
  .command("verify")
  .description("Cryptographically verify the tenant hash-chained HMAC audit ledger")
  .action(async () => {
    const data = await apiRequest("GET", "/api/v1/audit/verify");
    console.log(JSON.stringify(data, null, 2));
  });

auditCmd
  .command("certificate")
  .argument("<runId>", "Offboarding Run UUID")
  .description("Export signed compliance completion certificate for a run")
  .action(async (runId: string) => {
    const data = await apiRequest(
      "GET",
      `/api/v1/runs/${encodeURIComponent(runId)}/certificate`
    );
    console.log(JSON.stringify(data, null, 2));
  });

program
  .command("discovery-scan")
  .option("--employee-id <id>", "Optional single employee UUID")
  .description("Run agentless Shadow SaaS & OAuth token discovery scan")
  .action(async (opts) => {
    const data = await apiRequest("POST", "/api/v1/discovery/scan", {
      employeeId: opts.employeeId,
    });
    console.log(JSON.stringify(data, null, 2));
  });

const cleanArgv = process.argv.filter((arg, idx) => !(idx === 2 && arg === "--"));
program.parseAsync(cleanArgv).catch((err) => {
  console.error(`[exitseal-cli] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
