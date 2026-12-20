-- V25.5 LOCAL ONLY. Requires 031-033, never run in production without approval.
BEGIN;
CREATE ROLE ketso_academy_assessment_owner NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE SCHEMA ketso_academy_assessment_v255;
REVOKE ALL ON SCHEMA ketso_academy_assessment_v255 FROM PUBLIC;
CREATE TABLE ketso_academy_assessment_v255.checklist (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text UNIQUE NOT NULL, owner_id uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ketso_academy_assessment_v255.checklist_version (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), checklist_id uuid NOT NULL REFERENCES ketso_academy_assessment_v255.checklist(id), version int NOT NULL CHECK(version>0),
 title text NOT NULL, criteria jsonb NOT NULL, learning jsonb NOT NULL DEFAULT '{"materials":[],"questions":[]}',
 source jsonb NOT NULL DEFAULT '{}', state text NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','published')),
 published_at timestamptz, published_by uuid, UNIQUE(checklist_id,version)
);
CREATE UNIQUE INDEX one_checklist_draft ON ketso_academy_assessment_v255.checklist_version(checklist_id) WHERE state='draft';
CREATE TABLE ketso_academy_assessment_v255.asset (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid, kind text NOT NULL CHECK(kind IN ('material','document','reference')),
 filename text NOT NULL, media_type text NOT NULL CHECK(media_type IN ('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
 content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 2097152), sha256 text NOT NULL,
 extraction jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ketso_academy_assessment_v255.assignment (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tutor_id uuid NOT NULL, version_id uuid NOT NULL REFERENCES ketso_academy_assessment_v255.checklist_version(id), title text NOT NULL,
 reference_asset_id uuid REFERENCES ketso_academy_assessment_v255.asset(id), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ketso_academy_assessment_v255.participant (
 assignment_id uuid REFERENCES ketso_academy_assessment_v255.assignment(id), learner_id uuid NOT NULL, PRIMARY KEY(assignment_id,learner_id)
);
CREATE TABLE ketso_academy_assessment_v255.submission (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), assignment_id uuid NOT NULL REFERENCES ketso_academy_assessment_v255.assignment(id), revision int NOT NULL CHECK(revision BETWEEN 1 AND 4),
 asset_id uuid NOT NULL REFERENCES ketso_academy_assessment_v255.asset(id), uploaded_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 ai_entries jsonb NOT NULL DEFAULT '{}', tutor_entries jsonb NOT NULL DEFAULT '{}', finalized_at timestamptz, finalized_by uuid,
 UNIQUE(assignment_id,revision)
);
CREATE TABLE ketso_academy_assessment_v255.self_assessment (
 submission_id uuid REFERENCES ketso_academy_assessment_v255.submission(id), learner_id uuid NOT NULL, entries jsonb NOT NULL DEFAULT '{}', submitted_at timestamptz,
 PRIMARY KEY(submission_id,learner_id)
);
CREATE TABLE ketso_academy_assessment_v255.quiz_attempt (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), assignment_id uuid NOT NULL REFERENCES ketso_academy_assessment_v255.assignment(id), learner_id uuid NOT NULL,
 answers jsonb NOT NULL, automatic_feedback jsonb NOT NULL, tutor_feedback jsonb, submitted_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ketso_academy_assessment_v255.improvement_action (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), submission_id uuid NOT NULL REFERENCES ketso_academy_assessment_v255.submission(id), criterion int NOT NULL,
 learner_id uuid NOT NULL, instruction text NOT NULL, due_on date NOT NULL, state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','submitted','closed')),
 reflection text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz
);
CREATE TABLE ketso_academy_assessment_v255.audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor_id uuid NOT NULL, action text NOT NULL, target_id uuid, occurred_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ALL TABLES IN SCHEMA ketso_academy_assessment_v255 FROM PUBLIC;

-- Internal helpers. All functions use fixed schema names and pg_catalog search_path.
CREATE FUNCTION ketso_academy_assessment_v255.fail(msg text) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION '%',msg USING ERRCODE='P0001'; END $$;
CREATE FUNCTION ketso_academy_assessment_v255.is_tutor(p_role text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT p_role IN ('admin','tutor')
$$;
CREATE FUNCTION ketso_academy_assessment_v255.assigned(p_tutor uuid,p_learner uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(
 SELECT 1 FROM ketso_academy_security_v25.staff_tutor_assignment t
 JOIN ketso_academy_security_v25.staff_account a ON a.id=t.learner_id
 JOIN ketso_academy_security_v25.staff_identity_approval i ON i.account_id=a.id AND i.approved AND i.approved_role=a.role
 JOIN ketso_academy_security_v25.staff_account b ON b.id=t.tutor_id
 JOIN ketso_academy_security_v25.staff_identity_approval j ON j.account_id=b.id AND j.approved AND j.approved_role=b.role
 WHERE t.tutor_id=p_tutor AND t.learner_id=p_learner AND a.enabled AND a.role='learner' AND b.enabled AND b.role IN ('tutor','admin') AND a.organisation_key='plant_n_boom' AND b.organisation_key='plant_n_boom')
$$;
CREATE FUNCTION ketso_academy_assessment_v255.can_access(p_actor uuid,p_role text,p_assignment uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.assignment a WHERE a.id=p_assignment
 AND ((a.tutor_id=p_actor AND ketso_academy_assessment_v255.is_tutor(p_role)
       AND NOT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.participant p WHERE p.assignment_id=a.id AND NOT ketso_academy_assessment_v255.assigned(a.tutor_id,p.learner_id)))
 OR (p_role='learner' AND EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.participant p WHERE p.assignment_id=a.id AND p.learner_id=p_actor)
       AND ketso_academy_assessment_v255.assigned(a.tutor_id,p_actor))))
$$;
CREATE FUNCTION ketso_academy_assessment_v255.all_submitted(p_submission uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.submission s WHERE s.id=p_submission
 AND EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.participant p WHERE p.assignment_id=s.assignment_id)
 AND NOT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.participant p WHERE p.assignment_id=s.assignment_id AND NOT EXISTS(
 SELECT 1 FROM ketso_academy_assessment_v255.self_assessment m WHERE m.submission_id=s.id AND m.learner_id=p.learner_id AND m.submitted_at IS NOT NULL)))
