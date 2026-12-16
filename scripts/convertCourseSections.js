// One-off (ISRA-130, 15 Dec 2026): turns the course page sections written as one rich text box
// into sections with a label, heading, intro, picture and parts, each part in the Figma design
// its words are drawn with (Undergraduate Certificate 2390:9803, Pathway 2951:12955, Graduate
// Diplomas 2950:12259 and 2943:11086). No wording is added or lost: the parts hold the same text.
// The key dates table, whose rows had come apart from it, is put back together.
//
//   node scripts/convertCourseSections.js            rewrites scripts/seed/courses.json
//   node scripts/convertCourseSections.js --push     also saves the converted sections through
//                                                    the admin API of API_URL (default the local
//                                                    dev:memory stack)
//   node scripts/convertCourseSections.js --push --live   to the live backend: asks for its
//                                                    address, the admin email and the password
//   ... --only <course-slug>                         only that course (to check one first)
//
// Environment (read at run time only, never stored): API_URL, PUSH_EMAIL, PUSH_PASSWORD, as for
// scripts/pushPages.js.
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const SEED = path.join(__dirname, 'seed', 'courses.json');

// The pictures drawn in Figma beside a section's heading and in the Scholarships card.
const SECTION_PICTURE = '/media/f/12d3e1d8e8121cac.webp';
const SCHOLARSHIPS_PICTURE = '/media/f/60e1034638c47e84.webp';

const RPL = '/study/applying-to-study/recognition-of-prior-learning';

/**
 * Each course's sections by name: the label drawn over the heading, a picture beside it, and the
 * designs of what follows the heading and intro, in order. Links are the ones the Figma pages had
 * on the website before courses came from the CMS.
 */
const RECIPES = {
  'undergraduate-certificate-in-islamic-studies': {
    Overview: { label: 'Why this course', image: SECTION_PICTURE, parts: ['features'] },
    'Course structure': { label: 'What you will study', parts: ['table', 'accordion'] },
    'Study experience': { label: 'How study works', parts: ['steps', 'people'] },
    'Careers and outcome': { label: 'Where it leads', parts: ['cards', 'quote'] },
    'Entry requirements': {
      label: 'Before you apply',
      parts: [
        { design: 'accordion', count: 3 },
        {
          design: 'text',
          buttons: [
            { label: 'Check your eligibility for credit', url: RPL },
            { label: 'Recognition of prior learning', url: RPL },
          ],
        },
      ],
    },
    'Fees and scholarships': {
      label: 'What it costs',
      parts: [
        { design: 'accordion', count: 2 },
        {
          design: 'card',
          image: SCHOLARSHIPS_PICTURE,
          buttons: [{ label: 'Explore Scholarships', url: '/study/applying-to-study' }],
        },
      ],
    },
    'How to apply': {
      label: 'Begin here',
      parts: [
        'dates',
        {
          design: 'steps',
          buttons: [
            { label: 'Apply Now', url: '/study/applying-to-study/how-to-apply' },
            { label: 'Talk to Student Support', url: '/contact' },
          ],
        },
      ],
    },
  },
  'bachelor-of-islamic-studies-pathway': {
    'Pathway overview': { image: SECTION_PICTURE, parts: [] },
    'Study stages': { parts: ['steps'] },
    'Professional recognition': { parts: [] },
    'Potential contribution': { parts: ['features'] },
    'Study duration': { parts: ['cards'] },
  },
  'graduate-diploma-of-classical-arabic': {
    'Reasons to study': { image: SECTION_PICTURE, parts: [] },
    'Core subjects': { parts: ['table'] },
    'Learning experience': { parts: [] },
    'Study calendar': {
      parts: [
        { design: 'steps', caption: 'text-first' },
        {
          design: 'buttons',
          buttons: [{ label: 'View current course information', url: '/study/applying-to-study' }],
        },
      ],
    },
    'Further study': {
      label: 'Further study and credit',
      parts: [
        {
          design: 'buttons',
          buttons: [
            { label: 'Explore the Master of Classical Arabic', url: '/study/postgraduate-courses' },
            { label: 'Ask about prior learning', url: RPL },
          ],
        },
      ],
    },
    'Practical information': {
      parts: [
        {
          design: 'buttons',
          buttons: [
            {
              label: 'View entry requirements and fees',
              url: '/study/applying-to-study/careers-and-requirements',
            },
          ],
        },
      ],
    },
  },
  'graduate-diploma-of-islamic-studies': {
    'Reasons to study': { image: SECTION_PICTURE, parts: [] },
    'Core subjects': { parts: ['table'] },
    'Restricted electives': { parts: ['table'] },
    'Learning experience': { parts: [] },
    'Study calendar': {
      parts: [
        { design: 'steps', caption: 'text-first' },
        {
          design: 'buttons',
          buttons: [{ label: 'View current course information', url: '/study/applying-to-study' }],
        },
      ],
    },
    'Practical information': {
      parts: [
        {
          design: 'buttons',
          buttons: [
            {
              label: 'View entry requirements and fees',
              url: '/study/applying-to-study/careers-and-requirements',
            },
            { label: 'Ask a course question', url: '/contact' },
          ],
        },
      ],
    },
    'Further study': {
      parts: [
        {
          design: 'buttons',
          buttons: [
            { label: 'Explore the Master of Islamic Studies', url: '/study/postgraduate-courses' },
          ],
        },
      ],
    },
  },
};

