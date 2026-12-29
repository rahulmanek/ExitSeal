import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  accessReviewCampaigns,
  appendAuditLog,
  employees,
  getDb,
} from "@exitseal/db";
import { jsonError, requireAuthorized } from "@/lib/server-context";

export async function GET(req: NextRequest) {
  try {
    const ctx = await requireAuthorized(req, "runs:read");
    const campaigns = await getDb()
      .select()
      .from(accessReviewCampaigns)
      .where(eq(accessReviewCampaigns.tenantId, ctx.activeTenantId))
      .orderBy(desc(accessReviewCampaigns.createdAt));
    return NextResponse.json({ campaigns });
  } catch (err) {
    return jsonError(err);
  }
}

const CreateOrDecideSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create_campaign"),
    name: z.string().min(2),
    dueInDays: z.number().int().min(1).max(90).default(14),
  }),
  z.object({
    action: z.literal("decide_item"),
    campaignId: z.string().uuid(),
    itemId: z.string().min(1),
    decision: z.enum(["keep", "revoke"]),
  }),
]);

export async function POST(req: NextRequest) {
  try {
    const body = CreateOrDecideSchema.parse(await req.json());
    const db = getDb();

    if (body.action === "create_campaign") {
      const ctx = await requireAuthorized(req, "security:manage");
      const emps = await db
        .select()
        .from(employees)
        .where(
          and(
            eq(employees.tenantId, ctx.activeTenantId),
            eq(employees.status, "active")
          )
        );
      const items = emps.flatMap((emp) =>
        Object.entries(emp.externalIdentities).map(([appName, info]) => ({
          id: crypto.randomUUID(),
          employeeId: emp.id,
          employeeEmail: emp.email,
          reviewerEmail: emp.managerEmail ?? ctx.actorEmail,
          appName,
          role: info.roles?.[0] ?? "member",
          decision: "pending" as const,
        }))
      );

      const [created] = await db
        .insert(accessReviewCampaigns)
        .values({
          tenantId: ctx.activeTenantId,
          name: body.name,
          status: "active",
          dueAt: new Date(Date.now() + body.dueInDays * 86_400_000),
          items,
          createdById: ctx.actorId,
        })
        .returning();

      await appendAuditLog(db, {
        tenantId: ctx.activeTenantId,
        actorType: "admin_user",
        actorId: ctx.actorId,
        actorLabel: ctx.actorEmail,
        action: "access_review.campaign_created",
        objectType: "access_review_campaign",
        objectId: created!.id,
        ipAddress: ctx.ipAddress,
        metadata: { name: body.name, itemCount: items.length },
      });

      return NextResponse.json({ campaign: created }, { status: 201 });
    }

    const ctx = await requireAuthorized(req, "runs:approve");
    const [campaign] = await db
      .select()
      .from(accessReviewCampaigns)
      .where(
        and(
          eq(accessReviewCampaigns.id, body.campaignId),
          eq(accessReviewCampaigns.tenantId, ctx.activeTenantId)
        )
      )
      .limit(1);
    if (!campaign) {
      return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    }

    const updatedItems = campaign.items.map((item) =>
      item.id === body.itemId
        ? { ...item, decision: body.decision, decidedAt: new Date().toISOString() }
        : item
    );
    const allDecided = updatedItems.every((i) => i.decision !== "pending");

    const [updated] = await db
      .update(accessReviewCampaigns)
      .set({
        items: updatedItems,
        status: allDecided ? "completed" : "active",
      })
      .where(eq(accessReviewCampaigns.id, campaign.id))
      .returning();

    return NextResponse.json({ campaign: updated });
  } catch (err) {
    return jsonError(err);
  }
}
