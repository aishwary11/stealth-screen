import fs from 'fs';

const filesToProcess = [
  'src/core/config.ts',
  'src/core/first-run.ts',
  'src/core/stealth-capabilities.ts',
  'src/core/whisper-installer.ts',
  'src/main/index.ts',
  'src/main/window-manager.ts',
  'src/renderer/main-window/index.js',
  'src/renderer/onboarding.js',
  'src/services/speech.ts',
  'src/styles/common.css',
  'src/types/global.d.ts',
  'index.html',
  'llm-response.html',
  'chat.html',
  'onboarding.html',
  'package.json',
  'README.md',
  '.github/workflows/release.yml',
];

const replacements = [
  ['opencluely_chat_history_v1', 'stealth_screen_chat_history_v1'],
  ['opencluely-whisper-out-', 'stealth-screen-whisper-out-'],
  ['opencluely-whisper-', 'stealth-screen-whisper-'],
  ['.opencluely-firstrun-completed', '.stealth-screen-firstrun-completed'],
  ['opencluely_*_amd64.deb', 'stealth-screen_*_amd64.deb'],
  ['opencluely-', 'stealth-screen-'],
  ['opencluely.techycsr.dev', 'aishwary11.github.io/stealth-screen'],
  ['TechyCSR/OpenCluely', 'aishwary11/stealth-screen'],
  ['TechyCSR', 'aishwary11'],
  ['techycsr.dev', 'aishwary11.github.io'],
  ['info@techycsr.dev', 'info@aishwary11.github.io'],
  ['OpenCluely', 'Stealth Screen'],
];

let totalChanges = 0;
for (const filePath of filesToProcess) {
  try {
    let content = fs.readFileSync(filePath, 'utf8');
    let changes = 0;
    for (const [from, to] of replacements) {
      const parts = content.split(from);
      const count = parts.length - 1;
      content = parts.join(to);
      changes += count;
    }
    if (changes > 0) {
      fs.writeFileSync(filePath, content, 'utf8');
      console.log(`${filePath}: ${changes} replacements`);
      totalChanges += changes;
    }
  } catch (e) {
    console.error(`ERROR: ${filePath}: ${e.message}`);
  }
}
console.log(`Total: ${totalChanges} replacements across ${filesToProcess.length} files`);