const plain = (html) =>
  String(html ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .trim();

/** The top level blocks of a section's rich text: h2, h3, p, table, lists; a bold number alone is a step number. */
function blocks(html) {
  return [...String(html).matchAll(/<(h2|h3|p|table|ul|ol)\b[^>]*>[\s\S]*?<\/\1>/gi)].map(
    (match) => {
      const tag = match[1].toLowerCase();
      const isNumber =
        tag === 'p' && /^<p>\s*<strong>\s*\d{1,2}\s*<\/strong>\s*<\/p>$/i.test(match[0]);
      return { tag: isNumber ? 'num' : tag, html: match[0], text: plain(match[0]) };
    },
  );
}

/** Reads blocks in order: what each design takes from the section's text. */
class Reader {
  constructor(list) {
    this.list = list;
    this.at = 0;
  }
  peek(offset = 0) {
    return this.list[this.at + offset];
  }
  next() {
    return this.list[this.at++];
  }
  is(tag, offset = 0) {
    return this.peek(offset)?.tag === tag;
  }
  /** Headings each with the paragraph under it, while the next block is a heading (at most `count`). */
  pairs(count = Infinity) {
    const items = [];
    while (this.is('h3') && items.length < count) {
      const title = this.next().text;
      const text = this.is('p') ? this.next().html : '';
      items.push({ title, text, image: '' });
    }
    return items;
  }
  /** Paragraphs and lists up to the next heading, table or step. */
  paragraphs() {
    let html = '';
    while (this.is('p') || this.is('ul') || this.is('ol')) html += this.next().html;
    return html;
  }
}

/** The key dates table with its rows put back: each row was written as a heading and four lines. */
function datesTable(table, reader) {
  const header = [...table.matchAll(/<th(?:\s[^>]*)?>([\s\S]*?)<\/th>/gi)].map((cell) => cell[1]);
  const rows = [];
  while (reader.is('h3') && [1, 2, 3, 4].every((n) => reader.is('p', n))) {
    const intake = reader.next().text;
    const [year, ...dates] = [1, 2, 3, 4].map(() => reader.next().text);
    rows.push([`${intake}<br>${year}`, ...dates]);
  }
  if (!rows.length) return table;
  const cells = (row, tag) => row.map((cell) => `<${tag}>${cell}</${tag}>`).join('');
  return `<table><thead><tr>${cells(header, 'th')}</tr></thead><tbody>${rows
    .map((row) => `<tr>${cells(row, 'td')}</tr>`)
    .join('')}</tbody></table>`;
}

const emptyPart = (design) => ({
  design,
  heading: '',
  text: '',
  image: '',
  caption: '',
  items: [],
  buttons: [],
});

/** One part in its design, taking its words from the reader. */
function takePart(spec, reader) {
  const { design, count, ...given } = typeof spec === 'string' ? { design: spec } : spec;
  const part = { ...emptyPart(design), ...given };
  switch (design) {
    case 'features':
    case 'cards':
    case 'accordion':
      part.items = reader.pairs(count);
      break;
    case 'table':
      if (reader.is('table')) part.text = reader.next().html;
      break;
    case 'dates':
      if (reader.is('h3')) part.heading = reader.next().text;
      part.text = reader.paragraphs();
      if (reader.is('table')) part.text += datesTable(reader.next().html, reader);
      break;
    case 'steps': {
      if (reader.is('h3') && reader.is('num', 1)) part.heading = reader.next().text;
      while (reader.is('num')) {
        reader.next();
        const lines = [];
        while (lines.length < 2 && (reader.is('h3') || reader.is('p'))) lines.push(reader.next());
        // The heading is the step's title, the other line its text, in either order.
        const title = lines.find((line) => line.tag === 'h3') ?? lines[0];
        const text = lines.find((line) => line !== title);
        part.items.push({ title: title?.text ?? '', text: text?.text ?? '', image: '' });
      }
      break;
    }
    case 'people':
      if (reader.is('h3')) part.heading = reader.next().text;
      part.text = reader.paragraphs();
      // A person's role is one plain line.
      part.items = reader.pairs().map((item) => ({ ...item, text: plain(item.text) }));
      break;
    case 'quote':
      part.text = reader.paragraphs();
      if (reader.is('h3')) part.heading = reader.next().text;
      if (reader.is('p')) part.caption = reader.next().text;
      break;
    case 'card':
    case 'text':
      if (reader.is('h3')) part.heading = reader.next().text;
      part.text = reader.paragraphs();
      break;
    default:
      break;
  }
  return part;
}

/** A section in parts, or the section as it was when its course has no recipe for it. */
function convertSection(section, recipe) {
  if (!recipe || section.parts?.length || !section.body) return section;
  const reader = new Reader(blocks(section.body));
  const heading = reader.is('h2') ? reader.next().text : '';
  const intro = reader.paragraphs();
  const parts = recipe.parts.map((spec) => takePart(spec, reader));
  // Anything the recipe did not take stays as rich text after the parts, so nothing is lost.
  const rest = reader.list
    .slice(reader.at)
    .map((block) => block.html)
    .join('');
  return {
    title: section.title,
    label: recipe.label ?? '',
    heading,
    intro,
    image: recipe.image ?? '',
    parts,
    body: rest,
  };
}

function convertCourse(course) {
  const recipes = RECIPES[course.slug];
  if (!recipes || !course.sections?.length) return course;
  return {
    ...course,
    sections: course.sections.map((section) => convertSection(section, recipes[section.title])),
  };
}

// --- Pushing to a running backend ----------------------------------------------------------

const LIVE = process.argv.includes('--live');
let API_URL = (process.env.API_URL || 'http://localhost:4100').replace(/\/+$/, '');
const isLocalUrl = (url) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url);
let EMAIL = process.env.PUSH_EMAIL || (isLocalUrl(API_URL) && !LIVE ? 'admin@isra.local' : '');
let PASSWORD =
  process.env.PUSH_PASSWORD || (isLocalUrl(API_URL) && !LIVE ? 'isra-local-admin' : '');
