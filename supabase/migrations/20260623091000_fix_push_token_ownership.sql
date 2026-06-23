-- 1. Clean up duplicate tokens by keeping only the most recently updated record for each token
DELETE FROM public.user_push_tokens
WHERE id IN (
    SELECT id
    FROM (
        SELECT id,
               ROW_NUMBER() OVER (PARTITION BY token ORDER BY updated_at DESC) as rn
        FROM public.user_push_tokens
    ) t
    WHERE t.rn > 1
);

-- 2. Ensure UNIQUE constraint on token column
-- Drop the previous non-unique or differently unique indexes if they exist
ALTER TABLE public.user_push_tokens DROP CONSTRAINT IF EXISTS user_push_tokens_user_id_token_key;
ALTER TABLE public.user_push_tokens DROP CONSTRAINT IF EXISTS user_push_tokens_token_key;
ALTER TABLE public.user_push_tokens ADD CONSTRAINT user_push_tokens_token_key UNIQUE (token);

-- 3. Create RPC functions to handle token registration and removal
-- These functions use SECURITY DEFINER to bypass RLS and handle ownership transfer

-- Register/Update a token for the current user
CREATE OR REPLACE FUNCTION public.register_push_token(
    p_token TEXT,
    p_device_type TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    -- Delete any existing record for this token (ownership transfer)
    DELETE FROM public.user_push_tokens WHERE token = p_token;
    
    -- Insert the new record for the currently authenticated user
    -- auth.uid() is used to ensure the record belongs to the caller
    INSERT INTO public.user_push_tokens (user_id, token, device_type)
    VALUES (auth.uid(), p_token, p_device_type);
EXCEPTION
    WHEN OTHERS THEN
        RAISE EXCEPTION 'Failed to register push token: %', SQLERRM;
END;
$$;

-- Unregister a token (e.g. on logout)
CREATE OR REPLACE FUNCTION public.unregister_push_token(
    p_token TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    -- Delete the token record regardless of owner (if called during logout)
    DELETE FROM public.user_push_tokens WHERE token = p_token;
EXCEPTION
    WHEN OTHERS THEN
        RAISE EXCEPTION 'Failed to unregister push token: %', SQLERRM;
END;
$$;

-- 4. Grant execute permissions
GRANT EXECUTE ON FUNCTION public.register_push_token(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.unregister_push_token(TEXT) TO authenticated;

-- Optional: Restrict direct RLS access even further if desired
-- (Existing policies are already restrictive, but the RPCs now provide the primary path)
