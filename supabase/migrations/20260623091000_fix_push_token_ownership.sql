-- Clean up duplicate tokens by keeping only the most recently updated record for each token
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

-- Drop the previous non-unique or differently unique indexes if they exist
-- The original migration had UNIQUE(user_id, token)
ALTER TABLE public.user_push_tokens DROP CONSTRAINT IF EXISTS user_push_tokens_user_id_token_key;

-- Add UNIQUE constraint on token column to ensure one-to-one mapping
ALTER TABLE public.user_push_tokens ADD CONSTRAINT user_push_tokens_token_key UNIQUE (token);
