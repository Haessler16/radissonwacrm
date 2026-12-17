import { NextResponse } from "next/server";

import {
  ForbiddenError,
  UnauthorizedError,
  type AccountContext,
} from "@/lib/auth/account";
import {
  hasCapability,
  type CapabilityContext,
} from "@/lib/hotel/capabilities";
import type { HotelPermission } from "@/lib/hotel/types";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/**
 * Assert one capability against a concrete resource. `requireCapability`
 * already rejected roles with scope `none`; this adds the department /
 * assignment boundary from the same matrix RLS uses.
 */
export function assertCapability(
  ctx: AccountContext,
  permission: HotelPermission,
  resource: CapabilityContext = {},
): void {
  if (
    !hasCapability(ctx.hotelRole, permission, {
      ...resource,
      departments: ctx.departments,
    })
  ) {
    throw new ForbiddenError("Forbidden");
  }
}

interface SupabaseErrorLike {
  code?: string | null;
  message?: string | null;
  details?: string | null;
}

/**
 * Map RPC errors to safe HTTP responses. Known codes become 400/403/404/409;
 * anything else is logged and collapsed to a generic 500 so internals never
 * reach the browser.
 */
export function mapHotelRpcError(error: SupabaseErrorLike): NextResponse {
  const code = error.code ?? "";
  const message = error.message ?? "";

  if (code === "42501" || /forbidden|unauthorized/i.test(message)) {
    const isAuth = /unauthorized/i.test(message);
    return NextResponse.json(
      { error: isAuth ? "Unauthorized" : "Forbidden" },
      { status: isAuth ? 401 : 403 },
    );
  }
  if (code === "P0002" || /not found/i.test(message)) {
    return NextResponse.json(
      { error: "Conversation not found" },
      { status: 404 },
    );
  }
  if (code === "40001" || /changed since/i.test(message)) {
    return NextResponse.json(
      {
        error: "Conversation changed since it was loaded",
        code: "conversation_changed",
      },
      { status: 409 },
    );
  }
  if (
    code === "22023" ||
    code === "23514" ||
    code === "22P02" ||
    /invalid|required|too long|has no access|not a member/i.test(message)
  ) {
    return NextResponse.json(
      { error: message || "Invalid request", code: "invalid_request" },
      { status: 400 },
    );
  }

  console.error("[inbox] unhandled RPC error:", error);
  return NextResponse.json(
    { error: "Internal server error" },
    { status: 500 },
  );
}

export function isUnauthorized(error: unknown): boolean {
  return error instanceof UnauthorizedError;
}
