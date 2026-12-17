import { describe, expect, it } from "vitest";
import type { Conversation } from "@/types";
import {
  applyInboxFilter,
  DEFAULT_HOTEL_FILTERS,
  hasActiveHotelFilters,
  hotelStatusOf,
  isAwaitingReply,
  isWindowClosing,
  matchesHotelFilters,
  parseInboxFilter,
} from "./inbox-filters";

const NOW = Date.parse("2026-10-16T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function conv(id: string, patch: Partial<Conversation> = {}): Conversation {
  return {
    id,
    user_id: "u",
    contact_id: `c-${id}`,
    status: "open",
    unread_count: 0,
    created_at: ago(2000),
    updated_at: ago(1),
    ...patch,
  };
}

describe("parseInboxFilter", () => {
  it("accepts every known filter and falls back to all", () => {
    expect(parseInboxFilter("waiting")).toBe("waiting");
    expect(parseInboxFilter("expiring")).toBe("expiring");
    expect(parseInboxFilter("bogus")).toBe("all");
    expect(parseInboxFilter(null)).toBe("all");
  });
});

describe("isAwaitingReply", () => {
  it("is true when the customer spoke last", () => {
    expect(isAwaitingReply(conv("a", { last_inbound_at: ago(10) }))).toBe(true);
    expect(isAwaitingReply(conv("b", { last_inbound_at: ago(10), last_reply_at: ago(20) }))).toBe(true);
  });

  it("is false once someone replied, or the chat is closed", () => {
    expect(isAwaitingReply(conv("a", { last_inbound_at: ago(20), last_reply_at: ago(10) }))).toBe(false);
    expect(isAwaitingReply(conv("b", { status: "closed", last_inbound_at: ago(10) }))).toBe(false);
    expect(isAwaitingReply(conv("c"))).toBe(false);
  });

  it("does not use unread_count, which resets when anyone opens the chat", () => {
    expect(isAwaitingReply(conv("a", { unread_count: 3 }))).toBe(false);
    expect(isAwaitingReply(conv("b", { unread_count: 0, last_inbound_at: ago(5) }))).toBe(true);
  });
});

describe("isWindowClosing", () => {
  it("flags waiting chats whose 24 h window ends within 2 h", () => {
    expect(isWindowClosing(conv("a", { last_inbound_at: ago(23 * 60) }), NOW)).toBe(true);
    expect(isWindowClosing(conv("b", { last_inbound_at: ago(20 * 60) }), NOW)).toBe(false);
    expect(isWindowClosing(conv("c", { last_inbound_at: ago(25 * 60) }), NOW)).toBe(false);
  });

  it("ignores chats that already got a reply", () => {
    expect(
      isWindowClosing(conv("a", { last_inbound_at: ago(23 * 60), last_reply_at: ago(60) }), NOW),
    ).toBe(false);
  });
});

describe("applyInboxFilter", () => {
  const list = [
    conv("recent", { last_inbound_at: ago(5) }),
    conv("old", { last_inbound_at: ago(90), assigned_agent_id: "agent-1" }),
    conv("answered", { last_inbound_at: ago(60), last_reply_at: ago(30) }),
    conv("pending", { status: "pending", assigned_agent_id: "agent-1" }),
    conv("unread", { unread_count: 2, assigned_agent_id: "agent-1" }),
  ];

  it("lists waiting chats oldest first", () => {
    expect(applyInboxFilter(list, "waiting", NOW).map((c) => c.id)).toEqual(["old", "recent"]);
  });

  it("lists open chats nobody is assigned to", () => {
    expect(applyInboxFilter(list, "unassigned", NOW).map((c) => c.id)).toEqual(["recent", "answered"]);
  });

  it("keeps the existing unread and status filters", () => {
    expect(applyInboxFilter(list, "unread", NOW).map((c) => c.id)).toEqual(["unread"]);
    expect(applyInboxFilter(list, "pending", NOW).map((c) => c.id)).toEqual(["pending"]);
    expect(applyInboxFilter(list, "all", NOW)).toBe(list);
  });

  it("does not reorder the caller's array", () => {
    const before = list.map((c) => c.id);
    applyInboxFilter(list, "waiting", NOW);
    expect(list.map((c) => c.id)).toEqual(before);
  });

  it("supports the hotel queue filters without duplicating states", () => {
    const hotelList = [
      conv("new", { hotel_status: "new" }),
      conv("mine", { hotel_status: "in_progress", assigned_agent_id: "agent-1" }),
      conv("waiting-guest", { hotel_status: "waiting_guest", assigned_agent_id: "agent-2" }),
      conv("waiting-team", { status: "pending", hotel_status: "waiting_team" }),
      conv("resolved", { status: "closed", hotel_status: "resolved", assigned_agent_id: "agent-1" }),
      conv("unassigned-waiting", { hotel_status: "waiting_guest" }),
    ];

    expect(applyInboxFilter(hotelList, "mine", NOW, "agent-1").map((c) => c.id)).toEqual(["mine", "resolved"]);
    expect(applyInboxFilter(hotelList, "in_progress", NOW).map((c) => c.id)).toEqual(["mine"]);
    expect(applyInboxFilter(hotelList, "waiting_guest", NOW).map((c) => c.id)).toEqual(["waiting-guest", "unassigned-waiting"]);
    expect(applyInboxFilter(hotelList, "waiting_team", NOW).map((c) => c.id)).toEqual(["waiting-team"]);
    expect(applyInboxFilter(hotelList, "resolved", NOW).map((c) => c.id)).toEqual(["resolved"]);
    // Unassigned means non-resolved and nobody responsible, including waiting states.
    expect(applyInboxFilter(hotelList, "unassigned", NOW).map((c) => c.id)).toEqual(["new", "waiting-team", "unassigned-waiting"]);
  });
});

