import { useDatabase } from '@nozbe/watermelondb/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { previewInvite, type InviteType } from '../services/api/join.service';
import { joinGallery } from '../services/api/memberships.service';
import { getGalleryDetails } from '../services/api/gallery.service';
import { getGroupDetails, joinGroup } from '../services/api/groups.service';
import { syncGalleryDetails } from '../services/sync/gallery.sync';
import { syncGroupDetails } from '../services/sync/groups.sync';

const previewKey = (type: InviteType, id: string) => ['invite-preview', type, id];

/** What an invite leads to. Shows a result already found by code while it refreshes. */
export const useInvitePreview = (type: InviteType, id: string) =>
  useQuery({
    queryKey: previewKey(type, id),
    queryFn: () => previewInvite({ type, id }),
    retry: false,
  });

/** Finds the gallery or group a join code belongs to, ready for its join screen. */
export const useLookupJoinCode = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => previewInvite({ code }),
    onSuccess: preview => {
      queryClient.setQueryData(previewKey(preview.type, preview.id), preview);
    },
  });
};

/** Joins a gallery or group and stores it locally, so its screen and the lists show it. */
export const useJoinInvite = (type: InviteType, id: string) => {
  const queryClient = useQueryClient();
  const database = useDatabase();

  return useMutation({
    mutationFn: async () => {
      if (type === 'gallery') await joinGallery(id);
      else await joinGroup(id);
    },
    onSuccess: async () => {
      // Drop anything cached from before joining, such as a refused request: the
      // gallery queries don't retry an error when their screen mounts.
      const stale = type === 'gallery'
        ? ['gallery', 'gallery-tags', 'memberships', 'myMembership']
        : ['group', 'group-galleries', 'group-members', 'my-group-membership'];
      stale.forEach(key => queryClient.removeQueries({ queryKey: [key, id] }));
      try {
        if (type === 'gallery') await syncGalleryDetails(database, await getGalleryDetails(id));
        else await syncGroupDetails(database, await getGroupDetails(id));
      } catch (error) {
        // Already joined: the next screen fetches the details itself.
        console.warn('Could not store the joined gallery or group:', error);
      }
      queryClient.invalidateQueries({ queryKey: [type === 'gallery' ? 'galleries' : 'groups'] });
    },
  });
};