$$;
CREATE FUNCTION ketso_academy_assessment_v255.complete(p_criteria jsonb,p_entries jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_criteria) c WHERE (c->>'active')::boolean AND NOT (p_entries ? (c->>'number')))
$$;
CREATE FUNCTION ketso_academy_assessment_v255.validate_version(p_criteria jsonb,p_learning jsonb,p_prior jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE c jsonb; q jsonb; m jsonb; prev jsonb; n int; seen int[]:='{}'; ids text[]:='{}'; maximum int:=0;
BEGIN
 IF jsonb_typeof(p_criteria) IS DISTINCT FROM 'array' OR jsonb_typeof(p_learning) IS DISTINCT FROM 'object' OR octet_length(p_criteria::text)>100000 OR octet_length(p_learning::text)>100000 THEN PERFORM ketso_academy_assessment_v255.fail('Invalid checklist'); END IF;
 IF jsonb_array_length(p_criteria) NOT BETWEEN 1 AND 100 OR jsonb_typeof(p_learning->'questions') IS DISTINCT FROM 'array' OR jsonb_typeof(p_learning->'materials') IS DISTINCT FROM 'array' THEN PERFORM ketso_academy_assessment_v255.fail('Invalid checklist'); END IF;
 IF jsonb_array_length(p_learning->'questions')>40 OR jsonb_array_length(p_learning->'materials')>40 THEN PERFORM ketso_academy_assessment_v255.fail('Too many learning items'); END IF;
 SELECT coalesce(max((z->>'number')::int),0) INTO maximum FROM jsonb_array_elements(p_prior) z;
 FOR c IN SELECT value FROM jsonb_array_elements(p_criteria) LOOP
   IF jsonb_typeof(c->'number') IS DISTINCT FROM 'number' OR coalesce(c->>'number','') !~ '^[1-9][0-9]{0,3}$' OR jsonb_typeof(c->'active') IS DISTINCT FROM 'boolean'
      OR length(btrim(coalesce(c->>'chapter',''))) NOT BETWEEN 1 AND 200 OR length(btrim(coalesce(c->>'wording',''))) NOT BETWEEN 1 AND 1500 OR length(coalesce(c->>'instructions',''))>1500 THEN PERFORM ketso_academy_assessment_v255.fail('Invalid criterion'); END IF;
   n:=(c->>'number')::int;
   IF n=ANY(seen) OR (n<=maximum AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_prior) z WHERE (z->>'number')::int=n)) THEN PERFORM ketso_academy_assessment_v255.fail('Permanent criterion numbers cannot be reused'); END IF;
   seen:=array_append(seen,n);
 END LOOP;
 FOR prev IN SELECT value FROM jsonb_array_elements(p_prior) LOOP
   IF NOT (prev->>'number')::int=ANY(seen) THEN PERFORM ketso_academy_assessment_v255.fail('Deactivate criteria instead of deleting them'); END IF;
 END LOOP;
 FOR q IN SELECT value FROM jsonb_array_elements(p_learning->'questions') LOOP
   IF coalesce(q->>'id','') !~ '^[a-zA-Z0-9_-]{1,60}$' OR (q->>'id')=ANY(ids) OR coalesce(q->>'type','') NOT IN ('multiple_choice','true_false','short_answer','scenario')
      OR length(btrim(coalesce(q->>'prompt',''))) NOT BETWEEN 1 AND 2000 OR length(btrim(coalesce(q->>'explanation',''))) NOT BETWEEN 1 AND 2000
      OR jsonb_typeof(q->'approved') IS DISTINCT FROM 'boolean' OR coalesce(q->>'origin','') NOT IN ('tutor','source_draft','ai_draft') THEN PERFORM ketso_academy_assessment_v255.fail('Invalid quiz question'); END IF;
   ids:=array_append(ids,q->>'id');
   IF q->>'type' IN ('multiple_choice','true_false') THEN
     IF jsonb_typeof(q->'options') IS DISTINCT FROM 'array' OR jsonb_typeof(q->'answer') IS DISTINCT FROM 'string' THEN PERFORM ketso_academy_assessment_v255.fail('Invalid objective question'); END IF;
     IF jsonb_array_length(q->'options') NOT BETWEEN 2 AND 6 OR NOT (q->'options' @> jsonb_build_array(q->'answer')) OR EXISTS(SELECT 1 FROM jsonb_array_elements(q->'options') o WHERE jsonb_typeof(o)<>'string' OR length(o#>>'{}') NOT BETWEEN 1 AND 500) THEN PERFORM ketso_academy_assessment_v255.fail('Invalid answer options'); END IF;
     IF q->>'type'='true_false' AND (q->'options'<> '["True","False"]'::jsonb) THEN PERFORM ketso_academy_assessment_v255.fail('True/false options required'); END IF;
   ELSE
     IF length(btrim(coalesce(q->>'answer',''))) NOT BETWEEN 1 AND 2000 THEN PERFORM ketso_academy_assessment_v255.fail('Written answer needs review guidance'); END IF;
   END IF;
 END LOOP;
 FOR m IN SELECT value FROM jsonb_array_elements(p_learning->'materials') LOOP
   IF length(btrim(coalesce(m->>'title',''))) NOT BETWEEN 1 AND 200 OR coalesce(m->>'kind','') NOT IN ('link','video','text','file') OR jsonb_typeof(m->'enabled') IS DISTINCT FROM 'boolean' OR jsonb_typeof(m->'approved') IS DISTINCT FROM 'boolean' THEN PERFORM ketso_academy_assessment_v255.fail('Invalid learning material'); END IF;
   IF m->>'kind' IN ('link','video') AND (coalesce(m->>'url','') !~ '^https://[^[:space:]<>]+$' OR length(m->>'url')>1008) THEN PERFORM ketso_academy_assessment_v255.fail('HTTPS links required'); END IF;
   IF m->>'kind'='text' AND length(btrim(coalesce(m->>'text',''))) NOT BETWEEN 1 AND 20000 THEN PERFORM ketso_academy_assessment_v255.fail('Invalid learning text'); END IF;
   IF m->>'kind'='file' AND coalesce(m->>'asset_id','') !~ '^[a-f0-9-]{36}$' THEN PERFORM ketso_academy_assessment_v255.fail('Invalid file reference'); END IF;
 END LOOP;
END $$;
CREATE FUNCTION ketso_academy_assessment_v255.validate_entry(p_entry jsonb,p_criteria jsonb,p_ai boolean DEFAULT false) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF jsonb_typeof(p_entry) IS DISTINCT FROM 'object' OR octet_length(p_entry::text)>16000 OR coalesce(p_entry->>'number','') !~ '^[1-9][0-9]{0,3}$'
 OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_criteria) c WHERE c->>'number'=p_entry->>'number' AND (c->>'active')::boolean)
 OR coalesce(p_entry->>'status','') NOT IN ('meets','partly_meets','missing')
 OR length(btrim(coalesce(p_entry->>'explanation',''))) NOT BETWEEN 1 AND 2000
 OR length(coalesce(p_entry->>'evidence',''))>2000 OR length(coalesce(p_entry->>'locator',''))>200
 OR length(coalesce(p_entry->>'improvement',''))>2000 OR length(coalesce(p_entry->>'question',''))>1000 OR length(coalesce(p_entry->>'uncertainty',''))>1000
 OR (p_entry->>'status'='meets' AND length(btrim(coalesce(p_entry->>'evidence','')))=0)
 OR (p_entry->>'status'<>'meets' AND length(btrim(coalesce(p_entry->>'improvement','')))=0) THEN PERFORM ketso_academy_assessment_v255.fail('Invalid assessment entry'); END IF;
 IF p_ai AND (coalesce(p_entry->>'verification','') NOT IN ('document_evidence','not_verified','not_found','unreadable') OR (p_entry->>'status'='meets' AND coalesce(p_entry->>'verification','')<>'document_evidence')
 OR (p_entry->>'status'='missing' AND coalesce(p_entry->>'verification','')<>'not_found')
 OR (p_entry->>'verification' IN ('not_verified','unreadable') AND length(btrim(coalesce(p_entry->>'uncertainty','')))=0)) THEN PERFORM ketso_academy_assessment_v255.fail('Invalid AI evidence status'); END IF;
