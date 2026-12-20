import { createAcademyHostBoundary, createProductionStaffPilotBoundary, STAFF_PILOT_PREFIX } from "./api/productionStaffPilotBoundary.js";
import { reviewSecureSubmission, reviewerFile } from './api/academySubmissions.js';
// server.js

import express from "express";
import { createAcademyPortalRouter } from "./api/academyPortal.js";
import cors from "cors";
import { corsOrigin } from "./api/corsOrigins.js";
import path from "path";
import { fileURLToPath } from "url";

import treesHandler from "./api/trees.js";
import treesByCodesHandler from "./api/treesByCodes.js";
import treeByAdHandler from "./api/treeByAd.js";
import forestHeroes from "./api/forestHeroes.js";
import forestHeroSearch from "./api/forestHeroSearch.js";
import savePhotoReview from "./api/savePhotoReview.js";
import updateStaffUploadMetadata from "./api/updateStaffUploadMetadata.js";
import { createStaffLoginHandler, requireStaff } from "./api/staffAccess.js";
import { createManageStaffUploads } from "./api/manageStaffUploads.js";
import getPhotoReviewGallery from "./api/getPhotoReviewGallery.js";
import { createPhotoReviewAdminGalleryHandler } from "./api/getPhotoReviewAdminGallery.js";
import getStudentGallery from "./api/getStudentGallery.js";
import { pool } from "./api/db.js";
import { ACADEMY_COURSES, publicAcademyCourses, DEFAULT_ACADEMY_COURSE, normalizeCourseKey, submissionSectionLabel } from "./api/academyCourses.js";
import { createTutorQuestionsRouter } from "./api/tutorQuestions.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 10000;
const getPhotoReviewAdminGallery = createPhotoReviewAdminGalleryHandler(pool);

// =====================================================
// parsers
// =====================================================

app.use(createAcademyHostBoundary());
app.use(STAFF_PILOT_PREFIX, createProductionStaffPilotBoundary());
app.use(express.json({verify(req,_res,buffer){ if(req.originalUrl.startsWith("/api/academy-portal/")) req.rawBody=buffer.toString("utf8"); }}));
app.use("/api/academy-portal",createAcademyPortalRouter(pool));
app.use(express.urlencoded({ extended: true }));

// =====================================================
// cors
// =====================================================

// Shared policy permits the existing uploader project previews for token lookup
// and submission preflight. Administrative authorization remains unchanged.

app.use(
  cors({
    origin: corsOrigin,
  })
);

// =====================================================
// health
// =====================================================

app.get("/", (_req, res) => {
  res.json({
    ok: true,
    msg: "Server running"
  });
});

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

// =====================================================
// API routes
// =====================================================
function requireAdmin(req, res) {
  const key =
    req.headers["x-admin-key"] ||
    req.query.admin_key;

  if (!process.env.ADMIN_GALLERY_KEY) {
    res.status(500).json({
      ok: false,
      error: "ADMIN_GALLERY_KEY is not configured"
    });
    return false;
  }

  if (!key || key !== process.env.ADMIN_GALLERY_KEY) {
    res.status(401).json({
      ok: false,
      error: "Unauthorized"
    });
    return false;
  }

  return true;
}

app.post("/api/academy-staff-auth", createStaffLoginHandler());

app.get("/api/trees", treesHandler);

app.get("/api/trees/by-codes", treesByCodesHandler);

app.get("/api/trees/:id", treeByAdHandler);

app.get("/api/forest-hero-search", forestHeroSearch);

app.get("/api/photo-review-gallery", getPhotoReviewGallery);
app.get("/api/photo-review-admin-gallery", (req, res) => {
  if (!requireAdmin(req, res)) return;
  return getPhotoReviewAdminGallery(req, res);
});
app.get("/api/student-gallery", getStudentGallery);

app.post("/api/save-photo-review", savePhotoReview);
app.patch("/api/staff-uploads/:review_id", (req, res) => {
  if (!requireStaff(req, res)) return;
  return updateStaffUploadMetadata(req, res);
});
const manageStaffUploads = createManageStaffUploads({ pool });
app.get("/api/staff-managed-uploads", manageStaffUploads);
app.patch("/api/staff-managed-uploads/:review_id", manageStaffUploads);

app.use("/api/forest-heroes", forestHeroes);
app.use("/api/academy-tutor-questions", createTutorQuestionsRouter({ pool }));

