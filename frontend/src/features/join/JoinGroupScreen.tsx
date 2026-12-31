import React from 'react';
import { useRoute, RouteProp } from '@react-navigation/native';
import JoinInvite from './JoinInvite';

type RouteParams = {
  JoinGroup: { groupId: string };
};

const JoinGroupScreen = () => {
  const { groupId } = useRoute<RouteProp<RouteParams, 'JoinGroup'>>().params;
  return <JoinInvite key={groupId} type="group" id={groupId} />;
};

export default JoinGroupScreen;