END $$;

-- Binary assets. The app cannot read tables directly. Auth is bound to the hashed
-- live session, organisation, active role and assignment on every operation.
CREATE FUNCTION ketso_academy_assessment_v255.upload(p_hash text,p_kind text,p_assignment uuid,p_filename text,p_media text,p_bytes bytea,p_sha text,p_extraction jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record; a ketso_academy_assessment_v255.assignment%ROWTYPE; latest ketso_academy_assessment_v255.submission%ROWTYPE; aid uuid; sid uuid; n int;
BEGIN
 SELECT * INTO actor FROM ketso_academy_security_v25.read_staff_session(p_hash);
 IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Authentication required'); END IF;
 IF actor.organisation_key<>'plant_n_boom' THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 IF p_kind NOT IN ('material','document','reference') OR p_kind IS NULL OR length(p_filename) NOT BETWEEN 1 AND 180 OR p_filename ~ '[[:cntrl:]/\\]' OR p_media NOT IN ('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document') OR octet_length(p_bytes) NOT BETWEEN 1 AND 2097152 OR p_sha !~ '^[0-9a-f]{64}$' OR p_sha<>encode(sha256(p_bytes),'hex') OR octet_length(p_extraction::text)>180000 THEN PERFORM ketso_academy_assessment_v255.fail('Invalid document'); END IF;
 IF p_kind='material' THEN
   IF NOT ketso_academy_assessment_v255.is_tutor(actor.role) THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 ELSE
   SELECT * INTO a FROM ketso_academy_assessment_v255.assignment WHERE id=p_assignment FOR UPDATE;
   IF NOT FOUND OR NOT ketso_academy_assessment_v255.can_access(actor.id,actor.role,p_assignment) THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
   IF p_kind='reference' AND actor.id<>a.tutor_id THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
   IF p_kind='document' THEN
     SELECT * INTO latest FROM ketso_academy_assessment_v255.submission WHERE assignment_id=a.id ORDER BY revision DESC LIMIT 1;
     IF FOUND AND (latest.finalized_at IS NULL OR latest.revision>=4) THEN PERFORM ketso_academy_assessment_v255.fail('Previous assessment must be approved; maximum four versions'); END IF;
     n:=coalesce(latest.revision,0)+1;
     IF jsonb_typeof(p_extraction->'segments') IS DISTINCT FROM 'array' OR jsonb_typeof(p_extraction->'warnings') IS DISTINCT FROM 'array' OR jsonb_typeof(p_extraction->'complete') IS DISTINCT FROM 'boolean' THEN PERFORM ketso_academy_assessment_v255.fail('Document extraction required'); END IF;
   END IF;
 END IF;
 -- One shared pilot binary budget, serialized across assignments.
 PERFORM pg_advisory_xact_lock(255,34);
 IF (SELECT coalesce(sum(octet_length(content)),0) FROM ketso_academy_assessment_v255.asset)+octet_length(p_bytes)>15728640 THEN PERFORM ketso_academy_assessment_v255.fail('Pilot storage limit reached'); END IF;
 INSERT INTO ketso_academy_assessment_v255.asset(owner_id,kind,filename,media_type,content,sha256,extraction)
 VALUES(actor.id,p_kind,p_filename,p_media,p_bytes,p_sha,CASE WHEN p_kind='document' THEN p_extraction ELSE '{}'::jsonb END) RETURNING id INTO aid;
 IF p_kind='document' THEN
   INSERT INTO ketso_academy_assessment_v255.submission(assignment_id,revision,asset_id,uploaded_by) VALUES(a.id,n,aid,actor.id) RETURNING id INTO sid;
 ELSIF p_kind='reference' THEN UPDATE ketso_academy_assessment_v255.assignment SET reference_asset_id=aid WHERE id=a.id; END IF;
 INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,'upload_'||p_kind,aid);
 RETURN jsonb_build_object('asset_id',aid,'submission_id',sid,'revision',n);