async function notifyApproval(upload) {
  if (!process.env.ZAPIER_APPROVAL_WEBHOOK_URL) {
    console.warn("ZAPIER_APPROVAL_WEBHOOK_URL is not configured");
    return;
  }

  try {
    const response = await fetch(process.env.ZAPIER_APPROVAL_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        event: "academy_upload_approved",
        review_id: upload.id,
        name: upload.uploader_name,
        email: upload.uploader_email,
        academy_track: upload.academy_track,
        academy_cohort: upload.academy_cohort,
        course_key: upload.course_key || DEFAULT_ACADEMY_COURSE,
        gallery_url: "https://ketso-uploader.pages.dev/student-gallery/",
        approved_at: new Date().toISOString()
      })
    });

    if (!response.ok) {
      console.error("Zapier webhook failed:", response.status, await response.text());
    }

  } catch (err) {
    console.error("Zapier approval notification failed:", err);
  }
}

async function syncApprovedUploadPoint(upload) {
  if (!upload?.id || !upload?.academy_student_id) return;

  const eventKey = `approved_upload_${upload.id}`;

  try {
    if (
      upload.verification_status === "approved" &&
      upload.public_gallery_status === "public"
    ) {
      await pool.query(
        `
        UPDATE academy_point_events
        SET
          points = 1,
          metadata = $4::jsonb
        WHERE source_table = 'photo_uploads_review'
          AND source_id = $3
        `,
        [
          upload.academy_student_id,
          eventKey,
          upload.id,
          JSON.stringify({
            review_id: upload.id,
            category: upload.category || null,
            upload_context: upload.upload_context || null,
            course_key: upload.course_key || DEFAULT_ACADEMY_COURSE
          })
        ]
      );

      await pool.query(
        `
        INSERT INTO academy_point_events (
          academy_student_id,
          event_key,
          event_label,
          points,
          source_table,
          source_id,
          metadata
        )
        SELECT
          $1,
          $2,
          'Approved public upload',
          1,
          'photo_uploads_review',
          $3,
          $4::jsonb
        WHERE NOT EXISTS (
          SELECT 1
          FROM academy_point_events
          WHERE source_table = 'photo_uploads_review'
            AND source_id = $3
        )
        `,
        [
          upload.academy_student_id,
          eventKey,
          upload.id,
          JSON.stringify({
            review_id: upload.id,
            category: upload.category || null,
            upload_context: upload.upload_context || null,
            course_key: upload.course_key || DEFAULT_ACADEMY_COURSE
          })
        ]
      );
      return;
    }

    await pool.query(
      `
      DELETE FROM academy_point_events
      WHERE source_table = 'photo_uploads_review'
        AND source_id = $1
      `,
      [upload.id]
    );
  } catch (err) {
    console.warn("Could not sync academy_point_events:", err.message);
  }
}
// =====================================================
// academy upload review
// =====================================================

app.get("/api/academy-upload-review", async (req, res) => {
  try {
    const reviewId = req.query.review_id;

    if (!reviewId) {
      return res.status(400).json({
        ok: false,
        error: "Missing review_id"
      });
    }

    const result = await pool.query(
      `
      SELECT
        id,
        uploader_name,
        uploader_email,
        academy_track,
        academy_cohort,
        course_key,
        cropped_file_url,
        original_file_url,
        upload_type,
        lesson_key,
        submission_section,
        verification_status
      FROM photo_uploads_review
      WHERE id = $1 AND portal_submission_id IS NULL
      LIMIT 1
      `,
      [reviewId]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        ok: false,
        error: "Upload not found"
      });
    }

    res.json({
      ok: true,
      upload: {
        ...result.rows[0],
        submission_section_label: submissionSectionLabel(result.rows[0].submission_section),
        file_url: result.rows[0].cropped_file_url
      }
    });

  } catch (err) {
    console.error("academy-upload-review error:", err);

    res.status(500).json({
      ok: false,
      error: "Server error"
    });
  }
});

// =====================================================
// academy submit upload
// =====================================================

