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

    // 1. Get shared conversation settings (use maybeSingle to avoid crashes if conv is deleted during refetch)
    const [convResult, settingsResult] = await Promise.all([
      supabase
        .from("conversations")
        .select("expiry_seconds")
        .eq("id", data.conversationId)
        .maybeSingle(),
      supabase
        .from("conversation_settings")
        .select("cleared_at, expiry_seconds, last_exit_at")
        .eq("conversation_id", data.conversationId)
        .eq("user_id", userId)
        .maybeSingle(),
    ]);

    const conv = convResult.data;
    const userSettings = settingsResult.data as any;
    
    // If conversation settings don't exist for this user, they can't see the chat (or it will be created)
    if (!conv && !userSettings) {
      console.log("[listMessages] Conversation not found, returning empty list");
      return [];
    }

    const nowString = new Date().toISOString();
    const now = Date.now();

    // 2. Build the dynamic visibility filter logic
    // Messages are shown if:
    // 1. Not read yet (first_read_at IS NULL)
    // 2. OR Timer hasn't expired since first read: (first_read_at + user_expiry_seconds) > now
    // 3. OR "After Viewing" (0s) AND haven't exited since first read: (last_exit_at IS NULL OR last_exit_at < first_read_at)
    
    let visibilityFilter: string | null = `first_read_at.is.null`;
    const v_expiry_seconds = userSettings?.expiry_seconds;
    
    if (v_expiry_seconds !== null && v_expiry_seconds !== undefined) {
      if (v_expiry_seconds > 0) {
        const cutoffDate = new Date(now - v_expiry_seconds * 1000).toISOString();
        visibilityFilter = `first_read_at.is.null,first_read_at.gt.${cutoffDate}`;
      } else if (v_expiry_seconds === 0) {
        // "After Viewing" - hide if user has exited since reading
        if (userSettings.last_exit_at) {
          visibilityFilter = `first_read_at.is.null,first_read_at.gt.${userSettings.last_exit_at}`;
        } else {
          visibilityFilter = null; // Shown until they exit the first time
        }
      }
    } else {
      visibilityFilter = null; // Never expire
    }

    // Part A: Visible messages according to user settings
    let primaryQuery = supabase
      .from("messages")
      .select("*, profiles!deleted_by_id(username, display_name)")
      .eq("conversation_id", data.conversationId);

    if (visibilityFilter) {
      primaryQuery = primaryQuery.or(visibilityFilter);
    }

    primaryQuery = primaryQuery.order("created_at", { ascending: true }).limit(500);

    if (userSettings?.cleared_at) {
      primaryQuery = primaryQuery.gt("created_at", userSettings.cleared_at);
    }

    // Part B: All saved messages for this conversation (to ensure expired saved messages still show)
    const [primaryRes, savedRes] = await Promise.all([
      primaryQuery,
      supabase
        .from("message_saves" as any)
        .select("message_id, user_id, messages(*, profiles!deleted_by_id(username, display_name))")
        .eq("conversation_id", data.conversationId)
    ]);

    if (primaryRes.error) throw new Error(primaryRes.error.message);

    const primaryRows = primaryRes.data ?? [];
    const savedData = savedRes.data ?? [];

    // Map saved messages
    const allSavedIds = Array.from(new Set(savedData.map((s: any) => s.message_id as string)));
    const mySavedIds = savedData.filter((s: any) => s.user_id === userId).map((s: any) => s.message_id as string);

    // Combine rows and remove duplicates
    const combinedMap = new Map<string, any>();
    primaryRows.forEach(r => combinedMap.set(r.id, r));
    
    // add saved messages (EXEMPT from any expiration)
    savedData.forEach((s: any) => {
      if (s.messages && !combinedMap.has(s.message_id)) {
        // Only add if after cleared_at (if applicable)
        if (!userSettings?.cleared_at || s.messages.created_at > userSettings.cleared_at) {
          combinedMap.set(s.message_id, s.messages);
        }
      }
    });

    const rows = Array.from(combinedMap.values()).sort((a, b) => 
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );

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
    
    // 1. Mark incoming messages as read AND set first_read_at if recipient is someone else
    const now = new Date().toISOString();
    const { data: updatedIncoming, error: updateError } = await supabase
      .from("messages")
      .update({ 
        read_at: now,
        first_read_at: now // set it only if it's currently NULL by table definition? 
                           // Actually, let's use a COALESCE logic in the update if possible,
                           // but safer to just set it. The trigger can handle ensuring it doesn't change.
      } as any)
      .eq("conversation_id", data.conversationId)
      .neq("sender_id", userId)
      .is("read_at", null)
      .select("id, disappear_after_view");

    if (updateError) throw new Error(updateError.message);

    // 2. Identify view-once messages to delete. 
    // This includes:
    // - Incoming messages that were JUST marked as read
    // - MY OWN view-once messages that I'm now viewing (to ensure they disappear for me too)
    const viewOnceIncoming = updatedIncoming?.filter(m => m.disappear_after_view).map(m => m.id) ?? [];
    
    const { data: myViewOnceUnread } = await supabase
      .from("messages")
      .select("id")
      .eq("conversation_id", data.conversationId)
      .eq("sender_id", userId)
      .eq("disappear_after_view", true)
      .is("read_at", null); // We use read_at as a proxy for "not yet processed for deletion"

    const myViewOnceIds = myViewOnceUnread?.map(m => m.id) ?? [];
    const allToDelete = Array.from(new Set([...viewOnceIncoming, ...myViewOnceIds]));

    if (allToDelete.length > 0) {
      // 3. Mark my own as "processed" by setting read_at (effectively deleting them next)
      // Actually, we can just delete them all directly.
      
      // Fetch paths for storage cleanup
      const { data: mediaToDelete } = await supabase
        .from("messages")
        .select("media_path")
        .in("id", allToDelete)
        .not("media_path", "is", null);

      if (mediaToDelete && mediaToDelete.length > 0) {
        const paths = mediaToDelete.map((m: any) => m.media_path).filter(Boolean);
        if (paths.length > 0) {
          await supabase.storage.from("chat-media").remove(paths);
        }
      }

      // Permanent delete from database
      await supabase.from("messages").delete().in("id", allToDelete);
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
