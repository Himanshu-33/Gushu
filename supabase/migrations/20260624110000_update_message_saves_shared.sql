-- 1. Update message_saves table to include conversation_id
ALTER TABLE public.message_saves ADD COLUMN IF NOT EXISTS conversation_id UUID REFERENCES public.conversations(id) ON DELETE CASCADE;

-- Backfill conversation_id
UPDATE public.message_saves ms
SET conversation_id = m.conversation_id
FROM public.messages m
WHERE ms.message_id = m.id AND ms.conversation_id IS NULL;

-- 2. Improve save_message RPC to handle conversation_id
CREATE OR REPLACE FUNCTION public.save_message(_msg_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_conv_id UUID;
BEGIN
    SELECT conversation_id INTO v_conv_id FROM public.messages WHERE id = _msg_id;
    INSERT INTO public.message_saves (user_id, message_id, conversation_id)
    VALUES (auth.uid(), _msg_id, v_conv_id)
    ON CONFLICT (user_id, message_id) DO NOTHING;
END $$;
