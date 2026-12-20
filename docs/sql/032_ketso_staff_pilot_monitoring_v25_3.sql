-- V25.3 LOCAL REVIEW ONLY. Prerequisite: 031 V25.1 security migration.
-- No live execution/provisioning until approved. New objects only in pilot schema.
BEGIN;
CREATE ROLE ketso_monitor_reader NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1;
CREATE TABLE ketso_academy_security_v25.ai_budget_policy (
  singleton boolean PRIMARY KEY CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false,
  model text NOT NULL DEFAULT '',
  max_input_tokens integer NOT NULL DEFAULT 1 CHECK (max_input_tokens BETWEEN 1 AND 1000000),
  max_output_tokens integer NOT NULL DEFAULT 1 CHECK (max_output_tokens BETWEEN 1 AND 4000),
  input_micro_usd_per_million bigint NOT NULL DEFAULT 1 CHECK (input_micro_usd_per_million BETWEEN 1 AND 1000000000),
  output_micro_usd_per_million bigint NOT NULL DEFAULT 1 CHECK (output_micro_usd_per_million BETWEEN 1 AND 1000000000),
  account_daily_micro_usd bigint NOT NULL DEFAULT 1 CHECK (account_daily_micro_usd BETWEEN 1 AND 1000000000),
  global_daily_micro_usd bigint NOT NULL DEFAULT 1 CHECK (global_daily_micro_usd BETWEEN 1 AND 1000000000),
  global_monthly_micro_usd bigint NOT NULL DEFAULT 1 CHECK (global_monthly_micro_usd BETWEEN 1 AND 10000000000),
  CHECK (NOT enabled OR model ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  CHECK (account_daily_micro_usd <= global_daily_micro_usd AND global_daily_micro_usd <= global_monthly_micro_usd)
);
INSERT INTO ketso_academy_security_v25.ai_budget_policy(singleton) VALUES (true);
CREATE TABLE ketso_academy_security_v25.ai_budget_usage (
  period_kind text NOT NULL CHECK(period_kind IN ('day','month')),
  period_start date NOT NULL,
  scope text NOT NULL CHECK(scope='global' OR scope ~ '^account:[a-f0-9-]{36}$'),
  reserved_micro_usd bigint NOT NULL CHECK(reserved_micro_usd > 0),
  PRIMARY KEY(period_kind,period_start,scope),
  CHECK(period_kind='day' OR (scope='global' AND extract(day from period_start)=1))
);
REVOKE ALL ON ketso_academy_security_v25.ai_budget_policy,ketso_academy_security_v25.ai_budget_usage FROM PUBLIC;
GRANT SELECT ON ketso_academy_security_v25.ai_budget_policy TO ketso_academy_app;
GRANT SELECT,INSERT,UPDATE ON ketso_academy_security_v25.ai_budget_usage TO ketso_academy_app;
-- Fixed, aggregate-only view. No identities, prompts, keys, or document data.
-- Owner is the reviewed migration operator; monitor role receives only SELECT on view.
CREATE VIEW ketso_academy_security_v25.pilot_monitor_summary WITH (security_barrier=true) AS
SELECT c.ai_enabled AS ai_switch_enabled, p.enabled AS budget_config_enabled,
       COALESCE(d.request_count,0)::integer AS daily_requests,
       COALESCE(b.reserved_micro_usd,0)::bigint AS daily_reserved_micro_usd,
       p.global_daily_micro_usd AS daily_limit_micro_usd,
       COALESCE(m.reserved_micro_usd,0)::bigint AS monthly_reserved_micro_usd,
       p.global_monthly_micro_usd AS monthly_limit_micro_usd
FROM ketso_academy_security_v25.pilot_control c
JOIN ketso_academy_security_v25.ai_budget_policy p USING(singleton)
LEFT JOIN ketso_academy_security_v25.ai_daily_usage d ON d.scope='global' AND d.usage_day=(now() AT TIME ZONE 'UTC')::date
LEFT JOIN ketso_academy_security_v25.ai_budget_usage b ON b.scope='global' AND b.period_kind='day' AND b.period_start=(now() AT TIME ZONE 'UTC')::date
LEFT JOIN ketso_academy_security_v25.ai_budget_usage m ON m.scope='global' AND m.period_kind='month' AND m.period_start=date_trunc('month',now() AT TIME ZONE 'UTC')::date
WHERE c.singleton=true;
REVOKE ALL ON ketso_academy_security_v25.pilot_monitor_summary FROM PUBLIC;
GRANT USAGE ON SCHEMA ketso_academy_security_v25 TO ketso_monitor_reader;
GRANT SELECT ON ketso_academy_security_v25.pilot_monitor_summary TO ketso_monitor_reader;
-- Do not grant pg_monitor or pg_read_all_data; audit inherited/PUBLIC relation,
-- column, sequence, routine, schema and database access before enabling LOGIN.
COMMIT;
