/**
 * Generates THIRD-PARTY-NOTICES.md from the production dependencies installed
 * in node_modules. Run via `npm run notices`.
 */
const fs = require('fs');
const path = require('path');
const licenseChecker = require('license-checker');

const root = path.join(__dirname, '..');
const outFile = path.join(root, 'THIRD-PARTY-NOTICES.md');

licenseChecker.init({ start: root, production: true }, (err, data) => {
  if (err) {
    console.error('Failed to read license information:', err);
    process.exit(1);
  }

  const entries = Object.entries(data)
    .filter(([name]) => !name.startsWith('transloco-helper@')) // skip the root package
    .sort(([a], [b]) => a.localeCompare(b));

  const lines = [
    '# Third-Party Notices',
    '',
    'This extension bundles the following third-party packages, each distributed under its own license.',
    '',
    'This file is generated automatically by `npm run notices` (see `scripts/generate-notices.js`).',
    '',
  ];

  for (const [key, info] of entries) {
    const [name, version] = key.split('@');
    lines.push(`## ${name}@${version}`, '');
    lines.push(`- License: ${info.licenses}`);
    if (info.publisher) lines.push(`- Publisher: ${info.publisher}`);
    if (info.repository) lines.push(`- Repository: ${info.repository}`);
    lines.push('');
    if (info.licenseFile && fs.existsSync(info.licenseFile)) {
      lines.push('```');
      lines.push(fs.readFileSync(info.licenseFile, 'utf8').trim());
      lines.push('```');
    } else {
      lines.push('_License file not found._');
    }
    lines.push('');
  }

  fs.writeFileSync(outFile, lines.join('\n'));
  console.log(`Wrote ${outFile} (${entries.length} packages)`);
});
