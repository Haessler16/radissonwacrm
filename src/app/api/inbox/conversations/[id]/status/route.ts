import { NextResponse } from "next/server";

import { requireCapability, toErrorResponse } from "@/lib/auth/account";
import { isHotelConversationStatus } from "@/lib/hotel/conversations";
import {
  assertCapability,
  isUuid,
  mapHotelRpcError,
} from "@/lib/inbox/server";

type Params = { params: Promise<{ id: string }> };

/** POST /api/inbox/conversations/[id]/status — hotel status / resolve / reopen. */
export async function POST(request: Request, { params }: Params) {
  try {
    const ctx = await requireCapability("conversation.reply");
    const { id } = await params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: "Invalid conversation id" }, { status: 400 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }
    const payload = body as Record<string, unknown>;

    if (!isHotelConversationStatus(payload.hotel_status)) {
      return NextResponse.json({ error: "Invalid hotel status" }, { status: 400 });
    }
    if (
      payload.resolution_reason !== undefined &&
      payload.resolution_reason !== null &&
      (typeof payload.resolution_reason !== "string" ||
        payload.resolution_reason.length > 1000)
    ) {
      return NextResponse.json({ error: "Invalid resolution reason" }, { status: 400 });
    }

    const expectedUpdatedAt =
      typeof payload.expected_updated_at === "string"
        ? payload.expected_updated_at
        : null;

    const { data: conv, error: convError } = await ctx.supabase
      .from("conversations")
      .select("id, department, assigned_agent_id, hotel_status")
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (convError) {
      console.error("[inbox/status] conversation lookup failed:", convError.message);
      return NextResponse.json({ error: "Failed to load conversation" }, { status: 500 });
    }
    if (!conv) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    const resource = {
      department: (conv.department ?? "reception") as never,
      assignedToCaller: conv.assigned_agent_id === ctx.userId,
    };
    const fromResolved = conv.hotel_status === "resolved";
    const capability =
      payload.hotel_status === "resolved"
        ? "conversation.resolve"
        : fromResolved
          ? "conversation.reopen"
          : "conversation.reply";
    assertCapability(ctx, capability, resource);

    const { data, error } = await ctx.supabase.rpc("set_conversation_status", {
      p_conversation_id: id,
      p_hotel_status: payload.hotel_status,
      p_resolution_reason:
        typeof payload.resolution_reason === "string"
          ? payload.resolution_reason
          : null,
      p_expected_updated_at: expectedUpdatedAt,
    });

    if (error) return mapHotelRpcError(error);
    return NextResponse.json({ ok: true, conversation: data });
  } catch (error) {
    return toErrorResponse(error);
  }
}
