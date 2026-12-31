import { ActionSheetIOS, Alert, Platform } from 'react-native';

export type MenuAction = { text: string; onPress: () => void; destructive?: boolean };

/** Shows a menu of actions. Android alerts fit at most two besides Cancel. */
export const showActionMenu = (title: string, actions: MenuAction[]) => {
  if (Platform.OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title,
        options: ['Cancel', ...actions.map(a => a.text)],
        cancelButtonIndex: 0,
        destructiveButtonIndex: actions.flatMap((a, i) => (a.destructive ? [i + 1] : [])),
      },
      index => actions[index - 1]?.onPress(),
    );
    return;
  }
  Alert.alert(title, undefined, [
    { text: 'Cancel', style: 'cancel' },
    ...actions.map(a => ({ text: a.text, onPress: a.onPress })),
  ], { cancelable: true });
};

export const confirmAction = (title: string, message: string, action: MenuAction) =>
  Alert.alert(title, message, [
    { text: 'Cancel', style: 'cancel' },
    { text: action.text, style: action.destructive ? 'destructive' : 'default', onPress: action.onPress },
  ]);
