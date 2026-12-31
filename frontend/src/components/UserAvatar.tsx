import React from 'react';
import { StyleSheet, Text, View, type ViewStyle } from 'react-native';
import FastImage from 'react-native-fast-image';

type Props = { uri?: string | null; name?: string | null; size: number; style?: ViewStyle };

/** A person's picture, or their initial if they have none. */
const UserAvatar = ({ uri, name, size, style }: Props) => (
  <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }, style]}>
    {uri ? (
      <FastImage source={{ uri }} style={StyleSheet.absoluteFill} resizeMode={FastImage.resizeMode.cover} />
    ) : (
      <Text style={[styles.initial, { fontSize: size * 0.4 }]}>{(name ?? '').trim().slice(0, 1).toUpperCase()}</Text>
    )}
  </View>
);

const styles = StyleSheet.create({
  avatar: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden', backgroundColor: '#EFEFEF' },
  initial: { fontWeight: '600', color: '#888888' },
});

export default UserAvatar;
