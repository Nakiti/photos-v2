import apiClient from '../apiClient';

export type ReportTargetType = 'PHOTO' | 'USER' | 'GALLERY';
export type ReportReason = 'SPAM' | 'NUDITY' | 'HARASSMENT' | 'HATE' | 'VIOLENCE' | 'ILLEGAL' | 'OTHER';

export interface CreateReportRequest {
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  details?: string;
}

export interface BlockedUser {
  id: string;
  name?: string | null;
  handle?: string;
  avatarUrl?: string | null;
}

/** Reports a photo, user or gallery to the operators. */
export const createReport = async (data: CreateReportRequest): Promise<void> => {
  await apiClient.post('/api/v1/reports', data);
};

/** Fetches the users the current user has blocked. */
export const getBlockedUsers = async (): Promise<BlockedUser[]> => {
  const response = await apiClient.get('/api/v1/users/me/blocks');
  return response.data.users as BlockedUser[];
};

export const blockUser = async (userId: string): Promise<void> => {
  await apiClient.post(`/api/v1/users/${userId}/block`);
};

export const unblockUser = async (userId: string): Promise<void> => {
  await apiClient.delete(`/api/v1/users/${userId}/block`);
};
