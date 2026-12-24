-- Commentum v3 database schema (non-destructive / idempotent)
-- For fresh databases, run this file directly.
-- For existing databases, apply migrations under database/migrations/.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'moderator', 'admin')),
  is_banned BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_user_id)
);

CREATE TABLE IF NOT EXISTS public.sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  revoked BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS public.posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES public.posts(id) ON DELETE CASCADE,
  root_id UUID REFERENCES public.posts(id) ON DELETE CASCADE,
  media_id TEXT,
  media_provider TEXT,
  episode_number INTEGER CHECK (episode_number IS NULL OR episode_number > 0),
  content TEXT NOT NULL CHECK (char_length(content) <= 500),
  score INTEGER NOT NULL DEFAULT 0,
  client TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'hidden', 'removed', 'deleted')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT root_must_have_media CHECK (
    (parent_id IS NULL AND media_id IS NOT NULL) OR (parent_id IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS public.votes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  vote_type INTEGER NOT NULL CHECK (vote_type IN (1, -1)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  reporter_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved', 'dismissed')),
  resolved BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (post_id, reporter_id)
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON public.sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_posts_media_id ON public.posts(media_id) WHERE parent_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_posts_media_episode ON public.posts(media_id, episode_number) WHERE parent_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_posts_provider_media_episode
  ON public.posts(media_provider, media_id, episode_number)
  WHERE parent_id IS NULL AND status = 'active';
CREATE INDEX IF NOT EXISTS idx_posts_sort_top
  ON public.posts(score DESC, created_at DESC, id DESC)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_posts_root_id ON public.posts(root_id);
CREATE INDEX IF NOT EXISTS idx_posts_parent_id ON public.posts(parent_id);
CREATE INDEX IF NOT EXISTS idx_posts_created_at ON public.posts(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_votes_post_id ON public.votes(post_id);
CREATE INDEX IF NOT EXISTS idx_reports_post_id ON public.reports(post_id);
CREATE INDEX IF NOT EXISTS idx_reports_status_created_at ON public.reports(status, created_at DESC);

-- Enable Row Level Security (Edge Functions use service_role which bypasses RLS).
-- Without permissive policies for anon/authenticated, direct PostgREST access is denied by default.
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE VIEW public.users_public AS
SELECT id, username, avatar_url, provider, role, created_at FROM public.users;

-- TRIGGERS FOR SCORE SYNC

DROP TRIGGER IF EXISTS trg_sync_post_score ON public.votes;
CREATE OR REPLACE FUNCTION public.handle_post_score()
RETURNS TRIGGER AS $$
BEGIN
  IF (TG_OP = 'INSERT') THEN
    UPDATE public.posts SET score = score + NEW.vote_type WHERE id = NEW.post_id;
  ELSIF (TG_OP = 'DELETE') THEN
    UPDATE public.posts SET score = score - OLD.vote_type WHERE id = OLD.post_id;
  ELSIF (TG_OP = 'UPDATE') THEN
    UPDATE public.posts SET score = score - OLD.vote_type + NEW.vote_type WHERE id = NEW.post_id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_sync_post_score
AFTER INSERT OR UPDATE OR DELETE ON public.votes
FOR EACH ROW EXECUTE FUNCTION public.handle_post_score();

-- TRIGGER FOR AUTO ROOT_ID and METADATA INHERITANCE

DROP TRIGGER IF EXISTS trg_assign_post_metadata ON public.posts;

CREATE OR REPLACE FUNCTION public.handle_post_metadata()
RETURNS TRIGGER AS $$
DECLARE
  parent_root_id UUID;
  parent_media_id TEXT;
  parent_media_provider TEXT;
  parent_episode_number INTEGER;
BEGIN
  -- Case 1: Root post
  IF NEW.parent_id IS NULL THEN
    NEW.root_id := NEW.id;

  -- Case 2: Reply post
  ELSE
    SELECT COALESCE(root_id, id), media_id, media_provider, episode_number
    INTO parent_root_id, parent_media_id, parent_media_provider, parent_episode_number
    FROM public.posts
    WHERE id = NEW.parent_id;

    NEW.root_id := parent_root_id;
    NEW.media_id := COALESCE(NEW.media_id, parent_media_id);
    NEW.media_provider := COALESCE(NEW.media_provider, parent_media_provider);
    NEW.episode_number := COALESCE(NEW.episode_number, parent_episode_number);
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_assign_post_metadata
BEFORE INSERT ON public.posts
FOR EACH ROW
EXECUTE FUNCTION public.handle_post_metadata();