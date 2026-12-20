-- V25.1 LOCAL REVIEW ONLY. Deliberately separate security metadata from existing
-- public and V23 registries. No live execution/provisioning without approval.
-- A fresh migration fails if either the schema or role already exists.
BEGIN;
CREATE ROLE ketso_academy_app NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2;
CREATE SCHEMA ketso_academy_security_v25;
REVOKE ALL ON SCHEMA ketso_academy_security_v25 FROM PUBLIC;
CREATE TABLE ketso_academy_security_v25.staff_account (
  id uuid PRIMARY KEY,
  organisation_key text NOT NULL CHECK (organisation_key = 'plant_n_boom'),
  staff_registry_ref text NOT NULL CHECK (length(staff_registry_ref) BETWEEN 1 AND 128),
  login_name text NOT NULL UNIQUE CHECK (login_name = lower(trim(login_name)) AND length(login_name) BETWEEN 1 AND 254),
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('learner','tutor','admin')),
  enabled boolean NOT NULL DEFAULT false,
  UNIQUE (organisation_key, staff_registry_ref)
);
CREATE TABLE ketso_academy_security_v25.staff_session (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  account_id uuid NOT NULL REFERENCES ketso_academy_security_v25.staff_account(id),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON ketso_academy_security_v25.staff_session (account_id, expires_at);
CREATE TABLE ketso_academy_security_v25.audit_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES ketso_academy_security_v25.staff_account(id),
  event_type text NOT NULL CHECK (event_type IN ('login','logout','ai_request')),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
-- Application can read only; an authorised operator may turn off the AI
-- without restarting the shared Render service.
CREATE TABLE ketso_academy_security_v25.pilot_control (
  singleton boolean PRIMARY KEY CHECK (singleton),
  ai_enabled boolean NOT NULL DEFAULT false
);
INSERT INTO ketso_academy_security_v25.pilot_control (singleton) VALUES (true);
CREATE TABLE ketso_academy_security_v25.ai_daily_usage (
  usage_day date NOT NULL,
  scope text NOT NULL,
  request_count integer NOT NULL CHECK (request_count > 0),
  PRIMARY KEY (usage_day, scope)
);
REVOKE ALL ON ALL TABLES IN SCHEMA ketso_academy_security_v25 FROM PUBLIC;
GRANT USAGE ON SCHEMA ketso_academy_security_v25 TO ketso_academy_app;
GRANT SELECT ON ketso_academy_security_v25.staff_account, ketso_academy_security_v25.pilot_control TO ketso_academy_app;
GRANT SELECT, INSERT, DELETE ON ketso_academy_security_v25.staff_session TO ketso_academy_app;
GRANT INSERT ON ketso_academy_security_v25.audit_event TO ketso_academy_app;
GRANT SELECT, INSERT, UPDATE ON ketso_academy_security_v25.ai_daily_usage TO ketso_academy_app;
-- Before enabling LOGIN, inspect PUBLIC/inherited grants and accessible
-- SECURITY DEFINER functions in the existing schemas. This migration cannot
-- guarantee isolation from permissions granted to PUBLIC elsewhere.
COMMIT;
