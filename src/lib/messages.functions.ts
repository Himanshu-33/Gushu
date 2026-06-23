import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const messageKind = z.enum(["text", "image", "video", "file", "audio"]);

export const listMessages = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ conversationId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { userId, supabase } = context;
    console.log("[listMessages] Fetching for", data.conversationId);

    // 1. Get settings and saved messages
    const [settingsResult, savedResult] = await Promise.all([
      supabase
        .from("conversation_settings")
        .select("cleared_at, expiry_seconds")
        .eq("conversation_id", data.conversationId)
        .eq("user_id", userId)
        .maybeSingle(),
      supabase
        .from("message_saves" as any)
        .select("message_id, user_id")
        .eq("conversation_id", data.conversationId)
    ]);

    const settings = settingsResult.data;
    const allSaves = savedResult.data ?? [];
    const allSavedIds = Array.from(new Set(allSaves.map((s: any) => s.message_id as string)));
    const mySavedIds = allSaves.filter((s: any) => s.user_id === userId).map((s: any) => s.message_id as string);
    const hasGlobalSaves = allSavedIds.length > 0;

    // 2. Purge expired messages if expiry_seconds is set
    if (settings?.expiry_seconds) {
      const expiryDate = new Date(Date.now() - settings.expiry_seconds * 1000).toISOString();
      
      // Fetch paths of media to delete from storage
      const { data: expiredMedia } = await supabase
        .from("messages")
        .select("media_path")
        .eq("conversation_id", data.conversationId)
        .lt("created_at", expiryDate)
        .not("media_path", "is", null);

      if (expiredMedia && expiredMedia.length > 0) {
        const paths = expiredMedia.map((m: any) => m.media_path).filter(Boolean);
        if (paths.length > 0) {
          await supabase.storage.from("chat-media").remove(paths);
        }
      }

      // Permanent delete from database (EXCEPT Saved)
      let deleteQuery = supabase
        .from("messages")
        .delete()
        .eq("conversation_id", data.conversationId)
        .lt("created_at", expiryDate);
        
      if (hasGlobalSaves) {
        deleteQuery = deleteQuery.not("id", "in", `(${allSavedIds.join(",")})`);
      }
      
      await deleteQuery;
    }

    let query = supabase
      .from("messages")
      .select(
        "*, profiles!deleted_by_id(username, display_name)",
      )
      .eq("conversation_id", data.conversationId)
      .order("created_at", { ascending: true })
      .limit(500);

    if (settings?.cleared_at) {
      if (hasGlobalSaves) {
        // Show if after cleared_at OR if saved by ANYONE
        query = (query as any).or(`created_at.gt.${settings.cleared_at},id.in.(${allSavedIds.join(",")})`);
      } else {
        query = query.gt("created_at", settings.cleared_at);
      }
    }

    let queryResult: any = await query;

    if (queryResult.error) {
      console.error("Primary listMessages query failed, trying fallback:", queryResult.error);
      let fallbackQuery = supabase
        .from("messages")
        .select("*")
        .eq("conversation_id", data.conversationId)
        .order("created_at", { ascending: true })
        .limit(500);
      
      if (settings?.cleared_at) {
        fallbackQuery = fallbackQuery.gt("created_at", settings.cleared_at);
      }
      
      queryResult = await fallbackQuery;
      if (queryResult.error) throw new Error(queryResult.error.message);
    }

    const rows = queryResult.data;

    // Get messages deleted for this user
    const allIds = (rows ?? []).map((r: any) => r.id as string);
    if (allIds.length === 0) return [];

    const { data: deletions } = await context.supabase
      .from("message_deletions")
      .select("message_id")
      .eq("user_id", userId)
      .in("message_id", allIds as string[]);

    const deletedForMe = new Set((deletions ?? []).map((d: any) => d.message_id as string));

    // Filter out messages deleted for this user
    const list = (rows ?? []).filter((r: any) => !deletedForMe.has(r.id));

    // Fetch reactions for all messages
    const { data: reactionsData } = await context.supabase
      .from("message_reactions")
      .select("message_id, user_id, emoji")
      .in("message_id", allIds as string[]);

    const reactionsByMsg = new Map<string, { user_id: string; emoji: string }[]>();
    for (const r of reactionsData ?? []) {
      const arr = reactionsByMsg.get(r.message_id) ?? [];
      arr.push({ user_id: r.user_id, emoji: r.emoji });
      reactionsByMsg.set(r.message_id, arr);
    }

    // fetch replied messages for any reply_to references
    const replyIds = Array.from(new Set(list.map((r: any) => r.reply_to as string).filter(Boolean)));
    let repliedMap = new Map<string, any>();

    if (replyIds.length > 0) {
      const { data: replied } = await context.supabase
        .from("messages")
        .select("id, content, message_type, media_name, sender_id")
        .in("id", replyIds as string[]);
      const repliedList = replied ?? [];
      const senderIds = Array.from(new Set(repliedList.map((r: any) => r.sender_id as string).filter(Boolean)));
      const { data: senders } = await context.supabase
        .from("profiles")
        .select("id, username, display_name")
        .in("id", senderIds);
      const senderMap = new Map((senders ?? []).map((s: any) => [s.id, s]));
      repliedMap = new Map(
        repliedList.map((m: any) => [
          m.id,
          {
            ...m,
            sender_name:
              senderMap.get(m.sender_id)?.display_name ??
              senderMap.get(m.sender_id)?.username ??
              null,
          },
        ]),
      );
    }

    return list.map((m: any) => ({
      ...m,
      is_saved: allSavedIds.includes(m.id),
      saved_by_me: mySavedIds.includes(m.id),
      reactions: reactionsByMsg.get(m.id) ?? [],
      replied_message: m.reply_to ? repliedMap.get(m.reply_to) ?? null : null,
      deleted_by_name: m.profiles?.display_name || m.profiles?.username || null,
    }));
  });

