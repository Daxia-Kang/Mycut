-- ============================================================================
-- Migration: Add Recording Support
-- ============================================================================
-- This migration extends the schema to support audio recordings in addition
-- to YouTube videos. Changes include:
-- - Adding source_type column to distinguish content sources
-- - Making youtube_id nullable for non-YouTube content
-- - Adding source_id for generic content identification
-- - Adding audio_url for storing audio file paths
-- - Updating functions and indexes
-- - Auto-creating profiles for new users
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Step 1: Add new columns to video_analyses
-- ----------------------------------------------------------------------------

-- Add source_type column to distinguish between youtube and recording
ALTER TABLE public.video_analyses 
ADD COLUMN IF NOT EXISTS source_type text DEFAULT 'youtube' NOT NULL;

-- Add constraint for source_type values (drop first if exists to avoid errors)
DO $$ 
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'video_analyses_source_type_check'
    ) THEN
        ALTER TABLE public.video_analyses 
        ADD CONSTRAINT video_analyses_source_type_check 
        CHECK (source_type IN ('youtube', 'recording'));
    END IF;
END $$;

-- Add source_id for generic content identification (used for recordings)
ALTER TABLE public.video_analyses 
ADD COLUMN IF NOT EXISTS source_id text;

-- Add audio_url for storing audio file path (for recordings)
ALTER TABLE public.video_analyses 
ADD COLUMN IF NOT EXISTS audio_url text;

-- Add created_by column to track who created the analysis
ALTER TABLE public.video_analyses 
ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

-- Add language column for storing detected language
ALTER TABLE public.video_analyses 
ADD COLUMN IF NOT EXISTS language text;

-- ----------------------------------------------------------------------------
-- Step 2: Modify youtube_id constraint
-- ----------------------------------------------------------------------------

-- Drop the existing unique constraint on youtube_id
ALTER TABLE public.video_analyses 
DROP CONSTRAINT IF EXISTS video_analyses_youtube_id_key;

-- Make youtube_id nullable (required for recordings)
ALTER TABLE public.video_analyses 
ALTER COLUMN youtube_id DROP NOT NULL;

-- Add a partial unique index for youtube_id (only when not null)
CREATE UNIQUE INDEX IF NOT EXISTS idx_video_analyses_youtube_id_unique 
ON public.video_analyses(youtube_id) 
WHERE youtube_id IS NOT NULL;

-- Add a unique index for source_type + source_id combination
CREATE UNIQUE INDEX IF NOT EXISTS idx_video_analyses_source_unique 
ON public.video_analyses(source_type, source_id) 
WHERE source_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- Step 3: Add indexes for new columns
-- ----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_video_analyses_source_type 
ON public.video_analyses(source_type);

CREATE INDEX IF NOT EXISTS idx_video_analyses_source_id 
ON public.video_analyses(source_id);

CREATE INDEX IF NOT EXISTS idx_video_analyses_created_by 
ON public.video_analyses(created_by);

-- ----------------------------------------------------------------------------
-- Step 4: Update video_generations table for recordings
-- ----------------------------------------------------------------------------

-- Make youtube_id nullable in video_generations
ALTER TABLE public.video_generations 
ALTER COLUMN youtube_id DROP NOT NULL;

-- Add source_type column
ALTER TABLE public.video_generations 
ADD COLUMN IF NOT EXISTS source_type text DEFAULT 'youtube' NOT NULL;

-- Add constraint for source_type values
DO $$ 
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'video_generations_source_type_check'
    ) THEN
        ALTER TABLE public.video_generations 
        ADD CONSTRAINT video_generations_source_type_check 
        CHECK (source_type IN ('youtube', 'recording'));
    END IF;
END $$;

-- Add source_id column
ALTER TABLE public.video_generations 
ADD COLUMN IF NOT EXISTS source_id text;

