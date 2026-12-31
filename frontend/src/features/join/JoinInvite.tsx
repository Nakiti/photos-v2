import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  SafeAreaView,
  Alert,
} from 'react-native';
import { StackActions, useNavigation } from '@react-navigation/native';
import FastImage from 'react-native-fast-image';
import { useInvitePreview, useJoinInvite } from '../../hooks/useInvite';
import type { InviteType } from '../../services/api/join.service';

const COPY = {
  gallery: { label: 'Gallery', icon: '🖼️' },
  group: { label: 'Group', icon: '👥' },
};

/** Shows what an invite leads to and lets the user join it. */
const JoinInvite = ({ type, id }: { type: InviteType; id: string }) => {
  const navigation = useNavigation<any>();
  const { data: preview, error, isFetching, refetch } = useInvitePreview(type, id);
  const { mutate: join, isPending: joining } = useJoinInvite(type, id);
  const { label, icon } = COPY[type];
  const noun = label.toLowerCase();

  // Replaces the join flow, so that going back leads to the lists and not here.
  const open = () => {
    const target = type === 'gallery'
      ? StackActions.replace('Gallery', { screen: 'Gallery', params: { galleryId: id } })
      : StackActions.replace('GroupFlow', { screen: 'Group', params: { groupId: id } });
    (navigation.getParent() ?? navigation).dispatch(target);
  };

  const handleJoin = () => {
    join(undefined, {
      onSuccess: open,
      onError: (err: any) =>
        Alert.alert('Error', err?.response?.data?.message ?? `Could not join ${noun}. Please try again.`),
    });
  };

  const status = (error as any)?.response?.status;
  // 400 means the id in the link is malformed.
  const notFound = status === 404 || status === 400;

  if (!preview || notFound) {
    return (
      <SafeAreaView style={styles.root}>
        <View style={styles.content}>
          {error && !isFetching ? (
            <>
              <Text style={styles.heading}>{notFound ? 'Invite not found' : 'Could not load invite'}</Text>
              <Text style={styles.subheading}>
                {notFound
                  ? `This ${noun} may have been deleted, or the invite is incomplete. Ask for a new one.`
                  : 'Check your connection and try again.'}
              </Text>
              {!notFound && (
                <TouchableOpacity style={styles.button} onPress={() => refetch()}>
                  <Text style={styles.buttonLabel}>Try Again</Text>
                </TouchableOpacity>
              )}
            </>
          ) : (
            <ActivityIndicator size="large" color="#999" accessibilityLabel="Loading invite" />
          )}
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.content}>
        <View style={styles.iconContainer}>
          {preview.iconUrl ? (
            <FastImage source={{ uri: preview.iconUrl }} style={StyleSheet.absoluteFill} />
          ) : (
            <Text style={styles.icon}>{icon}</Text>
          )}
        </View>
        <Text style={styles.heading}>{preview.name}</Text>
        <Text style={styles.members}>
          {`${preview.memberCount} ${preview.memberCount === 1 ? 'member' : 'members'}`}
        </Text>
        <Text style={styles.subheading}>
          {preview.isMember
            ? `You're already a member of this ${noun}.`
            : `You've been invited to join this ${noun}.`}
        </Text>
        <TouchableOpacity
          style={[styles.button, joining && styles.buttonDisabled]}
          onPress={preview.isMember ? open : handleJoin}
          disabled={joining}
        >
          {joining ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Text style={styles.buttonLabel}>{`${preview.isMember ? 'Open' : 'Join'} ${label}`}</Text>
          )}
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#FAFAFA' },
  content: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  iconContainer: {
    width: 80,
    height: 80,
    borderRadius: 24,
    backgroundColor: '#F0F0F0',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 24,
    overflow: 'hidden',
  },
  icon: { fontSize: 36 },
  heading: {
    fontSize: 22,
    fontWeight: '700',
    color: '#111111',
    letterSpacing: -0.3,
    textAlign: 'center',
    marginBottom: 8,
  },
  members: { fontSize: 13, color: '#888888', marginBottom: 12 },
  subheading: {
    fontSize: 15,
    color: '#888888',
    textAlign: 'center',
    marginBottom: 36,
    lineHeight: 22,
  },
  button: {
    backgroundColor: '#111111',
    borderRadius: 12,
    paddingVertical: 16,
    paddingHorizontal: 48,
    alignItems: 'center',
    width: '100%',
  },
  buttonDisabled: { opacity: 0.5 },
  buttonLabel: { color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
});

export default JoinInvite;
