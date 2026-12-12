import { ACADEMY_COURSES, DEFAULT_ACADEMY_COURSE } from './academyCourses.js';

// Build both totals and explanations from the same owner-scoped review snapshot.
// Existing point awards are evidence, not a rule to recalculate or migrate here.
export function privateCourseProgress(rows, enrolments) {
  const grouped = new Map();
  const addCourse = key => {
    const courseKey = key ?? DEFAULT_ACADEMY_COURSE;
    if (!grouped.has(courseKey)) grouped.set(courseKey, []);
    return grouped.get(courseKey);
  };
  for (const enrolment of enrolments) addCourse(enrolment.course_key);
  for (const row of rows) addCourse(row.course_key).push(row);

  return [...grouped].map(([course_key, reviews]) => {
    // Unknown historical keys do not inherit another course's curriculum.
    const course = Object.hasOwn(ACADEMY_COURSES, course_key) ? ACADEMY_COURSES[course_key] : null;
    const required = course?.requiredLessons ?? [];
    const approved = reviews.filter(row => row.review_status === 'approved');
    const lessons = required.map(lesson_key => {
      const attempts = reviews.filter(row => row.lesson_key === lesson_key);
      const status = attempts.some(row => row.review_status === 'approved') ? 'approved'
        : attempts.some(row => ['pending', 'submitted_for_review'].includes(row.review_status) || row.verification_status === 'submitted_for_review') ? 'pending'
        : attempts.some(row => row.review_status === 'rejected') ? 'rejected' : 'not_submitted';
      return { lesson_key, name: course.lessons[lesson_key] || lesson_key, status };
    });
    const point_entries = approved.map(row => ({
      submission_id: String(row.id),
      lesson_key: row.lesson_key,
      lesson_name: course && Object.hasOwn(course.lessons, row.lesson_key) ? course.lessons[row.lesson_key] : row.lesson_key || 'Unspecified historical activity',
      points: Number(row.points_awarded ?? 0),
      awarded_at: row.awarded_at ?? null,
      required: required.includes(row.lesson_key)
    }));
    return {
      course_key,
      // Match the former count(DISTINCT lesson_key), which excludes NULL.
      approved_lessons: new Set(approved.map(row => row.lesson_key).filter(key => key != null)).size,
      points: point_entries.reduce((total, entry) => total + entry.points, 0),
      required_count: course ? required.length : null,
      approved_required: course ? lessons.filter(lesson => lesson.status === 'approved').length : null,
      lessons,
      point_entries
    };
  });
}
