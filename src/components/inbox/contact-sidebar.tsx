"use client";

import { useState, useEffect, useCallback } from "react";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import type { Contact, Conversation, ConversationNote, Profile } from "@/types";
import {
  Phone,
  Mail,
  Copy,
  Check,
  Building2,
  UserRound,
  Tag,
  Clock,
  StickyNote,
  Flag,
  CircleDot,
} from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { format } from "date-fns";
import { useLocale, useTranslations } from "next-intl";
import { getDateLocale } from "@/i18n/date-locale";
import { contactHandle } from "@/lib/whatsapp/wa-identity";
import { departmentLabel } from "@/lib/hotel/departments";
import { categoryLabel } from "@/lib/hotel/categories";
import { statusLabel } from "@/lib/hotel/conversations";
import { HotelStatusBadge, PriorityBadge } from "./hotel-badges";
import { ConversationNotesPanel } from "./conversation-notes";

interface ContactSidebarProps {
  contact: Contact | null;
  conversation: Conversation | null;
  notes: ConversationNote[];
  notesLoading: boolean;
  notesAdding: boolean;
  canAddNote: boolean;
  onAddNote: (text: string) => Promise<boolean>;
}

/**
 * Right-hand panel for the hotel desk: contact data, conversation routing
 * (department / assignee / category / priority) and internal notes. Deals,
 * tags and CRM fields are intentionally left out (Ficha 03 §4.1).
 */
export function ContactSidebar({
  contact,
  conversation,
  notes,
  notesLoading,
  notesAdding,
  canAddNote,
  onAddNote,
}: ContactSidebarProps) {
  const t = useTranslations("InboxHotel.sidebar");
  const dateLocale = getDateLocale(useLocale());
  const [copied, setCopied] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>([]);

  useEffect(() => {
    let cancelled = false;
    const supabase = createClient();
    void supabase
      .from("profiles")
      .select("user_id, full_name, email, hotel_role, departments")
      .then(({ data }) => {
        if (!cancelled && data) setProfiles(data as Profile[]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCopyPhone = useCallback(async () => {
    const handle = contact ? contactHandle(contact) : "";
    if (!handle) return;
    try {
      await navigator.clipboard.writeText(handle);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard can be blocked in some embedded browsers; ignore.
    }
  }, [contact]);

  if (!contact || !conversation) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-card p-6 lg:w-72 lg:border-l lg:border-border">
        <p className="text-center text-sm text-muted-foreground">
          {t("noConversation")}
        </p>
      </div>
    );
  }

  const displayName = contact.name || contactHandle(contact);
  const initials = displayName.charAt(0).toUpperCase();
  const assignee = profiles.find(
    (p) => p.user_id === conversation.assigned_agent_id,
  );
  const assigneeName = assignee?.full_name || null;

  const dateOrDash = (value?: string | null) =>
    value
      ? format(new Date(value), "PP HH:mm", { locale: dateLocale })
      : "—";

  return (
    <div className="flex h-full w-full flex-col bg-card lg:w-72 lg:border-l lg:border-border">
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-4">
        <StickyNote className="h-4 w-4 text-primary" />
        <h2 className="text-sm font-semibold text-foreground">
          {t("title")}
        </h2>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-4 p-4">
          {/* Contact */}
          <div className="flex flex-col items-center text-center">
            <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-full bg-muted text-lg font-semibold text-foreground">
              {contact.avatar_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={contact.avatar_url}
                  alt={displayName}
                  className="h-16 w-16 rounded-full object-cover"
                />
              ) : (
                initials
              )}
            </div>
            <h3 className="mt-3 text-sm font-semibold text-foreground">
              {displayName}
            </h3>
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
              {t("contact")}
            </p>
          </div>

          <div className="space-y-1">
            <button
              type="button"
              onClick={() => void handleCopyPhone()}
              className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-muted-foreground transition-colors hover:bg-muted"
            >
              <Phone className="h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {contactHandle(contact) || "—"}
              </span>
              {copied ? (
                <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
              ) : (
                <Copy className="h-3.5 w-3.5 shrink-0" />
              )}
            </button>

            {contact.email && (
              <div className="flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground">
                <Mail className="h-4 w-4 shrink-0" />
                <span className="min-w-0 truncate">{contact.email}</span>
              </div>
            )}
          </div>

          <div className="border-t border-border" />

          {/* Hotel routing */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <CircleDot className="h-3 w-3" />
                {t("status")}
              </span>
              <HotelStatusBadge
                status={
                  conversation.hotel_status ??
                  (conversation.status === "closed" ? "resolved" : "new")
                }
              />
            </div>

            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <Building2 className="h-3 w-3" />
                {t("department")}
              </span>
              <span className="font-medium text-foreground">
                {departmentLabel(conversation.department ?? "reception")}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <UserRound className="h-3 w-3" />
                {t("assignee")}
              </span>
              <span className="truncate text-right font-medium text-foreground">
                {assigneeName ?? "—"}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <Tag className="h-3 w-3" />
                {t("category")}
              </span>
              <span className="font-medium text-foreground">
                {categoryLabel(conversation.category ?? "other")}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <Flag className="h-3 w-3" />
                {t("priority")}
              </span>
              <PriorityBadge priority={conversation.priority ?? "normal"} />
            </div>
          </div>

          <div className="border-t border-border" />

          {/* History */}
          <div>
            <div className="flex items-center gap-1.5 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <Clock className="h-3 w-3" />
              {t("history")}
            </div>
            <div className="mt-2 space-y-1 px-1 text-[11px] text-muted-foreground">
              <p>
                {t("createdAt", {
                  date: dateOrDash(conversation.created_at),
                })}
              </p>
              <p>
                {t("lastInbound", {
                  date: dateOrDash(conversation.last_inbound_at),
                })}
              </p>
              <p>
                {t("lastReply", {
                  date: dateOrDash(conversation.last_reply_at),
                })}
              </p>
              {conversation.resolved_at && (
                <p>
                  {statusLabel("resolved")}:{" "}
                  {dateOrDash(conversation.resolved_at)}
                </p>
              )}
            </div>
          </div>

          <div className="border-t border-border" />

          {/* Internal notes */}
          <div>
            <div className="mb-2 flex items-center gap-1.5 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <StickyNote className="h-3 w-3" />
              {t("notes")}
            </div>
            <ConversationNotesPanel
              notes={notes}
              loading={notesLoading}
              adding={notesAdding}
              canAdd={canAddNote}
              onAdd={onAddNote}
              profiles={profiles}
              className={cn("px-0.5")}
            />
          </div>
        </div>
      </ScrollArea>
    </div>
  );
}