app.post("/api/academy-submit-upload", async (req, res) => {
  try {
    const { review_id } = req.body;

    if (!review_id) {
      return res.status(400).json({
        ok: false,
        error: "Missing review_id"
      });
    }

    const result = await pool.query(
      `
      UPDATE photo_uploads_review
      SET
        verification_status = 'submitted_for_review',
        student_confirmed_at = NOW()
      WHERE id = $1 AND portal_submission_id IS NULL
      RETURNING id, verification_status
      `,
      [review_id]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        ok: false,
        error: "Upload not found"
      });
    }

    res.json({
      ok: true,
      upload: result.rows[0]
    });

  } catch (err) {
    console.error("academy-submit-upload error:", err);

    res.status(500).json({
      ok: false,
      error: err.message
    });
  }
});

// =====================================================
// academy student lookup by token
// =====================================================

app.get("/api/academy-student", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const token = String(req.query.token || "").trim();

  if (!token) {
    return res.status(400).json({
      ok: false,
      error: "Missing token"
    });
  }

  try {
    try {
      const enrollmentResult = await pool.query(
        `
        SELECT
          s.id, s.zoho_contact_id, s.ketso_student_id, s.full_name,
          s.first_name, s.last_name, s.email, s.whatsapp, s.track,
          s.primary_stream, s.cohort, s.status, s.upload_token,
          e.id AS enrollment_id, e.course_key, e.cohort AS enrollment_cohort,
          e.status AS enrollment_status
        FROM public.academy_course_enrollments e
        JOIN public.academy_students s ON s.id = e.academy_student_id
        WHERE e.enrollment_token = $1
           OR s.upload_token = $1
        ORDER BY
          CASE WHEN e.enrollment_token = $1 THEN 0 ELSE 1 END,
          CASE WHEN e.status = 'active' THEN 0 ELSE 1 END,
          e.enrolled_at DESC,
          e.id DESC
        LIMIT 1
        `,
        [token]
      );

      if (enrollmentResult.rows.length) {
        const row = enrollmentResult.rows[0];
        return res.json({
          ok: true,
          student: row,
          enrollment: {
            id: row.enrollment_id,
            course_key: row.course_key,
            cohort: row.enrollment_cohort,
            status: row.enrollment_status
          }
        });
      }
    } catch (enrollmentError) {
      if (enrollmentError.code !== "42P01") throw enrollmentError;
      console.warn("academy_course_enrollments is not installed yet; using legacy token lookup");
    }

    const result = await pool.query(
      `
      SELECT
        id,
        zoho_contact_id,
        ketso_student_id,
        full_name,
        first_name,
        last_name,
        email,
        whatsapp,
        track,
        primary_stream,
        cohort,
        status,
        upload_token
      FROM public.academy_students
      WHERE upload_token = $1
      LIMIT 1
      `,
      [token]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        ok: false,
        error: "Student not found"
      });
    }

    return res.json({
      ok: true,
      student: result.rows[0],
      enrollment: {
        id: null,
        course_key: DEFAULT_ACADEMY_COURSE,
        cohort: result.rows[0].cohort,
        status: result.rows[0].status,
        legacy: true
      }
    });

  } catch (e) {
    console.error("academy-student error:", {
      code: e.code,
      message: e.message,
      detail: e.detail
    });

    return res.status(500).json({
      ok: false,
      error: "Server error",
      code: e.code || null,
      message: e.message || null
    });
  }
});

// =====================================================
// academy student search for verified uploader identity
// =====================================================

app.get("/api/academy-student-search", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!requireAdmin(req, res)) return;
  const q = String(req.query.q || "").trim().replace(/\s+/g, " ");

  if (q.length < 2) {
    return res.json({
      ok: true,
      students: []
    });
  }

  if (q.length > 80) {
    return res.status(400).json({
      ok: false,
      error: "Search text is too long"
    });
  }

  try {
    const result = await pool.query(
      `
      SELECT
        id,
        ketso_student_id,
        full_name,
        first_name,
        last_name,
        email,
        whatsapp,
        cohort,
        track,
        primary_stream
      FROM public.academy_students
      WHERE
        (full_name ILIKE '%' || $1 || '%'
        OR first_name ILIKE '%' || $1 || '%'
        OR last_name ILIKE '%' || $1 || '%'
        OR email ILIKE '%' || $1 || '%')
        AND NOT EXISTS (SELECT 1 FROM academy_portal_accounts a WHERE a.academy_student_id=academy_students.id)
      ORDER BY
        CASE
          WHEN full_name ILIKE $1 || '%' THEN 0
          WHEN first_name ILIKE $1 || '%' THEN 1
          WHEN last_name ILIKE $1 || '%' THEN 2
          ELSE 3
        END,
        full_name
      LIMIT 20
      `,
      [q]
    );

    return res.json({
      ok: true,
      students: result.rows
    });

  } catch (e) {
    console.error("academy-student-search error:", {
      code: e.code,
      message: e.message,
      detail: e.detail
    });

    return res.status(500).json({
      ok: false,
      error: "Server error",
      code: e.code || null,
      message: e.message || null
    });
  }
});

