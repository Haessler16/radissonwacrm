import { NextResponse } from "next/server";

import { requireCapability, toErrorResponse } from "@/lib/auth/account";
import { isConversationPriority } from "@/lib/hotel/conversations";
import {
  assertCapability,
  isUuid,
  mapHotelRpcError,
} from "@/lib/inbox/server";

type Params = { params: Promise<{ id: string }> };

/** POST /api/inbox/conversations/[id]/priority — explicit priority. */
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
    if (!isConversationPriority(payload.priority)) {
      return NextResponse.json({ error: "Invalid priority" }, { status: 400 });
    }

    const expectedUpdatedAt =
      typeof payload.expected_updated_at === "string"
        ? payload.expected_updated_at
        : null;

    const { data: conv, error: convError } = await ctx.supabase
      .from("conversations")
      .select("id, department, assigned_agent_id")
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (convError) {
      console.error("[inbox/priority] conversation lookup failed:", convError.message);
      return NextResponse.json({ error: "Failed to load conversation" }, { status: 500 });
    }
    if (!conv) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    assertCapability(ctx, "conversation.reply", {
      department: (conv.department ?? "reception") as never,
      assignedToCaller: conv.assigned_agent_id === ctx.userId,
    });

    const { data, error } = await ctx.supabase.rpc("set_conversation_priority", {
      p_conversation_id: id,
      p_priority: payload.priority,
      p_expected_updated_at: expectedUpdatedAt,
    });

    if (error) return mapHotelRpcError(error);
    return NextResponse.json({ ok: true, conversation: data });
  } catch (error) {
    return toErrorResponse(error);
  }
}
