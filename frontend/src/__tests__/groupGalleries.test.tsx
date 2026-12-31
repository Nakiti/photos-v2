import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DatabaseProvider } from '@nozbe/watermelondb/react';
import { TextInput, TouchableOpacity } from 'react-native';
import { makeTestDatabase } from './testDatabase';
import apiClient from '../services/apiClient';
import CreateGalleryDetailsScreen from '../features/galleries/screens/CreateGalleryDetailsScreen';
import GroupScreen from '../features/groups/screens/GroupScreen';

const mockNavigate = jest.fn();
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate, goBack: jest.fn() }),
  useRoute: () => ({ params: { groupId: 'group-1' } }),
}));
jest.mock('../services/apiClient', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() },
}));
jest.mock('../services/socketClient', () => ({ getSocket: jest.fn(), socketEvents: { on: jest.fn(), off: jest.fn() } }));
jest.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
jest.mock('../hooks/useImagePicker', () => ({ useImagePicker: () => ({ pickImages: jest.fn() }) }));
jest.mock('../features/galleries/components/GalleryListItem', () => 'GalleryListItem');
jest.mock('react-native-vector-icons/Ionicons', () => 'Ionicons');
jest.mock('react-native-linear-gradient', () => 'LinearGradient');
jest.mock('react-native-fast-image', () => {
  const FastImage: any = 'FastImage';
  return { __esModule: true, default: Object.assign(() => null, { displayName: FastImage, resizeMode: { cover: 'cover' } }) };
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const api = apiClient as unknown as Record<'get' | 'post', jest.Mock>;
let renderer: ReactTestRenderer;
let queryClient: QueryClient;

const render = async (screen: React.ReactElement) => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  await act(async () => {
    renderer = create(
      <DatabaseProvider database={makeTestDatabase()}>
        <QueryClientProvider client={queryClient}>{screen}</QueryClientProvider>
      </DatabaseProvider>,
    );
  });
};

beforeEach(() => {
  ['log', 'warn', 'error'].forEach(m => jest.spyOn(console, m as any).mockImplementation(() => {}));
  mockNavigate.mockReset();
  api.get.mockReset().mockResolvedValue({ data: [] });
  api.post.mockReset();
});
afterEach(async () => {
  await act(async () => { renderer.unmount(); });
  queryClient.clear();
});

it('links a gallery created from a group to that group', async () => {
  api.post.mockResolvedValue({ data: { gallery: { id: 'g1', name: 'Trip', type: 'GROUP', ownerId: 'u1', communityId: 'group-1' } } });
  await render(<CreateGalleryDetailsScreen />);
  const invalidate = jest.spyOn(queryClient, 'invalidateQueries');

  await act(async () => { renderer.root.findAllByType(TextInput)[0]!.props.onChangeText('Trip'); });
  const buttons = renderer.root.findAllByType(TouchableOpacity);
  await act(async () => { await buttons[buttons.length - 1]!.props.onPress(); });

  // The API only knows `communityId`; anything else is silently dropped.
  expect(api.post).toHaveBeenCalledWith('/api/v1/galleries', { name: 'Trip', type: 'GROUP', communityId: 'group-1' });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['group-galleries', 'group-1'] });
  expect(mockNavigate).toHaveBeenCalledWith('ShareGallery', { galleryId: 'g1', fromCreateFlow: true });
});

it('opens sharing and members for the group being viewed', async () => {
  api.get.mockImplementation(async (url: string) => ({ data: url.includes('/galleries/community/') ? [] : { id: 'group-1', name: 'Family', ownerId: 'u1' } }));
  await render(<GroupScreen />);

  const press = async (icon: string) => {
    const button = renderer.root.findAllByType(TouchableOpacity)
      .filter(b => b.findAll(n => (n.type as unknown) === 'Ionicons' && n.props.name === icon).length)
      .pop()!;
    await act(async () => { button.props.onPress(); });
  };
  await press('share-outline');
  await press('people-outline');

  expect(mockNavigate).toHaveBeenCalledWith('ShareGroup', { groupId: 'group-1' });
  expect(mockNavigate).toHaveBeenCalledWith('GroupMembers', { groupId: 'group-1' });
});
