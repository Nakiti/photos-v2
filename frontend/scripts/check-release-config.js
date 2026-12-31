#!/usr/bin/env node
// Checks the constants a release build ships with. Called by Gradle
// (android/app/build.gradle) and by an Xcode build phase for release builds
// only. Run it yourself with `npm run check:release`.
//
// "error:" / "warning:" prefixes make Xcode show the messages in its issue list.
const fs = require('fs');
const path = require('path');

function readConstant(source, name) {
  const match = source.match(
    new RegExp(`^export const ${name}(?:\\s*:\\s*string)?\\s*=\\s*(['"\`])(.*?)\\1`, 'm'),
  );
  return match ? match[2].trim() : null;
}

const LOCAL_HOST =
  /^(localhost|.*\.local|0\.0\.0\.0|127\..*|10\..*|192\.168\..*|172\.(1[6-9]|2\d|3[01])\..*|\[.*\])$/;

function checkApiUrl(value) {
  const where = 'PRODUCTION_API_URL in frontend/src/config/api.ts';
  if (value === null) return `${where} was not found. It must be a plain string constant.`;
  if (value === '') return `${where} is empty. Set it to the https address of the production backend.`;
  let url;
  try {
    url = new URL(value);
  } catch {
    return `${where} is not a valid URL: "${value}".`;
  }
  if (url.protocol !== 'https:') return `${where} must start with https:// (got "${value}").`;
  if (LOCAL_HOST.test(url.hostname)) return `${where} points to a local address: "${value}".`;
  if (url.search || url.hash) return `${where} must not contain a query or a fragment.`;
  return null;
}

function checkReleaseConfig(apiSource, sentrySource) {
  const apiError = checkApiUrl(readConstant(apiSource, 'PRODUCTION_API_URL'));
  return {
    errors: apiError ? [apiError] : [],
    warnings: readConstant(sentrySource, 'SENTRY_DSN')
      ? []
      : ['SENTRY_DSN in frontend/src/config/sentry.ts is empty: this build will not report crashes.'],
  };
}

module.exports = { checkReleaseConfig };

if (require.main === module) {
  const read = file => fs.readFileSync(path.join(__dirname, '..', 'src', 'config', file), 'utf8');
  const { errors, warnings } = checkReleaseConfig(read('api.ts'), read('sentry.ts'));
  warnings.forEach(message => console.warn(`warning: ${message}`));
  errors.forEach(message => console.error(`error: ${message} See docs/release.md.`));
  if (errors.length > 0) process.exit(1);
}