END $$;

CREATE FUNCTION ketso_academy_assessment_v255.download(p_hash text,p_asset uuid)
RETURNS TABLE(filename text,media_type text,content bytea) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record; f ketso_academy_assessment_v255.asset%ROWTYPE; allowed boolean:=false;
BEGIN
 SELECT * INTO actor FROM ketso_academy_security_v25.read_staff_session(p_hash);
 IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Authentication required'); END IF;
 SELECT * INTO f FROM ketso_academy_assessment_v255.asset WHERE id=p_asset;
 IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 IF f.kind='document' THEN
   allowed:=EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.submission s WHERE s.asset_id=f.id AND ketso_academy_assessment_v255.can_access(actor.id,actor.role,s.assignment_id));
 ELSIF f.kind='reference' THEN
   allowed:=EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.assignment a WHERE a.reference_asset_id=f.id AND a.tutor_id=actor.id AND ketso_academy_assessment_v255.can_access(actor.id,actor.role,a.id));
 ELSE
   allowed:=(ketso_academy_assessment_v255.is_tutor(actor.role) AND (f.owner_id=actor.id OR f.owner_id IS NULL))
   OR EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.assignment a JOIN ketso_academy_assessment_v255.checklist_version v ON v.id=a.version_id
   CROSS JOIN LATERAL jsonb_array_elements(v.learning->'materials') m WHERE m->>'asset_id'=f.id::text AND m->>'enabled'='true' AND m->>'approved'='true' AND ketso_academy_assessment_v255.can_access(actor.id,actor.role,a.id));
 END IF;
 IF NOT coalesce(allowed,false) THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,'download_'||f.kind,f.id);
 RETURN QUERY SELECT f.filename,f.media_type,f.content;
END $$;

