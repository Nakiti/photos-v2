import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { Q } from '@nozbe/watermelondb';
import { useDatabase } from '@nozbe/watermelondb/react';
import Photo from '../../../db/models/Photo';
import { usePreferences } from '../../../hooks/usePreferences';
import { setPreference } from '../../../services/preferences.service';
import { mayBeCellular, WAITING_STATUSES } from '../../../services/uploadQueue.service';
import { useAuthStore } from '../../../stores/auth.store';

/** Says when this gallery's uploads are held back until Wi-Fi, and offers cellular instead. */
const CellularUploadNotice = ({ galleryId, top }: { galleryId: string; top: number }) => {
  const database = useDatabase();
  const userId = useAuthStore(state => state.user?.id);
  const preferences = usePreferences();
  const [onCellular, setOnCellular] = useState(false);
  const [waiting, setWaiting] = useState(0);

  useEffect(() => NetInfo.addEventListener(state => {
    setOnCellular(state.isConnected !== false && mayBeCellular(state.type));
  }), []);

  useEffect(() => {
    if (!userId) return;
    const subscription = database.collections
      .get<Photo>('photos')
      .query(
        Q.where('gallery_id', galleryId),
        Q.where('uploader_id', userId),
        Q.where('status', Q.oneOf(WAITING_STATUSES)),
        // Photos held back by the upload limit wouldn't start on cellular either.
        Q.or(Q.where('retry_after', null), Q.where('retry_after', Q.lte(Date.now()))),
      )
      // The throttled count can miss the last of several quick changes.
      .observeCount(false)
      .subscribe(setWaiting);
    return () => subscription.unsubscribe();
  }, [database, galleryId, userId]);

  if (!onCellular || waiting === 0 || preferences?.syncOverCellular !== false) return null;

  const enableCellular = () => {
    setPreference('syncOverCellular', true).catch(error =>
      console.error('Could not turn on cellular uploads:', error));
  };

  return (
    <View style={[styles.root, { top }]}>
      <View style={styles.textStack}>
        <Text style={styles.title}>
          {`${waiting} ${waiting === 1 ? 'photo' : 'photos'} waiting for Wi-Fi`}
        </Text>
        <Text style={styles.subtitle}>Uploading now turns on Sync over Cellular.</Text>
      </View>
      <TouchableOpacity onPress={enableCellular} accessibilityRole="button" hitSlop={10}>
        <Text style={styles.action}>Use cellular</Text>
      </TouchableOpacity>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    position: 'absolute',
    left: 12,
    right: 12,
    zIndex: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: 'rgba(17,17,17,0.9)',
  },
  textStack: { flex: 1 },
  title: { fontSize: 14, fontWeight: '600', color: '#FFFFFF' },
  subtitle: { fontSize: 12, color: '#BBBBBB', marginTop: 2 },
  action: { fontSize: 14, fontWeight: '600', color: '#4DA3FF' },
});

export default CellularUploadNotice;
