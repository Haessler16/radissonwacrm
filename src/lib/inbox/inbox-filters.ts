import type { Conversation, ConversationStatus } from "@/types";
import type {
  ConversationCategory,
  ConversationPriority,
  HotelConversationStatus,
  HotelDepartment,
} from "@/lib/hotel/types";
import { toHotelStatus } from "@/lib/hotel/conversations";

export const INBOX_FILTERS = [
  "all",
  "unread",
  "waiting",
  "unassigned",
  "expiring",
  "open",
  "pending",
  "closed",
  "mine",
  "in_progress",
  "waiting_guest",
  "waiting_team",
  "resolved",
] as const;

export type InboxFilter = (typeof INBOX_FILTERS)[number];

const WINDOW_MS = 24 * 60 * 60 * 1000;
const EXPIRING_WITHIN_MS = 2 * 60 * 60 * 1000;

export function parseInboxFilter(raw: string | null | undefined): InboxFilter {
  return (INBOX_FILTERS as readonly string[]).includes(raw ?? "")
    ? (raw as InboxFilter)
    : "all";
}

export function hotelStatusOf(c: Conversation): HotelConversationStatus {
  return c.hotel_status ?? toHotelStatus(c.status);
}

export function isAwaitingReply(c: Conversation): boolean {
  if (c.status === "closed" || !c.last_inbound_at) return false;
  if (!c.last_reply_at) return true;
  return new Date(c.last_reply_at).getTime() < new Date(c.last_inbound_at).getTime();
}

export function isWindowClosing(c: Conversation, now: number): boolean {
  if (!isAwaitingReply(c) || !c.last_inbound_at) return false;
  const closesAt = new Date(c.last_inbound_at).getTime() + WINDOW_MS;
  return closesAt > now && closesAt - now <= EXPIRING_WITHIN_MS;
}

function byOldestInbound(a: Conversation, b: Conversation): number {
  return (a.last_inbound_at ?? "").localeCompare(b.last_inbound_at ?? "");
}

export function applyInboxFilter(
  conversations: Conversation[],
  filter: InboxFilter,
  now: number,
  currentUserId?: string | null,
): Conversation[] {
  switch (filter) {
    case "all":
      return conversations;
    case "unread":
      return conversations.filter((c) => c.unread_count > 0);
    case "waiting":
      return conversations.filter(isAwaitingReply).sort(byOldestInbound);
    case "expiring":
      return conversations.filter((c) => isWindowClosing(c, now)).sort(byOldestInbound);
    case "unassigned":
      return conversations.filter(
        (c) => hotelStatusOf(c) !== "resolved" && !c.assigned_agent_id,
      );
    case "mine":
      return conversations.filter(
        (c) => !!currentUserId && c.assigned_agent_id === currentUserId,
      );
    case "in_progress":
    case "waiting_guest":
    case "waiting_team":
    case "resolved":
      return conversations.filter((c) => hotelStatusOf(c) === filter);
    default:
      return conversations.filter((c) => c.status === (filter as ConversationStatus));
  }
}

export interface HotelConversationFilters {
  department: HotelDepartment | "all";
  category: ConversationCategory | "all";
  assignedAgentId: string | "all" | "unassigned";
  priority: ConversationPriority | "all";
  /** 0 = any date; otherwise last interaction within N days. */
  lastInteractionDays: 0 | 1 | 7 | 30;
  unreadOnly: boolean;
}

export const DEFAULT_HOTEL_FILTERS: HotelConversationFilters = {
  department: "all",
  category: "all",
  assignedAgentId: "all",
  priority: "all",
  lastInteractionDays: 0,
  unreadOnly: false,
};

/** Additional filters from Ficha 03 §5. Pure and easy to unit-test. */
export function matchesHotelFilters(
  c: Conversation,
  filters: HotelConversationFilters,
  now: number,
): boolean {
  if (filters.department !== "all" && (c.department ?? "reception") !== filters.department) {
    return false;
  }
  if (filters.category !== "all" && (c.category ?? "other") !== filters.category) {
    return false;
  }
  if (filters.priority !== "all" && (c.priority ?? "normal") !== filters.priority) {
    return false;
  }
  if (filters.assignedAgentId === "unassigned") {
    if (c.assigned_agent_id) return false;
  } else if (
    filters.assignedAgentId !== "all" &&
    c.assigned_agent_id !== filters.assignedAgentId
  ) {
    return false;
  }
  if (filters.unreadOnly && c.unread_count <= 0) return false;
  if (filters.lastInteractionDays > 0) {
    const ts = c.last_message_at ?? c.updated_at ?? c.created_at;
    const time = new Date(ts).getTime();
    if (!Number.isFinite(time)) return false;
    if (now - time > filters.lastInteractionDays * 24 * 60 * 60 * 1000) return false;
  }
  return true;
}

export function hasActiveHotelFilters(filters: HotelConversationFilters): boolean {
  return (
    filters.department !== "all" ||
    filters.category !== "all" ||
    filters.assignedAgentId !== "all" ||
    filters.priority !== "all" ||
    filters.lastInteractionDays !== 0 ||
    filters.unreadOnly
  );
}
