import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { privateCourseProgress } from '../api/academyProgress.js';
import { createAcademyPortalRouter } from '../api/academyPortal.js';
import { reviewSecureSubmission } from '../api/academySubmissions.js';

const online = 'online_tree_planting', donor = 'donor_investor_funding', distance = 'arboriculture_1';
const lesson = 'lesson_3_tree_health';
const approved = (id, lesson_key, points_awarded = 1, extra = {}) => ({
  id: String(id), course_key: online, lesson_key, review_status: 'approved', points_awarded, ...extra
});

test('enrolled courses include zero progress and use each canonical required curriculum', () => {
  const progress = privateCourseProgress([], [online, distance, donor, online].map(course_key => ({ course_key })));
  assert.deepEqual(progress.map(p => [p.course_key, p.required_count, p.approved_required, p.points, p.approved_lessons]), [
    [online, 8, 0, 0, 0], [distance, 10, 0, 0, 0], [donor, 4, 0, 0, 0]
  ]);
  for (const p of progress) {
    assert.equal(p.lessons.length, p.required_count);
    assert.ok(p.lessons.every(l => l.status === 'not_submitted'));
    assert.deepEqual(p.point_entries, []);
  }
});

test('each approved contribution explains the exact historical total while lesson completion is distinct', () => {
  const rows = [
    approved(1, lesson, 1, { public_gallery_status: 'private' }),
    approved(2, lesson, 3, { public_gallery_status: 'public' }),
    approved(3, 'onboarding', 7, { course_key: null }),
    approved(4, 'lesson_2_tree_health', 5),
    approved(5, 'lesson_4_tree_planting', 100, { review_status: 'pending' }),
    approved(6, 'lesson_6_soil_condition', 200, { review_status: 'rejected' })
  ];
  const p = privateCourseProgress(rows, [])[0];
  assert.equal(p.approved_lessons, 3);
  assert.equal(p.approved_required, 1);
  assert.equal(p.points, 16);
  assert.deepEqual(p.point_entries.map(e => e.submission_id), ['1', '2', '3', '4']);
  assert.deepEqual(p.point_entries.map(e => e.required), [true, true, false, false]);
  assert.equal(p.point_entries.reduce((total, e) => total + e.points, 0), p.points);
});

test('required lesson status distinguishes approval, waiting, rejection and missing work', () => {
  const p = privateCourseProgress([
    approved(1, lesson),
    approved(2, lesson, 0, { review_status: 'rejected' }),
    approved(3, 'lesson_4_tree_planting', 0, { review_status: 'submitted_for_review' }),
    approved(4, 'lesson_6_soil_condition', 0, { review_status: null, verification_status: 'submitted_for_review' }),
    approved(5, 'lesson_7_mulching', 0, { review_status: 'rejected' })
  ], [])[0];
  const status = key => p.lessons.find(l => l.lesson_key === key).status;
  assert.equal(status(lesson), 'approved');
  assert.equal(status('lesson_4_tree_planting'), 'pending');
  assert.equal(status('lesson_6_soil_condition'), 'pending');
  assert.equal(status('lesson_7_mulching'), 'rejected');
  assert.equal(status('lesson_8_erosion_control'), 'not_submitted');
});

test('completed required lessons use the matching course and remain independent of point value', () => {
  const progress = privateCourseProgress([
    approved(1, 'donor_module_1_report_writing', 0, { course_key: donor }),
    approved(2, 'arb1_module_1_tree_biology', 4, { course_key: distance }),
    approved(3, lesson, 2, { course_key: donor })
  ], []);
  assert.equal(progress[0].approved_lessons, 2);
  assert.equal(progress[0].approved_required, 1);
  assert.equal(progress[0].points, 2);
  assert.equal(progress[0].point_entries[0].lesson_name, 'Module 1: Report writing');
  assert.equal(progress[0].point_entries[1].required, false);
  assert.equal(progress[1].required_count, 10);
  assert.equal(progress[1].approved_required, 1);
  assert.equal(progress[1].points, 4);
});

test('unknown historical courses and nullable lessons retain awards without invented completion', () => {
  const progress = privateCourseProgress([
    approved(1, null, null, { course_key: 'historical_course' }),
    approved(2, '', -2, { course_key: 'historical_course' }),
    approved(3, 'onboarding', 0, { course_key: donor }),
    approved(4, 'toString', 2, { course_key: 'toString' })
  ], []);
  const p = progress[0];
  assert.equal(p.approved_lessons, 1, 'COUNT DISTINCT excludes null but retains the historical empty key');
  assert.equal(p.points, -2);
  assert.equal(p.required_count, null);
  assert.equal(p.approved_required, null);
  assert.deepEqual(p.lessons, []);
  assert.equal(p.point_entries[0].lesson_name, 'Unspecified historical activity');
  assert.equal(p.point_entries[0].points, 0);
  assert.equal(progress[1].approved_lessons, 1);
  assert.equal(progress[1].approved_required, 0);
  assert.equal(progress[1].points, 0);
  assert.equal(progress[2].required_count, null);
  assert.equal(progress[2].point_entries[0].lesson_name, 'toString');
});

