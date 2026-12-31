import { makeTestDatabase } from './testDatabase';
import { syncNotifications } from '../services/sync/notifications.sync';

const remote = (overrides = {}) => ({
  notifications: [{
    id: 'n1', recipientId: 'me', actorId: 'alice', type: 'LIKE' as const,
    referenceId: 'p1', referenceType: 'photo', data: { galleryId: 'g1' }, isRead: true,
    createdAt: '2024-01-02T00:00:00.000Z', updatedAt: '2024-01-03T00:00:00.000Z',
    actor: { id: 'alice', name: 'Alice', handle: 'alice', avatarUrl: 'https://cdn/a.jpg' },
    ...overrides,
  }],
  pagination: { total: 1, limit: 100, offset: 0, hasMore: false },
});

const expectStored = async (db: ReturnType<typeof makeTestDatabase>) => {
  expect((await db.get('notifications').find('n1'))._raw).toMatchObject({
    recipient_id: 'me', actor_id: 'alice', type: 'LIKE', reference_id: 'p1', reference_type: 'photo',
    data: '{"galleryId":"g1"}', is_read: true,
    created_at: Date.parse('2024-01-02'), updated_at: Date.parse('2024-01-03'),
  });
  expect((await db.get('users').find('alice'))._raw).toMatchObject({
    name: 'Alice', handle: 'alice', avatar_url: 'https://cdn/a.jpg',
  });
};

it('stores every field of a new notification and its actor', async () => {
  const db = makeTestDatabase();
  await syncNotifications(db, remote());
  await expectStored(db);
});

it('repairs rows saved without a recipient by older versions', async () => {
  const db = makeTestDatabase();
  await db.write(() => db.batch(
    db.get<any>('notifications').prepareCreate(r => { r._raw.id = 'n1'; r.type = 'LIKE'; }),
    db.get<any>('users').prepareCreate(r => { r._raw.id = 'alice'; r.name = 'Alice'; r.handle = 'alice'; }),
  ));
  expect((await db.get<any>('notifications').find('n1')).recipientId).toBe('');
  await syncNotifications(db, remote());
  await expectStored(db);
});

it('clears optional fields the server no longer has', async () => {
  const db = makeTestDatabase();
  await syncNotifications(db, remote());
  await syncNotifications(db, remote({ referenceId: null, data: null, isRead: false }));
  expect((await db.get('notifications').find('n1'))._raw).toMatchObject({ reference_id: null, data: null, is_read: false });
});