-- ----------------------------------------------------------------------------
-- Step 5: Create function for upserting recording analysis (with language support)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.upsert_recording_analysis_with_user_link(
    p_source_id text,
    p_title text,
    p_author text,
    p_duration integer,
    p_audio_url text,
    p_transcript jsonb,
    p_topics jsonb,
    p_summary jsonb,
    p_suggested_questions jsonb,
    p_model_used text,
    p_user_id uuid DEFAULT NULL,
    p_language text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_video_id uuid;
BEGIN
    -- Insert or update recording analysis
    INSERT INTO public.video_analyses (
        source_type,
        source_id,
        youtube_id,
        title,
        author,
        duration,
        audio_url,
        transcript,
        topics,
        summary,
        suggested_questions,
        model_used,
        created_by,
        language
    ) VALUES (
        'recording',
        p_source_id,
        NULL,
        p_title,
        p_author,
        p_duration,
        p_audio_url,
        p_transcript,
        p_topics,
        p_summary,
        p_suggested_questions,
        p_model_used,
        p_user_id,
        p_language
    )
    ON CONFLICT (source_type, source_id) WHERE source_id IS NOT NULL DO UPDATE SET
        title = COALESCE(EXCLUDED.title, video_analyses.title),
        topics = COALESCE(EXCLUDED.topics, video_analyses.topics),
        summary = COALESCE(EXCLUDED.summary, video_analyses.summary),
        suggested_questions = COALESCE(EXCLUDED.suggested_questions, video_analyses.suggested_questions),
        language = COALESCE(EXCLUDED.language, video_analyses.language),
        updated_at = timezone('utc'::text, now())
    RETURNING id INTO v_video_id;

    -- Link to user if user_id provided
    IF p_user_id IS NOT NULL THEN
        INSERT INTO public.user_videos (user_id, video_id, accessed_at)
        VALUES (p_user_id, v_video_id, timezone('utc'::text, now()))
        ON CONFLICT (user_id, video_id) DO UPDATE SET
            accessed_at = timezone('utc'::text, now());
    END IF;

    RETURN v_video_id;
END;
$$;

COMMENT ON FUNCTION public.upsert_recording_analysis_with_user_link IS 
'Upserts a recording analysis and links it to the user. Returns the video_analyses id.';

-- ----------------------------------------------------------------------------
-- Step 6: Ensure profiles exist for all users (fix foreign key issues)
-- ----------------------------------------------------------------------------

-- Create missing profiles for existing users
INSERT INTO public.profiles (id, email)
SELECT id, email FROM auth.users
WHERE id NOT IN (SELECT id FROM public.profiles)
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- Step 7: Create trigger to auto-create profiles for new users
-- ----------------------------------------------------------------------------

-- The handle_new_user function should already exist from initial migration
-- Just ensure the trigger exists on auth.users
DO $$
BEGIN
    -- Check if trigger exists, if not create it
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger 
        WHERE tgname = 'on_auth_user_created'
    ) THEN
        CREATE TRIGGER on_auth_user_created
            AFTER INSERT ON auth.users
            FOR EACH ROW
            EXECUTE FUNCTION public.handle_new_user();
    END IF;
EXCEPTION
    WHEN others THEN
        -- Trigger creation on auth.users may require special permissions
        -- Log warning but don't fail migration
        RAISE NOTICE 'Could not create trigger on auth.users: %. You may need to create it manually via Supabase Dashboard.', SQLERRM;
END $$;

-- ----------------------------------------------------------------------------
-- Step 8: Add comments for documentation
-- ----------------------------------------------------------------------------

COMMENT ON COLUMN public.video_analyses.source_type IS 
'Type of content source: youtube for YouTube videos, recording for uploaded audio';

COMMENT ON COLUMN public.video_analyses.source_id IS 
'Generic source identifier (used for recordings, null for YouTube)';

COMMENT ON COLUMN public.video_analyses.audio_url IS 
'Path to audio file for recordings';

COMMENT ON COLUMN public.video_analyses.created_by IS 
'User who created this analysis (for recordings)';

-- ============================================================================
-- MIGRATION COMPLETE
-- ============================================================================