export const sendMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        conversationId: z.string().uuid(),
        replyTo: z.string().uuid().optional(),
        content: z.string().max(4000).optional(),
        viewOnce: z.boolean().optional(),
        viewLimit: z.number().int().positive().nullable().optional(),
        disappearAfterView: z.boolean().optional(),
        media: z
          .object({
            path: z.string(),
            mime: z.string(),
            name: z.string(),
            size: z.number().int().nonnegative(),
            kind: messageKind,
          })
          .optional(),
      })
      .refine((v) => (v.content && v.content.trim().length > 0) || v.media, {
        message: "Empty message",
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // Fetch conversation settings to see if disappear_after_view is enabled by default
    const { data: settings } = await supabase
      .from("conversation_settings")
      .select("disappear_after_view_enabled")
      .eq("conversation_id", data.conversationId)
      .eq("user_id", userId)
      .maybeSingle();

    const finalDisappear = data.disappearAfterView ?? settings?.disappear_after_view_enabled ?? false;

    const { data: row, error } = await supabase
      .from("messages")
      .insert({
        conversation_id: data.conversationId,
        sender_id: userId,
        content: data.content?.trim() || null,
        reply_to: data.replyTo ?? null,
        media_path: data.media?.path ?? null,
        media_mime: data.media?.mime ?? null,
        media_name: data.media?.name ?? null,
        media_size: data.media?.size ?? null,
        message_type: data.media?.kind ?? "text",
        view_once: data.viewOnce ?? false,
        view_limit: data.viewLimit ?? null,
        disappear_after_view: finalDisappear,
      })
      .select()
      .single();
    if (error) throw new Error(error.message);
    return row;
  });

export const editMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({ id: z.string().uuid(), content: z.string().trim().min(1).max(4000) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("messages")
      .update({ content: data.content, edited: true })
      .eq("id", data.id)
      .eq("sender_id", context.userId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const markRead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ conversationId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    
    // 1. Mark as read and return IDs to check for "After Seen"
    const { data: updated, error } = await supabase
      .from("messages")
      .update({ read_at: new Date().toISOString() })
      .eq("conversation_id", data.conversationId)
      .neq("sender_id", userId)
      .is("read_at", null)
      .select("id, disappear_after_view");

    if (error) throw new Error(error.message);

    // 2. Immediate deletion for "After Seen" messages
    const toDelete = updated?.filter(m => m.disappear_after_view).map(m => m.id) ?? [];
    if (toDelete.length > 0) {
      // Fetch paths for storage cleanup
      const { data: mediaToDelete } = await supabase
        .from("messages")
        .select("media_path")
        .in("id", toDelete)
        .not("media_path", "is", null);

      if (mediaToDelete && mediaToDelete.length > 0) {
        const paths = mediaToDelete.map((m: any) => m.media_path).filter(Boolean);
        if (paths.length > 0) {
          await supabase.storage.from("chat-media").remove(paths);
        }
      }

      // Permanent delete from database
      await supabase.from("messages").delete().in("id", toDelete);
    }

    return { ok: true };
  });

const ALLOWED_MIME =
  /^(image\/(png|jpeg|webp|gif)|video\/(mp4|webm|quicktime)|audio\/(webm|ogg|mpeg|mp4|aac|m4a)|application\/pdf|application\/zip|text\/.*|application\/(msword|vnd\.openxmlformats-officedocument.*))$/;

export const createMediaUpload = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        conversationId: z.string().uuid(),
        name: z.string().min(1).max(200),
        mime: z.string().min(1).max(120).regex(ALLOWED_MIME, "Unsupported file type"),
        size: z
          .number()
          .int()
          .positive()
          .max(25 * 1024 * 1024),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const ext = data.name.includes(".") ? data.name.split(".").pop() : "bin";
    const path = `${data.conversationId}/${crypto.randomUUID()}.${ext}`;
    const { data: signed, error } = await context.supabase.storage
      .from("chat-media")
      .createSignedUploadUrl(path);
    if (error) throw new Error(error.message);
    return { path, token: signed.token };
  });

export const signedMediaUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ path: z.string().min(1).max(300) }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: signed, error } = await context.supabase.storage
      .from("chat-media")
      .createSignedUrl(data.path, 60 * 60);
    if (error) throw new Error(error.message);
    return { url: signed.signedUrl };
  });

export const saveMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ messageId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await (context.supabase as any).rpc("save_message", { _msg_id: data.messageId });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const unsaveMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ messageId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await (context.supabase as any).rpc("unsave_message", { _msg_id: data.messageId });
    if (error) throw new Error(error.message);
    return { ok: true };
  });