let token = '';

function ask(question, hidden = false) {
  const reader = readline.createInterface({ input: process.stdin, output: process.stdout });
  const write = reader._writeToOutput.bind(reader);
  let typing = false;
  reader._writeToOutput = (text) => write(hidden && typing ? '' : text);
  return new Promise((resolve) => {
    reader.question(question, (answer) => {
      reader.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
    typing = true;
  });
}

async function api(method, route, body) {
  const response = await fetch(`${API_URL}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`${method} ${route} failed (${response.status}): ${payload.error || ''}`);
  }
  return payload;
}

/** Saves the converted sections of each course that has a recipe, from the backend's own copy. */
async function push() {
  if (LIVE) {
    if (isLocalUrl(API_URL)) {
      API_URL = (await ask('Live backend address (from Render): ')).replace(/\/+$/, '');
    }
    if (!EMAIL) EMAIL = await ask('Live admin email: ');
    if (!PASSWORD) PASSWORD = await ask('Live admin password (hidden): ', true);
  }
  if (!EMAIL || !PASSWORD) throw new Error('Set PUSH_EMAIL and PUSH_PASSWORD for a non local API');
  token = (await api('POST', '/api/auth/login', { email: EMAIL, password: PASSWORD })).token;
  const { items } = await api('GET', '/api/admin/courses?limit=100');
  const only = process.argv.includes('--only')
    ? process.argv[process.argv.indexOf('--only') + 1]
    : '';
  if (only && !RECIPES[only]) throw new Error(`--only: no recipe for "${only}"`);
  for (const slug of only ? [only] : Object.keys(RECIPES)) {
    const course = items.find((item) => item.slug === slug);
    if (!course) {
      console.log(`  not found: ${slug}`);
      continue;
    }
    const converted = convertCourse(course);
    if (converted === course) continue;
    await api('PUT', `/api/admin/courses/${course.id}`, { sections: converted.sections });
    // A backend from before course parts (ISRA-130) drops them, which would leave a section with
    // less text than before: read the course back and put the old sections back if so.
    const { items: after } = await api('GET', '/api/admin/courses?limit=100');
    const saved = after.find((item) => item.id === course.id);
    const kept = (saved?.sections ?? []).filter((section) => section.parts?.length).length;
    const wanted = converted.sections.filter((section) => section.parts?.length).length;
    if (kept < wanted) {
      await api('PUT', `/api/admin/courses/${course.id}`, { sections: course.sections });
      throw new Error(`${slug}: the backend did not keep the parts; old sections put back`);
    }
    console.log(`  saved ${slug} (${kept} sections with design parts)`);
  }
}

async function main() {
  const seed = JSON.parse(fs.readFileSync(SEED, 'utf8'));
  const converted = seed.map(convertCourse);
  fs.writeFileSync(SEED, `${JSON.stringify(converted, null, 2)}\n`);
  console.log(
    `seed: ${converted.filter((course, at) => course !== seed[at]).length} courses converted`,
  );
  if (process.argv.includes('--push')) await push();
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { convertCourse, convertSection, RECIPES };