-- One narrowly scoped RPC for the browser. Actions are fixed, JSON is data, never SQL.
CREATE FUNCTION ketso_academy_assessment_v255.api(p_hash text,p_action text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record; tutor boolean; a ketso_academy_assessment_v255.assignment%ROWTYPE; v ketso_academy_assessment_v255.checklist_version%ROWTYPE; k ketso_academy_assessment_v255.checklist%ROWTYPE;
 s ketso_academy_assessment_v255.submission%ROWTYPE; sa ketso_academy_assessment_v255.self_assessment%ROWTYPE; qa ketso_academy_assessment_v255.quiz_attempt%ROWTYPE; act ketso_academy_assessment_v255.improvement_action%ROWTYPE;
 e jsonb; q jsonb; m jsonb; ans jsonb; result jsonb; merged_entries jsonb; feedback jsonb:='{}'; learners jsonb; questions jsonb; materials jsonb; barrier boolean; target uuid; learner uuid; n int;
BEGIN
 SELECT * INTO actor FROM ketso_academy_security_v25.read_staff_session(p_hash);
 IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Authentication required'); END IF;
 IF actor.organisation_key<>'plant_n_boom' OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>180000 THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 tutor:=ketso_academy_assessment_v255.is_tutor(actor.role);
 IF p_action='list' THEN
   RETURN jsonb_build_object('assignments',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'title',x.title,'version_id',x.version_id) ORDER BY x.created_at DESC) FROM ketso_academy_assessment_v255.assignment x WHERE ketso_academy_assessment_v255.can_access(actor.id,actor.role,x.id)),'[]'),
   'versions',CASE WHEN tutor THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id',cv.id,'checklist_id',cv.checklist_id,'title',cv.title,'version',cv.version,'state',cv.state,'editable',coalesce(c.owner_id=actor.id OR (c.owner_id IS NULL AND actor.role='admin'),false)) ORDER BY cv.title,cv.version DESC)
     FROM ketso_academy_assessment_v255.checklist_version cv JOIN ketso_academy_assessment_v255.checklist c ON c.id=cv.checklist_id WHERE (c.owner_id=actor.id OR (c.owner_id IS NULL AND (cv.state='published' OR actor.role='admin')))),'[]') ELSE '[]'::jsonb END,
   'materials',CASE WHEN tutor THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id',f.id,'filename',f.filename) ORDER BY f.created_at) FROM ketso_academy_assessment_v255.asset f WHERE f.kind='material' AND (f.owner_id=actor.id OR f.owner_id IS NULL)),'[]') ELSE '[]'::jsonb END);
 END IF;
 IF p_action IN ('create_checklist','new_version','version_detail','save_draft','publish') THEN
   IF NOT tutor THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
   IF p_action='create_checklist' THEN
     IF coalesce(p->>'key','') !~ '^[a-z0-9-]{3,80}$' OR length(btrim(coalesce(p->>'title',''))) NOT BETWEEN 1 AND 200 THEN PERFORM ketso_academy_assessment_v255.fail('Invalid checklist'); END IF;
     PERFORM ketso_academy_assessment_v255.validate_version(p->'criteria',p->'learning','[]');
     INSERT INTO ketso_academy_assessment_v255.checklist(key,owner_id) VALUES(p->>'key',actor.id) RETURNING id INTO target;
     INSERT INTO ketso_academy_assessment_v255.checklist_version(checklist_id,version,title,criteria,learning) VALUES(target,1,p->>'title',p->'criteria',p->'learning') RETURNING id INTO target;
   ELSE
     SELECT * INTO v FROM ketso_academy_assessment_v255.checklist_version WHERE id=(p->>'version_id')::uuid;
     IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
     SELECT * INTO k FROM ketso_academy_assessment_v255.checklist WHERE id=v.checklist_id FOR UPDATE;
     IF p_action='version_detail' AND k.owner_id IS NULL AND v.state='published' THEN RETURN to_jsonb(v); END IF;
     IF NOT coalesce(k.owner_id=actor.id OR (k.owner_id IS NULL AND actor.role='admin'),false) THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
     SELECT * INTO v FROM ketso_academy_assessment_v255.checklist_version WHERE id=v.id FOR UPDATE;
     target:=v.id;
     IF p_action='version_detail' THEN RETURN to_jsonb(v); END IF;
     IF p_action='new_version' THEN
       IF v.state<>'published' OR EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.checklist_version cv WHERE cv.checklist_id=k.id AND (cv.state='draft' OR cv.version>v.version)) THEN PERFORM ketso_academy_assessment_v255.fail('Create a draft from the latest published version'); END IF;
       INSERT INTO ketso_academy_assessment_v255.checklist_version(checklist_id,version,title,criteria,learning,source) VALUES(k.id,v.version+1,v.title,v.criteria,v.learning,v.source) RETURNING id INTO target;
     ELSE
       IF v.state<>'draft' THEN PERFORM ketso_academy_assessment_v255.fail('Published versions are immutable'); END IF;
       IF p_action='save_draft' THEN
         IF length(btrim(coalesce(p->>'title',''))) NOT BETWEEN 1 AND 200 THEN PERFORM ketso_academy_assessment_v255.fail('Invalid title'); END IF;
         PERFORM ketso_academy_assessment_v255.validate_version(p->'criteria',p->'learning',v.criteria);
         UPDATE ketso_academy_assessment_v255.checklist_version SET title=p->>'title',criteria=p->'criteria',learning=p->'learning' WHERE id=v.id;
       ELSE
         PERFORM ketso_academy_assessment_v255.validate_version(v.criteria,v.learning,v.criteria);
         IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v.criteria) c WHERE c->>'active'='true') OR EXISTS(SELECT 1 FROM jsonb_array_elements(v.learning->'questions') x WHERE x->>'approved'<>'true')
         OR EXISTS(SELECT 1 FROM jsonb_array_elements(v.learning->'materials') x WHERE x->>'enabled'='true' AND (x->>'approved'<>'true' OR (x->>'kind'='file' AND NOT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.asset f WHERE f.id=(x->>'asset_id')::uuid AND f.kind='material' AND (f.owner_id=actor.id OR f.owner_id IS NULL))))) THEN PERFORM ketso_academy_assessment_v255.fail('Review and approve all enabled materials and draft questions'); END IF;
         UPDATE ketso_academy_assessment_v255.checklist_version SET state='published',published_at=now(),published_by=actor.id WHERE id=v.id;
       END IF;
     END IF;
   END IF;
   INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,p_action,target);
   RETURN jsonb_build_object('id',target);
 END IF;
 IF p_action='create_assignment' THEN
   IF NOT tutor OR length(btrim(coalesce(p->>'title',''))) NOT BETWEEN 1 AND 200 OR jsonb_typeof(p->'learners') IS DISTINCT FROM 'array' THEN PERFORM ketso_academy_assessment_v255.fail('Invalid assignment'); END IF;
   IF jsonb_array_length(p->'learners') NOT BETWEEN 1 AND 8 THEN PERFORM ketso_academy_assessment_v255.fail('Choose one to eight assigned learners'); END IF;
   SELECT * INTO v FROM ketso_academy_assessment_v255.checklist_version WHERE id=(p->>'version_id')::uuid AND state='published';
   IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.checklist c WHERE c.id=v.checklist_id AND (c.owner_id=actor.id OR c.owner_id IS NULL)) THEN PERFORM ketso_academy_assessment_v255.fail('Published checklist required'); END IF;
   INSERT INTO ketso_academy_assessment_v255.assignment(tutor_id,version_id,title) VALUES(actor.id,v.id,p->>'title') RETURNING id INTO target;
   FOR learner IN SELECT value::uuid FROM jsonb_array_elements_text(p->'learners') LOOP
     IF NOT ketso_academy_assessment_v255.assigned(actor.id,learner) THEN PERFORM ketso_academy_assessment_v255.fail('Learner must be explicitly assigned'); END IF;
     INSERT INTO ketso_academy_assessment_v255.participant VALUES(target,learner);
   END LOOP;
   INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,p_action,target);
   RETURN jsonb_build_object('id',target);
 END IF;
 -- All remaining actions require an explicit current assignment and pinned version.
 SELECT * INTO a FROM ketso_academy_assessment_v255.assignment WHERE id=(p->>'assignment_id')::uuid FOR UPDATE;
 IF NOT FOUND OR NOT ketso_academy_assessment_v255.can_access(actor.id,actor.role,a.id) THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 tutor:=actor.id=a.tutor_id;
 SELECT * INTO v FROM ketso_academy_assessment_v255.checklist_version WHERE id=a.version_id;
 IF p_action='quiz_submit' THEN
   IF tutor OR jsonb_typeof(p->'answers') IS DISTINCT FROM 'object' OR jsonb_array_length(v.learning->'questions')=0 THEN PERFORM ketso_academy_assessment_v255.fail('Quiz not available'); END IF;
   IF (SELECT count(*) FROM ketso_academy_assessment_v255.quiz_attempt z WHERE z.assignment_id=a.id AND z.learner_id=actor.id)>=20 THEN PERFORM ketso_academy_assessment_v255.fail('Attempt limit reached'); END IF;
   FOR q IN SELECT value FROM jsonb_array_elements(v.learning->'questions') LOOP
     ans:=p->'answers'->(q->>'id');
     IF jsonb_typeof(ans) IS DISTINCT FROM 'string' OR length(btrim(ans#>>'{}')) NOT BETWEEN 1 AND 2000 THEN PERFORM ketso_academy_assessment_v255.fail('Answer every question'); END IF;
     IF q->>'type' IN ('multiple_choice','true_false') THEN
       IF NOT q->'options' @> jsonb_build_array(ans) THEN PERFORM ketso_academy_assessment_v255.fail('Choose a listed answer'); END IF;
       feedback:=feedback||jsonb_build_object(q->>'id',jsonb_build_object('correct',ans=q->'answer','answer',q->'answer','explanation',q->>'explanation'));
     ELSE feedback:=feedback||jsonb_build_object(q->>'id',jsonb_build_object('review_required',true)); END IF;
   END LOOP;
   INSERT INTO ketso_academy_assessment_v255.quiz_attempt(assignment_id,learner_id,answers,automatic_feedback) VALUES(a.id,actor.id,p->'answers',feedback) RETURNING id INTO target;
   INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,p_action,target);
   RETURN jsonb_build_object('id',target,'feedback',feedback);
 ELSIF p_action='quiz_review' THEN
   IF NOT tutor OR jsonb_typeof(p->'feedback') IS DISTINCT FROM 'object' THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
   SELECT * INTO qa FROM ketso_academy_assessment_v255.quiz_attempt WHERE id=(p->>'attempt_id')::uuid AND assignment_id=a.id FOR UPDATE;
   IF NOT FOUND OR qa.tutor_feedback IS NOT NULL THEN PERFORM ketso_academy_assessment_v255.fail('Attempt unavailable or already reviewed'); END IF;
   FOR q IN SELECT value FROM jsonb_array_elements(v.learning->'questions') WHERE value->>'type' IN ('short_answer','scenario') LOOP
     e:=p->'feedback'->(q->>'id');
     IF coalesce(e->>'status','') NOT IN ('meets','partly_meets','missing') OR length(btrim(coalesce(e->>'explanation',''))) NOT BETWEEN 1 AND 2000 THEN PERFORM ketso_academy_assessment_v255.fail('Review all written answers'); END IF;
   END LOOP;
   UPDATE ketso_academy_assessment_v255.quiz_attempt SET tutor_feedback=p->'feedback' WHERE id=qa.id;
   INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,p_action,qa.id);
   RETURN jsonb_build_object('id',qa.id);
 END IF;
 IF p_action='detail' THEN
   SELECT * INTO s FROM ketso_academy_assessment_v255.submission WHERE assignment_id=a.id AND (p->>'submission_id' IS NULL OR id=(p->>'submission_id')::uuid) ORDER BY revision DESC LIMIT 1;
   barrier:=coalesce(ketso_academy_assessment_v255.all_submitted(s.id),false);
   SELECT coalesce(jsonb_agg(CASE WHEN tutor THEN x ELSE x-'answer'-'explanation' END ORDER BY ord),'[]') INTO questions FROM jsonb_array_elements(v.learning->'questions') WITH ORDINALITY t(x,ord);
   SELECT coalesce(jsonb_agg(x ORDER BY ord),'[]') INTO materials FROM jsonb_array_elements(v.learning->'materials') WITH ORDINALITY t(x,ord) WHERE x->>'enabled'='true' AND x->>'approved'='true';
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',z.learner_id,'login',b.login_name,'submitted',EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.self_assessment self WHERE self.submission_id=s.id AND self.learner_id=z.learner_id AND self.submitted_at IS NOT NULL))),'[]') INTO learners
   FROM ketso_academy_assessment_v255.participant z JOIN ketso_academy_security_v25.staff_account b ON b.id=z.learner_id WHERE z.assignment_id=a.id AND (tutor OR z.learner_id=actor.id);
   RETURN jsonb_build_object('assignment',jsonb_build_object('id',a.id,'title',a.title,'tutor',tutor,'reference_asset_id',CASE WHEN tutor THEN a.reference_asset_id ELSE NULL END),'version',jsonb_build_object('id',v.id,'version',v.version,'title',v.title,'criteria',v.criteria),
     'learning',jsonb_build_object('questions',questions,'materials',materials),
     'participants',learners,'quiz_attempts',coalesce((SELECT jsonb_agg(to_jsonb(z) ORDER BY z.submitted_at DESC) FROM ketso_academy_assessment_v255.quiz_attempt z WHERE z.assignment_id=a.id AND (tutor OR z.learner_id=actor.id)),'[]'),
     'revisions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',z.id,'revision',z.revision,'finalized_at',z.finalized_at,'created_at',z.created_at) ORDER BY z.revision) FROM ketso_academy_assessment_v255.submission z WHERE z.assignment_id=a.id),'[]'),
     'submission',CASE WHEN s.id IS NULL THEN NULL ELSE jsonb_build_object('id',s.id,'revision',s.revision,'asset_id',s.asset_id,'finalized_at',s.finalized_at,'extraction',(SELECT f.extraction FROM ketso_academy_assessment_v255.asset f WHERE f.id=s.asset_id),'filename',(SELECT f.filename FROM ketso_academy_assessment_v255.asset f WHERE f.id=s.asset_id),'all_submitted',barrier,
     'self',coalesce((SELECT jsonb_agg(to_jsonb(z)) FROM ketso_academy_assessment_v255.self_assessment z WHERE z.submission_id=s.id AND (z.learner_id=actor.id OR (tutor AND barrier))),'[]'),
     'ai',CASE WHEN barrier THEN s.ai_entries ELSE '{}'::jsonb END,
     'tutor_entries',CASE WHEN tutor AND barrier OR s.finalized_at IS NOT NULL THEN s.tutor_entries ELSE '{}'::jsonb END,
     'actions',coalesce((SELECT jsonb_agg(to_jsonb(i)) FROM ketso_academy_assessment_v255.improvement_action i JOIN ketso_academy_assessment_v255.submission z ON z.id=i.submission_id WHERE z.assignment_id=a.id AND (tutor OR i.learner_id=actor.id)),'[]'),
     'comparison',coalesce((SELECT jsonb_agg(jsonb_build_object('revision',z.revision,'entries',z.tutor_entries) ORDER BY z.revision) FROM ketso_academy_assessment_v255.submission z WHERE z.assignment_id=a.id AND z.finalized_at IS NOT NULL),'[]')) END);
 END IF;
 SELECT * INTO s FROM ketso_academy_assessment_v255.submission WHERE assignment_id=a.id AND id=(p->>'submission_id')::uuid FOR UPDATE;
 IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Submission unavailable'); END IF;
 barrier:=ketso_academy_assessment_v255.all_submitted(s.id);
 IF p_action IN ('save_self','submit_self') THEN
   IF tutor OR s.finalized_at IS NOT NULL OR (jsonb_array_length(v.learning->'questions')>0 AND NOT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.quiz_attempt WHERE assignment_id=a.id AND learner_id=actor.id)) THEN PERFORM ketso_academy_assessment_v255.fail('Complete the quiz first'); END IF;
   INSERT INTO ketso_academy_assessment_v255.self_assessment(submission_id,learner_id) VALUES(s.id,actor.id) ON CONFLICT DO NOTHING;
   SELECT * INTO sa FROM ketso_academy_assessment_v255.self_assessment WHERE submission_id=s.id AND learner_id=actor.id FOR UPDATE;
   IF sa.submitted_at IS NOT NULL THEN PERFORM ketso_academy_assessment_v255.fail('Submitted assessments cannot be changed'); END IF;
   IF p_action='save_self' THEN
     IF jsonb_typeof(p->'entries') IS DISTINCT FROM 'array' THEN PERFORM ketso_academy_assessment_v255.fail('Invalid entries'); END IF;
     merged_entries:=sa.entries;
     FOR e IN SELECT value FROM jsonb_array_elements(p->'entries') LOOP
       PERFORM ketso_academy_assessment_v255.validate_entry(e,v.criteria,false);
       merged_entries:=merged_entries||jsonb_build_object(e->>'number',e);
     END LOOP;
     UPDATE ketso_academy_assessment_v255.self_assessment SET entries=merged_entries WHERE submission_id=s.id AND learner_id=actor.id;
   ELSE
     IF NOT ketso_academy_assessment_v255.complete(v.criteria,sa.entries) THEN PERFORM ketso_academy_assessment_v255.fail('Assess every active criterion before submitting'); END IF;
     UPDATE ketso_academy_assessment_v255.self_assessment SET submitted_at=now() WHERE submission_id=s.id AND learner_id=actor.id;
   END IF;
 ELSIF p_action='save_tutor' THEN
   IF NOT tutor OR NOT barrier OR s.finalized_at IS NOT NULL OR jsonb_typeof(p->'entries') IS DISTINCT FROM 'array' THEN PERFORM ketso_academy_assessment_v255.fail('Independent assessments must be submitted first'); END IF;
   merged_entries:=s.tutor_entries;
   FOR e IN SELECT value FROM jsonb_array_elements(p->'entries') LOOP
     PERFORM ketso_academy_assessment_v255.validate_entry(e,v.criteria,false);
     merged_entries:=merged_entries||jsonb_build_object(e->>'number',e);
   END LOOP;
   UPDATE ketso_academy_assessment_v255.submission SET tutor_entries=merged_entries WHERE id=s.id;
 ELSIF p_action='finalize' THEN
   IF NOT tutor OR NOT barrier OR s.finalized_at IS NOT NULL OR NOT ketso_academy_assessment_v255.complete(v.criteria,s.tutor_entries) THEN PERFORM ketso_academy_assessment_v255.fail('Complete the independent tutor assessment'); END IF;
   UPDATE ketso_academy_assessment_v255.submission SET finalized_at=now(),finalized_by=actor.id WHERE id=s.id;
 ELSIF p_action='add_action' THEN
   learner:=(p->>'learner_id')::uuid;
   IF NOT tutor OR NOT barrier OR NOT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.participant WHERE assignment_id=a.id AND learner_id=learner)
      OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v.criteria) c WHERE c->>'number'=p->>'number' AND c->>'active'='true')
      OR length(btrim(coalesce(p->>'instruction',''))) NOT BETWEEN 1 AND 2000 OR (p->>'due_on')::date IS NULL THEN PERFORM ketso_academy_assessment_v255.fail('Invalid improvement action'); END IF;
   INSERT INTO ketso_academy_assessment_v255.improvement_action(submission_id,criterion,learner_id,instruction,due_on) VALUES(s.id,(p->>'number')::int,learner,p->>'instruction',(p->>'due_on')::date) RETURNING id INTO target;
 ELSIF p_action IN ('reflect_action','close_action') THEN
   SELECT * INTO act FROM ketso_academy_assessment_v255.improvement_action WHERE id=(p->>'action_id')::uuid AND submission_id=s.id FOR UPDATE;
   IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Action unavailable'); END IF;
   IF p_action='reflect_action' THEN
     IF tutor OR act.learner_id<>actor.id OR act.state='closed' OR length(btrim(coalesce(p->>'reflection',''))) NOT BETWEEN 1 AND 2000 THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
     UPDATE ketso_academy_assessment_v255.improvement_action SET reflection=p->>'reflection',state='submitted' WHERE id=act.id;
   ELSE
     IF NOT tutor OR act.state<>'submitted' THEN PERFORM ketso_academy_assessment_v255.fail('Review the learner reflection first'); END IF;
     UPDATE ketso_academy_assessment_v255.improvement_action SET state='closed',closed_at=now() WHERE id=act.id;
   END IF;
   target:=act.id;
 ELSE PERFORM ketso_academy_assessment_v255.fail('Unknown action'); END IF;
 INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,p_action,coalesce(target,s.id));
 RETURN jsonb_build_object('id',coalesce(target,s.id));
