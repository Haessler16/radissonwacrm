import { NextResponse } from "next/server";

import { requireCapability, toErrorResponse } from "@/lib/auth/account";
import {
  assertCapability,
  isUuid,
  mapHotelRpcError,
} from "@/lib/inbox/server";

type Params = { params: Promise<{ id: string }> };

/** POST /api/inbox/conversations/[id]/assign — assign or unassign a thread. */
export async function POST(request: Request, { params }: Params) {
  try {
    const ctx = await requireCapability("conversation.assign");
    const { id } = await params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: "Invalid conversation id" }, { status: 400 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || !("assigned_agent_id" in body)) {
      return NextResponse.json(
        { error: "assigned_agent_id is required" },
        { status: 400 },
      );
    }

    const assignedAgentId = (body as { assigned_agent_id?: unknown }).assigned_agent_id;
    if (assignedAgentId !== null && !isUuid(assignedAgentId)) {
      return NextResponse.json(
        { error: "assigned_agent_id must be a user id or null" },
        { status: 400 },
      );
    }

    const expectedUpdatedAt =
      typeof (body as { expected_updated_at?: unknown }).expected_updated_at === "string"
        ? (body as { expected_updated_at: string }).expected_updated_at
        : null;

    const { data: conv, error: convError } = await ctx.supabase
      .from("conversations")
      .select("id, department, assigned_agent_id")
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (convError) {
      console.error("[inbox/assign] conversation lookup failed:", convError.message);
      return NextResponse.json({ error: "Failed to load conversation" }, { status: 500 });
    }
    if (!conv) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    assertCapability(ctx, "conversation.assign", {
      department: (conv.department ?? "reception") as never,
      assignedToCaller: conv.assigned_agent_id === ctx.userId,
    });

    const { data, error } = await ctx.supabase.rpc("assign_conversation", {
      p_conversation_id: id,
      p_assigned_agent_id: assignedAgentId,
      p_expected_updated_at: expectedUpdatedAt,
    });

    if (error) return mapHotelRpcError(error);
    return NextResponse.json({ ok: true, conversation: data });
  } catch (error) {
    return toErrorResponse(error);
  }
}
