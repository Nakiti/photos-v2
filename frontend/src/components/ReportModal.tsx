import React, { useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { useMutation } from '@tanstack/react-query';
import axios from 'axios';
import { createReport, ReportReason, ReportTargetType } from '../services/api/safety.service';

export type ReportTarget = { type: ReportTargetType; id: string };

type Props = {
  target: ReportTarget | null; // null hides the modal
  onClose: () => void;
};

const TITLES: Record<ReportTargetType, string> = {
  PHOTO: 'Report photo',
  USER: 'Report user',
  GALLERY: 'Report gallery',
};

const REASONS: { value: ReportReason; label: string }[] = [
  { value: 'NUDITY', label: 'Nudity or sexual content' },
  { value: 'HARASSMENT', label: 'Harassment or bullying' },
  { value: 'HATE', label: 'Hate speech or symbols' },
  { value: 'VIOLENCE', label: 'Violence or threats' },
  { value: 'ILLEGAL', label: 'Illegal activity' },
  { value: 'SPAM', label: 'Spam or scam' },
  { value: 'OTHER', label: 'Something else' },
];

const MAX_DETAILS = 1000;

const errorMessage = (error: unknown) => {
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  if (status === 429) return 'You have sent a lot of reports. Please try again later.';
  if (status === 404) return 'This content is no longer available.';
  return 'Check your connection and try again.';
};

const ReportForm = ({ target, onClose }: { target: ReportTarget; onClose: () => void }) => {
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState('');
  const { mutate, isPending } = useMutation({
    mutationFn: createReport,
    onSuccess: () => {
      onClose();
      Alert.alert('Report sent', "Thank you. We'll review it and take action if it breaks our rules.");
    },
    onError: error => Alert.alert('Could not send report', errorMessage(error)),
  });

  const canSubmit = !!reason && !isPending;
  const submit = () => {
    if (!reason) return;
    mutate({
      targetType: target.type,
      targetId: target.id,
      reason,
      ...(details.trim() ? { details: details.trim() } : {}),
    });
  };

  return (
    <View style={styles.sheet}>
      <View style={styles.header}>
        <Text style={styles.title}>{TITLES[target.type]}</Text>
        <TouchableOpacity onPress={onClose} accessibilityRole="button" accessibilityLabel="Close">
          <Ionicons name="close" size={22} color="#111111" />
        </TouchableOpacity>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled">
        {REASONS.map(({ value, label }) => (
          <TouchableOpacity
            key={value}
            style={styles.reason}
            onPress={() => setReason(value)}
            accessibilityRole="radio"
            accessibilityState={{ checked: reason === value }}
          >
            <Text style={styles.reasonLabel}>{label}</Text>
            <Ionicons
              name={reason === value ? 'radio-button-on' : 'radio-button-off'}
              size={18}
              color={reason === value ? '#111111' : '#CECECE'}
            />
          </TouchableOpacity>
        ))}
        <TextInput
          style={styles.details}
          value={details}
          onChangeText={setDetails}
          placeholder="Add details (optional)"
          placeholderTextColor="#AAAAAA"
          maxLength={MAX_DETAILS}
          multiline
        />
        <TouchableOpacity
          style={[styles.submit, !canSubmit && styles.submitDisabled]}
          onPress={submit}
          disabled={!canSubmit}
          accessibilityRole="button"
        >
          <Text style={styles.submitLabel}>{isPending ? 'Sending…' : 'Send report'}</Text>
        </TouchableOpacity>
      </ScrollView>
    </View>
  );
};

const ReportModal = ({ target, onClose }: Props) => (
  <Modal visible={!!target} transparent animationType="slide" onRequestClose={onClose}>
    <KeyboardAvoidingView
      style={styles.backdrop}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {target && <ReportForm key={`${target.type}:${target.id}`} target={target} onClose={onClose} />}
    </KeyboardAvoidingView>
  </Modal>
);

export default ReportModal;

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.4)',
  },
  sheet: {
    maxHeight: '85%',
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 34,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
    color: '#111111',
  },
  reason: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#EBEBEB',
  },
  reasonLabel: {
    fontSize: 15,
    color: '#111111',
  },
  details: {
    minHeight: 72,
    marginTop: 14,
    padding: 12,
    borderRadius: 11,
    backgroundColor: '#F4F4F4',
    fontSize: 14,
    color: '#111111',
    textAlignVertical: 'top',
  },
  submit: {
    marginTop: 14,
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: 'center',
    backgroundColor: '#111111',
  },
  submitDisabled: {
    opacity: 0.35,
  },
  submitLabel: {
    fontSize: 15,
    fontWeight: '600',
    color: '#FFFFFF',
  },
});
