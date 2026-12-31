// list of group members, with search and member management for the owner and admins
import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, FlatList, Alert } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import MemberListItem from '../components/MemberListItem';
import {
  useGroupMembers,
  usePromoteGroupMember,
  useRemoveGroupMember,
  type EnrichedGroupMembership,
} from '../../../hooks/useGroupMembershipData';
import { useGroup } from '../../../hooks/useGroupData';
import { useAuth } from '../../../hooks/useAuth';
import SearchBar from '../../../components/SearchBar';
import { confirmAction, showActionMenu, type MenuAction } from '../../../components/actionMenu';

import GroupMembersHeader from '../components/GroupMembersHeader';

const showError = (fallback: string) => (err: any) =>
  Alert.alert('Error', err?.response?.data?.message ?? fallback);

const GroupMemberScreen = () => {
  const navigation = useNavigation<any>();
  const route = useRoute();
  const { groupId } = (route.params as any) ?? { groupId: undefined };
  const [searchText, setSearchText] = useState('');

  const { user: currentUser } = useAuth();
  const { group } = useGroup(groupId);
  const { members } = useGroupMembers(groupId);
  const { mutate: promoteMember } = usePromoteGroupMember();
  const { mutate: removeMember } = useRemoveGroupMember();

  const myRole = members.find(m => m.user.id === currentUser?.id)?.membership.role;
  const isAdminOrOwner = !!group && !!currentUser && (group.ownerId === currentUser.id || myRole === 'ADMIN');
  const canAddMembers = isAdminOrOwner || group?.addPermission === 'ANYONE';

  const filteredMembers = useMemo(() => {
    const query = searchText.trim().toLowerCase();
    if (!query) return members;
    return members.filter(({ user }) =>
      (user.name ?? '').toLowerCase().includes(query) || (user.handle ?? '').toLowerCase().includes(query)
    );
  }, [members, searchText]);

  const handleMenu = ({ user, membership }: EnrichedGroupMembership) => {
    const name = user.name || user.handle || 'this member';
    const target = { groupId, userId: user.id };
    const actions: MenuAction[] = [
      {
        label: 'Remove from group',
        destructive: true,
        onPress: () => confirmAction('Remove Member', `Remove ${name} from this group?`, {
          label: 'Remove',
          destructive: true,
          onPress: () => removeMember(target, { onError: showError('Failed to remove member.') }),
        }),
      },
    ];
    if (membership.role !== 'ADMIN') {
      actions.unshift({
        label: 'Make admin',
        onPress: () => confirmAction('Make Admin', `${name} will be able to add, remove and promote members.`, {
          label: 'Make Admin',
          onPress: () => promoteMember(target, { onError: showError('Failed to make this member an admin.') }),
        }),
      });
    }
    showActionMenu(name, actions);
  };

  return (
    <View style={styles.container}>
        <GroupMembersHeader
            onAddMembers={canAddMembers ? () => navigation.navigate('AddGroupMembers', { groupId }) : undefined}
        />
        <SearchBar value={searchText} onChangeText={setSearchText} placeholder="Search members" />
        <FlatList
            data={filteredMembers}
            keyExtractor={(item) => item.membership.id}
            keyboardShouldPersistTaps="handled"
            ItemSeparatorComponent={Separator}
            renderItem={({ item }) => {
                const isOwner = item.user.id === group?.ownerId;
                const canManage = isAdminOrOwner && !isOwner && item.user.id !== currentUser?.id;
                return (
                    <MemberListItem
                        name={item.user.name || item.user.handle || 'Member'}
                        handle={item.user.handle}
                        avatarUrl={item.user.avatarUrl}
                        role={isOwner ? 'OWNER' : item.membership.role}
                        onPressMenu={canManage ? () => handleMenu(item) : undefined}
                    />
                );
            }}
            ListEmptyComponent={
            <View style={styles.empty}>
                <Text style={styles.emptyText}>
                {searchText.trim() ? 'No members match your search' : 'No members'}
                </Text>
            </View>
            }
        />
    </View>
  );
};

const Separator = () => <View style={styles.separator} />;

const styles = StyleSheet.create({
  container: {
    flex: 1, backgroundColor: '#fff'
  },
  empty: {
    padding: 24,
  },
  emptyText: {
    color: '#666',
    textAlign: 'center',
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: '#eee',
    marginLeft: 68,
  },
});

export default GroupMemberScreen;
