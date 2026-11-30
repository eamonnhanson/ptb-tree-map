import { securePublicCondition, publicSecureUpload } from './academySubmissions.js';
import { DEFAULT_ACADEMY_COURSE, normalizeCourseKey, submissionSectionLabel } from "./academyCourses.js";

export function createPhotoReviewGalleryHandler({ dbPool = null } = {}) {
  return async function getPhotoReviewGallery(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    if (!dbPool) {
      ({ pool: dbPool } = await import("./db.js"));
    }

    const category = normalize(req.query.category);
    const date_from = normalize(req.query.date_from);
    const date_to = normalize(req.query.date_to);
    const search = normalize(req.query.search);
    const anonymousOnboarding = req.query.anonymous_onboarding === "1";
    const uploadContext = normalize(req.query.upload_context);
    const requestedCourse = normalize(req.query.course_key);
    const studentUploads = req.query.student_uploads === "1";

    console.log("photo-review-gallery endpoint called");
    console.log("photo-review-gallery selected category:", category || "all");

    let conditions;

    if (anonymousOnboarding) {
      conditions = [
        "(verification_status = 'approved' OR review_status = 'approved')",
        "public_gallery_status = 'public'",
        "academy_student_id IS NULL",
        "COALESCE(NULLIF(TRIM(uploader_name), ''), NULLIF(TRIM(uploader_email), '')) IS NULL",
        `(
          category IN ('student_onboarding', 'academy_onboarding')
          OR upload_context = 'academy_onboarding'
          OR lesson_key = 'onboarding'
        )`
      ];
    } else if (studentUploads) {
      conditions = [
        "verification_status = 'approved'",
        "public_gallery_status = 'public'",
        "academy_student_id IS NOT NULL"
      ];
    } else if (uploadContext === "staff_upload") {
      conditions = [
        "public_gallery_status = 'public'",
        "academy_student_id IS NULL",
        "upload_context = 'staff_upload'",
        "(verification_status IN ('approved', 'not_required') OR review_status IN ('approved', 'not_required'))"
      ];
    } else {
      conditions = [
        "verification_status = 'approved'",
        "public_gallery_status = 'public'",
        "academy_student_id IS NULL",
        "(upload_context IN ('photo_review', 'legacy_photo_import', 'staff_upload') OR upload_context IS NULL)"
      ];
    }

    conditions.push(
      "upload_type IS DISTINCT FROM 'question_to_tutor'",
      "lesson_key IS DISTINCT FROM 'tutor_question'"
    );

    conditions.push(securePublicCondition);
    const values = [];

    if (category && category !== "all") {
      values.push(category);
      conditions.push(`category = $${values.length}`);
    }

    if (requestedCourse && requestedCourse !== "all") {
      values.push(normalizeCourseKey(requestedCourse));
      conditions.push(`COALESCE(course_key, '${DEFAULT_ACADEMY_COURSE}') = $${values.length}`);
    }

    if (date_from) {
      values.push(date_from);
      conditions.push(`created_at_utc >= $${values.length}::date`);
    }

    if (date_to) {
      values.push(date_to);
      conditions.push(`created_at_utc < ($${values.length}::date + interval '1 day')`);
    }

    if (search) {
      values.push(`%${search}%`);
      conditions.push(`(
        category ILIKE $${values.length}
        OR linked_entity_name ILIKE $${values.length}
        OR uploader_name ILIKE $${values.length}
        OR uploader_email ILIKE $${values.length}
        OR caption ILIKE $${values.length}
        OR ai_description ILIKE $${values.length}
        OR academy_track ILIKE $${values.length}
        OR academy_cohort ILIKE $${values.length}
        OR verification_status ILIKE $${values.length}
        OR public_gallery_status ILIKE $${values.length}
      )`);
    }

    const whereClause = conditions.length
      ? `WHERE ${conditions.join(" AND ")}`
      : "";

    const query = `
      SELECT
        id,
        (portal_submission_id IS NOT NULL) AS secure_submission,
        (private_file_key IS NOT NULL) AS has_private_file,
        category,
        linked_entity_type,
        linked_entity_name,
        cropped_file_url,
        original_file_url,
        original_file_size_bytes,
        cropped_file_size_bytes,
        mime_type,
        original_file_name,
        duration_seconds,
        ROUND(original_file_size_bytes / 1024.0, 1) AS original_kb,
        ROUND(cropped_file_size_bytes / 1024.0, 1) AS cropped_kb,
        review_status,
        verification_status,
        public_gallery_status,
        upload_context,
        academy_student_id,
        academy_track,
        academy_cohort,
        COALESCE(course_key, '${DEFAULT_ACADEMY_COURSE}') AS course_key,
        lesson_key,
        submission_section,
        uploader_name,
        uploader_email,
        staff_category,
        selected_category,
        uploaded_by,
        staff_id,
        staff_name,
        staff_created_at,
        uploader_role,
        file_type,
        file_extension,
        caption,
        ai_description,
        created_at_utc,
        reviewed_at_utc,
        reviewed_by,
        student_confirmed_at
      FROM photo_uploads_review
      ${whereClause}
      ORDER BY created_at_utc DESC NULLS LAST, id DESC
      LIMIT 300;
    `;

    console.log("photo-review-gallery SQL params:", values);
    const result = await dbPool.query(query, values);
    console.log("photo-review-gallery row count returned:", result.rowCount);

    return res.status(200).json({
      ok: true,
      photos: result.rows.map(photo => ({ ...publicSecureUpload(photo), submission_section_label: submissionSectionLabel(photo.submission_section) }))
    });

  } catch (err) {
    console.error("getPhotoReviewGallery error:", err);
    return res.status(500).json({
      ok: false,
      error: "Internal server error",
      details: err.message
    });
  }
  };
}

export default createPhotoReviewGalleryHandler();

function normalize(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}
