-- FINAL MIGRATION: Shared Shared Disappearing Messages
-- 1. Ensure conversations.expiry_seconds exists and is used
ALTER TABLE public.conversations ADD COLUMN IF NOT EXISTS expiry_seconds INT DEFAULT NULL;

-- 2. Cleanup conversation_settings: we'll still keep last_exit_at, 
-- but we'll stop using per-user expiry_seconds to avoid sync bugs.
ALTER TABLE public.conversation_settings DROP COLUMN IF EXISTS expiry_seconds;

-- 3. Update messages table for static permanence
-- We already have first_read_at and expires_at.
-- expires_at will now be the absolute cutoff set when first read.

-- 4. RPC to commit expiration for view-once messages on exit
-- Renaming to emphasize the action
CREATE OR REPLACE FUNCTION public.commit_view_once_expiration(_conv_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- 1. Update last_exit_at
  UPDATE public.conversation_settings
  SET last_exit_at = NOW()
  WHERE conversation_id = _conv_id 
    AND user_id = auth.uid();

  -- 2. Commit expiration for any read view-once messages in this chat
  -- (Setting expires_at = now() makes them permanently expired)
  UPDATE public.messages
  SET expires_at = NOW()
  WHERE conversation_id = _conv_id
    AND disappear_after_view = true
    AND first_read_at IS NOT NULL
    AND expires_at IS NULL;
END $$;

-- 5. Strict Purge Job
-- Physically deletes unsaved messages that have passed their expires_at
CREATE OR REPLACE FUNCTION public.purge_expired_messages()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  -- Strict deletion for expired messages
  DELETE FROM public.messages m
  WHERE m.expires_at IS NOT NULL 
    AND m.expires_at <= NOW()
    AND NOT EXISTS (
      -- Never delete if saved by ANYONE
      SELECT 1 FROM public.message_saves s 
      WHERE s.message_id = m.id
    );
END;
$function$;

-- 6. Ensure message_type supports 'system'
-- (Assuming it's a text column or we've verified it works as 'text' kind)
-- Just a reminder for the app logic.
