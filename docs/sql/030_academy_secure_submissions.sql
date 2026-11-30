-- Candidate only: additive metadata on the existing canonical review ledger.
-- See docs/academy-secure-submissions.md for grants, ordering and rollback.
BEGIN;
ALTER TABLE public.photo_uploads_review
 ADD COLUMN IF NOT EXISTS portal_submission_id uuid,
 ADD COLUMN IF NOT EXISTS portal_issuer text,
 ADD COLUMN IF NOT EXISTS portal_subject text,
 ADD COLUMN IF NOT EXISTS portal_body_hash text,
 ADD COLUMN IF NOT EXISTS private_file_key text;
CREATE UNIQUE INDEX IF NOT EXISTS academy_secure_submission_identity
 ON public.photo_uploads_review(portal_issuer,portal_subject,portal_submission_id)
 WHERE portal_submission_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS academy_secure_file_once
 ON public.photo_uploads_review(private_file_key) WHERE private_file_key IS NOT NULL;
COMMIT;
