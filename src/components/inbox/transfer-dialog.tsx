"use client";

import { useState, useCallback, useMemo } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useAuth } from "@/hooks/use-auth";
import { cn } from "@/lib/utils";
import type { Conversation, Profile } from "@/types";
import {
  HOTEL_DEPARTMENTS,
  isHotelDepartment,
} from "@/lib/hotel/departments";
import {
  CONVERSATION_CATEGORIES,
  isConversationCategory,
} from "@/lib/hotel/categories";
import {
  CONVERSATION_PRIORITIES,
  canAssignToDepartment,
  isConversationPriority,
} from "@/lib/hotel/conversations";
import type {
  ConversationCategory,
  ConversationPriority,
  HotelDepartment,
} from "@/lib/hotel/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface TransferDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversation: Conversation;
  profiles: Profile[];
  onTransferred: (patch: Partial<Conversation>) => void;
  onConflict?: () => void;
}

/** Modal/drawer to transfer a conversation atomically (Ficha 03 §6.2). */
export function TransferDialog({
  open,
  onOpenChange,
  conversation,
  profiles,
  onTransferred,
  onConflict,
}: TransferDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <TransferDialogBody
          conversation={conversation}
          profiles={profiles}
          onTransferred={onTransferred}
          onConflict={onConflict}
          onClose={() => onOpenChange(false)}
        />
      )}
    </Dialog>
  );
}

function TransferDialogBody({
  conversation,
  profiles,
  onTransferred,
  onConflict,
  onClose,
}: {
  conversation: Conversation;
  profiles: Profile[];
  onTransferred: (patch: Partial<Conversation>) => void;
  onConflict?: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("InboxHotel.thread");
  const tDept = useTranslations("InboxHotel.departments");
  const { can } = useAuth();

  const allowedDepartments = useMemo(
    () =>
      HOTEL_DEPARTMENTS.filter((d) =>
        can("conversation.transfer", { department: d.key }),
      ),
    [can],
  );

  const currentDepartment = isHotelDepartment(conversation.department)
    ? conversation.department
    : "reception";
  const initialDepartment = allowedDepartments.some(
    (d) => d.key === currentDepartment,
  )
    ? currentDepartment
    : allowedDepartments[0]?.key ?? currentDepartment;

  const [department, setDepartment] = useState<HotelDepartment>(initialDepartment);
  const [assignee, setAssignee] = useState<string>(
    allowedDepartments.length > 0 && conversation.assigned_agent_id
      ? conversation.assigned_agent_id
      : "",
  );
  const [category, setCategory] = useState<ConversationCategory>(
    isConversationCategory(conversation.category)
      ? conversation.category
      : "other",
  );
  const [priority, setPriority] = useState<ConversationPriority>(
    isConversationPriority(conversation.priority)
      ? conversation.priority
      : "normal",
  );
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  const categoryOptions = useMemo(
    () =>
      CONVERSATION_CATEGORIES.filter((c) =>
        department === "events" ? c.key === "events" : !c.eventsOnly,
      ),
    [department],
  );

  const assignableProfiles = useMemo(
    () =>
      profiles.filter((p) => {
        if (p.hotel_role === "viewer") return false;
        const deps = p.departments ?? [];
        return deps.length === 0 || canAssignToDepartment(deps, department);
      }),
    [profiles, department],
  );

  const handleDepartmentChange = useCallback(
    (value: string) => {
      if (!isHotelDepartment(value)) return;
      setDepartment(value);
      const first = CONVERSATION_CATEGORIES.find(
        (c) => c.key === category && (value === "events" ? c.key === "events" : !c.eventsOnly),
      );
      if (!first) {
        setCategory(value === "events" ? "events" : "other");
      }
      setAssignee("");
    },
    [category],
  );

  const handleSubmit = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await fetch(
        `/api/inbox/conversations/${conversation.id}/transfer`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            department,
            assigned_agent_id: assignee || null,
            category,
            priority,
            note: note.trim() || null,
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
      toast.success(t("transferred"));
      const updated = payload?.conversation as Record<string, unknown> | undefined;
      onTransferred({
        department: (updated?.department as HotelDepartment) ?? department,
        assigned_agent_id:
          (updated?.assigned_agent_id as string | null | undefined) ??
          (assignee || undefined),
        category: (updated?.category as ConversationCategory) ?? category,
        priority: (updated?.priority as ConversationPriority) ?? priority,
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
  }, [
    saving,
    conversation.id,
    conversation.updated_at,
    department,
    assignee,
    category,
    priority,
    note,
    onTransferred,
    onConflict,
    onClose,
    t,
  ]);

  return (
    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{t("transferTitle")}</DialogTitle>
        <DialogDescription>{t("transferDescription")}</DialogDescription>
      </DialogHeader>

      {allowedDepartments.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("noTransferDepartments")}
        </p>
      ) : (
        <div className="space-y-3">
          <label className="block space-y-1 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              {t("destinationDepartment")}
            </span>
            <select
              value={department}
              onChange={(e) => handleDepartmentChange(e.target.value)}
              className="h-10 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground"
            >
              {allowedDepartments.map((d) => (
                <option key={d.key} value={d.key}>
                  {tDept(d.key)}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              {t("destinationAssignee")}
            </span>
            <select
              value={assignee}
              onChange={(e) => setAssignee(e.target.value)}
              className="h-10 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground"
            >
              <option value="">{t("destinationAssigneeNone")}</option>
              {assignableProfiles.map((p) => (
                <option key={p.user_id} value={p.user_id}>
                  {p.full_name}
                </option>
              ))}
            </select>
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">
                {t("category")}
              </span>
              <select
                value={category}
                onChange={(e) => {
                  if (isConversationCategory(e.target.value)) {
                    setCategory(e.target.value);
                  }
                }}
                className="h-10 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground"
              >
                {categoryOptions.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">
                {t("priority")}
              </span>
              <select
                value={priority}
                onChange={(e) => {
                  if (isConversationPriority(e.target.value)) {
                    setPriority(e.target.value);
                  }
                }}
                className="h-10 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground"
              >
                {CONVERSATION_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {p === "normal" ? "Normal" : p === "high" ? "Alta" : "Urgente"}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="block space-y-1 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              {t("internalNote")}
            </span>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              maxLength={4000}
              placeholder={t("internalNotePlaceholder")}
              className="w-full resize-none rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground placeholder-muted-foreground"
            />
          </label>
        </div>
      )}

      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={saving}>
          {t("cancel")}
        </Button>
        <Button
          onClick={() => void handleSubmit()}
          disabled={saving || allowedDepartments.length === 0}
          className={cn("bg-primary hover:bg-primary/90")}
        >
          {saving ? t("transferring") : t("transferConfirm")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
