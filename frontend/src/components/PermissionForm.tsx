import React, { useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, Alert,
  SafeAreaView, ActivityIndicator,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import Ionicons from 'react-native-vector-icons/Ionicons';

type Props<T extends string> = {
  title: string;
  options: { value: T; title: string; subtitle: string }[];
  /** The saved value. Undefined until it has loaded. */
  current?: T;
  isLoading: boolean;
  canEdit: boolean;
  onSave: (value: T) => Promise<unknown>;
};

/** Lets the owner pick one permission value, saves it and goes back. */
const PermissionForm = <T extends string,>({ title, options, current, isLoading, canEdit, onSave }: Props<T>) => {
  const navigation = useNavigation();
  const [picked, setPicked] = useState<T | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const selected = picked ?? current;
  const isDisabled = selected === current || isSaving;

  const handleSave = async () => {
    if (!selected || isDisabled) return;
    setIsSaving(true);
    try {
      await onSave(selected);
      navigation.goBack();
    } catch (err: any) {
      Alert.alert('Error', err?.response?.data?.message ?? 'Failed to update permission.');
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator size="small" color="#999" />
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.content}>
          <Text style={styles.sectionLabel}>{title}</Text>
          <View style={styles.card}>
            {options.map((item, index) => (
              <TouchableOpacity
                key={item.value}
                style={[styles.optionRow, index === options.length - 1 && styles.optionRowLast]}
                onPress={() => setPicked(item.value)}
                disabled={!canEdit || isSaving}
                activeOpacity={0.5}
                accessibilityState={{ selected: selected === item.value }}
              >
                <View style={styles.optionText}>
                  <Text style={styles.optionTitle}>{item.title}</Text>
                  <Text style={styles.optionSubtitle}>{item.subtitle}</Text>
                </View>
                {selected === item.value && <Ionicons name="checkmark" size={18} color="#111111" />}
              </TouchableOpacity>
            ))}
          </View>
        </View>
        {canEdit && (
          <View style={styles.footer}>
            <TouchableOpacity
              style={[styles.saveBtn, isDisabled && styles.saveBtnDisabled]}
              onPress={handleSave}
              disabled={isDisabled}
              activeOpacity={0.7}
            >
              {isSaving ? (
                <ActivityIndicator color="#BBBBBB" />
              ) : (
                <Text style={[styles.saveBtnText, isDisabled && styles.saveBtnTextDisabled]}>Save changes</Text>
              )}
            </TouchableOpacity>
          </View>
        )}
      </SafeAreaView>
    </View>
  );
};

export default PermissionForm;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#FAFAFA',
  },
  loading: {
    flex: 1,
    backgroundColor: '#FAFAFA',
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 20,
  },
  safeArea: {
    flex: 1,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#AAAAAA',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    marginBottom: 8,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#E5E5E5',
    overflow: 'hidden',
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#EBEBEB',
  },
  optionRowLast: {
    borderBottomWidth: 0,
  },
  optionText: {
    flex: 1,
    marginRight: 12,
  },
  optionTitle: {
    fontSize: 15,
    fontWeight: '500',
    color: '#111111',
    letterSpacing: -0.1,
  },
  optionSubtitle: {
    fontSize: 13,
    color: '#AAAAAA',
    marginTop: 2,
  },
  footer: {
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 20,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E5E5E5',
  },
  saveBtn: {
    backgroundColor: '#111111',
    height: 48,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnDisabled: {
    backgroundColor: '#EFEFEF',
  },
  saveBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.1,
  },
  saveBtnTextDisabled: {
    color: '#BBBBBB',
  },
});
