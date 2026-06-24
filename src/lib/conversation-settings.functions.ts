import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

// Use the server-side function that ensures defaults and returns full row
export const getConversationSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ conversationId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const [settingsRes, convRes] = await Promise.all([
      context.supabase
        .from("conversation_settings")
        .select("*")
        .eq("conversation_id", data.conversationId)
        .eq("user_id", context.userId)
        .maybeSingle(),
      context.supabase
        .from("conversations")
        .select("expiry_seconds")
        .eq("id", data.conversationId)
        .maybeSingle()
    ]);

    let row = settingsRes.data;

    // If no row exists, create one with defaults
    if (!row) {
      const { data: newRow, error } = await context.supabase
        .from("conversation_settings")
        .insert({
          conversation_id: data.conversationId,
          user_id: context.userId,
          theme: "obsidian",
          is_locked: false,
          is_hidden: false,
          notification_enabled: false,
          disappear_after_view_enabled: false,
        })
        .select()
        .single();
      if (error) throw new Error(error.message);
      row = newRow;
    }

    return {
      ...(row as any),
      expiry_seconds: (convRes.data as any)?.expiry_seconds ?? null
    };
  });

export const setConversationPin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({ conversationId: z.string().uuid(), pin: z.string().regex(/^\d{6}$/) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const bcrypt = await import("bcryptjs");
    const hash = await bcrypt.hash(data.pin, 10);
    const { error } = await context.supabase
      .from("conversation_settings")
      .upsert(
        {
          conversation_id: data.conversationId,
          user_id: context.userId,
          pin_hash: hash,
          is_locked: true,
        },
        { onConflict: "conversation_id,user_id" },
      );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const verifyConversationPin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({ conversationId: z.string().uuid(), pin: z.string().regex(/^\d{6}$/) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { data: row } = await context.supabase
      .from("conversation_settings")
      .select("pin_hash")
      .eq("conversation_id", data.conversationId)
      .eq("user_id", context.userId)
      .single();
    if (!row?.pin_hash) return { valid: false };
    const bcrypt = await import("bcryptjs");
    const valid = await bcrypt.compare(data.pin, row.pin_hash);
    return { valid };
  });

export const removeConversationPin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ conversationId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("conversation_settings")
      .update({ pin_hash: null, is_locked: false })
      .eq("conversation_id", data.conversationId)
      .eq("user_id", context.userId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const toggleConversationLock = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({ conversationId: z.string().uuid(), locked: z.boolean() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("conversation_settings")
      .update({ is_locked: data.locked })
      .eq("conversation_id", data.conversationId)
      .eq("user_id", context.userId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const toggleConversationHidden = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({ conversationId: z.string().uuid(), hidden: z.boolean() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("conversation_settings")
      .upsert(
        {
          conversation_id: data.conversationId,
          user_id: context.userId,
          is_hidden: data.hidden,
        },
        { onConflict: "conversation_id,user_id" },
      );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const clearConversation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ 
    conversationId: z.string().uuid(),
    clearSaved: z.boolean().optional()
  }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    console.log("[clearConversation] entered", { userId, conversationId: data.conversationId, clearSaved: data.clearSaved });
    
    let updatedRows = 0;
    let deletedRows = 0;
    let clearError: string | null = null;
    const debug: Record<string, any> = {
      conversationId: data.conversationId,
      userId,
      clearedAt: null,
      participantCount: 0,
      earliestClearedAt: null,
      latestClearedAt: null,
      savedMessageCount: 0,
      messagesBeforeDelete: null,
      deleteQueryFilters: null,
      deletedRows: 0,
      messagesAfterDelete: null,
      cleanupExecuted: false,
      error: null,
    };

    // 1. Set cleared_at
    const clearedAt = new Date().toISOString();
    debug.clearedAt = clearedAt;
    const { data: upsertedRows, error } = await supabase
      .from("conversation_settings")
      .upsert(
        {
          conversation_id: data.conversationId,
          user_id: userId,
          cleared_at: clearedAt,
        },
        { onConflict: "conversation_id,user_id" },
      )
      .select();

    if (error) {
      clearError = error.message;
      console.error("[clearConversation] upsert error", { error });
      throw new Error(error.message);
    }

    updatedRows = Array.isArray(upsertedRows) ? upsertedRows.length : 0;

    // 2. Mark all existing messages in this conversation deleted for this user.
    const { data: messagesToDelete, error: messagesError } = await supabase
      .from("messages")
      .select("id")
      .eq("conversation_id", data.conversationId);
    if (messagesError) {
      clearError = messagesError.message;
      console.error("[clearConversation] fetch messages error", { error: messagesError });
      throw new Error(messagesError.message);
    }

    if (Array.isArray(messagesToDelete) && messagesToDelete.length > 0) {
      const deletionPayload = messagesToDelete.map((message: any) => ({
        message_id: message.id,
        user_id: userId,
        deleted_for_all: false,
      }));

      const deletedRes = await supabase
        .from("message_deletions" as any)
        .upsert(deletionPayload, { onConflict: "message_id,user_id" });
      if (deletedRes.error) {
        clearError = deletedRes.error.message;
        console.error("[clearConversation] delete rows error", { error: deletedRes.error });
        throw new Error(deletedRes.error.message);
      }
      const deletedData = deletedRes.data as any[] | null;
      deletedRows = Array.isArray(deletedData) ? deletedData.length : 0;
    }

    // 3. If every active participant has cleared the conversation, delete any unsaved messages older than or equal to the earliest cleared timestamp.
    const { data: participantRows, error: participantsError } = await supabase
      .from("conversation_status")
      .select("user_id")
      .eq("conversation_id", data.conversationId)
      .eq("has_left", false);
    if (participantsError) {
      clearError = participantsError.message;
      debug.error = clearError;
      console.error("[clearConversation] fetch participants error", { error: participantsError });
      throw new Error(participantsError.message);
    }

    const participantIds = Array.isArray(participantRows)
      ? participantRows.map((row: any) => row.user_id).filter(Boolean)
      : [];
    debug.participantCount = participantIds.length;

    if (participantIds.length > 0) {
      const { data: settingsRows, error: settingsError } = await supabase
        .from("conversation_settings")
        .select("user_id, cleared_at")
        .eq("conversation_id", data.conversationId)
        .in("user_id", participantIds);
      if (settingsError) {
        clearError = settingsError.message;
        debug.error = clearError;
        console.error("[clearConversation] fetch settings error", { error: settingsError });
        throw new Error(settingsError.message);
      }

      const settingsList = Array.isArray(settingsRows) ? settingsRows : [];
      const clearedSettings = settingsList.filter((row: any) => row.cleared_at);

      if (clearedSettings.length === participantIds.length) {
        const clearedAtValues = clearedSettings.map((row: any) => row.cleared_at).sort();
        const earliestClearTime = clearedAtValues[0];
        const latestClearTime = clearedAtValues[clearedAtValues.length - 1];
        debug.earliestClearedAt = earliestClearTime;
        debug.latestClearedAt = latestClearTime;

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const admin = supabaseAdmin as any;

        const beforeCountRes = await admin
          .from("messages")
          .select("id", { count: "exact", head: true })
          .eq("conversation_id", data.conversationId);

        if (beforeCountRes.error) {
          clearError = beforeCountRes.error.message;
          debug.error = clearError;
          console.error("[clearConversation] count before delete error", { error: beforeCountRes.error });
          throw new Error(beforeCountRes.error.message);
        }

        debug.messagesBeforeDelete = beforeCountRes.count ?? null;

        const { data: savedMessages, error: savedMessagesError } = await admin
          .from("message_saves")
          .select("message_id")
          .eq("conversation_id", data.conversationId);

        if (savedMessagesError) {
          clearError = savedMessagesError.message;
          debug.error = clearError;
          console.error("[clearConversation] fetch saved messages error", { error: savedMessagesError });
          throw new Error(savedMessagesError.message);
        }

        const savedIds = Array.isArray(savedMessages)
          ? savedMessages.map((row: any) => row.message_id).filter(Boolean)
          : [];
        debug.savedMessageCount = savedIds.length;

        const deleteFilters = {
          conversation_id: data.conversationId,
          created_at_lte: earliestClearTime,
          exclude_saved_ids: savedIds,
        };
        debug.deleteQueryFilters = deleteFilters;

        let deleteQuery = admin
          .from("messages")
          .delete()
          .select("id")
          .eq("conversation_id", data.conversationId)
          .lte("created_at", earliestClearTime);

        if (savedIds.length > 0) {
          deleteQuery = deleteQuery.not("id", "in", savedIds as string[]);
        }

        const { data: removedRows, error: cleanupError } = await deleteQuery;
        debug.cleanupExecuted = true;
        if (cleanupError) {
          clearError = cleanupError.message;
          debug.error = clearError;
          console.error("[clearConversation] cleanup unsaved messages error", { error: cleanupError });
          throw new Error(cleanupError.message);
        }

        if (Array.isArray(removedRows)) {
          deletedRows += removedRows.length;
          debug.deletedRows = removedRows.length;
        }

        const afterCountRes = await admin
          .from("messages")
          .select("id", { count: "exact", head: true })
          .eq("conversation_id", data.conversationId);

        if (afterCountRes.error) {
          clearError = afterCountRes.error.message;
          debug.error = clearError;
          console.error("[clearConversation] count after delete error", { error: afterCountRes.error });
          throw new Error(afterCountRes.error.message);
        }

        debug.messagesAfterDelete = afterCountRes.count ?? null;
      }
    }

    // 4. If clearSaved is true, delete all saved messages for this user and conversation
    if (data.clearSaved) {
      const { data: deletedSaves, error: deleteSavedError } = await supabase
        .from("message_saves" as any)
        .delete()
        .eq("user_id", userId)
        .eq("conversation_id", data.conversationId)
        .select();
      if (deleteSavedError) {
        clearError = deleteSavedError.message;
        console.error("[clearConversation] delete saved error", { error: deleteSavedError });
        throw new Error(deleteSavedError.message);
      }
      deletedRows += Array.isArray(deletedSaves) ? deletedSaves.length : 0;
    }

    console.log("[clearConversation] finished", {
      userId,
      conversationId: data.conversationId,
      updatedRows,
      deletedRows,
      clearSaved: data.clearSaved,
      clearError,
      debug,
    });
    
    return { ok: true, updatedRows, deletedRows, debug };
  });

export const removeFromInbox = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ conversationId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("conversation_settings")
      .upsert(
        {
          conversation_id: data.conversationId,
          user_id: context.userId,
          removed_at: new Date().toISOString(),
        } as any,
        { onConflict: "conversation_id,user_id" },
      );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const setConversationExpiry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({
      conversationId: z.string().uuid(),
      seconds: z.number().nullable(),
    }).parse(input))
  .handler(async ({ data, context }) => {
    // 1. Fetch current profile for system message
    const { data: profile } = await context.supabase
      .from("profiles")
      .select("display_name, username")
      .eq("id", context.userId)
      .single();

    const name = profile?.display_name || profile?.username || "Someone";
    
    // 2. Format duration for message
    let durationLabel = "Never";
    if (data.seconds === 0) durationLabel = "After Viewing";
    else if (data.seconds === 3600) durationLabel = "1 Hour";
    else if (data.seconds === 86400) durationLabel = "24 Hours";
    else if (data.seconds === 604800) durationLabel = "7 Days";

    const systemText = data.seconds === null 
      ? `${name} disabled disappearing messages.`
      : `${name} changed disappearing messages to ${durationLabel}.`;

    // 3. Update Shared Conversation Setting
    const { error: updateError } = await (context.supabase
      .from("conversations") as any)
      .update({ expiry_seconds: data.seconds })
      .eq("id", data.conversationId);
    
    if (updateError) {
      console.error("[setConversationExpiry] Error updating conversation:", updateError);
      throw new Error(updateError.message);
    }

    // 4. Insert System Message (Soft failure allowed here)
    try {
      const { error: msgError } = await (context.supabase
        .from("messages") as any)
        .insert({
          conversation_id: data.conversationId,
          sender_id: context.userId,
          content: systemText,
          message_type: "system",
        });

      if (msgError) {
        console.error("[setConversationExpiry] Error inserting system message (non-blocking):", msgError);
      }
    } catch (e) {
      console.error("[setConversationExpiry] Exception inserting system message:", e);
    }
    
    return { ok: true };
  });

export const updateLastExit = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ conversationId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await (context.supabase.rpc as any)("commit_view_once_expiration", {
      _conv_id: data.conversationId,
    });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const setConversationTheme = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({ conversationId: z.string().uuid(), theme: z.string() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("conversation_settings")
      .upsert(
        { conversation_id: data.conversationId, user_id: context.userId, theme: data.theme },
        { onConflict: "conversation_id,user_id" },
      );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const setConversationWallpaper = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({
      conversationId: z.string().uuid(),
      wallpaperUrl: z.string().nullable(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("conversation_settings")
      .upsert(
        {
          conversation_id: data.conversationId,
          user_id: context.userId,
          wallpaper_url: data.wallpaperUrl,
        },
        { onConflict: "conversation_id,user_id" },
      );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// Notification settings
export const setConversationNotification = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({
      conversationId: z.string().uuid(),
      enabled: z.boolean(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("conversation_settings")
      .upsert(
        {
          conversation_id: data.conversationId,
          user_id: context.userId,
          notification_enabled: data.enabled,
        },
        { onConflict: "conversation_id,user_id" },
      );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// Secret code for hidden chats
export const setConversationSecretCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({
      conversationId: z.string().uuid(),
      code: z.string().min(4, "Secret code must be at least 4 characters long").max(50),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const bcrypt = await import("bcryptjs");
    const hash = await bcrypt.hash(data.code, 10);
    const { error } = await context.supabase
      .from("conversation_settings")
      .upsert(
        {
          conversation_id: data.conversationId,
          user_id: context.userId,
          secret_code_hash: hash,
        },
        { onConflict: "conversation_id,user_id" },
      );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const verifyConversationSecretCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({
      conversationId: z.string().uuid(),
      code: z.string().min(4, "Secret code must be at least 4 characters long").max(50),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { data: row } = await context.supabase
      .from("conversation_settings")
      .select("secret_code_hash")
      .eq("conversation_id", data.conversationId)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (!row?.secret_code_hash) return { valid: true };
    const bcrypt = await import("bcryptjs");
    const valid = await bcrypt.compare(data.code, row.secret_code_hash);
    return { valid };
  });

export const removeConversationSecretCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ conversationId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("conversation_settings")
      .update({ secret_code_hash: null })
      .eq("conversation_id", data.conversationId)
      .eq("user_id", context.userId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const setHiddenWithSecretCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({
      conversationId: z.string().uuid(),
      hidden: z.boolean(),
      code: z.string().min(4, "Secret code must be at least 4 characters long").max(50).optional(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    let secretCodeHash = null;
    if (data.hidden && data.code) {
      const bcrypt = await import("bcryptjs");
      secretCodeHash = await bcrypt.hash(data.code, 10);
    }
    const { error } = await context.supabase
      .from("conversation_settings")
      .upsert(
        {
          conversation_id: data.conversationId,
          user_id: context.userId,
          is_hidden: data.hidden,
          secret_code_hash: secretCodeHash,
        },
        { onConflict: "conversation_id,user_id" },
      );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// Find hidden chat by secret code - server-side only
export const findHiddenChatByCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({ code: z.string().min(4, "Secret code must be at least 4 characters long").max(50) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const bcrypt = await import("bcryptjs");
    // Get all hidden chats with secret codes for this user
    const { data: hiddenChats, error } = await context.supabase
      .from("conversation_settings")
      .select("conversation_id, secret_code_hash")
      .eq("user_id", context.userId)
      .eq("is_hidden", true)
      .not("secret_code_hash", "is", null);
    if (error) throw new Error(error.message);
    // Check each one
    for (const chat of hiddenChats ?? []) {
      if (chat.secret_code_hash) {
        const match = await bcrypt.compare(data.code, chat.secret_code_hash);
        if (match) {
          return { found: true, conversationId: chat.conversation_id };
        }
      }
    }
    return { found: false, conversationId: null };
  });
