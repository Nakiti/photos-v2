import React, { useMemo, useState } from 'react';
import {
  View,
  StyleSheet,
  SafeAreaView,
  TextInput,
  FlatList,
  ActivityIndicator,
  Text,
  TouchableOpacity,
  Alert,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useMemberships, useMyMembership, useDenyOrRemoveMember, usePromoteMember } from '../../../hooks/useMembershipData';
import { useGallery } from '../../../hooks/useGalleryData';
import { useAuth } from '../../../hooks/useAuth';
import { useBlockedUsers, useBlockUser, useUnblockUser } from '../../../hooks/useBlockedUsers';
import ReportModal, { ReportTarget } from '../../../components/ReportModal';
import MemberItem from '../components/MemberItem';
import UserInfoCard from '../../../components/UserInfoCard';
import { confirmAction, confirmBlock, showActionMenu, type MenuAction } from '../../../components/actionMenu';

type DisplayUser = {
  id: string;
  name: string;
  handle: string;
  avatarUri?: string;
  role: string;
  bio?: string;
  groups?: string[];
};

const showError = (fallback: string) => (err: any) =>
  Alert.alert('Error', err?.response?.data?.message ?? fallback);

const GalleryMembersScreen = () => {
  const navigation = useNavigation<any>();
  const route = useRoute();
  const { galleryId } = route.params as { galleryId: string };

  const [searchText, setSearchText] = useState('');
  const [selectedMember, setSelectedMember] = useState<DisplayUser | null>(null);

  const { acceptedMembers, isLoading } = useMemberships(galleryId);
  const { data: myMembership } = useMyMembership(galleryId);
  const { gallery } = useGallery(galleryId);
  const { user: currentUser } = useAuth();
  const { mutate: removeMember } = useDenyOrRemoveMember();
  const { mutate: promoteMember } = usePromoteMember();

  const isAdminOrOwner = useMemo(() => {
    if (!currentUser || !gallery) return false;
    if (gallery.ownerId === currentUser.id) return true;
    return myMembership?.role === 'ADMIN';
  }, [currentUser, gallery, myMembership]);
  const canAddMembers = isAdminOrOwner || gallery?.addPermission === 'ANYONE';

  const displayMembers = useMemo(() =>
    acceptedMembers.map(m => ({
      id: m.user.id,
      name: m.user.name || m.user.handle || 'Unknown',
      handle: m.user.handle,
      avatarUri: m.user.avatarUrl,
      role: m.membership.role,
      bio: undefined,
      groups: undefined,
    })),
    [acceptedMembers]
  );

  const filteredMembers = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return displayMembers;
    return displayMembers.filter(m =>
      m.name.toLowerCase().includes(q) || m.handle.toLowerCase().includes(q)
    );
  }, [displayMembers, searchText]);

  const { blockedIds } = useBlockedUsers();
  const { mutate: blockUser } = useBlockUser();
  const { mutate: unblockUser } = useUnblockUser();
  const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null);

  const handleRightPress = (member: DisplayUser) => {
    const { id, name, handle, avatarUri: avatarUrl } = member;
    const target = { galleryId, userId: id };
    // Nobody can change or remove the owner
    const canManage = isAdminOrOwner && id !== gallery?.ownerId;

    const actions: MenuAction[] = [];
    if (canManage && member.role !== 'ADMIN') {
      actions.push({
        label: 'Make admin',
        onPress: () => confirmAction('Make Admin', `${name} will be able to add, remove and promote members.`, {
          label: 'Make Admin',
          onPress: () => promoteMember(target, { onError: showError('Failed to make this member an admin.') }),
        }),
      });
    }
    if (canManage) {
      actions.push({
        label: 'Remove from gallery',
        destructive: true,
        onPress: () => confirmAction('Remove Member', `Remove ${name} from this gallery?`, {
          label: 'Remove',
          destructive: true,
          onPress: () => removeMember(target, { onError: showError('Failed to remove member.') }),
        }),
      });
    }
    actions.push(
      { label: 'Report user', onPress: () => setReportTarget({ type: 'USER', id }) },
      blockedIds.has(id)
        ? { label: 'Unblock user', onPress: () => unblockUser({ id }) }
        : {
            label: 'Block user',
            destructive: true,
            onPress: () => confirmBlock(name, () => blockUser({ id, name, handle, avatarUrl })),
          },
    );
    showActionMenu(name, actions);
  };

  // An element, not a component: a new component type on each render would drop the keyboard.
  const listHeader = (
    <View style={styles.searchWrap}>
      <View style={styles.searchBar}>
        <Ionicons name="search" size={16} color="#BBBBBB" style={{ marginRight: 8 }} />
        <TextInput
          style={styles.searchInput}
          placeholder="Search members"
          placeholderTextColor="#CCCCCC"
          value={searchText}
          onChangeText={setSearchText}
          autoCorrect={false}
        />
        {searchText.length > 0 && (
          <TouchableOpacity onPress={() => setSearchText('')} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Ionicons name="close-circle" size={16} color="#CCCCCC" />
          </TouchableOpacity>
        )}
      </View>
      {canAddMembers && (
        <TouchableOpacity
          style={styles.addButton}
          onPress={() => navigation.navigate('AddGalleryMembers', { galleryId })}
          activeOpacity={0.7}
        >
          <Ionicons name="person-add-outline" size={16} color="#FFFFFF" />
          <Text style={styles.addButtonText}>Add members</Text>
        </TouchableOpacity>
      )}
    </View>
  );

  return (
    <View style={styles.root}>
      <SafeAreaView style={{ flex: 1 }}>
        {isLoading ? (
          <View style={styles.center}>
            <ActivityIndicator size="small" color="#999" />
          </View>
        ) : (
          <FlatList
            data={filteredMembers}
            keyExtractor={(item) => String(item.id)}
            renderItem={({ item }) => {
              const isSelf = item.id === currentUser?.id;
              return (
                <MemberItem
                  name={item.name}
                  role={item.id === gallery?.ownerId ? 'Owner' : item.role}
                  handle={item.handle}
                  avatarUri={item.avatarUri}
                  onPressLeft={() => setSelectedMember(item)}
                  onPressRight={isSelf ? undefined : () => handleRightPress(item)}
                />
              );
            }}
            ListHeaderComponent={listHeader}
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={
              <View style={styles.empty}>
                <Text style={styles.emptyText}>No members found</Text>
              </View>
            }
          />
        )}

        {selectedMember && (
          <UserInfoCard
            onDismiss={() => setSelectedMember(null)}
            profilePicture={selectedMember.avatarUri}
            name={selectedMember.name}
            handle={selectedMember.handle}
            bio={selectedMember.bio}
            groups={selectedMember.groups}
          />
        )}
      </SafeAreaView>
      <ReportModal target={reportTarget} onClose={() => setReportTarget(null)} />
    </View>
  );
};

export default GalleryMembersScreen;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#FAFAFA',
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // Search
  searchWrap: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    backgroundColor: '#FAFAFA',
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EFEFEF',
    borderRadius: 11,
    height: 38,
    paddingHorizontal: 12,
  },
  searchInput: {
    flex: 1,
    height: '100%',
    fontSize: 14,
    color: '#111111',
    padding: 0,
  },
  addButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 40,
    marginTop: 12,
    borderRadius: 11,
    backgroundColor: '#111111',
  },
  addButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#FFFFFF',
  },

  // List
  listContent: {
    paddingBottom: 40,
  },

  // Empty
  empty: {
    paddingTop: 60,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 14,
    color: '#AAAAAA',
    fontWeight: '400',
  },
});
