import { formatTimestamp, getNotificationTarget, parseNotificationData } from '../features/galleries/notificationHelpers';

it('formats both Date objects and numbers', () => {
  const twoHoursAgo = Date.now() - 2 * 3_600_000;
  expect(formatTimestamp(new Date(twoHoursAgo))).toBe('2h');
  expect(formatTimestamp(twoHoursAgo)).toBe('2h');
  expect(formatTimestamp(new Date())).toBe('now');
  expect(formatTimestamp(Date.now() - 3 * 86_400_000)).toBe('3d');
});

it.each([undefined, null, '', 'not json', 'null', '"text"'])('reads %p as empty data', data => {
  expect(parseNotificationData(data)).toEqual({});
});

describe('getNotificationTarget', () => {
  it('opens the liked photo', () => {
    expect(getNotificationTarget({ referenceType: 'photo', referenceId: 'p1', data: '{"galleryId":"g1"}' }))
      .toEqual({ screen: 'SingleImage', params: { galleryId: 'g1', initialPhotoId: 'p1' } });
  });

  it('opens the gallery photos were added to', () => {
    expect(getNotificationTarget({ referenceType: 'Gallery', referenceId: 'g1', data: '{"galleryName":"Trip"}' }))
      .toEqual({ screen: 'Gallery', params: { galleryId: 'g1' } });
  });

  it('falls back to the gallery in data, or nothing', () => {
    expect(getNotificationTarget({ data: '{"galleryId":"g1"}' })).toEqual({ screen: 'Gallery', params: { galleryId: 'g1' } });
    expect(getNotificationTarget({ referenceType: 'photo', referenceId: 'p1', data: 'broken' })).toBeNull();
  });
});
