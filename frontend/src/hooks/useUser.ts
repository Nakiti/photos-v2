import { useEffect, useState } from 'react';
import { useDatabase } from '@nozbe/watermelondb/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import UserModel from '../db/models/User';
import { useAuthStore } from '../stores/auth.store';
import { addDeviceToken, getMyProfile, updateMyProfile, UpdateMyProfileRequest, RegisterDeviceRequest, UserProfile, uploadNewAvatar, searchUsers, SearchUsersRequest, SearchUsersResponse } from '../services/api/userService';
import { syncCurrentUser } from '../services/sync/user.sync';

export const useUser = () => {
  const database = useDatabase();
  const queryClient = useQueryClient();
  const { user: authUser, setUser: setAuthUser } = useAuthStore();

  const [currentUser, setCurrentUser] = useState<UserModel | null>(null);

  // Observe the current user's record in local DB
  useEffect(() => {
    if (!authUser?.id) return;

    const usersCollection = database.collections.get<UserModel>('users');
    let recordSubscription: any;
    let collectionSubscription: any;
    let cancelled = false;

    const subscribe = async () => {
      try {
        const model = await usersCollection.find(authUser.id);
        if (cancelled) return;
        recordSubscription = model.observe().subscribe(setCurrentUser);
      } catch {
        // If not found yet, observe the collection until it appears
        collectionSubscription = usersCollection
          .query()
          .observe()
          .subscribe((all) => {
            const found = all.find((u) => u.id === authUser.id);
            if (found) {
              collectionSubscription?.unsubscribe();
              recordSubscription = found.observe().subscribe(setCurrentUser);
            }
          });
      }
    };

    subscribe();

    return () => {
      cancelled = true;
      recordSubscription?.unsubscribe();
      collectionSubscription?.unsubscribe();
    };
  }, [database, authUser?.id]);

  // Fetch from API and sync into local DB
  const { isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['me'],
    enabled: !!authUser?.id,
    queryFn: async (): Promise<UserProfile> => {
      const profile = await getMyProfile();
      await syncCurrentUser(database, profile);
      setAuthUser(profile); // keep auth store fresh
      return profile;
    },
    staleTime: 5 * 60 * 1000,
  });

  return {
    user: currentUser,
    isLoading: isLoading && !currentUser,
    isSyncing: isFetching,
    isError,
    error,
    refetch,
  };
};

export const useUpdateMyProfile = () => {
  const database = useDatabase();
  const queryClient = useQueryClient();
  const { setUser: setAuthUser } = useAuthStore();

  return useMutation({
    mutationFn: (data: UpdateMyProfileRequest) => updateMyProfile(data),
    onSuccess: async (updated) => {
      await syncCurrentUser(database, updated);
      setAuthUser(updated);
      queryClient.invalidateQueries({ queryKey: ['me'] });
    },
  });
};

export const useRegisterDeviceToken = () => {
  return useMutation({
    mutationFn: (req: RegisterDeviceRequest) => addDeviceToken(req),
  });
};

/**
 * Hook to provide a mutation for updating the user's avatar.
 */
export const useUpdateAvatar = () => {
  const queryClient = useQueryClient();
  const database = useDatabase();
  const { setUser } = useAuthStore();

  return useMutation({
    mutationFn: uploadNewAvatar,
    
    onSuccess: (updatedUser: UserProfile) => {
      // 1. Update Zustand
      setUser(updatedUser);
      // 2. Update WatermelonDB
      syncCurrentUser(database, updatedUser);
      // 3. Invalidate the profile query to ensure freshness
      queryClient.invalidateQueries({ queryKey: ['me'] });
    },
    onError: (error) => {
      console.error('Failed to update avatar:', error);
    },
  });
};

/**
 * Hook to search for users with flexible filtering options.
 * 
 * @param params Search parameters (search, name, email, handle, limit, offset)
 * @param enabled Whether the query should run automatically (default: false).
 *   Otherwise call `search`, which rejects if the request fails.
 * @returns Query result with users, pagination, and state
 */
export const useSearchUsers = (
  params: SearchUsersRequest,
  enabled: boolean = false
) => {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useState<SearchUsersRequest>(params);

  const query = useQuery({
    queryKey: ['users', 'search', searchParams],
    queryFn: () => searchUsers(searchParams),
    enabled: enabled && Object.keys(searchParams).some(
      key => searchParams[key as keyof SearchUsersRequest] !== undefined
    ),
    staleTime: 30 * 1000, // Results are fresh for 30 seconds
    retry: 1,
  });

  /**
   * Perform a new search with updated parameters
   */
  const search = (newParams: SearchUsersRequest) => {
    setSearchParams(newParams);
    // Not query.refetch(): that would still run with the previous parameters.
    return queryClient.fetchQuery({
      queryKey: ['users', 'search', newParams],
      queryFn: () => searchUsers(newParams),
      staleTime: 30 * 1000,
    });
  };

  return {
    ...query,
    users: query.data?.users || [],
    pagination: query.data?.pagination,
    search,
  };
};