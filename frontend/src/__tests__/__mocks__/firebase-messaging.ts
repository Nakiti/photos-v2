// One shared instance, so tests can inspect the calls the app makes.
const instance = {
  requestPermission: jest.fn(async () => 1),
  getToken: jest.fn(async () => 'fcm-token'),
  deleteToken: jest.fn(async () => {}),
  onTokenRefresh: jest.fn(() => () => {}),
  onMessage: jest.fn(() => () => {}),
};

export default Object.assign(() => instance, {
  AuthorizationStatus: { NOT_DETERMINED: -1, DENIED: 0, AUTHORIZED: 1, PROVISIONAL: 2 },
});
