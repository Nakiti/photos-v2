import React from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useBlockedUsers, useUnblockUser } from '../../../../hooks/useBlockedUsers';

const BlockedUsersScreen = () => {
  const { blockedUsers, isReady, isError, isFetching, refetch } = useBlockedUsers();
  const { mutate: unblock } = useUnblockUser();

  const emptyText = isError ? "Couldn't load your blocked users. Pull down to retry." : "You haven't blocked anyone";

  return (
    <FlatList
      style={styles.root}
      contentContainerStyle={styles.content}
      data={blockedUsers}
      keyExtractor={user => user.id}
      refreshing={false}
      onRefresh={refetch}
      renderItem={({ item }) => (
        <View style={styles.row}>
          <View style={styles.texts}>
            <Text style={styles.name} numberOfLines={1}>{item.name || item.handle || 'Unknown'}</Text>
            {!!item.handle && <Text style={styles.handle} numberOfLines={1}>@{item.handle}</Text>}
          </View>
          <TouchableOpacity
            style={styles.button}
            onPress={() => unblock(item)}
            accessibilityRole="button"
            accessibilityLabel={`Unblock ${item.name || item.handle || 'user'}`}
          >
            <Text style={styles.buttonLabel}>Unblock</Text>
          </TouchableOpacity>
        </View>
      )}
      ListEmptyComponent={
        !isReady || (isFetching && !isError)
          ? <ActivityIndicator style={styles.empty} size="small" color="#999" />
          : <Text style={[styles.empty, styles.emptyText]}>{emptyText}</Text>
      }
    />
  );
};

export default BlockedUsersScreen;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#FAFAFA',
  },
  content: {
    paddingHorizontal: 20,
    paddingBottom: 40,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#EBEBEB',
  },
  texts: {
    flex: 1,
    marginRight: 12,
  },
  name: {
    fontSize: 15,
    fontWeight: '600',
    color: '#111111',
  },
  handle: {
    marginTop: 2,
    fontSize: 13,
    color: '#AAAAAA',
  },
  button: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 11,
    backgroundColor: '#EFEFEF',
  },
  buttonLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#111111',
  },
  empty: {
    marginTop: 60,
  },
  emptyText: {
    fontSize: 14,
    color: '#AAAAAA',
    textAlign: 'center',
  },
});
