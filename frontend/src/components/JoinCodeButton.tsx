import React from 'react';
import { Share, StyleSheet, Text, TouchableOpacity } from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { formatJoinCode } from '../features/join/joinCode';

export const inviteMessage = (name: string, shareLink: string, joinCode?: string) =>
  `Join "${name}" on Focal!\n${shareLink}` +
  (joinCode ? `\nOr enter the code ${formatJoinCode(joinCode)} in the app.` : '');

/** Shows a join code. Tapping it opens the share sheet, which can also copy it. */
const JoinCodeButton = ({ code }: { code: string }) => {
  const formatted = formatJoinCode(code);

  const handlePress = async () => {
    try {
      await Share.share({ message: formatted });
    } catch (error) {
      console.error('Error sharing code:', error);
    }
  };

  return (
    <TouchableOpacity
      style={styles.root}
      onPress={handlePress}
      activeOpacity={0.6}
      accessibilityRole="button"
      accessibilityLabel={`Join code ${code.split('').join(' ')}. Copy or share`}
    >
      <Text style={styles.label}>Join code</Text>
      <Text style={styles.code}>{formatted}</Text>
      <Ionicons name="copy-outline" size={16} color="#888888" />
    </TouchableOpacity>
  );
};

const styles = StyleSheet.create({
  root: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    marginBottom: 16,
  },
  label: {
    fontSize: 14,
    color: '#888888',
  },
  code: {
    fontSize: 20,
    fontWeight: '700',
    color: '#111111',
    letterSpacing: 1.5,
  },
});

export default JoinCodeButton;
