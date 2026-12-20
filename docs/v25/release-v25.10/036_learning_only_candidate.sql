-- FUTURE REVIEW ONLY, after 031-035. Never run on production under V25.10 approval.
-- Database defence in depth: no upload/download, model processing, external consent
-- recording or budget writes by runtime role in the first restricted pilot.
REVOKE EXECUTE ON FUNCTION ketso_academy_assessment_v255.upload(text,text,uuid,text,text,bytea,text,jsonb),
  ketso_academy_assessment_v255.download(text,uuid),
  ketso_academy_assessment_v255.ai_batch(text,uuid,uuid,jsonb),
  ketso_academy_assessment_v255.external_approval(text,uuid,uuid,boolean,text),
  ketso_academy_assessment_v255.external_ai_batch(text,uuid,uuid,jsonb)
  FROM ketso_academy_app;
REVOKE INSERT,UPDATE ON ketso_academy_security_v25.ai_daily_usage,ketso_academy_security_v25.ai_budget_usage FROM ketso_academy_app;
-- No users, credentials, sessions, content, external processing or other data created.