describe("hotelStatusOf", () => {
  it("prefers hotel_status and falls back to the legacy status mapping", () => {
    expect(hotelStatusOf(conv("a", { hotel_status: "waiting_guest" }))).toBe("waiting_guest");
    expect(hotelStatusOf(conv("b", { status: "pending" }))).toBe("waiting_team");
    expect(hotelStatusOf(conv("c", { status: "closed" }))).toBe("resolved");
    expect(hotelStatusOf(conv("d", { status: "open" }))).toBe("in_progress");
  });
});

describe("matchesHotelFilters", () => {
  const base = conv("a", {
    department: "events",
    category: "events",
    priority: "high",
    assigned_agent_id: "agent-1",
    unread_count: 2,
    last_message_at: ago(60),
  });

  it("filters by department, category, priority, assignee, unread and last interaction", () => {
    expect(matchesHotelFilters(base, DEFAULT_HOTEL_FILTERS, NOW)).toBe(true);
    expect(matchesHotelFilters(base, { ...DEFAULT_HOTEL_FILTERS, department: "events" }, NOW)).toBe(true);
    expect(matchesHotelFilters(base, { ...DEFAULT_HOTEL_FILTERS, department: "reception" }, NOW)).toBe(false);
    expect(matchesHotelFilters(base, { ...DEFAULT_HOTEL_FILTERS, category: "events" }, NOW)).toBe(true);
    expect(matchesHotelFilters(base, { ...DEFAULT_HOTEL_FILTERS, category: "rates" }, NOW)).toBe(false);
    expect(matchesHotelFilters(base, { ...DEFAULT_HOTEL_FILTERS, priority: "high" }, NOW)).toBe(true);
    expect(matchesHotelFilters(base, { ...DEFAULT_HOTEL_FILTERS, priority: "urgent" }, NOW)).toBe(false);
    expect(matchesHotelFilters(base, { ...DEFAULT_HOTEL_FILTERS, assignedAgentId: "agent-1" }, NOW)).toBe(true);
    expect(matchesHotelFilters(base, { ...DEFAULT_HOTEL_FILTERS, assignedAgentId: "agent-2" }, NOW)).toBe(false);
    expect(matchesHotelFilters(base, { ...DEFAULT_HOTEL_FILTERS, assignedAgentId: "unassigned" }, NOW)).toBe(false);
    expect(matchesHotelFilters(base, { ...DEFAULT_HOTEL_FILTERS, unreadOnly: true }, NOW)).toBe(true);
    expect(matchesHotelFilters(base, { ...DEFAULT_HOTEL_FILTERS, lastInteractionDays: 1 }, NOW)).toBe(true);
    expect(matchesHotelFilters(conv("old", { last_message_at: ago(8 * 24 * 60) }), { ...DEFAULT_HOTEL_FILTERS, lastInteractionDays: 7 }, NOW)).toBe(false);
  });

  it("reports whether any additional filter is active", () => {
    expect(hasActiveHotelFilters(DEFAULT_HOTEL_FILTERS)).toBe(false);
    expect(hasActiveHotelFilters({ ...DEFAULT_HOTEL_FILTERS, unreadOnly: true })).toBe(true);
    expect(hasActiveHotelFilters({ ...DEFAULT_HOTEL_FILTERS, priority: "urgent" })).toBe(true);
    expect(hasActiveHotelFilters({ ...DEFAULT_HOTEL_FILTERS, lastInteractionDays: 7 })).toBe(true);
  });
});
