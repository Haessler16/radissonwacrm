"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  CONVERSATION_SELECT,
  matchesContactFilters,
  normalizeConversations,
} from "@/lib/inbox/conversations";
import {
  applyInboxFilter,
  hasActiveHotelFilters,
  matchesHotelFilters,
  DEFAULT_HOTEL_FILTERS,
  hotelStatusOf,
  type HotelConversationFilters,
  type InboxFilter,
} from "@/lib/inbox/inbox-filters";
import { cn } from "@/lib/utils";
import type { Conversation, Profile, Tag } from "@/types";
import {
  Search,
  ChevronDown,
  X,
  SquarePen,
  SlidersHorizontal,
  Flag,
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { useLocale, useTranslations } from "next-intl";
import { getDateLocale } from "@/i18n/date-locale";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { GatedButton } from "@/components/ui/gated-button";
import { useCan } from "@/hooks/use-can";
import { useAuth } from "@/hooks/use-auth";
import { HOTEL_DEPARTMENTS, isHotelDepartment } from "@/lib/hotel/departments";
import {
  CONVERSATION_CATEGORIES,
  isConversationCategory,
} from "@/lib/hotel/categories";
import {
  CONVERSATION_PRIORITIES,
  isConversationPriority,
} from "@/lib/hotel/conversations";
import { HotelStatusBadge, PriorityBadge } from "./hotel-badges";

interface ConversationListProps {
  activeConversationId: string | null;
  onSelect: (conversation: Conversation) => void;
  conversations: Conversation[];
  onConversationsLoaded: (conversations: Conversation[]) => void;
  /**
   * Increment to force the fetch effect below to refire. The parent
   * bumps this on realtime reconnect / tab visibility → visible.
   */
  resyncToken?: number;
  initialFilter?: InboxFilter;
  onNewConversation?: () => void;
}

const PRIMARY_FILTERS = [
  "all",
  "unassigned",
  "mine",
  "in_progress",
  "waiting_guest",
  "waiting_team",
  "resolved",
] as const;

type PrimaryFilter = (typeof PRIMARY_FILTERS)[number];

function isPrimaryFilter(value: string): value is PrimaryFilter {
  return (PRIMARY_FILTERS as readonly string[]).includes(value);
}

export function ConversationList({
  activeConversationId,
  onSelect,
  conversations,
  onConversationsLoaded,
  resyncToken = 0,
  initialFilter = "all",
  onNewConversation,
}: ConversationListProps) {
  const t = useTranslations("Inbox.conversationList");
  const tHotel = useTranslations("InboxHotel");
  const tGate = useTranslations("GatedButton");
  const canSendLegacy = useCan("send-messages");
  const { user, can } = useAuth();
  const canReply = can("conversation.reply", { department: "reception" }) || can("conversation.reply", { department: "events" }) || can("conversation.reply", { department: "management" });
  const canSend = canReply || canSendLegacy;

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<PrimaryFilter>(
    isPrimaryFilter(initialFilter) ? initialFilter : "all",
  );
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);

  const [hotelFilters, setHotelFilters] = useState<HotelConversationFilters>(
    DEFAULT_HOTEL_FILTERS,
  );
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [selectedCompany, setSelectedCompany] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const onConversationsLoadedRef = useRef(onConversationsLoaded);
  useEffect(() => {
    onConversationsLoadedRef.current = onConversationsLoaded;
  });

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;

    (async () => {
      const { data, error } = await supabase
        .from("conversations")
        .select(CONVERSATION_SELECT)
        .order("last_message_at", { ascending: false });

      if (cancelled) return;

      if (error) {
        console.error("Failed to fetch conversations:", {
          message: error.message,
          details: error.details,
          hint: error.hint,
          code: error.code,
        });
        setLoading(false);
        return;
      }

      onConversationsLoadedRef.current(normalizeConversations(data ?? []));
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [resyncToken]);

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    (async () => {
      const [tagsRes, profilesRes] = await Promise.all([
        supabase.from("tags").select("*").order("name"),
        supabase
          .from("profiles")
          .select("user_id, full_name, email, hotel_role, departments")
          .order("full_name"),
      ]);
      if (cancelled) return;
      if (tagsRes.data) setTags(tagsRes.data as Tag[]);
      if (profilesRes.data) setProfiles(profilesRes.data as Profile[]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const companies = useMemo(() => {
    const set = new Set<string>();
    for (const c of conversations) {
      const co = c.contact?.company?.trim();
      if (co) set.add(co);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [conversations]);

  const tagsById = useMemo(() => {
    const m = new Map<string, Tag>();
    for (const tag of tags) m.set(tag.id, tag);
    return m;
  }, [tags]);

  const assignableProfiles = useMemo(
    () => profiles.filter((p) => p.hotel_role !== "viewer"),
    [profiles],
  );

  const profilesById = useMemo(() => {
    const m = new Map<string, Profile>();
    for (const p of profiles) m.set(p.user_id, p);
    return m;
  }, [profiles]);

  const filtered = useMemo(() => {
    const userId = user?.id ?? null;
    let result = applyInboxFilter(conversations, filter, now, userId);

    result = result.filter((c) =>
      matchesHotelFilters(c, hotelFilters, now),
    );

    if (selectedTagIds.length > 0 || selectedCompany !== null) {
      result = result.filter((c) =>
        matchesContactFilters(c, {
          tagIds: selectedTagIds,
          company: selectedCompany,
        }),
      );
    }

    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((c) => {
        const name = c.contact?.name?.toLowerCase() ?? "";
        const phone = c.contact?.phone?.toLowerCase() ?? "";
        const lastMsg = c.last_message_text?.toLowerCase() ?? "";
        return name.includes(q) || phone.includes(q) || lastMsg.includes(q);
      });
    }

    return result;
  }, [
    conversations,
    filter,
    now,
    search,
    hotelFilters,
    selectedTagIds,
    selectedCompany,
    user?.id,
  ]);

  const toggleTag = useCallback((id: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id],
    );
  }, []);

  const clearAllFilters = useCallback(() => {
    setSelectedTagIds([]);
    setSelectedCompany(null);
    setHotelFilters(DEFAULT_HOTEL_FILTERS);
    setFilter("all");
  }, []);

  const hasContactFilters =
    selectedTagIds.length > 0 || selectedCompany !== null;
  const hasHotelFilters = hasActiveHotelFilters(hotelFilters);

  const updateHotelFilter = useCallback(
    <K extends keyof HotelConversationFilters>(
      key: K,
      value: HotelConversationFilters[K],
    ) => {
      setHotelFilters((prev) => ({ ...prev, [key]: value }));
    },
    [],
  );

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(e.target.value);
    },
    [],
  );

  const handleSelect = useCallback(
    (conv: Conversation) => {
      onSelect(conv);
    },
    [onSelect],
  );

  const filterLabel = useCallback(
    (value: PrimaryFilter) => {
      switch (value) {
        case "all":
          return tHotel("filters.all");
        case "unassigned":
          return tHotel("filters.unassigned");
        case "mine":
          return tHotel("filters.mine");
        case "in_progress":
          return tHotel("filters.in_progress");
        case "waiting_guest":
          return tHotel("filters.waiting_guest");
        case "waiting_team":
          return tHotel("filters.waiting_team");
        case "resolved":
          return tHotel("filters.resolved");
      }
    },
    [tHotel],
  );

  const selectedDepartment = isHotelDepartment(hotelFilters.department)
    ? hotelFilters.department
    : null;
  const selectedCategory = isConversationCategory(hotelFilters.category)
    ? hotelFilters.category
    : null;
  const selectedPriority = isConversationPriority(hotelFilters.priority)
    ? hotelFilters.priority
    : null;

  return (
    <div className="flex h-full w-full flex-col border-r border-border bg-card lg:w-80">
      <div className="space-y-2 border-b border-border p-3">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={handleSearchChange}
              placeholder={t("searchPlaceholder")}
              className="border-border bg-muted pl-9 text-sm text-foreground placeholder-muted-foreground focus:border-primary/50"
            />
          </div>
          {onNewConversation && (
            <GatedButton
              variant="outline"
              size="icon"
              canAct={canSend}
              gateReason={tGate("reasons.sendMessages")}
              title={t("newMessage")}
              aria-label={t("newMessage")}
              onClick={onNewConversation}
              className="shrink-0"
            >
              <SquarePen className="h-4 w-4" />
            </GatedButton>
          )}
        </div>

        {/* Primary hotel queue chips */}
        <div
          className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5"
          role="tablist"
          aria-label={tHotel("filters.label")}
        >
          {PRIMARY_FILTERS.map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={filter === value}
              onClick={() => setFilter(value)}
              className={cn(
                "min-h-8 shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                filter === value
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-muted text-muted-foreground hover:text-foreground",
              )}
            >
              {filterLabel(value)}
            </button>
          ))}
        </div>

        {/* Additional filters */}
        <div className="flex flex-wrap items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "inline-flex h-8 items-center gap-1 rounded-md px-2 text-[11px] hover:bg-muted",
                selectedDepartment
                  ? "text-primary"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <SlidersHorizontal className="h-3 w-3" />
              {selectedDepartment
                ? tHotel(`departments.${selectedDepartment}`)
                : tHotel("filters.department")}
              <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="border-border bg-popover">
              <DropdownMenuItem
                onClick={() => updateHotelFilter("department", "all")}
                className={cn(
                  "text-sm",
                  hotelFilters.department === "all"
                    ? "text-primary"
                    : "text-popover-foreground",
                )}
              >
                {tHotel("filters.any")}
              </DropdownMenuItem>
              {HOTEL_DEPARTMENTS.map((d) => (
                <DropdownMenuItem
                  key={d.key}
                  onClick={() => updateHotelFilter("department", d.key)}
                  className={cn(
                    "text-sm",
                    hotelFilters.department === d.key
                      ? "text-primary"
                      : "text-popover-foreground",
                  )}
                >
                  {tHotel(`departments.${d.key}`)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "inline-flex h-8 max-w-36 items-center gap-1 rounded-md px-2 text-[11px] hover:bg-muted",
                selectedCategory
                  ? "text-primary"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="truncate">
                {selectedCategory
                  ? CONVERSATION_CATEGORIES.find((c) => c.key === selectedCategory)?.label
                  : tHotel("filters.category")}
              </span>
              <ChevronDown className="h-3 w-3 shrink-0" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="max-h-72 w-56 overflow-y-auto border-border bg-popover"
            >
              <DropdownMenuItem
                onClick={() => updateHotelFilter("category", "all")}
                className={cn(
                  "text-sm",
                  hotelFilters.category === "all"
                    ? "text-primary"
                    : "text-popover-foreground",
                )}
              >
                {tHotel("filters.any")}
              </DropdownMenuItem>
              {CONVERSATION_CATEGORIES.map((c) => (
                <DropdownMenuItem
                  key={c.key}
                  onClick={() => updateHotelFilter("category", c.key)}
                  className={cn(
                    "text-sm",
                    hotelFilters.category === c.key
                      ? "text-primary"
                      : "text-popover-foreground",
                  )}
                >
                  {c.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "inline-flex h-8 max-w-36 items-center gap-1 rounded-md px-2 text-[11px] hover:bg-muted",
                hotelFilters.assignedAgentId !== "all"
                  ? "text-primary"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="truncate">
                {hotelFilters.assignedAgentId === "all"
                  ? tHotel("filters.assignee")
                  : hotelFilters.assignedAgentId === "unassigned"
                    ? tHotel("filters.noAssignee")
                    : profilesById.get(hotelFilters.assignedAgentId)?.full_name ??
                      tHotel("filters.assignee")}
              </span>
              <ChevronDown className="h-3 w-3 shrink-0" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="max-h-72 w-56 overflow-y-auto border-border bg-popover"
            >
              <DropdownMenuItem
                onClick={() => updateHotelFilter("assignedAgentId", "all")}
                className={cn(
                  "text-sm",
                  hotelFilters.assignedAgentId === "all"
                    ? "text-primary"
                    : "text-popover-foreground",
                )}
              >
                {tHotel("filters.any")}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => updateHotelFilter("assignedAgentId", "unassigned")}
                className={cn(
                  "text-sm",
                  hotelFilters.assignedAgentId === "unassigned"
                    ? "text-primary"
                    : "text-popover-foreground",
                )}
              >
                {tHotel("filters.noAssignee")}
              </DropdownMenuItem>
              {assignableProfiles.map((p) => (
                <DropdownMenuItem
                  key={p.user_id}
                  onClick={() => updateHotelFilter("assignedAgentId", p.user_id)}
                  className={cn(
                    "text-sm",
                    hotelFilters.assignedAgentId === p.user_id
                      ? "text-primary"
                      : "text-popover-foreground",
                  )}
                >
                  <span className="truncate">{p.full_name}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "inline-flex h-8 items-center gap-1 rounded-md px-2 text-[11px] hover:bg-muted",
                hotelFilters.lastInteractionDays !== 0
                  ? "text-primary"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {hotelFilters.lastInteractionDays === 0
                ? tHotel("filters.date")
                : hotelFilters.lastInteractionDays === 1
                  ? tHotel("filters.dateToday")
                  : hotelFilters.lastInteractionDays === 7
                    ? tHotel("filters.date7")
                    : tHotel("filters.date30")}
              <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="border-border bg-popover">
              {([0, 1, 7, 30] as const).map((days) => (
                <DropdownMenuItem
                  key={days}
                  onClick={() => updateHotelFilter("lastInteractionDays", days)}
                  className={cn(
                    "text-sm",
                    hotelFilters.lastInteractionDays === days
                      ? "text-primary"
                      : "text-popover-foreground",
                  )}
                >
                  {days === 0
                    ? tHotel("filters.dateAny")
                    : days === 1
                      ? tHotel("filters.dateToday")
                      : days === 7
                        ? tHotel("filters.date7")
                        : tHotel("filters.date30")}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                "inline-flex h-8 items-center gap-1 rounded-md px-2 text-[11px] hover:bg-muted",
                selectedPriority
                  ? "text-primary"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Flag className="h-3 w-3" />
              {selectedPriority
                ? tHotel(`priority.${selectedPriority}`)
                : tHotel("filters.priority")}
              <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="border-border bg-popover">
              <DropdownMenuItem
                onClick={() => updateHotelFilter("priority", "all")}
                className={cn(
                  "text-sm",
                  hotelFilters.priority === "all"
                    ? "text-primary"
                    : "text-popover-foreground",
                )}
              >
                {tHotel("filters.any")}
              </DropdownMenuItem>
              {CONVERSATION_PRIORITIES.map((p) => (
                <DropdownMenuItem
                  key={p}
                  onClick={() => updateHotelFilter("priority", p)}
                  className={cn(
                    "text-sm",
                    hotelFilters.priority === p
                      ? "text-primary"
                      : "text-popover-foreground",
                  )}
                >
                  {tHotel(`priority.${p}`)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <button
            type="button"
            aria-pressed={hotelFilters.unreadOnly}
            onClick={() =>
              updateHotelFilter("unreadOnly", !hotelFilters.unreadOnly)
            }
            className={cn(
              "inline-flex h-8 items-center rounded-md px-2 text-[11px] transition-colors",
              hotelFilters.unreadOnly
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {tHotel("filters.unreadOnly")}
          </button>

          {tags.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex h-8 items-center gap-1 rounded-md px-2 text-[11px] hover:bg-muted",
                  selectedTagIds.length > 0
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t("tags")}
                {selectedTagIds.length > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                    {selectedTagIds.length}
                  </span>
                )}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                {tags.map((tag) => (
                  <DropdownMenuCheckboxItem
                    key={tag.id}
                    checked={selectedTagIds.includes(tag.id)}
                    onCheckedChange={() => toggleTag(tag.id)}
                    className="text-sm text-popover-foreground"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: tag.color }}
                      />
                      <span className="truncate">{tag.name}</span>
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {companies.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex h-8 max-w-32 items-center gap-1 rounded-md px-2 text-[11px] hover:bg-muted",
                  selectedCompany
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span className="truncate">
                  {selectedCompany ?? t("company")}
                </span>
                <ChevronDown className="h-3 w-3 shrink-0" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                <DropdownMenuItem
                  onClick={() => setSelectedCompany(null)}
                  className={cn(
                    "text-sm",
                    selectedCompany === null
                      ? "text-primary"
                      : "text-popover-foreground",
                  )}
                >
                  {t("allCompanies")}
                </DropdownMenuItem>
                {companies.map((co) => (
                  <DropdownMenuItem
                    key={co}
                    onClick={() => setSelectedCompany(co)}
                    className={cn(
                      "text-sm",
                      selectedCompany === co
                        ? "text-primary"
                        : "text-popover-foreground",
                    )}
                  >
                    <span className="truncate">{co}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {(hasHotelFilters || hasContactFilters) && (
          <div className="flex flex-wrap items-center gap-1">
            {selectedDepartment && (
              <button
                type="button"
                onClick={() => updateHotelFilter("department", "all")}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span>{tHotel(`departments.${selectedDepartment}`)}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            {selectedCategory && (
              <button
                type="button"
                onClick={() => updateHotelFilter("category", "all")}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span className="max-w-24 truncate">
                  {CONVERSATION_CATEGORIES.find((c) => c.key === selectedCategory)?.label}
                </span>
                <X className="h-3 w-3" />
              </button>
            )}
            {hotelFilters.assignedAgentId !== "all" && (
              <button
                type="button"
                onClick={() => updateHotelFilter("assignedAgentId", "all")}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span className="max-w-24 truncate">
                  {hotelFilters.assignedAgentId === "unassigned"
                    ? tHotel("filters.noAssignee")
                    : profilesById.get(hotelFilters.assignedAgentId)?.full_name ??
                      tHotel("filters.assignee")}
                </span>
                <X className="h-3 w-3" />
              </button>
            )}
            {selectedPriority && (
              <button
                type="button"
                onClick={() => updateHotelFilter("priority", "all")}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span>{tHotel(`priority.${selectedPriority}`)}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            {hotelFilters.lastInteractionDays !== 0 && (
              <button
                type="button"
                onClick={() => updateHotelFilter("lastInteractionDays", 0)}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span>
                  {hotelFilters.lastInteractionDays === 1
                    ? tHotel("filters.dateToday")
                    : hotelFilters.lastInteractionDays === 7
                      ? tHotel("filters.date7")
                      : tHotel("filters.date30")}
                </span>
                <X className="h-3 w-3" />
              </button>
            )}
            {hotelFilters.unreadOnly && (
              <button
                type="button"
                onClick={() => updateHotelFilter("unreadOnly", false)}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span>{tHotel("filters.unreadOnly")}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            {selectedTagIds.map((id) => {
              const tag = tagsById.get(id);
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => toggleTag(id)}
                  className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{
                      backgroundColor: tag?.color ?? "var(--muted-foreground)",
                    }}
                  />
                  <span className="max-w-24 truncate">
                    {tag?.name ?? t("tags")}
                  </span>
                  <X className="h-3 w-3" />
                </button>
              );
            })}
            {selectedCompany && (
              <button
                type="button"
                onClick={() => setSelectedCompany(null)}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span className="max-w-24 truncate">{selectedCompany}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            <button
              type="button"
              onClick={clearAllFilters}
              className="px-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              {tHotel("filters.clear")}
            </button>
          </div>
        )}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-sm text-muted-foreground">
              {conversations.length === 0
                ? t("noConversations")
                : t("noConversations")}
            </p>
          </div>
        ) : (
          <div className="flex flex-col">
            {filtered.map((conv) => (
              <ConversationItem
                key={conv.id}
                conversation={conv}
                isActive={conv.id === activeConversationId}
                onSelect={handleSelect}
                t={t}
                tHotel={tHotel}
                assigneeName={
                  conv.assigned_agent_id
                    ? profilesById.get(conv.assigned_agent_id)?.full_name ?? null
                    : null
                }
              />
            ))}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}

interface ConversationItemProps {
  conversation: Conversation;
  isActive: boolean;
  onSelect: (conversation: Conversation) => void;
  t: ReturnType<typeof useTranslations>;
  tHotel: ReturnType<typeof useTranslations>;
  assigneeName: string | null;
}

function ConversationItem({
  conversation,
  isActive,
  onSelect,
  t,
  tHotel,
  assigneeName,
}: ConversationItemProps) {
  const dateLocale = getDateLocale(useLocale());
  const contact = conversation.contact;
  const displayName = contact?.name || contact?.phone || t("unknown");
  const initials = displayName.charAt(0).toUpperCase();

  const handleClick = useCallback(() => {
    onSelect(conversation);
  }, [onSelect, conversation]);

  const timeAgo = conversation.last_message_at
    ? formatDistanceToNow(new Date(conversation.last_message_at), {
        locale: dateLocale,
        addSuffix: false,
      })
    : "";

  const status = hotelStatusOf(conversation);
  const department = conversation.department ?? "reception";

  return (
    <button
      type="button"
      onClick={handleClick}
      className={cn(
        "flex min-h-20 w-full items-start gap-3 px-3 py-3 text-left transition-colors hover:bg-muted/50",
        isActive && "border-l-2 border-primary bg-muted/70",
      )}
    >
      <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-sm font-medium text-foreground">
        {contact?.avatar_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={contact.avatar_url}
            alt={displayName}
            className="h-10 w-10 rounded-full object-cover"
          />
        ) : (
          initials
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-foreground">
            {displayName}
          </span>
          <span className="shrink-0 text-[10px] text-muted-foreground">
            {timeAgo}
          </span>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p className="truncate text-xs text-muted-foreground">
            {conversation.last_message_text || t("noMessagesYet")}
          </p>
          {conversation.unread_count > 0 && (
            <span className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
              {conversation.unread_count}
            </span>
          )}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <HotelStatusBadge status={status} />
          <span className="text-[10px] text-muted-foreground">
            {tHotel(`departments.${department}`)}
          </span>
          <span className="max-w-28 truncate text-[10px] text-muted-foreground">
            {assigneeName ?? tHotel("list.noAssignee")}
          </span>
          <PriorityBadge
            priority={conversation.priority ?? "normal"}
            hideNormal
          />
        </div>
      </div>
    </button>
  );
}
