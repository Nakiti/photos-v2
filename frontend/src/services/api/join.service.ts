import apiClient from '../apiClient';

export type InviteType = 'gallery' | 'group';

export interface InvitePreview {
  type: InviteType;
  id: string;
  name: string;
  iconUrl: string | null;
  memberCount: number;
  isMember: boolean;
}

/** What the share-link endpoints return. */
export interface Invite {
  shareLink: string;
  joinCode?: string;
}

/** Look up what an invite leads to, by code or (for links and QR codes) by type and id. */
export const previewInvite = async (
  invite: { code: string } | { type: InviteType; id: string },
): Promise<InvitePreview> => {
  const response = await apiClient.post('/api/v1/join/preview', invite);
  return response.data;
};
