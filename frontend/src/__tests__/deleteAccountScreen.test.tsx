import React from 'react';
import { ActivityIndicator, Text, TextInput } from 'react-native';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
import { AxiosError } from 'axios';

const mockDeleteAccount = jest.fn();
jest.mock('../hooks/useAuth', () => ({ useAuth: () => ({ deleteAccount: mockDeleteAccount }) }));

import DeleteAccountScreen from '../features/profile/screens/DeleteAccountScreen';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const httpError = (status: number) => new AxiosError('failed', undefined, undefined, undefined, { status } as any);

const render = async () => {
  let screen!: ReactTestRenderer;
  await act(async () => { screen = create(<DeleteAccountScreen />); });
  const button = () => screen.root.findAll(n => n.props.accessibilityLabel === 'Delete my account' && !!n.props.onPress)[0];
  return {
    button,
    type: (text: string) => act(async () => { screen.root.findByType(TextInput).props.onChangeText(text); }),
    press: () => act(async () => { button().props.onPress(); }),
    texts: () => screen.root.findAllByType(Text).map(t => t.props.children),
    busy: () => screen.root.findAllByType(ActivityIndicator).length > 0,
  };
};

// The first render loads React Native's components, which is slow without a warm cache.
beforeAll(async () => { await render(); }, 60_000);
beforeEach(() => mockDeleteAccount.mockReset());

it('needs a password', async () => {
  const s = await render();
  expect(s.button().props.disabled).toBe(true);
  await s.press();
  expect(mockDeleteAccount).not.toHaveBeenCalled();
});

it.each([
  ['a wrong password', httpError(403), 'Incorrect password.'],
  ['too many attempts', httpError(429), 'Too many attempts. Please try again later.'],
  ['being offline', new AxiosError('Network Error'), 'Couldn’t reach the server. Check your connection and try again.'],
  ['a server error', httpError(500), 'Couldn’t delete your account. Please try again.'],
])('explains %s and allows another try', async (_name, error, message) => {
  mockDeleteAccount.mockRejectedValue(error);
  const s = await render();
  await s.type('pw');
  await s.press();
  expect(s.texts()).toContain(message);
  expect(s.button().props.disabled).toBe(false);
});

it('shows progress and ignores further taps while deleting', async () => {
  mockDeleteAccount.mockReturnValue(new Promise(() => {}));
  const s = await render();
  await s.type('pw');
  await s.press();
  expect(s.busy()).toBe(true);
  await s.press();
  expect(mockDeleteAccount).toHaveBeenCalledTimes(1);
  expect(mockDeleteAccount).toHaveBeenCalledWith('pw');
});
