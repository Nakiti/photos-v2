import fs from 'fs';
import path from 'path';

const { checkReleaseConfig } = require('../../scripts/check-release-config.js') as {
  checkReleaseConfig: (api: string, sentry: string) => { errors: string[]; warnings: string[] };
};

const api = (url: string) => `// export const PRODUCTION_API_URL = 'https://commented.out';
export const PRODUCTION_API_URL: string = '${url}';`;
const sentry = (dsn: string) => `export const SENTRY_DSN = '${dsn}';`;
const errorsFor = (url: string) => checkReleaseConfig(api(url), sentry('https://key@sentry.io/1')).errors;

describe('check-release-config', () => {
  it.each(['https://api.focal.app', 'https://api.focal.app/', 'https://focal.app/backend/'])('accepts %s', url => {
    expect(errorsFor(url)).toEqual([]);
  });

  it.each([
    ['', 'is empty'],
    ['http://api.focal.app', 'must start with https://'],
    ['api.focal.app', 'not a valid URL'],
    ['https://localhost:4000', 'local address'],
    ['https://192.168.1.10', 'local address'],
    ['https://api.focal.app/?a=1', 'must not contain a query'],
  ])('rejects "%s"', (url, message) => {
    expect(errorsFor(url)).toEqual([expect.stringContaining(message)]);
  });

  it('rejects a file without the constant', () => {
    expect(checkReleaseConfig('', sentry('x')).errors).toEqual([expect.stringContaining('was not found')]);
  });

  it('only warns about a missing Sentry DSN', () => {
    const result = checkReleaseConfig(api('https://api.focal.app'), sentry(''));
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([expect.stringContaining('SENTRY_DSN')]);
  });

  it('can read the constants in the real config files', () => {
    const read = (file: string) => fs.readFileSync(path.join(__dirname, '../config', file), 'utf8');
    const { errors } = checkReleaseConfig(read('api.ts'), read('sentry.ts'));
    expect(errors.join()).not.toContain('was not found');
  });
});