END $$;

-- AI ONLY: callable from trusted server adapter; never part of browser RPC.
-- Select and store a batch only once both learners' self-assessments are locked.
CREATE FUNCTION ketso_academy_assessment_v255.ai_batch(p_hash text,p_assignment uuid,p_submission uuid,p_entries jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record; a ketso_academy_assessment_v255.assignment%ROWTYPE; s ketso_academy_assessment_v255.submission%ROWTYPE; v ketso_academy_assessment_v255.checklist_version%ROWTYPE;
 batch jsonb; extraction jsonb; e jsonb; saved jsonb; expected int; ids text[]:='{}';
BEGIN
 SELECT * INTO actor FROM ketso_academy_security_v25.read_staff_session(p_hash);
 IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Authentication required'); END IF;
 SELECT * INTO a FROM ketso_academy_assessment_v255.assignment WHERE id=p_assignment FOR UPDATE;
 IF NOT FOUND OR actor.id<>a.tutor_id OR NOT ketso_academy_assessment_v255.can_access(actor.id,actor.role,a.id) THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 SELECT * INTO s FROM ketso_academy_assessment_v255.submission WHERE id=p_submission AND assignment_id=a.id FOR UPDATE;
 IF NOT FOUND OR s.finalized_at IS NOT NULL OR NOT ketso_academy_assessment_v255.all_submitted(s.id) THEN PERFORM ketso_academy_assessment_v255.fail('Independent assessments must be submitted first'); END IF;
 SELECT * INTO v FROM ketso_academy_assessment_v255.checklist_version WHERE id=a.version_id;
 SELECT f.extraction INTO extraction FROM ketso_academy_assessment_v255.asset f WHERE f.id=s.asset_id;
 SELECT coalesce(jsonb_agg(x ORDER BY ord),'[]') INTO batch FROM (SELECT x,ord FROM jsonb_array_elements(v.criteria) WITH ORDINALITY z(x,ord) WHERE x->>'active'='true' AND NOT (s.ai_entries ? (x->>'number')) ORDER BY ord LIMIT 10) b;
 expected:=jsonb_array_length(batch);
 IF p_entries IS NULL THEN RETURN jsonb_build_object('criteria',batch,'extraction',extraction); END IF;
 IF jsonb_typeof(p_entries) IS DISTINCT FROM 'array' THEN PERFORM ketso_academy_assessment_v255.fail('Invalid AI output'); END IF;
 IF expected=0 OR expected<>jsonb_array_length(p_entries) THEN PERFORM ketso_academy_assessment_v255.fail('AI batch already recorded or incomplete'); END IF;
 saved:=s.ai_entries;
 FOR e IN SELECT value FROM jsonb_array_elements(p_entries) LOOP
   PERFORM ketso_academy_assessment_v255.validate_entry(e,batch,true);
   IF (e->>'number')=ANY(ids) THEN PERFORM ketso_academy_assessment_v255.fail('Duplicate AI criterion'); END IF;
   ids:=array_append(ids,e->>'number');
   IF e->>'verification'='not_found' AND extraction->>'complete'<>'true' THEN PERFORM ketso_academy_assessment_v255.fail('Incomplete extraction cannot prove absence'); END IF;
   IF length(btrim(coalesce(e->>'evidence','')))>0 THEN
     IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(extraction->'segments') x WHERE x->>'locator'=e->>'locator' AND strpos(x->>'text',e->>'evidence')>0) THEN PERFORM ketso_academy_assessment_v255.fail('Evidence quote not found in document'); END IF;
   ELSIF e->>'verification'='document_evidence' THEN PERFORM ketso_academy_assessment_v255.fail('Evidence quote required'); END IF;
   saved:=saved||jsonb_build_object(e->>'number',e);
 END LOOP;
 UPDATE ketso_academy_assessment_v255.submission SET ai_entries=saved WHERE id=s.id;
 INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,'ai_batch_saved',s.id);
 RETURN jsonb_build_object('saved',expected,'complete',ketso_academy_assessment_v255.complete(v.criteria,saved));
