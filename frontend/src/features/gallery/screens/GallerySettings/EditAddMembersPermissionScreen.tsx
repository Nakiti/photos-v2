import React from 'react';
import { useRoute } from '@react-navigation/native';
import PermissionForm from '../../../../components/PermissionForm';
import { useGallery, useUpdateGallery } from '../../../../hooks/useGalleryData';
import { useAuth } from '../../../../hooks/useAuth';

const OPTIONS = [
  { value: 'ANYONE' as const, title: 'Anyone', subtitle: 'Any member can add people to the gallery' },
  { value: 'ADMIN' as const, title: 'Admins Only', subtitle: 'Only admins can add new members' },
];

const EditAddMembersPermissionScreen = () => {
  const route = useRoute();
  const { galleryId } = route.params as { galleryId: string };
  const { gallery } = useGallery(galleryId);
  const { user } = useAuth();
  const { mutateAsync: updateGallery } = useUpdateGallery();

  return (
    <PermissionForm
      title="Who can add members?"
      options={OPTIONS}
      current={gallery?.addPermission}
      isLoading={!gallery}
      canEdit={!!user && gallery?.ownerId === user.id}
      onSave={addPermission => updateGallery({ galleryId, data: { addPermission } })}
    />
  );
};

export default EditAddMembersPermissionScreen;
