import { NextResponse, type NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import {
  parseHrisWebhookPayload,
  verifyHmacWebhookSignature,
} from "@exitseal/connectors";
import {
  appendAuditLog,
  decryptIntegrationCredentials,
  employees,
  getDb,
  inboundWebhookEvents,
  integrations,
  tenants,
} from "@exitseal/db";
import { initiateLifecycleRun } from "@exitseal/workflow";
import { getQueueDispatcher, jsonError } from "@/lib/server-context";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ provider: string }> }
) {
  try {
    const { provider } = await context.params;
    if (provider !== "bamboohr" && provider !== "workday" && provider !== "rippling") {
      return NextResponse.json({ error: "Unsupported HRIS provider" }, { status: 404 });
    }

    const tenantSlug = req.nextUrl.searchParams.get("tenant");
    if (!tenantSlug) {
      return NextResponse.json(
        { error: "Missing ?tenant=<slug> query parameter" },
        { status: 400 }
      );
    }

    const rawBody = await req.text();
    const payload = JSON.parse(rawBody || "{}") as Record<string, unknown>;
    const db = getDb();

    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, tenantSlug.toLowerCase()))
      .limit(1);
    if (!tenant) {
      return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
    }

    const [hrInt] = await db
      .select()
      .from(integrations)
      .where(
        and(eq(integrations.tenantId, tenant.id), eq(integrations.provider, provider))
      )
      .limit(1);

    if (!hrInt || !hrInt.credentialsEncrypted) {
      return NextResponse.json(
        { error: `HRIS webhook secret not configured for ${provider}` },
        { status: 403 }
      );
    }

    const creds = await decryptIntegrationCredentials<{ webhookSecret?: string }>(
      db,
      tenant.id,
      hrInt.credentialsEncrypted
    );

    const sigHeader =
      req.headers.get("x-bamboohr-signature") ??
      req.headers.get("x-workday-signature") ??
      req.headers.get("x-rippling-signature") ??
      req.headers.get("x-exitseal-signature") ??
      req.headers.get("x-offboard-signature");

    const sigValid = verifyHmacWebhookSignature(
      rawBody,
      sigHeader,
      creds.webhookSecret ?? ""
    );

    const parsed = parseHrisWebhookPayload(provider, payload);
    const eventId = parsed?.externalEventId ?? `invalid-${Date.now()}`;

    if (!sigValid) {
      await db
        .insert(inboundWebhookEvents)
        .values({
          tenantId: tenant.id,
          provider,
          externalEventId: eventId,
          signatureValid: false,
          payload,
          processedStatus: "rejected",
        })
        .onConflictDoNothing();

      return NextResponse.json({ error: "Invalid webhook HMAC signature" }, { status: 401 });
    }

    if (!parsed) {
      return NextResponse.json({ error: "Unrecognized HRIS payload" }, { status: 400 });
    }

    // Deduplicate webhook delivery
    const [existing] = await db
      .select()
      .from(inboundWebhookEvents)
      .where(
        and(
          eq(inboundWebhookEvents.tenantId, tenant.id),
          eq(inboundWebhookEvents.provider, provider),
          eq(inboundWebhookEvents.externalEventId, parsed.externalEventId)
        )
      )
      .limit(1);

    if (existing) {
      return NextResponse.json({ ok: true, deduplicated: true, runId: existing.runId });
    }

    let [emp] = await db
      .select()
      .from(employees)
      .where(
        and(eq(employees.tenantId, tenant.id), eq(employees.email, parsed.employeeEmail))
      )
      .limit(1);

    if (!emp) {
      const [insertedEmp] = await db
        .insert(employees)
        .values({
          tenantId: tenant.id,
          email: parsed.employeeEmail,
          fullName: parsed.employeeName ?? parsed.employeeEmail,
          hrSource: provider,
          timezone: parsed.timezone ?? "UTC",
          managerEmail: parsed.delegateEmail ?? null,
        })
        .returning();
      emp = insertedEmp!;
    }

    const runRes = await initiateLifecycleRun(db, {
      tenantId: tenant.id,
      actor: {
        actorType: "hris_webhook",
        actorId: `${provider}:${parsed.externalEventId}`,
        actorLabel: `${provider}:webhook`,
      },
      input: {
        employeeId: emp.id,
        workflowType: parsed.terminationType,
        idempotencyKey: `hris:${provider}:${parsed.externalEventId}`,
        triggerSource:
          provider === "bamboohr"
            ? "bamboohr_webhook"
            : provider === "workday"
              ? "workday_raas"
              : "rippling_webhook",
        delegateEmail: parsed.delegateEmail,
        scheduledDateIso: parsed.effectiveDateIso,
        moverPayload: parsed.moverPayload,
      },
      dispatcher: getQueueDispatcher(),
    });

    await db.insert(inboundWebhookEvents).values({
      tenantId: tenant.id,
      provider,
      externalEventId: parsed.externalEventId,
      signatureValid: true,
      payload,
      processedStatus: "processed",
      runId: runRes.run.id,
    });

    await appendAuditLog(db, {
      tenantId: tenant.id,
      runId: runRes.run.id,
      actorType: "hris_webhook",
      actorId: parsed.externalEventId,
      actorLabel: `${provider}:webhook`,
      action: "webhook.hris_triggered_run",
      objectType: "offboarding_run",
      objectId: runRes.run.id,
      metadata: { provider, employeeEmail: parsed.employeeEmail },
    });

    return NextResponse.json({ ok: true, runId: runRes.run.id }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