app.get("/api/academy-courses", (_req, res) => {
  res.json({ ok: true, default_course_key: DEFAULT_ACADEMY_COURSE, courses: publicAcademyCourses() });
});

// =====================================================
// diagnose endpoints
// =====================================================

// 1) basis DB-info

app.get("/api/diag/info", (_req, res) => {
  try {
    const u = new URL(process.env.DATABASE_URL);

    res.json({
      ok: true,
      host: u.hostname,
      db: u.pathname.slice(1),
      ssl: process.env.NODE_ENV === "production"
    });

  } catch {
    res.status(500).json({
      ok: false,
      error: "DATABASE_URL ongeldig of ontbreekt"
    });
  }
});

// 2) ping + kolommen

app.get("/api/diag/db", async (_req, res) => {
  try {
    const ping = await pool.query("select now() as now");

    const cols = await pool.query(`
      select table_schema, table_name, column_name
      from information_schema.columns
      where table_name in ('users1','trees1')
      order by table_schema, table_name, ordinal_position
    `);

    res.json({
      ok: true,
      now: ping.rows[0].now,
      columns: cols.rows
    });

  } catch (e) {
    console.error("diag db error:", {
      code: e.code,
      message: e.message,
      detail: e.detail,
      errno: e.errno,
      address: e.address,
      port: e.port
    });

    res.status(500).json({
      ok: false,
      code: e.code || null,
      message: e.message || null,
      detail: e.detail || null,
      errno: e.errno || null,
      address: e.address || null,
      port: e.port || null
    });
  }
});

// 3) heroes preview

