import React, { useEffect, useMemo, useState } from 'react';
import { 
  View, 
  Text, 
  StyleSheet, 
  TouchableOpacity, 
  SafeAreaView, 
  ActivityIndicator,
  ScrollView,
  RefreshControl
} from 'react-native';
import FastImage from 'react-native-fast-image';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useNavigation } from '@react-navigation/native';
import { useDatabase } from '@nozbe/watermelondb/react';
import {
  useNotifications,
  useMarkNotificationAsRead,
  useMarkAllNotificationsAsRead,
  EnrichedNotification,
} from '../../../hooks/useNotificationData';
import Photo from '../../../db/models/Photo';
import { formatTimestamp, getNotificationTarget, parseNotificationData } from '../notificationHelpers';

// --- Types ---
type NotificationType = 'LIKE' | 'COMMENT' | 'INVITE' | 'SYSTEM';

// --- Components ---

const NotificationItem = ({ item }: { item: EnrichedNotification }) => {
    const { mutate: markAsRead } = useMarkNotificationAsRead();
    const notification = item.notification;
    const actor = item.actor;
    const navigation = useNavigation<any>();
    const database = useDatabase();

    // Parse notification data
    const notificationData = parseNotificationData(notification.data);
    const galleryName = notificationData.galleryName;
    const previewText = notificationData.previewText;
    const thumbnailUrl = notificationData.thumbnailUrl;

    const handlePress = async () => {
        if (!notification.isRead) {
            markAsRead(notification.id);
        }

        let target = getNotificationTarget(notification);
        if (target?.screen === 'SingleImage') {
            // The photo viewer only shows photos stored on this device. If this one
            // isn't (deleted, or not synced yet), open its gallery, which syncs.
            const { galleryId, initialPhotoId } = target.params;
            const photo = await database.collections.get<Photo>('photos').find(initialPhotoId).catch(() => null);
            if (!photo) target = { screen: 'Gallery', params: { galleryId } };
        }
        if (target) navigation.navigate('Gallery', target);
    };
    
    // Helper to render content based on type
    const renderContent = () => {
        const actorName = actor.name || actor.handle || 'Someone';
        switch (notification.type) {
            case 'LIKE':
                return (
                    <Text style={styles.text} numberOfLines={2}>
                        <Text style={styles.name}>{actorName}</Text> liked your photo.
                    </Text>
                );
            case 'COMMENT':
                return (
                    <Text style={styles.text} numberOfLines={2}>
                        <Text style={styles.name}>{actorName}</Text> commented: <Text style={styles.commentText}>"{previewText || '...'}"</Text>
                    </Text>
                );
            case 'INVITE':
                return (
                    <Text style={styles.text} numberOfLines={2}>
                        <Text style={styles.name}>{actorName}</Text> invited you to join <Text style={styles.galleryName}>{galleryName || 'a gallery'}</Text>.
                    </Text>
                );
            case 'SYSTEM':
                return (
                    <Text style={styles.text} numberOfLines={2}>
                        {previewText || 'New notification.'}
                    </Text>
                );
            default:
                return <Text style={styles.text}>New notification.</Text>;
        }
    };

    const actorName = actor.name || actor.handle || 'Someone';
    const avatarUrl = actor.avatarUrl;
    const initials = actorName[0]?.toUpperCase() || '?';

    return (
        <TouchableOpacity 
            style={[styles.itemContainer, !notification.isRead && styles.unreadContainer]} 
            activeOpacity={0.7}
            onPress={handlePress}
        >
            {/* 1. Avatar */}
            <View style={styles.left}>
                {avatarUrl ? (
                    <FastImage 
                        source={{ uri: avatarUrl }} 
                        style={styles.avatar} 
                    />
                ) : (
                    <View style={[styles.avatar, styles.avatarPlaceholder]}>
                        <Text style={styles.initials}>{initials}</Text>
                    </View>
                )}
                
                {/* Type Badge (Icon overlay) */}
                <View style={[styles.iconBadge, { backgroundColor: getIconColor(notification.type) }]}>
                    <Ionicons name={getIconName(notification.type)} size={10} color="#FFF" />
                </View>
            </View>

            {/* 2. Content */}
            <View style={styles.center}>
                {renderContent()}
                <Text style={styles.timestamp}>{formatTimestamp(notification.createdAt)}</Text>
            </View>

            {/* 3. Right Side (Thumbnail or Dot) */}
            <View style={styles.right}>
                {thumbnailUrl ? (
                    <FastImage 
                        source={{ uri: thumbnailUrl }} 
                        style={styles.thumbnail} 
                    />
                ) : !notification.isRead ? (
                    <View style={styles.blueDot} />
                ) : null}
            </View>
        </TouchableOpacity>
    );
};

// --- Helpers ---
const getIconName = (type: NotificationType) => {
    switch (type) {
        case 'LIKE': return 'heart';
        case 'COMMENT': return 'chatbubble';
        case 'INVITE': return 'people';
        case 'SYSTEM': return 'notifications';
        default: return 'notifications';
    }
};

const getIconColor = (type: NotificationType) => {
    switch (type) {
        case 'LIKE': return '#FF2D55'; // Red/Pink
        case 'COMMENT': return '#34C759'; // Green
        case 'INVITE': return '#007AFF'; // Blue
        case 'SYSTEM': return '#8E8E93'; // Gray
        default: return '#8E8E93';
    }
};

