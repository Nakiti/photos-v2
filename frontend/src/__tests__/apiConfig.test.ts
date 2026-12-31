type ApiConfig = typeof import('../config/api');

const globals = globalThis as unknown as { __DEV__: boolean };

function loadConfig(isDev: boolean, os: 'ios' | 'android'): ApiConfig {
  globals.__DEV__ = isDev;
  jest.resetModules();
  jest.doMock('react-native', () => ({ Platform: { OS: os } }));
  return require('../config/api');
}

describe('API_URL', () => {
  afterEach(() => {
    globals.__DEV__ = true;
    jest.dontMock('react-native');
  });

  it('uses localhost on the iOS simulator', () => {
    expect(loadConfig(true, 'ios').API_URL).toBe('http://localhost:4000/');
  });

  it('uses the host machine alias on the Android emulator', () => {
    expect(loadConfig(true, 'android').API_URL).toBe('http://10.0.2.2:4000/');
  });

  it.each(['ios', 'android'] as const)('uses only the production URL in release builds on %s', os => {
    const { API_URL, PRODUCTION_API_URL } = loadConfig(false, os);
    expect(API_URL).toBe(`${PRODUCTION_API_URL.replace(/\/+$/, '')}/`);
    expect(API_URL).not.toMatch(/localhost|10\.0\.2\.2/);
  });
});
