-- 1. Drop existing restrictive policy
DROP POLICY IF EXISTS "Users can manage their own saved messages" ON public.message_saves;

-- 2. Create more granular policies
-- Anyone who is a participant in the conversation can SEE the save (for the Star)
CREATE POLICY "Participants can view saved messages"
    ON public.message_saves
    FOR SELECT
    TO authenticated
    USING (
        auth.uid() = user_id OR 
        EXISTS (
            SELECT 1 FROM public.conversation_status
            WHERE conversation_id = message_saves.conversation_id
            AND user_id = auth.uid()
        )
    );

-- Only the owner can save/unsave
CREATE POLICY "Users can insert their own saves"
    ON public.message_saves
    FOR INSERT
    TO authenticated
    WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can delete their own saves"
    ON public.message_saves
    FOR DELETE
    TO authenticated
    USING (auth.uid() = user_id);
