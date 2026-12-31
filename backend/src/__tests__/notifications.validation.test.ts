import { describe, it, expect } from 'vitest';
import { getNotificationsSchema } from '../api/notifications/notifications.validation.js';

const isRead = (query: object) => getNotificationsSchema.parse({ query }).query.isRead;

describe('getNotificationsSchema isRead', () => {
  it('reads "true" and "false" literally', () => {
    expect(isRead({ isRead: 'true' })).toBe(true);
    expect(isRead({ isRead: 'false' })).toBe(false);
    expect(isRead({})).toBeUndefined();
  });

  it('rejects anything else', () => {
    expect(() => isRead({ isRead: 'maybe' })).toThrow();
  });
});
