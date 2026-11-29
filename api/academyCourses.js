// Editorial URLs are validated without fetching external services.
export function contentUrl(value, hosts) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !hosts.includes(url.hostname)) {
    throw new Error('Unsupported Academy content URL');
  }
  return value; // Keep owner-supplied URLs exact, including query strings.
}

export function youtubeVideo(url) {
  contentUrl(url, ['youtube.com', 'www.youtube.com', 'youtu.be']);
  const parsed = new URL(url);
  const id = parsed.hostname === 'youtu.be' ? parsed.pathname.slice(1)
    : parsed.pathname === '/watch' ? parsed.searchParams.get('v')
    : parsed.pathname.startsWith('/shorts/') ? parsed.pathname.slice(8) : null;
  if (!/^[A-Za-z0-9_-]{11}$/.test(id || '')) throw new Error('Invalid YouTube video ID');
  return { provider: 'youtube', url, id };
}

function teachingContent(sourceUrl, videoUrl, instructions = {}) {
  return {
    sourceUrl: contentUrl(sourceUrl, ['www.ketso.nl', 'youtube.com', 'www.youtube.com', 'youtu.be']),
    video: youtubeVideo(videoUrl),
    ...(instructions.quizUrl ? { quizUrl: contentUrl(instructions.quizUrl, ['wayground.com']) } : {}),
    ...(instructions.practical ? { practical: instructions.practical } : {}),
    ...(instructions.reflection ? { reflection: instructions.reflection } : {})
  };
}

export const DEFAULT_ACADEMY_COURSE = "online_tree_planting";

export const DONOR_REPORT_SUBMISSION_SECTIONS = Object.freeze({
  onboarding: "Onboarding",
  cover_page: "Part 1: Cover page",
  results: "Part 2: Results",
  impact: "Part 3: Impact",
  conclusions: "Part 4: Conclusions",
  finances: "Part 5: Finances"
});

export const ACADEMY_COURSES = Object.freeze({
  online_tree_planting: {
    name: "Online tree planting",
    requiredLessons: [
      "lesson_1_child_protection", "lesson_2_climate_change", "lesson_3_tree_health",
      "lesson_4_tree_planting", "lesson_5_carbon_dioxide_increase",
      "lesson_6_soil_condition", "lesson_7_mulching", "lesson_8_erosion_control"
    ],
    // Owner mappings: 29 November 2026. Unknown teaching fields are omitted.
    content: {
      lessons: {
        lesson_1_child_protection: teachingContent('https://www.ketso.nl/copy-of-lesson-5-composting-3', 'https://www.youtube.com/watch?v=Qgco_gvbWH4'),
        // Shared video with CO2 is intentional owner input, pending editorial review.
        lesson_2_climate_change: teachingContent('https://www.ketso.nl/copy-of-lesson-5-composting-2', 'https://www.youtube.com/shorts/wRKVO4kCNkM'),
        lesson_3_tree_health: teachingContent('https://www.ketso.nl/copy-of-lesson-5-composting-1', 'https://www.youtube.com/watch?v=TEkXGsmbGX8', {
          quizUrl: 'https://wayground.com/join?gc=32399345',
          practical: 'Observe a healthy or stressed tree. Use a photo or short video, or a drawing or written observation if no tree is nearby.',
          reflection: 'Describe the signs you observed, whether the tree is healthy or stressed, possible causes and the first action you would take.'
        }),
        lesson_4_tree_planting: teachingContent('https://www.ketso.nl/copy-of-lesson-5-composting', 'https://www.youtube.com/watch?v=0uiQlHZ3gjo'),
        lesson_5_carbon_dioxide_increase: teachingContent('https://youtube.com/shorts/wRKVO4kCNkM', 'https://youtube.com/shorts/wRKVO4kCNkM'),
        lesson_6_soil_condition: teachingContent('https://www.ketso.nl/copy-of-lesson-1-child-protection', 'https://youtu.be/E7zkhbzlCPk?si=POJyzSjeVss0gpCG'),
        lesson_7_mulching: teachingContent('https://www.ketso.nl/copy-of-lesson-1-child-protection-1', 'https://youtu.be/KfcUHsqeYb0'),
        lesson_8_erosion_control: teachingContent('https://www.ketso.nl/copy-of-lesson-1-child-protection-2', 'https://youtu.be/H6DFbBXP55M', {
          quizUrl: 'https://wayground.com/join?gc=11792841',
          practical: 'Optional online practical: observe soil at risk or a protection method. Use a photo, short video, drawing or note. Avoid dangerous rain, gullies and roads.',
          reflection: 'Explain erosion, soil risk and a protection method that would be useful locally.'
        })
      },
      // Resources are not accepted lesson keys and cannot award completion or points.
      resources: [
        { id: 'welcome', title: 'Welcome', kind: 'introductory', ...teachingContent('https://youtu.be/lxRHuofuU0c?si=2BZIaaohEJIjUwU6', 'https://youtu.be/lxRHuofuU0c?si=2BZIaaohEJIjUwU6') },
        { id: 'composting', title: 'Composting', kind: 'supplementary', ...teachingContent('https://www.ketso.nl/general-1', 'https://youtu.be/8APyJO5-sMY?si=gUPu4f82sRT3K54w') }
      ]
    },
    lessons: {
      onboarding: "Onboarding",
      lesson_1_child_protection: "Lesson 1: Child Protection",
      lesson_1_climate_change: "Lesson 1: Climate Change",
      lesson_2_climate_change: "Lesson 2: Climate Change",
      lesson_2_tree_health: "Lesson 2: Tree Health",
      lesson_3_tree_health: "Lesson 3: Tree Health",
      lesson_3_tree_planting: "Lesson 3: Tree Planting",
      lesson_4_tree_planting: "Lesson 4: Tree Planting",
      lesson_4_co2_increase: "Lesson 4: Carbon Dioxide Increase",
      lesson_5_carbon_dioxide_increase: "Lesson 5: Carbon Dioxide Increase",
      lesson_6_soil_condition: "Lesson 6: Soil Condition",
      lesson_7_mulching: "Lesson 7: Mulching",
      lesson_8_erosion_control: "Lesson 8: Erosion Control",
      tutor_question: "Question to the tutor",
      evaluation: "Evaluation"
    }
  },
  arboriculture_1: {
    name: "Arboriculture I",
    requiredLessons: [
      "arb1_module_1_tree_biology", "arb1_module_2_tree_identification",
      "arb1_basic_chemistry_plant_growth", "arb1_tree_physiology",
      "arb1_module_3_soil_and_roots", "arb1_module_4_tree_selection",
      "arb1_module_5_tree_planting", "arb1_module_6_tree_care",
      "arb1_module_7_tree_health", "arb1_module_8_pruning"
    ],
    lessons: {
      onboarding: "Onboarding",
      arb1_module_1_tree_biology: "Module 1: Introduction to Arboriculture",
      arb1_module_2_tree_identification: "Module 2: Observing trees",
      arb1_basic_chemistry_plant_growth: "Module 3: Basic chemistry for plant growth",
      arb1_tree_physiology: "Module 4: Tree physiology",
      arb1_module_3_soil_and_roots: "Module 5: Soil and roots",
      arb1_module_4_tree_selection: "Module 6: Choosing the right tree",
      arb1_module_5_tree_planting: "Module 7: Tree planting",
      arb1_module_6_tree_care: "Module 8: Young tree care",
      arb1_module_7_tree_health: "Module 9: Tree health assessment",
      arb1_module_8_pruning: "Module 10: Basic pruning",
      tutor_question: "Question to the tutor",
      evaluation: "Evaluation"
    }
  },
  donor_investor_funding: {
    name: "Communicate effectively with donors and investors",
    requiredLessons: [
      "donor_module_1_report_writing", "donor_module_2_proposal_writing",
      "donor_module_3_business_plan", "donor_module_4_income_generation_fundraising"
    ],
    lessons: {
      onboarding: "Onboarding",
      donor_module_1_report_writing: "Module 1: Report writing",
      donor_module_2_proposal_writing: "Module 2: Proposal writing",
      donor_module_3_business_plan: "Module 3: Writing a business plan",
      donor_module_4_income_generation_fundraising: "Module 4: Income generating and fundraising"
    }
  }
});

