-- 1. Create message_saves table
CREATE TABLE IF NOT EXISTS public.message_saves (
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    message_id UUID REFERENCES public.messages(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (user_id, message_id)
);

-- Index for quick lookup of saved messages by user/conversation
CREATE INDEX IF NOT EXISTS idx_message_saves_user ON public.message_saves(user_id);

-- 2. Add RLS for message_saves
ALTER TABLE public.message_saves ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can manage their own saved messages"
    ON public.message_saves
    FOR ALL
    TO authenticated
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

-- 3. Update purge_expired_messages to protect saved messages
CREATE OR REPLACE FUNCTION public.purge_expired_messages()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  -- Delete messages that have expired (based on expires_at)
  -- BUT ONLY if they are not saved by ANYONE in the conversation
  DELETE FROM messages 
  WHERE expires_at IS NOT NULL 
    AND expires_at < NOW()
    AND id NOT IN (SELECT message_id FROM message_saves);
END;
$function$;

-- 4. Update leave_conversation / purge_conversation to respect saves?
-- Actually, the user said "can't be deleted automatically... until or unless it is unsaved"
-- If both users leave, should we keep saved messages?
-- The requirements says "protected from automatic deletion".
-- Let's keep them if they are in message_saves.

CREATE OR REPLACE FUNCTION public.purge_conversation(_conv UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- Only delete messages that are NOT saved
  DELETE FROM public.messages 
  WHERE conversation_id = _conv 
    AND id NOT IN (SELECT message_id FROM message_saves);
    
  -- Only delete conversation_status and conversation if NO messages remain
  IF NOT EXISTS (SELECT 1 FROM public.messages WHERE conversation_id = _conv) THEN
    DELETE FROM public.conversation_status WHERE conversation_id = _conv;
    DELETE FROM public.conversations WHERE id = _conv;
  END IF;
END $$;

-- 5. RPC functions for saving/unsaving
CREATE OR REPLACE FUNCTION public.save_message(_msg_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    INSERT INTO public.message_saves (user_id, message_id)
    VALUES (auth.uid(), _msg_id)
    ON CONFLICT DO NOTHING;
END $$;

CREATE OR REPLACE FUNCTION public.unsave_message(_msg_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    DELETE FROM public.message_saves
    WHERE user_id = auth.uid() AND message_id = _msg_id;
END $$;