END $$;

GRANT USAGE ON SCHEMA ketso_academy_security_v25 TO ketso_academy_assessment_owner;
GRANT EXECUTE ON FUNCTION ketso_academy_security_v25.read_staff_session(text) TO ketso_academy_assessment_owner;
GRANT SELECT(id,login_name,organisation_key,role,enabled) ON ketso_academy_security_v25.staff_account TO ketso_academy_assessment_owner;
GRANT SELECT(account_id,approved,approved_role) ON ketso_academy_security_v25.staff_identity_approval TO ketso_academy_assessment_owner;
GRANT SELECT ON ketso_academy_security_v25.staff_tutor_assignment TO ketso_academy_assessment_owner;
GRANT USAGE,CREATE ON SCHEMA ketso_academy_assessment_v255 TO ketso_academy_assessment_owner;
GRANT USAGE ON SCHEMA ketso_academy_assessment_v255 TO ketso_academy_app;
GRANT SELECT,INSERT,UPDATE ON ketso_academy_assessment_v255.checklist,ketso_academy_assessment_v255.checklist_version,ketso_academy_assessment_v255.asset,ketso_academy_assessment_v255.assignment,ketso_academy_assessment_v255.participant,ketso_academy_assessment_v255.submission,ketso_academy_assessment_v255.self_assessment,ketso_academy_assessment_v255.quiz_attempt,ketso_academy_assessment_v255.improvement_action TO ketso_academy_assessment_owner;
GRANT INSERT ON ketso_academy_assessment_v255.audit TO ketso_academy_assessment_owner;
GRANT USAGE ON SEQUENCE ketso_academy_assessment_v255.audit_id_seq TO ketso_academy_assessment_owner;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ketso_academy_assessment_v255 FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ketso_academy_assessment_v255 TO ketso_academy_assessment_owner;
GRANT EXECUTE ON FUNCTION ketso_academy_assessment_v255.api(text,text,jsonb),ketso_academy_assessment_v255.upload(text,text,uuid,text,text,bytea,text,jsonb),ketso_academy_assessment_v255.download(text,uuid),ketso_academy_assessment_v255.ai_batch(text,uuid,uuid,jsonb) TO ketso_academy_app;
ALTER FUNCTION ketso_academy_assessment_v255.api(text,text,jsonb) OWNER TO ketso_academy_assessment_owner;
ALTER FUNCTION ketso_academy_assessment_v255.upload(text,text,uuid,text,text,bytea,text,jsonb) OWNER TO ketso_academy_assessment_owner;
ALTER FUNCTION ketso_academy_assessment_v255.download(text,uuid) OWNER TO ketso_academy_assessment_owner;
ALTER FUNCTION ketso_academy_assessment_v255.ai_batch(text,uuid,uuid,jsonb) OWNER TO ketso_academy_assessment_owner;
REVOKE CREATE ON SCHEMA ketso_academy_assessment_v255 FROM ketso_academy_assessment_owner;
COMMIT;
