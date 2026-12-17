"use client";

import { useState, useCallback } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import type { Conversation } from "@/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface ResolveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversation: Conversation;
  onResolved: (patch: Partial<Conversation>) => void;
  onConflict?: () => void;
}

/** Ask for the resolution reason before closing a conversation (Ficha 03 §7). */
export function ResolveDialog({
  open,
  onOpenChange,
  conversation,
  onResolved,
  onConflict,
}: ResolveDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <ResolveDialogBody
          conversation={conversation}
          onResolved={onResolved}
          onConflict={onConflict}
          onClose={() => onOpenChange(false)}
        />
      )}
    </Dialog>
  );
}

function ResolveDialogBody({
  conversation,
  onResolved,
  onConflict,
  onClose,
}: {
  conversation: Conversation;
  onResolved: (patch: Partial<Conversation>) => void;
  onConflict?: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("InboxHotel.thread");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = useCallback(async () => {
    if (saving) return;
    const trimmed = reason.trim();
    if (!trimmed) {
      setError(t("resolveReasonRequired"));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/inbox/conversations/${conversation.id}/status`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            hotel_status: "resolved",
            resolution_reason: trimmed,
            expected_updated_at: conversation.updated_at,
          }),
        },
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 409) {
          toast.error(t("conversationChanged"));
          onConflict?.();
          onClose();
          return;
        }
        toast.error(payload?.error || t("updateFailed"));
        return;
      }
      toast.success(t("statusChanged"));
      const updated = payload?.conversation as Record<string, unknown> | undefined;
      onResolved({
        hotel_status: "resolved",
        status: "closed",
        resolution_reason:
          typeof updated?.resolution_reason === "string"
            ? updated.resolution_reason
            : trimmed,
        updated_at:
          typeof updated?.updated_at === "string"
            ? updated.updated_at
            : new Date().toISOString(),
      });
      onClose();
    } catch {
      toast.error(t("updateFailed"));
    } finally {
      setSaving(false);
    }
  }, [saving, reason, conversation.id, conversation.updated_at, onResolved, onConflict, onClose, t]);

  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{t("resolveTitle")}</DialogTitle>
        <DialogDescription>{t("resolveDescription")}</DialogDescription>
      </DialogHeader>

      <label className="block space-y-1 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{t("resolveReason")}</span>
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          maxLength={1000}
          autoFocus
          placeholder={t("resolveReasonPlaceholder")}
          className="w-full resize-none rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground placeholder-muted-foreground"
        />
      </label>
      {error && <p className="text-xs text-red-400">{error}</p>}

      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={saving}>
          {t("cancel")}
        </Button>
        <Button
          onClick={() => void handleSubmit()}
          disabled={saving || !reason.trim()}
          className="bg-primary hover:bg-primary/90"
        >
          {t("resolveConfirm")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