export function normalizeCourseKey(value) {
  const key = String(value || "").trim().toLowerCase();
  return ACADEMY_COURSES[key] ? key : DEFAULT_ACADEMY_COURSE;
}

export function isKnownCourse(value) {
  return Boolean(ACADEMY_COURSES[String(value || "").trim().toLowerCase()]);
}

export function isKnownLesson(courseKey, lessonKey) {
  if (!lessonKey) return false;
  return Boolean(ACADEMY_COURSES[normalizeCourseKey(courseKey)]?.lessons?.[lessonKey]);
}

export function courseName(courseKey) {
  return ACADEMY_COURSES[normalizeCourseKey(courseKey)].name;
}

export function lessonName(courseKey, lessonKey) {
  return ACADEMY_COURSES[normalizeCourseKey(courseKey)].lessons[lessonKey] || lessonKey || "Not selected";
}

export function submissionSectionLabel(submissionSection) {
  return DONOR_REPORT_SUBMISSION_SECTIONS[submissionSection] || null;
}

// Explicit public projection: future internal registry fields must not leak to this API.
function publicTeachingContent(item) {
  return {
    sourceUrl: item.sourceUrl,
    video: { provider: item.video.provider, url: item.video.url, id: item.video.id },
    ...(item.quizUrl ? { quizUrl: item.quizUrl } : {}),
    ...(item.practical ? { practical: item.practical } : {}),
    ...(item.reflection ? { reflection: item.reflection } : {})
  };
}

export function publicAcademyCourses() {
  return Object.fromEntries(Object.entries(ACADEMY_COURSES).map(([key, course]) => [key, {
    name: course.name,
    requiredLessons: [...course.requiredLessons],
    lessons: { ...course.lessons },
    ...(course.content ? { content: {
      lessons: Object.fromEntries(course.requiredLessons.filter(id => course.content.lessons[id])
        .map(id => [id, publicTeachingContent(course.content.lessons[id])])),
      resources: course.content.resources.map(item => ({
        id: item.id, title: item.title, kind: item.kind, ...publicTeachingContent(item)
      }))
    } } : {})
  }]));
}
