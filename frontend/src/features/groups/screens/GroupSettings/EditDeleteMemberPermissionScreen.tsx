import React from 'react';
import { useRoute } from '@react-navigation/native';
import PermissionForm from '../../../../components/PermissionForm';
import { useGroup, useUpdateGroup } from '../../../../hooks/useGroupData';
import { useAuth } from '../../../../hooks/useAuth';

const OPTIONS = [
  { value: 'ADMINS_AUTHORS' as const, title: 'Admins and Authors', subtitle: 'Admins and photo authors can delete photos' },
  { value: 'ADMIN' as const, title: 'Admins Only', subtitle: 'Only admins can delete photos' },
];

const EditDeletePermissionScreen = () => {
  const route = useRoute();
  const { groupId } = route.params as { groupId: string };
  const { group } = useGroup(groupId);
  const { user } = useAuth();
  const { mutateAsync: updateGroup } = useUpdateGroup();

  return (
    <PermissionForm
      title="Who can delete photos?"
      options={OPTIONS}
      current={group?.deletePermission}
      isLoading={!group}
      canEdit={!!user && group?.ownerId === user.id}
      onSave={deletePermission => updateGroup({ groupId, data: { deletePermission } })}
    />
  );
};

export default EditDeletePermissionScreen;
