import React from 'react';
import { useRoute } from '@react-navigation/native';
import PermissionForm from '../../../../components/PermissionForm';
import { useGroup, useUpdateGroup } from '../../../../hooks/useGroupData';
import { useAuth } from '../../../../hooks/useAuth';

const OPTIONS = [
  { value: 'ANYONE' as const, title: 'Anyone', subtitle: 'Any member can add people to the group' },
  { value: 'ADMIN' as const, title: 'Admins Only', subtitle: 'Only admins can add new members' },
];

const EditAddPermissionScreen = () => {
  const route = useRoute();
  const { groupId } = route.params as { groupId: string };
  const { group } = useGroup(groupId);
  const { user } = useAuth();
  const { mutateAsync: updateGroup } = useUpdateGroup();

  return (
    <PermissionForm
      title="Who can add members?"
      options={OPTIONS}
      current={group?.addPermission}
      isLoading={!group}
      canEdit={!!user && group?.ownerId === user.id}
      onSave={addPermission => updateGroup({ groupId, data: { addPermission } })}
    />
  );
};

export default EditAddPermissionScreen;
