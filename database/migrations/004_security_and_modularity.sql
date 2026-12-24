-- 004_security_and_modularity.sql
-- Safe, idempotent upgrade migration for existing Commentum v3 databases.

BEGIN;

-- 1. Fix contradictory NOT NULL + ON DELETE SET NULL on reports.reporter_id
ALTER TABLE public.reports
  ALTER COLUMN reporter_id DROP NOT NULL;

-- 2. Prevent duplicate reports from the same user on the same post (race-safe)
DELETE FROM public.reports r1
USING public.reports r2
WHERE r1.post_id = r2.post_id
  AND r1.reporter_id IS NOT NULL
  AND r1.reporter_id = r2.reporter_id
  AND r1.created_at > r2.created_at;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'reports_post_id_reporter_id_key'
      AND conrelid = 'public.reports'::regclass
  ) THEN
    ALTER TABLE public.reports
      ADD CONSTRAINT reports_post_id_reporter_id_key UNIQUE (post_id, reporter_id);
  END IF;
END $$;

-- 3. Composite indexes for provider namespacing, keyset pagination, and moderation queues
CREATE INDEX IF NOT EXISTS idx_posts_provider_media_episode
  ON public.posts(media_provider, media_id, episode_number)
  WHERE parent_id IS NULL AND status = 'active';

CREATE INDEX IF NOT EXISTS idx_posts_sort_top
  ON public.posts(score DESC, created_at DESC, id DESC)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_posts_parent_id
  ON public.posts(parent_id);

CREATE INDEX IF NOT EXISTS idx_reports_status_created_at
  ON public.reports(status, created_at DESC);

-- 4. Enable Row Level Security (Edge Functions use service_role, which bypasses RLS)
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;

-- 5. Expose avatar_url and provider in users_public view
CREATE OR REPLACE VIEW public.users_public AS
SELECT id, username, avatar_url, provider, role, created_at FROM public.users;

COMMIT;
