import React from 'react';
import { useRoute } from '@react-navigation/native';
import PermissionForm from '../../../../components/PermissionForm';
import { useGallery, useUpdateGallery } from '../../../../hooks/useGalleryData';
import { useAuth } from '../../../../hooks/useAuth';

const OPTIONS = [
  { value: 'ADMINS_AUTHORS' as const, title: 'Admins and Authors', subtitle: 'Admins and photo authors can delete photos' },
  { value: 'ADMIN' as const, title: 'Admins Only', subtitle: 'Only admins can delete photos' },
];

const EditDeletePermissionScreen = () => {
  const route = useRoute();
  const { galleryId } = route.params as { galleryId: string };
  const { gallery } = useGallery(galleryId);
  const { user } = useAuth();
  const { mutateAsync: updateGallery } = useUpdateGallery();

  return (
    <PermissionForm
      title="Who can delete photos?"
      options={OPTIONS}
      current={gallery?.deletePermission}
      isLoading={!gallery}
      canEdit={!!user && gallery?.ownerId === user.id}
      onSave={deletePermission => updateGallery({ galleryId, data: { deletePermission } })}
    />
  );
};

export default EditDeletePermissionScreen;
