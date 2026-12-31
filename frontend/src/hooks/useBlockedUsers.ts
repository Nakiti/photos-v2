import { useCallback, useMemo } from 'react';
import { Alert } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '../stores/auth.store';
import { BlockedUser, blockUser, getBlockedUsers, unblockUser } from '../services/api/safety.service';
import { loadBlockList, saveBlockList } from '../services/blockList.service';

const NO_USERS: BlockedUser[] = [];
const blocksKey = (userId?: string) => ['blocks', userId];
const savedBlocksKey = (userId?: string) => ['savedBlocks', userId];

/**
 * The people the current user has blocked. Uses the list saved on the device
 * until the server's arrives, so blocks also apply offline and right at startup.
 */
export const useBlockedUsers = () => {
  const userId = useAuthStore(state => state.user?.id);

  const saved = useQuery({
    queryKey: savedBlocksKey(userId),
    queryFn: () => loadBlockList(userId!),
    enabled: !!userId,
    staleTime: Infinity,
    gcTime: Infinity,
    networkMode: 'always',
  });
  const remote = useQuery({
    queryKey: blocksKey(userId),
    queryFn: async () => {
      const users = await getBlockedUsers();
      await saveBlockList(userId!, users);
      return users;
    },
    enabled: !!userId,
    staleTime: 5 * 60 * 1000,
    gcTime: Infinity,
    retry: false,
  });

  const blockedUsers = remote.data ?? saved.data ?? NO_USERS;
  const blockedIds = useMemo(() => new Set(blockedUsers.map(u => u.id)), [blockedUsers]);

  return {
    blockedUsers,
    blockedIds,
    // False only for the moment it takes to read the saved list.
    isReady: !userId || !!remote.data || saved.isFetched,
    isError: remote.isError,
    isFetching: remote.isFetching,
    refetch: remote.refetch,
  };
};

/** Leaves out photos uploaded by blocked users. */
export const useWithoutBlockedPhotos = <T extends { uploaderId: string }>(photos: T[]): T[] => {
  const { blockedIds, isReady } = useBlockedUsers();
  return useMemo(() => {
    // Better to show nothing for a moment than to flash a blocked person's photos.
    if (!isReady) return [];
    if (blockedIds.size === 0) return photos;
    return photos.filter(p => !blockedIds.has(p.uploaderId));
  }, [photos, blockedIds, isReady]);
};

/** Updates the list immediately and puts it back if the server refuses. */
const useBlockMutation = (
  request: (userId: string) => Promise<void>,
  apply: (users: BlockedUser[], target: BlockedUser) => BlockedUser[],
  errorTitle: string,
) => {
  const queryClient = useQueryClient();
  const userId = useAuthStore(state => state.user?.id);
  const key = blocksKey(userId);

  const currentUsers = useCallback(
    () =>
      queryClient.getQueryData<BlockedUser[]>(blocksKey(userId)) ??
      queryClient.getQueryData<BlockedUser[]>(savedBlocksKey(userId)) ??
      NO_USERS,
    [queryClient, userId],
  );

  return useMutation({
    mutationFn: (target: BlockedUser) => request(target.id),
    onMutate: async (target) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = currentUsers();
      queryClient.setQueryData(key, apply(previous, target));
      return { previous };
    },
    onSuccess: async () => {
      if (userId && useAuthStore.getState().user?.id === userId) await saveBlockList(userId, currentUsers());
    },
    // Here rather than at the call site, where it is skipped once the screen has closed.
    onError: (_error, _target, context) => {
      if (context) queryClient.setQueryData(key, context.previous);
      Alert.alert(errorTitle, 'Check your connection and try again.');
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
};

export const useBlockUser = () =>
  useBlockMutation(
    blockUser,
    (users, target) => [target, ...users.filter(u => u.id !== target.id)],
    'Could not block user',
  );

export const useUnblockUser = () =>
  useBlockMutation(
    unblockUser,
    (users, target) => users.filter(u => u.id !== target.id),
    'Could not unblock user',
  );