test('progress detail is an explicit private projection, with no fabricated award dates', () => {
  const p = privateCourseProgress([approved(9, lesson, 1, {
    academy_student_id: 44, uploader_email: 'private@example.invalid', caption: 'private reflection',
    original_file_name: 'private-name.txt', private_file_key: 'private/key', portal_subject: 'private-subject',
    created_at_utc: '2026-01-01T10:00:00Z', unknown_future_field: 'do not expose'
  })], [])[0];
  assert.deepEqual(Object.keys(p.point_entries[0]).sort(), ['awarded_at', 'lesson_key', 'lesson_name', 'points', 'required', 'submission_id']);
  assert.equal(p.point_entries[0].awarded_at, null, 'submission time is not necessarily award time');
  assert.deepEqual(Object.keys(p.lessons[0]).sort(), ['lesson_key', 'name', 'status']);
  assert.doesNotMatch(JSON.stringify(p), /private@example|private reflection|private-name|private\/key|private-subject|do not expose/);
});

test('signed profile details are owner scoped and reconcile real SQL awards through approval and withdrawal', async () => {
  const db = new PGlite();
  const subject = '11111111-1111-4111-8111-111111111111', other = '22222222-2222-4222-8222-222222222222';
  const env = { ACADEMY_PORTAL_ENABLED: 'true', ACADEMY_PORTAL_SECRET: 'synthetic-only-key-0000000000000000000000', ACADEMY_PORTAL_ISSUER: 'test' };
  await db.exec(`
    CREATE TABLE academy_students(id bigint PRIMARY KEY,full_name text);
    INSERT INTO academy_students VALUES(1,'Synthetic A'),(2,'Synthetic B');
    CREATE TABLE academy_portal_accounts(issuer text,subject text,academy_student_id bigint,photo_key text,public_profile boolean,revision int);
    INSERT INTO academy_portal_accounts VALUES('test','${subject}',1,'synthetic-portrait',false,0),('test','${other}',2,'synthetic-portrait',false,0);
    CREATE TABLE academy_course_enrollments(academy_student_id bigint,course_key text,cohort text,status text,enrollment_token text,enrolled_at timestamptz DEFAULT now());
    INSERT INTO academy_course_enrollments VALUES(1,'${online}','A','active','synthetic-course-proof',now()),(1,'${donor}','A','completed',NULL,now()),(2,'${online}','B','active',NULL,now());
    CREATE TABLE photo_uploads_review(id bigint PRIMARY KEY,academy_student_id bigint,course_key text,lesson_key text,review_status varchar(40),verification_status text,points_awarded int,created_at_utc timestamptz DEFAULT now(),reviewed_at_utc timestamptz,approved_at timestamptz,portal_submission_id uuid,consent_given boolean,public_gallery_status text,is_visible_in_gallery boolean,reviewed_by text,rejected_reason text,private_file_key text,uploader_email text,caption text);
    INSERT INTO photo_uploads_review(id,academy_student_id,course_key,lesson_key,review_status,points_awarded,approved_at,public_gallery_status,uploader_email,caption) VALUES
      (1,1,'${online}','${lesson}','approved',1,'2026-01-02T10:00:00Z','private','private@example.invalid','private reflection'),
      (2,1,'${online}','${lesson}','approved',3,NULL,'public',NULL,NULL),
      (3,1,NULL,'onboarding','approved',2,NULL,'private',NULL,NULL),
      (4,1,'${donor}','onboarding','approved',0,NULL,'private',NULL,NULL),
      (5,2,'${online}','lesson_7_mulching','approved',99,NULL,'private','other@example.invalid','other private reflection');
    INSERT INTO photo_uploads_review(id,academy_student_id,course_key,lesson_key,review_status,verification_status,points_awarded,portal_submission_id,consent_given,public_gallery_status,is_visible_in_gallery) VALUES
      (6,1,'${online}','lesson_4_tree_planting','pending','submitted_for_review',0,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true,'private',false);
    CREATE TABLE academy_point_events(id bigserial PRIMARY KEY,academy_student_id bigint,event_key text,event_label text,points int,source_table text,source_id bigint,metadata jsonb);
  `);
  const client = { query: (...args) => db.query(...args), release() {} }, pool = { async connect() { return client; } };
  const app = express();
  app.use(express.json({ verify(req, _res, b) { req.rawBody = b.toString(); } }));
  app.use('/api/academy-portal', createAcademyPortalRouter(pool, env));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  async function call(action, fields = {}, sign = true) {
    const path = '/api/academy-portal/' + action, timestamp = String(Date.now());
    const body = JSON.stringify({ issuer: 'test', subject, ...fields });
    const signature = createHmac('sha256', env.ACADEMY_PORTAL_SECRET).update(`${timestamp}\nPOST\n${path}\n${body}`).digest('hex');
    const response = await fetch('http://127.0.0.1:' + server.address().port + path, { method: 'POST', headers: {
      'Content-Type': 'application/json', 'X-Academy-Timestamp': timestamp, 'X-Academy-Signature': sign ? signature : '0'.repeat(64)
    }, body });
    return { status: response.status, cache: response.headers.get('Cache-Control'), body: await response.json() };
  }
  try {
    const before = (await db.query('SELECT * FROM photo_uploads_review ORDER BY id')).rows;
    assert.equal((await call('profile', {}, false)).status, 401);
    assert.equal((await call('profile', { subject: '33333333-3333-4333-8333-333333333333' })).status, 404);
    const result = await call('profile', { student_id: '2', academy_student_id: '2', course_key: 'attacker-input' });
    assert.equal(result.status, 200);
    assert.equal(result.cache, 'no-store');
    assert.equal(result.body.student.id, '1');
    assert.equal(result.body.progress_version, 2);
    const p = result.body.progress.find(p => p.course_key === online);
    assert.equal(p.points, 6);
    assert.equal(p.approved_lessons, 2);
    assert.equal(p.approved_required, 1);
    assert.equal(p.point_entries.find(e => e.submission_id === '1').awarded_at, '2026-01-02T10:00:00+00:00');
    assert.ok(p.point_entries.every(e => e.submission_id !== '5'));
    assert.doesNotMatch(JSON.stringify(result.body.progress), /private@example|other@example|private reflection|private_file|portal_subject|synthetic-course-proof/);
    const legacy = (await db.query("SELECT COALESCE(course_key,'online_tree_planting') AS course_key,count(DISTINCT lesson_key)::int AS approved_lessons,COALESCE(sum(points_awarded),0)::int AS points FROM photo_uploads_review WHERE academy_student_id=$1 AND review_status='approved' GROUP BY COALESCE(course_key,'online_tree_planting')", [1])).rows;
    for (const c of result.body.progress) {
      assert.equal(c.point_entries.reduce((sum, e) => sum + e.points, 0), c.points);
      const old = legacy.find(row => row.course_key === c.course_key);
      assert.equal(c.points, old?.points ?? 0, 'old SQL point totals remain exact');
      assert.equal(c.approved_lessons, old?.approved_lessons ?? 0, 'old SQL approved key counts remain exact');
    }
    const second = await call('profile', { subject: other, academy_student_id: '1' });
    assert.equal(second.body.student.id, '2');
    assert.deepEqual(second.body.progress[0].point_entries.map(e => e.submission_id), ['5']);
    assert.equal(second.body.progress[0].points, 99);
    assert.deepEqual((await db.query('SELECT * FROM photo_uploads_review ORDER BY id')).rows, before, 'reads cannot recalculate historical records');
    const publicResponse = await call('public-profile', { student_id: '1' });
    assert.deepEqual(publicResponse.body, { managed: true, visible: false });
    await db.query('UPDATE academy_portal_accounts SET public_profile=true WHERE academy_student_id=$1', [1]);
    const visiblePublic = (await call('public-profile', { student_id: '1' })).body;
    assert.deepEqual(Object.keys(visiblePublic).sort(), ['courses', 'managed', 'student', 'visible']);
    assert.doesNotMatch(JSON.stringify(visiblePublic), /point_entries|awarded_at|private reflection|synthetic-course-proof/);

    await reviewSecureSubmission(pool, '6', 'approve', { publish: true });
    await reviewSecureSubmission(pool, '6', 'approve', { publish: true });
    const approvedProgress = (await call('profile')).body.progress.find(p => p.course_key === online);
    assert.equal(approvedProgress.points, 7);
    assert.equal(approvedProgress.approved_required, 2);
    assert.equal(approvedProgress.point_entries.filter(e => e.submission_id === '6').length, 1, 're-review does not duplicate an award');
    assert.equal((await call('lesson-visibility', { review_id: '6', publish: false })).status, 200);
    assert.deepEqual((await call('profile')).body.progress.find(p => p.course_key === online), approvedProgress, 'withdrawal preserves completion and award explanation');
    await reviewSecureSubmission(pool, '6', 'reject');
    const rejected = (await call('profile')).body.progress.find(p => p.course_key === online);
    assert.equal(rejected.points, 6);
    assert.equal(rejected.approved_required, 1);
    assert.equal(rejected.lessons.find(l => l.lesson_key === 'lesson_4_tree_planting').status, 'rejected');
    assert.ok(rejected.point_entries.every(e => e.submission_id !== '6'));
  } finally {
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
});