app.get("/api/diag/heroes", async (req, res) => {
  const params = [];

  const where = [
    "u.subscription_type IS NOT NULL",
    "t.lat IS NOT NULL",
    "t.long IS NOT NULL"
  ];

  if (req.query.user_id && /^\d+$/.test(req.query.user_id)) {
    params.push(parseInt(req.query.user_id, 10));
    where.push(`u.id = $${params.length}`);
  }

  if (req.query.email) {
    params.push(req.query.email.trim());
    where.push(`LOWER(u.email) = LOWER($${params.length})`);
  }

  const sqlCount = `
    select count(*)::int as n
    from public.trees1 t
    join public.users1 u on u.id = t.user_id
    where ${where.join(" and ")}
  `;

  const sqlPreview = `
    select
      t.id,
      t.lat,
      t.long,
      t.tree_code,
      t.tree_type,
      t.tree_name,
      u.id as user_id,
      u.email
    from public.trees1 t
    join public.users1 u on u.id = t.user_id
    where ${where.join(" and ")}
    order by t.id asc
    limit 1
  `;

  try {
    const [{ rows: [cnt] }, { rows: prev }] = await Promise.all([
      pool.query(sqlCount, params),
      pool.query(sqlPreview, params)
    ]);

    res.json({
      ok: true,
      count: cnt?.n ?? 0,
      preview: prev?.[0] ?? null
    });

  } catch (e) {
    console.error("diag heroes error:", {
      code: e.code,
      message: e.message,
      detail: e.detail
    });

    res.status(500).json({
      ok: false,
      code: e.code || null,
      message: e.message || null,
      detail: e.detail || null
    });
  }
});
app.post("/api/academy-approve-upload", async (req, res) => {
  if (!requireAdmin(req, res)) return;

  try {
    const { review_id, reviewed_by, public_gallery_status } = req.body;
    const nextGalleryStatus = public_gallery_status === "private" ? "private" : "public";

    if (!review_id) {
      return res.status(400).json({
        ok: false,
        error: "Missing review_id"
      });
    }

    let secure;try{secure = await reviewSecureSubmission(pool,review_id,'approve',{publish:req.body.public_gallery_status==='public',reason:typeof req.body.rejected_reason==='string'?req.body.rejected_reason.slice(0,1000):null});}catch{return res.status(503).json({ok:false,error:'Review could not complete. Refresh the queue before retrying.'});}
    if(secure)return res.json(secure);
    const result = await pool.query(
      `
      UPDATE photo_uploads_review
      SET
      verification_status = 'approved',
      review_status = 'approved',
      public_gallery_status = CASE
      WHEN upload_type = 'question_to_tutor' OR lesson_key = 'tutor_question' THEN 'private'
      ELSE $3
      END,
      is_visible_in_gallery = CASE
      WHEN upload_type = 'question_to_tutor' OR lesson_key = 'tutor_question' THEN false
      ELSE $3 = 'public'
      END,
      reviewed_at_utc = NOW(),
      approved_at = NOW(),
      reviewed_by = $2,
      points_awarded = CASE
      WHEN academy_student_id IS NOT NULL
      AND upload_type IS DISTINCT FROM 'question_to_tutor' AND lesson_key IS DISTINCT FROM 'tutor_question'
      AND $3 = 'public'
      THEN 1
      ELSE 0
      END
      WHERE id = $1 AND portal_submission_id IS NULL
      RETURNING
        id,
        category,
        upload_context,
        upload_type,
        uploader_name,
        uploader_email,
        academy_student_id,
        academy_track,
        academy_cohort,
        course_key,
        verification_status,
        public_gallery_status,
        cropped_file_url
      `,
      [review_id, reviewed_by || "eamonn", nextGalleryStatus]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        ok: false,
        error: "Upload not found"
      });
    }

    const upload = result.rows[0];

    await syncApprovedUploadPoint(upload);

    if (upload.public_gallery_status === "public") {
      await notifyApproval(upload);
    }

    res.json({
      ok: true,
      upload
    });

  } catch (err) {
    console.error("academy-approve-upload error:", err);
    res.status(500).json({
      ok: false,
      error: err.message
    });
  }
});
app.get('/api/academy-secure-file/:id',async(req,res)=>{
 if(!requireAdmin(req,res))return;
 try{const file=await reviewerFile(pool,req.params.id);res.set({'Cache-Control':'no-store','Content-Type':file.type||'application/octet-stream','Content-Disposition':file.disposition||'attachment','X-Content-Type-Options':'nosniff','Content-Security-Policy':'sandbox'}).send(file.bytes);}
 catch(e){res.status(e.status||503).json({ok:false,error:'File unavailable.'});}
});
app.get("/api/academy-moderation-queue", async (req, res) => {
  if (!requireAdmin(req, res)) return;

  try {
    const status = String(req.query.status || "pending").trim();
    const requestedCourse = String(req.query.course_key || "all").trim();

    const values = [];
    const conditions = [
      "p.upload_type IS DISTINCT FROM 'question_to_tutor'",
      "p.lesson_key IS DISTINCT FROM 'tutor_question'"
    ];

    if (status !== "all") {
      values.push(status);
      conditions.push(`verification_status = $${values.length}`);
    }

    if (requestedCourse !== "all") {
      values.push(normalizeCourseKey(requestedCourse));
      conditions.push(`COALESCE(p.course_key, '${DEFAULT_ACADEMY_COURSE}') = $${values.length}`);
    }

    const whereClause = conditions.length
      ? `WHERE ${conditions.join(" AND ")}`
      : "";

    const query = `
      SELECT
        p.id,
        p.category,
        p.upload_context,
        p.uploader_name,
        p.uploader_email,
        p.academy_student_id,
        p.academy_track,
        p.academy_cohort,
        COALESCE(p.course_key, '${DEFAULT_ACADEMY_COURSE}') AS course_key,
        p.interest_area,
        p.lesson_key,
        p.submission_section,
        (p.portal_submission_id IS NOT NULL) AS secure_submission,
        (p.private_file_key IS NOT NULL) AS has_private_file,
        p.consent_given,
        p.upload_type,
        p.file_type,
        p.cropped_file_url,
        p.original_file_url,
        p.verification_status,
        p.review_status,
        p.public_gallery_status,
        p.is_visible_in_gallery,
        p.points_awarded,
        p.created_at_utc,
        p.student_confirmed_at,
        p.reviewed_at_utc,
        p.reviewed_by,
        p.caption,
        p.ai_description,
        p.ai_feedback,
        COALESCE(existing_onboarding.approved_count, 0)::int AS existing_approved_onboarding_count,
        existing_onboarding.latest_approved_onboarding_id
      FROM photo_uploads_review p
      LEFT JOIN LATERAL (
        SELECT
          COUNT(*)::int AS approved_count,
          MAX(id) AS latest_approved_onboarding_id
        FROM photo_uploads_review approved
        WHERE approved.academy_student_id = p.academy_student_id
          AND approved.id <> p.id
          AND approved.category = 'academy_onboarding'
          AND approved.verification_status = 'approved'
          AND approved.public_gallery_status = 'public'
      ) existing_onboarding ON p.academy_student_id IS NOT NULL
      ${whereClause}
      ORDER BY
        p.student_confirmed_at DESC NULLS LAST,
        p.created_at_utc DESC
      LIMIT 300;
    `;

    const result = await pool.query(query, values);

    res.json({
      ok: true,
      uploads: result.rows.map(upload => ({ ...upload, submission_section_label: submissionSectionLabel(upload.submission_section) }))
    });

  } catch (err) {
    console.error("academy-moderation-queue error:", err);
    res.status(500).json({
      ok: false,
      error: err.message
    });
  }
});
app.post("/api/academy-reject-upload", async (req, res) => {
  if (!requireAdmin(req, res)) return;

  try {
    const { review_id, reviewed_by, rejected_reason } = req.body;
    if (!review_id) {
      return res.status(400).json({
        ok: false,
        error: "Missing review_id"
      });
    }

    let secure;try{secure = await reviewSecureSubmission(pool,review_id,'reject',{publish:req.body.public_gallery_status==='public',reason:typeof req.body.rejected_reason==='string'?req.body.rejected_reason.slice(0,1000):null});}catch{return res.status(503).json({ok:false,error:'Review could not complete. Refresh the queue before retrying.'});}
    if(secure)return res.json(secure);
    const result = await pool.query(
      `
      UPDATE photo_uploads_review
SET
  verification_status = 'rejected',
  review_status = 'rejected',
  public_gallery_status = 'hidden',
  is_visible_in_gallery = false,
  points_awarded = 0,
  reviewed_at_utc = NOW(),
  reviewed_by = $2,
  rejected_reason = $3
WHERE id = $1 AND portal_submission_id IS NULL
RETURNING
  id,
  academy_student_id,
  verification_status,
  review_status,
  public_gallery_status
      `,
      [
      review_id,
      reviewed_by || "eamonn",
      rejected_reason || null
      ]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        ok: false,
        error: "Upload not found"
      });
    }

    await syncApprovedUploadPoint(result.rows[0]);

    res.json({
      ok: true,
      upload: result.rows[0]
    });

  } catch (err) {
    console.error("academy-reject-upload error:", err);
    res.status(500).json({
      ok: false,
      error: err.message
    });
  }
});
app.post("/api/academy-hide-upload", async (req, res) => {
  if (!requireAdmin(req, res)) return;

  try {
    const { review_id, reviewed_by, rejected_reason } = req.body;

    if (!review_id) {
      return res.status(400).json({
        ok: false,
        error: "Missing review_id"
      });
    }

    let secure;try{secure = await reviewSecureSubmission(pool,review_id,'hide',{publish:req.body.public_gallery_status==='public',reason:typeof req.body.rejected_reason==='string'?req.body.rejected_reason.slice(0,1000):null});}catch{return res.status(503).json({ok:false,error:'Review could not complete. Refresh the queue before retrying.'});}
    if(secure)return res.json(secure);
    const result = await pool.query(
      `
      UPDATE photo_uploads_review
      SET
        public_gallery_status = 'hidden',
        is_visible_in_gallery = false,
        points_awarded = 0,
        reviewed_at_utc = NOW(),
        reviewed_by = $2,
        rejected_reason = COALESCE($3, rejected_reason)
      WHERE id = $1 AND portal_submission_id IS NULL
      RETURNING
        id,
        academy_student_id,
        verification_status,
        public_gallery_status
      `,
      [review_id, reviewed_by || "eamonn", rejected_reason || null]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        ok: false,
        error: "Upload not found"
      });
    }

    await syncApprovedUploadPoint(result.rows[0]);

    res.json({
      ok: true,
      upload: result.rows[0]
    });
  } catch (err) {
    console.error("academy-hide-upload error:", err);
    res.status(500).json({
      ok: false,
      error: err.message
    });
  }
});
app.get("/api/student-profile/:id", async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const studentId = Number(req.params.id);
    const courseKey = normalizeCourseKey(req.query.course_key);

    if (!Number.isFinite(studentId)) {
      return res.status(400).json({
        ok: false,
        error: "Invalid student id"
      });
    }

    const portalIdentity = await pool.query('SELECT 1 FROM academy_portal_accounts WHERE academy_student_id=$1',[studentId]);
    if(portalIdentity.rows.length)return res.status(404).json({ok:false,error:'Use the Academy portal profile.'});
    const studentResult = await pool.query(
      `
      SELECT
        s.id,
        s.full_name,
        s.track,
        s.cohort,
        s.status,
        COALESCE(SUM(p.points_awarded) FILTER (
          WHERE COALESCE(p.course_key, '${DEFAULT_ACADEMY_COURSE}') = $2
        ), 0)::int AS total_points
      FROM academy_students s
      LEFT JOIN photo_uploads_review p
        ON p.academy_student_id = s.id
       AND p.review_status = 'approved'
      WHERE s.id = $1
        AND EXISTS (SELECT 1 FROM photo_uploads_review visible WHERE visible.academy_student_id=s.id
          AND visible.consent_given=true AND visible.public_gallery_status='public'
          AND visible.review_status='approved' AND visible.portal_submission_id IS NULL)
      GROUP BY s.id
      LIMIT 1
      `,
      [studentId, courseKey]
    );

    if (!studentResult.rows.length) {
      return res.status(404).json({
        ok: false,
        error: "Student not found"
      });
    }

    const uploadsResult = await pool.query(
      `
      SELECT
        id,
        COALESCE(course_key, '${DEFAULT_ACADEMY_COURSE}') AS course_key,
        lesson_key,
        submission_section,
        interest_area,
        upload_type,
        file_type,
        cropped_file_url,
        original_file_url,
        ai_description,
        points_awarded,
        approved_at,
        created_at_utc
      FROM photo_uploads_review
      WHERE academy_student_id = $1
        AND COALESCE(course_key, '${DEFAULT_ACADEMY_COURSE}') = $2
        AND review_status = 'approved'
        AND is_visible_in_gallery = true
        AND public_gallery_status = 'public'
        AND portal_submission_id IS NULL
        AND consent_given = true
        AND upload_type IS DISTINCT FROM 'question_to_tutor'
        AND lesson_key IS DISTINCT FROM 'tutor_question'
      ORDER BY approved_at DESC NULLS LAST, created_at_utc DESC
      `,
      [studentId, courseKey]
    );

    const pointEventsResult = await pool.query(
      `
      SELECT event_key, event_label, points, source_id
      FROM academy_point_events
      WHERE academy_student_id = $1
        AND COALESCE(metadata->>'course_key', '${DEFAULT_ACADEMY_COURSE}') = $2
      ORDER BY source_id DESC NULLS LAST
      `,
      [studentId, courseKey]
    );

    const course = ACADEMY_COURSES[courseKey];
    const approvedLessonKeys = [...new Set(uploadsResult.rows.map(row => row.lesson_key).filter(Boolean))];
    const requiredLessonKeys = course.requiredLessons;

    return res.json({
      ok: true,
      student: studentResult.rows[0],
      course: { course_key: courseKey, name: course.name },
      progress: {
        approved_lesson_keys: approvedLessonKeys,
        approved_lessons: approvedLessonKeys.filter(key => requiredLessonKeys.includes(key)).length,
        required_lessons: requiredLessonKeys.length
      },
      uploads: uploadsResult.rows.map(upload => ({ ...upload, submission_section_label: submissionSectionLabel(upload.submission_section) })),
      point_events: pointEventsResult.rows
    });

  } catch (err) {
    console.error("student-profile failed");
    return res.status(500).json({
      ok: false,
      error: "Profile unavailable"
    });
  }
});

// =====================================================
// 404 guard
// =====================================================

app.use("/api", (_req, res) => {
  res.status(404).json({
    error: "not found"
  });
});

// =====================================================
// static frontend
// =====================================================

const feDir = path.join(__dirname, "frontend", "en");

app.use(express.static(feDir));

app.get("/map", (_req, res) => {
  res.sendFile(path.join(feDir, "index.html"));
});

// =====================================================
// start server
// =====================================================

app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
});
