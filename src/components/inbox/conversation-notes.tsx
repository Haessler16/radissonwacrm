"use client";

import { useState, useCallback } from "react";
import { StickyNote, Send } from "lucide-react";
import { format } from "date-fns";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";

import { cn } from "@/lib/utils";
import { getDateLocale } from "@/i18n/date-locale";
import type { ConversationNote, Profile } from "@/types";
import { Button } from "@/components/ui/button";

type AuthorProfile = Pick<Profile, "user_id" | "full_name">;

export function InternalNoteCard({
  note,
  authorName,
  className,
}: {
  note: ConversationNote;
  authorName?: string | null;
  className?: string;
}) {
  const t = useTranslations("InboxHotel.thread");
  const dateLocale = getDateLocale(useLocale());

  return (
    <div
      className={cn(
        "rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-left",
        className,
      )}
    >
      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-amber-500">
        <StickyNote className="h-3 w-3" />
        <span>{t("noteLabel")}</span>
      </div>
      <p className="mt-1 whitespace-pre-wrap break-words text-xs text-foreground">
        {note.note_text}
      </p>
      <p className="mt-1 text-[10px] text-muted-foreground">
        {authorName || t("noteAuthorUnknown")} ·{" "}
        {format(new Date(note.created_at), "PP HH:mm", { locale: dateLocale })}
      </p>
    </div>
  );
}

interface ConversationNotesPanelProps {
  notes: ConversationNote[];
  loading?: boolean;
  adding?: boolean;
  canAdd: boolean;
  onAdd: (text: string) => Promise<boolean>;
  profiles?: AuthorProfile[];
  className?: string;
}

/** Add/list internal notes. Rendered in the sidebar, the mobile sheet and the thread dialog. */
export function ConversationNotesPanel({
  notes,
  loading = false,
  adding = false,
  canAdd,
  onAdd,
  profiles = [],
  className,
}: ConversationNotesPanelProps) {
  const t = useTranslations("InboxHotel.thread");
  const [text, setText] = useState("");

  const authorName = useCallback(
    (userId: string | null) =>
      profiles.find((p) => p.user_id === userId)?.full_name ?? null,
    [profiles],
  );

  const handleAdd = useCallback(async () => {
    const trimmed = text.trim();
    if (!trimmed || adding) return;
    const ok = await onAdd(trimmed);
    if (ok) {
      setText("");
      toast.success(t("noteAdded"));
    } else {
      toast.error(t("noteFailed"));
    }
  }, [text, adding, onAdd, t]);

  return (
    <div className={cn("space-y-2", className)}>
      {canAdd && (
        <div className="flex items-end gap-2">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t("notePlaceholder")}
            rows={2}
            maxLength={4000}
            className="min-w-0 flex-1 resize-none rounded-lg border border-border bg-muted px-3 py-2 text-xs text-foreground placeholder-muted-foreground outline-none focus:border-primary/50"
          />
          <Button
            size="sm"
            className="h-9 w-9 shrink-0 bg-primary p-0 hover:bg-primary/90"
            onClick={() => void handleAdd()}
            disabled={!text.trim() || adding}
            aria-label={t("noteAdd")}
            title={t("noteAdd")}
          >
            <Send className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}
      {!canAdd && (
        <p className="text-[11px] text-muted-foreground">{t("noteReadOnly")}</p>
      )}

      {loading ? (
        <p className="text-xs text-muted-foreground">{t("noteLoading")}</p>
      ) : notes.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("noteEmpty")}</p>
      ) : (
        <div className="space-y-2">
          {notes.map((note) => (
            <InternalNoteCard
              key={note.id}
              note={note}
              authorName={authorName(note.author_user_id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
