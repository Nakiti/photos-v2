import React from 'react';
import { useRoute, RouteProp } from '@react-navigation/native';
import JoinInvite from './JoinInvite';

type RouteParams = {
  JoinGallery: { galleryId: string };
};

const JoinGalleryScreen = () => {
  const { galleryId } = useRoute<RouteProp<RouteParams, 'JoinGallery'>>().params;
  return <JoinInvite key={galleryId} type="gallery" id={galleryId} />;
};

export default JoinGalleryScreen;
