import { ActionSheetIOS, Alert, Platform } from 'react-native';

export type MenuAction = { label: string; onPress: () => void; destructive?: boolean };

/** Shows a list of actions. Android alerts fit three buttons, so further actions go behind "More…". */
export function showActionMenu(title: string, actions: MenuAction[]) {
  if (Platform.OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title,
        options: ['Cancel', ...actions.map(a => a.label)],
        cancelButtonIndex: 0,
        destructiveButtonIndex: actions.flatMap((a, i) => (a.destructive ? [i + 1] : [])),
      },
      index => { if (index > 0) actions[index - 1]?.onPress(); },
    );
    return;
  }
  const shown = actions.length <= 3
    ? actions
    : [...actions.slice(0, 2), { label: 'More…', onPress: () => showActionMenu(title, actions.slice(2)) }];
  const buttons = shown.map(a => ({ text: a.label, onPress: a.onPress }));
  Alert.alert(
    title,
    undefined,
    // With three actions there is no room for Cancel; tapping outside closes it.
    buttons.length < 3 ? [{ text: 'Cancel', style: 'cancel' }, ...buttons] : buttons,
    { cancelable: true },
  );
}

export function confirmBlock(name: string, onConfirm: () => void) {
  Alert.alert(
    `Block ${name}?`,
    "You won't see their photos. They can't find you in search or add you to galleries and groups, and you won't get notifications from each other. They aren't told.",
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Block', style: 'destructive', onPress: onConfirm },
    ],
  );
}

export const confirmAction = (title: string, message: string, action: MenuAction) =>
  Alert.alert(title, message, [
    { text: 'Cancel', style: 'cancel' },
    { text: action.label, style: action.destructive ? 'destructive' : 'default', onPress: action.onPress },
  ]);
