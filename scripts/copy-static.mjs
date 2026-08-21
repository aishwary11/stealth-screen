/**
 * Copy the non-TypeScript half of the app into out/.
 *
 * tsc emits compiled JavaScript into out/ mirroring the source tree. The app
 * also needs its HTML, CSS, prompts, icons and the Whisper worker script, and
 * it needs them at the SAME relative positions -- that is what lets every
 * `<script src="src/renderer/main-window/index.js">` and every
 * `path.join(__dirname, 'prompts')` keep working with no rewriting.
 *
 * Zero dependencies: node:fs/promises does all of it.
 *
 * Run via `npm run build` (which runs tsc first) or directly with
 * `node scripts/copy-static.mjs`.
 */

import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out');

/** Whole directories copied verbatim, source -> destination relative to out/. */
const DIRECTORIES = [
  ['prompts', 'prompts'],
  ['assets', 'assets'],
  ['src/styles', 'src/styles'],
  ['src/python', 'scripts']  // Python worker goes to out/scripts/
];

/** Individual files, source -> destination relative to out/. */
const FILES = [
  ['chat.html', 'chat.html'],
  ['index.html', 'index.html'],
  ['llm-response.html', 'llm-response.html'],
  ['onboarding.html', 'onboarding.html'],
  ['settings.html', 'settings.html']
];

/**
 * PrismJS, trimmed to core plus the six grammars the UI offers. Copied out of
 * node_modules rather than committed, and flattened into out/vendor/prism/ so
 * chat.html can reference it with a stable relative path that survives asar
 * packaging.
 *
 * Note the core file is prism.js: the package has never shipped a prism.min.js,
 * which is why chat.html's old reference to one silently 404'd.
 */
const PRISM_DEST = 'vendor/prism';
const PRISM_FILES = [
  ['node_modules/prismjs/prism.js', 'prism.js'],
  ['node_modules/prismjs/themes/prism-tomorrow.min.css', 'prism-tomorrow.min.css'],
  ...['c', 'cpp', 'csharp', 'python', 'java', 'typescript', 'go', 'rust', 'ruby', 'php', 'swift', 'kotlin', 'scala', 'r', 'dart', 'sql', 'matlab', 'perl', 'lua'].map((lang) => [
    `node_modules/prismjs/components/prism-${lang}.min.js`,
    `prism-${lang}.min.js`
  ])
];

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function copyInto(from, to, { required = true } = {}) {
  const source = join(ROOT, from);
  const destination = join(OUT, to);

  if (!(await exists(source))) {
    if (required) {
      throw new Error(`Missing required build input: ${from}`);
    }
    console.warn(`  skip     ${from} (not present)`);
    return false;
  }

  await mkdir(dirname(destination), { recursive: true });
  await cp(source, destination, { recursive: true, force: true });
  console.log(`  copied   ${from} -> out/${to}`);
  return true;
}

async function main() {
  if (!(await exists(OUT))) {
    throw new Error(
      'out/ does not exist. Run `npx tsc` first -- copy-static only fills in ' +
      'the files the compiler does not emit.'
    );
  }

  console.log('Copying static assets into out/');

  for (const [from, to] of DIRECTORIES) {
    await copyInto(from, to);
  }
  for (const [from, to] of FILES) {
    await copyInto(from, to);
  }
  for (const [from, name] of PRISM_FILES) {
    await copyInto(from, join(PRISM_DEST, name));
  }

  // Source maps are useful in development and dead weight in a release. The
  // packaged build strips them via build.files; this keeps `npm run build`
  // honest about what shipped.
  if (process.env.STRIP_SOURCEMAPS === '1') {
    const removed = await removeSourceMaps(OUT);
    console.log(`  stripped ${removed} source map(s)`);
  }

  console.log('Static copy complete.');
}

async function removeSourceMaps(directory) {
  let removed = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      removed += await removeSourceMaps(path);
    } else if (entry.name.endsWith('.map')) {
      await rm(path);
      removed += 1;
    }
  }
  return removed;
}

main().catch((error) => {
  console.error(`copy-static failed: ${error.message}`);
  process.exitCode = 1;
});
