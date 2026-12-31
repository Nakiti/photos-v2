import React from 'react';
import { act, create, ReactTestRenderer } from 'react-test-renderer';

jest.mock('@sentry/react-native', () => ({ captureException: jest.fn() }));
jest.mock('react-native-keychain', () => ({}));
jest.mock('react-native-vector-icons/Ionicons', () => 'Ionicons');
jest.mock('react-native-paper', () => ({
  TextInput: 'TextInput',
  Button: 'Button',
  Text: 'Text',
  useTheme: () => ({ colors: {} }),
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
  useRoute: () => ({ params: { email: 'a@example.com' } }),
}));

import ResetPasswordScreen from '../features/auth/ResetPasswordScreen';
import apiClient from '../services/apiClient';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

it('sends the email the code was requested for along with the code', async () => {
  const post = jest.spyOn(apiClient, 'post').mockResolvedValue({ data: {} });
  let screen!: ReactTestRenderer;
  await act(async () => { screen = create(<ResetPasswordScreen />); });

  const type = (label: string, text: string) =>
    act(async () => { screen.root.findByProps({ label }).props.onChangeText(text); });
  await type('6-digit code', '012345');
  await type('New password', 'NewPassw0rd');
  await type('Confirm new password', 'NewPassw0rd');
  await act(async () => { await screen.root.findByProps({ mode: 'contained' }).props.onPress(); });

  expect(post).toHaveBeenCalledWith('/api/v1/auth/reset-password', {
    email: 'a@example.com', code: '012345', newPassword: 'NewPassw0rd',
  });
});
