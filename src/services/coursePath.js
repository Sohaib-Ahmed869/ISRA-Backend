// Where a university course's page lives when the editor gives no address: under its level.
const LEVEL_PATHS = [
  [/^post/i, '/study/postgraduate-courses'],
  [/^research/i, '/study/research-degrees'],
  [/^under/i, '/study/undergraduate-courses'],
];

function defaultPagePath(course) {
  if (course.kind !== 'university' || !course.slug) return '';
  const parent = LEVEL_PATHS.find(([test]) => test.test(course.level || ''))?.[1];
  return `${parent || '/study/find-a-course'}/${course.slug}`;
}

module.exports = { defaultPagePath };
