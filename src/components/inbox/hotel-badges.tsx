"use client";

import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type {
  ConversationPriority,
  HotelConversationStatus,
} from "@/lib/hotel/types";
import { Flag } from "lucide-react";

const STATUS_CLASSES: Record<HotelConversationStatus, string> = {
  new: "border-sky-500/30 bg-sky-500/10 text-sky-400",
  in_progress: "border-primary/30 bg-primary/10 text-primary",
  waiting_guest: "border-amber-500/30 bg-amber-500/10 text-amber-400",
  waiting_team: "border-violet-500/30 bg-violet-500/10 text-violet-400",
  resolved: "border-border bg-muted text-muted-foreground",
};

export function HotelStatusBadge({
  status,
  className,
}: {
  status: HotelConversationStatus;
  className?: string;
}) {
  const t = useTranslations("InboxHotel.status");
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium",
        STATUS_CLASSES[status],
        className,
      )}
    >
      {t(status)}
    </span>
  );
}

const PRIORITY_CLASSES: Record<ConversationPriority, string> = {
  normal: "border-border bg-muted text-muted-foreground",
  high: "border-amber-500/30 bg-amber-500/10 text-amber-400",
  urgent: "border-red-500/30 bg-red-500/10 text-red-400",
};

export function PriorityBadge({
  priority,
  className,
  hideNormal = false,
}: {
  priority: ConversationPriority;
  className?: string;
  hideNormal?: boolean;
}) {
  const t = useTranslations("InboxHotel.priority");
  if (hideNormal && priority === "normal") return null;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium",
        PRIORITY_CLASSES[priority],
        className,
      )}
    >
      <Flag className="h-2.5 w-2.5" />
      {t(priority)}
    </span>
  );
}
