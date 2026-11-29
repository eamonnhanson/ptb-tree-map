import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ACADEMY_COURSES, publicAcademyCourses, youtubeVideo, contentUrl, isKnownLesson } from '../api/academyCourses.js';
const key = 'online_tree_planting';
const required = ['lesson_1_child_protection', 'lesson_2_climate_change', 'lesson_3_tree_health', 'lesson_4_tree_planting', 'lesson_5_carbon_dioxide_increase', 'lesson_6_soil_condition', 'lesson_7_mulching', 'lesson_8_erosion_control'];

test('eight required keys/order, legacy keys and other courses remain compatible', () => {
  const course = publicAcademyCourses()[key];
  assert.deepEqual(course.requiredLessons, required);
  for (const id of ['lesson_1_climate_change', 'lesson_2_tree_health', 'lesson_3_tree_planting', 'lesson_4_co2_increase']) {
    assert.ok(isKnownLesson(key, id)); assert.equal(course.content.lessons[id], undefined);
  }
  for (const id of ['arboriculture_1', 'donor_investor_funding']) {
    assert.deepEqual(publicAcademyCourses()[id], ACADEMY_COURSES[id]);
    assert.equal(publicAcademyCourses()[id].content, undefined);
  }
  for (const resource of course.content.resources) {
    assert.equal(isKnownLesson(key, resource.id), false);
    assert.equal(resource.lesson_key, undefined); assert.equal(resource.points, undefined);
  }
  assert.deepEqual(course.content.resources.map(x => [x.id, x.kind]), [['welcome', 'introductory'], ['composting', 'supplementary']]);
});

test('all ten exact owner video and source mappings, including intentional shared video', () => {
  const { lessons, resources } = publicAcademyCourses()[key].content;
  const expected = [
    ['https://www.ketso.nl/copy-of-lesson-5-composting-3', 'https://www.youtube.com/watch?v=Qgco_gvbWH4', 'Qgco_gvbWH4'],
    ['https://www.ketso.nl/copy-of-lesson-5-composting-2', 'https://www.youtube.com/shorts/wRKVO4kCNkM', 'wRKVO4kCNkM'],
    ['https://www.ketso.nl/copy-of-lesson-5-composting-1', 'https://www.youtube.com/watch?v=TEkXGsmbGX8', 'TEkXGsmbGX8'],
    ['https://www.ketso.nl/copy-of-lesson-5-composting', 'https://www.youtube.com/watch?v=0uiQlHZ3gjo', '0uiQlHZ3gjo'],
    ['https://youtube.com/shorts/wRKVO4kCNkM', 'https://youtube.com/shorts/wRKVO4kCNkM', 'wRKVO4kCNkM'],
    ['https://www.ketso.nl/copy-of-lesson-1-child-protection', 'https://youtu.be/E7zkhbzlCPk?si=POJyzSjeVss0gpCG', 'E7zkhbzlCPk'],
    ['https://www.ketso.nl/copy-of-lesson-1-child-protection-1', 'https://youtu.be/KfcUHsqeYb0', 'KfcUHsqeYb0'],
    ['https://www.ketso.nl/copy-of-lesson-1-child-protection-2', 'https://youtu.be/H6DFbBXP55M', 'H6DFbBXP55M'],
    ['https://youtu.be/lxRHuofuU0c?si=2BZIaaohEJIjUwU6', 'https://youtu.be/lxRHuofuU0c?si=2BZIaaohEJIjUwU6', 'lxRHuofuU0c'],
    ['https://www.ketso.nl/general-1', 'https://youtu.be/8APyJO5-sMY?si=gUPu4f82sRT3K54w', '8APyJO5-sMY']
  ];
  const items = [...required.map(id => lessons[id]), ...resources];
  assert.deepEqual(items.map(x => [x.sourceUrl, x.video.url, x.video.id]), expected);
  assert.equal(new Set(items.map(x => x.video.id)).size, 9);
  assert.deepEqual(items.filter(x => x.quizUrl).map(x => x.quizUrl), ['https://wayground.com/join?gc=32399345', 'https://wayground.com/join?gc=11792841']);
  assert.equal(items.filter(x => x.practical && x.reflection).length, 2);
});

test('URL validation rejects non-HTTPS, other providers, credentials and invalid video paths/IDs', () => {
  for (const url of ['http://youtu.be/TEkXGsmbGX8', 'https://youtu.be.evil.test/TEkXGsmbGX8', 'https://user:secret@youtu.be/TEkXGsmbGX8', 'https://youtu.be/short', 'https://youtube.com/embed/TEkXGsmbGX8', 'javascript:alert(1)', 'https://youtu.be/TEkXGsmbGX8/extra']) assert.throws(() => youtubeVideo(url));
  assert.throws(() => contentUrl('https://other.test/quiz', ['wayground.com']));
});

test('public endpoint projects only explicit content fields and keeps the old response envelope', () => {
  const course = ACADEMY_COURSES[key], item = course.content.lessons[required[0]];
  try {
    course.internal = 'private'; course.content.student = 'private'; item.token = 'private'; item.video.secret = 'private';
    const output = publicAcademyCourses();
    assert.doesNotMatch(JSON.stringify(output), /private|token|secret|internal|student/);
    assert.deepEqual(Object.keys(output[key]).sort(), ['content', 'lessons', 'name', 'requiredLessons']);
    assert.deepEqual(Object.keys(output[key].content.lessons[required[0]]).sort(), ['sourceUrl', 'video']);
  } finally { delete course.internal; delete course.content.student; delete item.token; delete item.video.secret; }
  const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /app.get\("\/api\/academy-courses",[\s\S]*?res.json\(\{ ok: true, default_course_key: DEFAULT_ACADEMY_COURSE, courses: publicAcademyCourses\(\) \}\)/);
});
