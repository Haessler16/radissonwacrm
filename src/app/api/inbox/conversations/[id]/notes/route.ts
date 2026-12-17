import { NextResponse } from "next/server";

import { requireCapability, toErrorResponse } from "@/lib/auth/account";
import {
  assertCapability,
  isUuid,
  mapHotelRpcError,
} from "@/lib/inbox/server";

type Params = { params: Promise<{ id: string }> };

/** GET /api/inbox/conversations/[id]/notes — internal notes (RLS-scoped). */
export async function GET(_request: Request, { params }: Params) {
  try {
    const ctx = await requireCapability("conversation.read");
    const { id } = await params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: "Invalid conversation id" }, { status: 400 });
    }

    const { data, error } = await ctx.supabase
      .from("conversation_notes")
      .select("*")
      .eq("conversation_id", id)
      .order("created_at", { ascending: true });

    if (error) {
      console.error("[inbox/notes] fetch failed:", error.message);
      return NextResponse.json({ error: "Failed to load notes" }, { status: 500 });
    }
    return NextResponse.json({ notes: data ?? [] });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** POST /api/inbox/conversations/[id]/notes — add a note (never sent to WhatsApp). */
export async function POST(request: Request, { params }: Params) {
  try {
    const ctx = await requireCapability("conversation.reply");
    const { id } = await params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: "Invalid conversation id" }, { status: 400 });
    }

    const body = await request.json().catch(() => null);
    const text =
      body && typeof body === "object" && typeof (body as { note_text?: unknown }).note_text === "string"
        ? ((body as { note_text: string }).note_text).trim()
        : "";
    if (!text || text.length > 4000) {
      return NextResponse.json(
        { error: "Note text must be between 1 and 4000 characters" },
        { status: 400 },
      );
    }

    const { data: conv, error: convError } = await ctx.supabase
      .from("conversations")
      .select("id, department, assigned_agent_id")
      .eq("id", id)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (convError) {
      console.error("[inbox/notes] conversation lookup failed:", convError.message);
      return NextResponse.json({ error: "Failed to load conversation" }, { status: 500 });
    }
    if (!conv) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    assertCapability(ctx, "conversation.reply", {
      department: (conv.department ?? "reception") as never,
      assignedToCaller: conv.assigned_agent_id === ctx.userId,
    });

    const { data, error } = await ctx.supabase.rpc("add_conversation_note", {
      p_conversation_id: id,
      p_note_text: text,
    });

    if (error) return mapHotelRpcError(error);
    return NextResponse.json({ ok: true, note: data });
  } catch (error) {
    return toErrorResponse(error);
  }
}
