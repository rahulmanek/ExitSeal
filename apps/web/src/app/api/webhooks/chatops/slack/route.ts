import { NextResponse, type NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { verifySlackInteractiveSignature } from "@exitseal/connectors";
import {
  adminUsers,
  approvalRequests,
  decryptIntegrationCredentials,
  getDb,
  integrations,
  tenants,
} from "@exitseal/db";
import { submitApprovalDecision } from "@exitseal/workflow";
import { getQueueDispatcher, jsonError } from "@/lib/server-context";

export async function POST(req: NextRequest) {
  try {
    const tenantSlug = req.nextUrl.searchParams.get("tenant");
    if (!tenantSlug) {
      return NextResponse.json({ error: "Missing ?tenant=<slug>" }, { status: 400 });
    }
    const rawBody = await req.text();
    const db = getDb();

    const [tenant] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, tenantSlug.toLowerCase()))
      .limit(1);
    if (!tenant) {
      return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
    }

    const [slackInt] = await db
      .select()
      .from(integrations)
      .where(
        and(eq(integrations.tenantId, tenant.id), eq(integrations.provider, "slack_chatops"))
      )
      .limit(1);
    if (!slackInt?.credentialsEncrypted) {
      return NextResponse.json({ error: "Slack ChatOps not configured" }, { status: 403 });
    }

    const creds = await decryptIntegrationCredentials<{ signingSecret?: string }>(
      db,
      tenant.id,
      slackInt.credentialsEncrypted
    );
    const valid = verifySlackInteractiveSignature({
      signingSecret: creds.signingSecret ?? "",
      timestampHeader: req.headers.get("x-slack-request-timestamp"),
      signatureHeader: req.headers.get("x-slack-signature"),
      rawBody,
    });
    if (!valid) {
      return NextResponse.json({ error: "Invalid Slack signature" }, { status: 401 });
    }

    const form = new URLSearchParams(rawBody);
    const payloadStr = form.get("payload");
    const payload = JSON.parse(payloadStr ?? rawBody) as {
      user?: { username?: string; email?: string };
      actions?: Array<{ action_id: string; value: string }>;
      approvalId?: string;
    };

    const action = payload.actions?.[0];
    const approvalId = payload.approvalId ?? action?.value;
    if (!approvalId) {
      return NextResponse.json({ error: "Missing approvalId" }, { status: 400 });
    }

    const decision =
      action?.action_id === "exitseal_reject" ||
      action?.action_id === "offboard_reject"
        ? "rejected"
        : "approved";
    const [approver] = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.tenantId, tenant.id))
      .limit(1);
    if (!approver) {
      return NextResponse.json({ error: "No mapped tenant approver" }, { status: 403 });
    }

    const [reqRow] = await db
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.id, approvalId), eq(approvalRequests.tenantId, tenant.id)))
      .limit(1);
    if (!reqRow) {
      return NextResponse.json({ error: "Approval request not found" }, { status: 404 });
    }

    const updated = await submitApprovalDecision(
      db,
      {
        authMethod: "session",
        actorId: approver.id,
        actorEmail: payload.user?.email ?? approver.email,
        actorName: payload.user?.username ?? approver.name,
        role: approver.role,
        homeTenantId: tenant.id,
        activeTenantId: tenant.id,
        mfaCompleted: true,
        mfaEnrolled: true,
        requireMfaEnrollment: false,
        ipAddress: "slack-webhook",
      },
      {
        approvalId: reqRow.id,
        decision,
        comment: "Decided via Slack interactive callback",
        channel: "slack",
        dispatcher: getQueueDispatcher(),
      }
    );

    return NextResponse.json({
      text: `ExitSeal approval marked ${updated.status} via Slack`,
    });
  } catch (err) {
    return jsonError(err);
  }
}
