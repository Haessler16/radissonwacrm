import { NextResponse } from "next/server";

import { requireCapability, toErrorResponse } from "@/lib/auth/account";
import { isHotelDepartment } from "@/lib/hotel/departments";
import { isConversationCategory } from "@/lib/hotel/categories";
import { isConversationPriority } from "@/lib/hotel/conversations";
import {
  assertCapability,
  isUuid,
  mapHotelRpcError,
} from "@/lib/inbox/server";

type Params = { params: Promise<{ id: string }> };

/** POST /api/inbox/conversations/[id]/transfer — atomic department transfer. */
export async function POST(request: Request, { params }: Params) {
  try {
    const ctx = await requireCapability("conversation.transfer");
    const { id } = await params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: "Invalid conversation id" }, { status: 400 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }
    const payload = body as Record<string, unknown>;

    if (!isHotelDepartment(payload.department)) {
      return NextResponse.json({ error: "Invalid department" }, { status: 400 });
    }

    const assignedAgentId = payload.assigned_agent_id ?? null;
    if (assignedAgentId !== null && !isUuid(assignedAgentId)) {
      return NextResponse.json(
        { error: "assigned_agent_id must be a user id or null" },
        { status: 400 },
      );
    }

    const category = payload.category ?? null;
    if (category !== null && !isConversationCategory(category)) {
      return NextResponse.json({ error: "Invalid category" }, { status: 400 });
    }

    const priority = payload.priority ?? null;
    if (priority !== null && !isConversationPriority(priority)) {
      return NextResponse.json({ error: "Invalid priority" }, { status: 400 });
    }

    let note: string | null = null;
    if (payload.note !== undefined && payload.note !== null) {
      if (typeof payload.note !== "string" || payload.note.length > 4000) {
        return NextResponse.json({ error: "Invalid internal note" }, { status: 400 });
      }
      note = payload.note.trim() || null;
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
      console.error("[inbox/transfer] conversation lookup failed:", convError.message);
      return NextResponse.json({ error: "Failed to load conversation" }, { status: 500 });
    }
    if (!conv) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    const sourceDepartment = (conv.department ?? "reception") as never;
    assertCapability(ctx, "conversation.transfer", {
      department: sourceDepartment,
      assignedToCaller: conv.assigned_agent_id === ctx.userId,
    });
    // Destination must be inside the caller's transfer scope too.
    assertCapability(ctx, "conversation.transfer", {
      department: payload.department,
    });

    const { data, error } = await ctx.supabase.rpc("transfer_conversation", {
      p_conversation_id: id,
      p_department: payload.department,
      p_assigned_agent_id: assignedAgentId,
      p_category: category,
      p_priority: priority,
      p_note: note,
      p_expected_updated_at: expectedUpdatedAt,
    });

    if (error) return mapHotelRpcError(error);
    return NextResponse.json({ ok: true, conversation: data });
  } catch (error) {
    return toErrorResponse(error);
  }
}
