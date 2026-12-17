"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { ConversationNote } from "@/types";

function sortNotes(notes: ConversationNote[]): ConversationNote[] {
  return [...notes].sort((a, b) => a.created_at.localeCompare(b.created_at));
}

/**
 * Internal notes for one conversation (migration 076). Reads through the
 * RLS-scoped browser client and subscribes to Realtime INSERTs. New notes go
 * through the server route so the audit row and capability check run there.
 */
export function useConversationNotes(conversationId: string | null) {
  const [notes, setNotes] = useState<ConversationNote[]>([]);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!conversationId) {
      setNotes([]);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    const supabase = createClient();
    setLoading(true);
    setError(null);

    supabase
      .from("conversation_notes")
      .select("*")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: true })
      .then(({ data, error: fetchError }) => {
        if (cancelled) return;
        if (fetchError) {
          console.error("Failed to fetch conversation notes:", fetchError.message);
          setError(fetchError.message);
          setNotes([]);
        } else {
          setNotes(sortNotes((data ?? []) as ConversationNote[]));
        }
        setLoading(false);
      });

    const channel = supabase
      .channel(`conversation-notes:${conversationId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "conversation_notes",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const row = payload.new as ConversationNote;
          setNotes((prev) =>
            prev.some((n) => n.id === row.id)
              ? prev
              : sortNotes([...prev, row]),
          );
        },
      )
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [conversationId]);

  const addNote = useCallback(
    async (text: string): Promise<boolean> => {
      if (!conversationId) return false;
      const trimmed = text.trim();
      if (!trimmed) return false;
      setAdding(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/inbox/conversations/${conversationId}/notes`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ note_text: trimmed }),
          },
        );
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(payload?.error ?? `HTTP ${res.status}`);
          return false;
        }
        const note = payload?.note as ConversationNote | undefined;
        if (note?.id) {
          setNotes((prev) =>
            prev.some((n) => n.id === note.id)
              ? prev
              : sortNotes([...prev, note]),
          );
        }
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : "network error");
        return false;
      } finally {
        setAdding(false);
      }
    },
    [conversationId],
  );

  return { notes, loading, adding, error, addNote };
}