// --- Main Screen ---
const NotificationHubScreen = () => {
    const { notifications, isLoading, refetch } = useNotifications();
    const { mutate: markAllAsRead, isPending: isMarkingAll } = useMarkAllNotificationsAsRead();

    // Opening the screen always checks for new notifications
    useEffect(() => { refetch(); }, [refetch]);

    const [refreshing, setRefreshing] = useState(false);
    const onRefresh = async () => {
        setRefreshing(true);
        await refetch();
        setRefreshing(false);
    };

    // Grouping Logic (Simple Split)
    const newNotifications = useMemo(() => 
        notifications.filter(n => !n.notification.isRead),
        [notifications]
    );
    const earlierNotifications = useMemo(() => 
        notifications.filter(n => n.notification.isRead),
        [notifications]
    );

    if (isLoading) {
        return (
            <View style={styles.root}>
                <SafeAreaView style={styles.safeArea}>
                    <View style={styles.loadingContainer}>
                        <ActivityIndicator size="large" color="#007AFF" />
                    </View>
                </SafeAreaView>
            </View>
        );
    }

    return (
        <View style={styles.root}>
            <SafeAreaView style={styles.safeArea}>
                <ScrollView
                    contentContainerStyle={styles.scrollContent}
                    refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#999" colors={['#999']} />}
                >
                    {/* Section: NEW */}
                    {newNotifications.length > 0 && (
                        <View style={styles.section}>
                            <View style={styles.sectionHeader}>
                                <Text style={styles.sectionTitle}>New</Text>
                                <TouchableOpacity
                                    onPress={() => markAllAsRead()}
                                    disabled={isMarkingAll}
                                    activeOpacity={0.5}
                                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                                    accessibilityRole="button"
                                >
                                    <Text style={styles.markAllText}>Mark all as read</Text>
                                </TouchableOpacity>
                            </View>
                            {newNotifications.map(item => (
                                <NotificationItem key={item.notification.id} item={item} />
                            ))}
                        </View>
                    )}

                    {/* Section: EARLIER */}
                    {earlierNotifications.length > 0 && (
                        <View style={styles.section}>
                            <Text style={styles.sectionTitle}>Earlier</Text>
                            {earlierNotifications.map(item => (
                                <NotificationItem key={item.notification.id} item={item} />
                            ))}
                        </View>
                    )}

                    {notifications.length === 0 && !isLoading && (
                        <View style={styles.emptyState}>
                            <Ionicons name="notifications-off-outline" size={48} color="#C7C7CC" />
                            <Text style={styles.emptyText}>No notifications yet</Text>
                        </View>
                    )}
                </ScrollView>
            </SafeAreaView>
        </View>
    );
};

const styles = StyleSheet.create({
    root: {
        flex: 1,
        backgroundColor: '#FFFFFF',
    },
    safeArea: {
        flex: 1,
    },
    
    // Header
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 24,
        paddingVertical: 16,
        borderBottomWidth: 1,
        borderBottomColor: '#F9F9F9',
    },
    headerTitle: {
        fontSize: 28,
        fontWeight: '700',
        color: '#000',
        letterSpacing: -0.5,
    },

    // Content
    scrollContent: {
        paddingBottom: 40,
    },
    section: {
        marginTop: 24,
    },
    sectionHeader: {
        flexDirection: 'row',
        alignItems: 'baseline',
        justifyContent: 'space-between',
        paddingRight: 24,
    },
    markAllText: {
        fontSize: 13,
        fontWeight: '600',
        color: '#007AFF',
    },
    sectionTitle: {
        fontSize: 16,
        fontWeight: '700',
        color: '#000',
        marginLeft: 24,
        marginBottom: 12,
    },

    // Notification Item
    itemContainer: {
        flexDirection: 'row',
        paddingVertical: 12,
        paddingHorizontal: 24,
        alignItems: 'flex-start',
    },
    unreadContainer: {
        backgroundColor: '#F2F8FF', // Very subtle blue tint for unread
    },
    
    // Left (Avatar)
    left: {
        position: 'relative',
        marginRight: 12,
    },
    avatar: {
        width: 44,
        height: 44,
        borderRadius: 22,
        backgroundColor: '#F2F2F7',
    },
    avatarPlaceholder: {
        alignItems: 'center',
        justifyContent: 'center',
    },
    initials: {
        fontSize: 18,
        fontWeight: '600',
        color: '#8E8E93',
    },
    iconBadge: {
        position: 'absolute',
        bottom: -2,
        right: -2,
        width: 18,
        height: 18,
        borderRadius: 9,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: 2,
        borderColor: '#FFFFFF',
    },

    // Center (Text)
    center: {
        flex: 1,
        justifyContent: 'center',
        minHeight: 44, // Align with avatar height
    },
    text: {
        fontSize: 15,
        color: '#333',
        lineHeight: 20,
    },
    name: {
        fontWeight: '700',
        color: '#000',
    },
    commentText: {
        color: '#555',
    },
    galleryName: {
        fontWeight: '600',
        color: '#007AFF',
    },
    timestamp: {
        fontSize: 12,
        color: '#8E8E93',
        marginTop: 4,
    },

    // Right (Thumbnail)
    right: {
        marginLeft: 12,
        justifyContent: 'center',
        height: 44,
    },
    thumbnail: {
        width: 44,
        height: 44,
        borderRadius: 6,
        backgroundColor: '#F2F2F7',
    },
    blueDot: {
        width: 8,
        height: 8,
        borderRadius: 4,
        backgroundColor: '#007AFF',
    },

    // Loading State
    loadingContainer: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },

    // Empty State
    emptyState: {
        alignItems: 'center',
        justifyContent: 'center',
        marginTop: 100,
        opacity: 0.5,
    },
    emptyText: {
        marginTop: 12,
        fontSize: 16,
        fontWeight: '600',
        color: '#8E8E93',
    },
});

export default NotificationHubScreen;