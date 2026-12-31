import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { isAxiosError } from 'axios';
import { useAuth } from '../../../hooks/useAuth';

const CONSEQUENCES = [
  'Your profile, likes and memberships are deleted.',
  'All photos you uploaded are deleted, including those in other people’s galleries.',
  'Galleries and groups you own are handed over to another member. Those with no other members are deleted, with everything in them.',
  'Photos still waiting to upload are removed from this device.',
];

const errorMessage = (error: unknown): string => {
  if (!isAxiosError(error)) return 'Something went wrong. Please try again.';
  if (!error.response) return 'Couldn’t reach the server. Check your connection and try again.';
  if (error.response.status === 403) return 'Incorrect password.';
  if (error.response.status === 429) return 'Too many attempts. Please try again later.';
  return 'Couldn’t delete your account. Please try again.';
};

const DeleteAccountScreen = () => {
  const { deleteAccount } = useAuth();
  const [password, setPassword] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isDisabled = isDeleting || password.length === 0;

  const handleDelete = async () => {
    if (isDisabled) return;
    setError(null);
    setIsDeleting(true);
    try {
      // On success the user is signed out, which replaces this screen.
      await deleteAccount(password);
    } catch (e) {
      setError(errorMessage(e));
      setIsDeleting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.select({ ios: 'padding', android: undefined })}
      style={styles.root}
    >
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>This can’t be undone</Text>
        {CONSEQUENCES.map(text => (
          <View key={text} style={styles.item}>
            <Text style={styles.bullet}>•</Text>
            <Text style={styles.itemText}>{text}</Text>
          </View>
        ))}

        <Text style={styles.label}>Enter your password to confirm</Text>
        <TextInput
          style={styles.input}
          value={password}
          onChangeText={text => {
            setPassword(text);
            setError(null);
          }}
          placeholder="Password"
          placeholderTextColor="#AAAAAA"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="password"
          editable={!isDeleting}
          returnKeyType="done"
          accessibilityLabel="Password"
        />
        {error && <Text style={styles.error} accessibilityRole="alert">{error}</Text>}

        <TouchableOpacity
          style={[styles.button, isDisabled && styles.buttonDisabled]}
          onPress={handleDelete}
          disabled={isDisabled}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Delete my account"
          accessibilityState={{ disabled: isDisabled, busy: isDeleting }}
        >
          {isDeleting ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Text style={styles.buttonText}>Delete My Account</Text>
          )}
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#FAFAFA',
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 24,
    paddingBottom: 60,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    color: '#111111',
    letterSpacing: -0.3,
    marginBottom: 14,
  },
  item: {
    flexDirection: 'row',
    marginBottom: 10,
  },
  bullet: {
    fontSize: 15,
    lineHeight: 21,
    color: '#666666',
    marginRight: 8,
  },
  itemText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 21,
    color: '#666666',
  },
  label: {
    fontSize: 14,
    fontWeight: '600',
    color: '#111111',
    marginTop: 18,
    marginBottom: 8,
  },
  input: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#E5E5E5',
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 15,
    color: '#111111',
  },
  error: {
    fontSize: 14,
    color: '#CC3333',
    marginTop: 8,
  },
  button: {
    height: 48,
    borderRadius: 14,
    backgroundColor: '#CC3333',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 20,
  },
  buttonDisabled: {
    opacity: 0.4,
  },
  buttonText: {
    fontSize: 15,
    fontWeight: '600',
    color: '#FFFFFF',
  },
});

export default DeleteAccountScreen;
