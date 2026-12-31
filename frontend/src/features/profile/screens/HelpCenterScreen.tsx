import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Linking,
  LayoutAnimation,
  Platform,
  UIManager,
} from 'react-native';
import Ionicons from 'react-native-vector-icons/Ionicons';
import { PRIVACY_URL, TERMS_URL } from '../../../constants/links';

if (Platform.OS === 'android') {
  UIManager.setLayoutAnimationEnabledExperimental?.(true);
}

const FAQ_ITEMS = [
  {
    q: 'How do I create a gallery?',
    a: 'Tap + on the Galleries tab, or open a group and tap Create to add a gallery to it.',
  },
  {
    q: 'How do I invite someone to a gallery?',
    a: 'Open the gallery details and tap Share. People can join with the link, the QR code or the join code. If you are allowed to add members, you can also add people from the gallery’s Members screen.',
  },
  {
    q: 'How do I join a gallery or group?',
    a: 'Open an invite link, or tap the scan button on the Galleries or Groups tab to scan a QR code or enter a join code.',
  },
  {
    q: 'Who can add photos, add members or delete photos?',
    a: 'Every member can upload photos. The gallery owner chooses who can add members and who can delete photos in the gallery details.',
  },
  {
    q: 'When do my photos upload?',
    a: 'Photos upload while the app is open. By default they wait for Wi-Fi. To use mobile data too, turn on Sync over Cellular in Profile → Sync & Data Usage.',
  },
  {
    q: 'Why are my photos not uploading?',
    a: 'Keep the app open and check your connection. If you are on mobile data, the gallery tells you when photos are waiting for Wi-Fi and lets you upload them on cellular. Failed uploads are retried automatically.',
  },
  {
    q: 'How do I delete a gallery?',
    a: 'Open the gallery details and scroll to the Admin section. Only the gallery owner can delete a gallery.',
  },
];

const FaqItem = ({ q, a }: { q: string; a: string }) => {
  const [open, setOpen] = useState(false);

  const toggle = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setOpen(v => !v);
  };

  return (
    <TouchableOpacity
      style={styles.faqItem}
      onPress={toggle}
      activeOpacity={0.6}
    >
      <View style={styles.faqRow}>
        <Text style={styles.faqQuestion}>{q}</Text>
        <Ionicons
          name={open ? 'chevron-up' : 'chevron-down'}
          size={14}
          color="#AAAAAA"
        />
      </View>
      {open && <Text style={styles.faqAnswer}>{a}</Text>}
    </TouchableOpacity>
  );
};

const SectionLabel = ({ title }: { title: string }) => (
  <Text style={styles.sectionLabel}>{title}</Text>
);

const ContactRow = ({ icon, label, sub, onPress, isLast }: any) => (
  <TouchableOpacity
    style={[styles.row, isLast && styles.rowLast]}
    onPress={onPress}
    activeOpacity={0.5}
  >
    <View style={styles.rowIconWrap}>
      <Ionicons name={icon} size={17} color="#555555" />
    </View>
    <View style={styles.rowText}>
      <Text style={styles.rowLabel}>{label}</Text>
      {sub ? <Text style={styles.rowSub}>{sub}</Text> : null}
    </View>
    <Ionicons name="chevron-forward" size={14} color="#CECECE" />
  </TouchableOpacity>
);

const HelpCenterScreen = () => {
  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
    >
      {/* FAQ */}
      <View style={styles.section}>
        <SectionLabel title="FAQ" />
        <View style={styles.card}>
          {FAQ_ITEMS.map((item, i) => (
            <View key={i} style={[i < FAQ_ITEMS.length - 1 && styles.faqDivider]}>
              <FaqItem q={item.q} a={item.a} />
            </View>
          ))}
        </View>
      </View>

      {/* Contact */}
      <View style={styles.section}>
        <SectionLabel title="Contact" />
        <View style={styles.card}>
          <ContactRow
            icon="mail-outline"
            label="Email Support"
            sub="support@focal.app"
            onPress={() => Linking.openURL('mailto:support@focal.app')}
          />
          <ContactRow
            icon="logo-twitter"
            label="Twitter / X"
            sub="@focalapp"
            onPress={() => Linking.openURL('https://twitter.com/focalapp')}
            isLast
          />
        </View>
      </View>

      {/* Legal */}
      <View style={styles.section}>
        <SectionLabel title="Legal" />
        <View style={styles.card}>
          <ContactRow
            icon="document-text-outline"
            label="Privacy Policy"
            onPress={() => Linking.openURL(PRIVACY_URL)}
          />
          <ContactRow
            icon="shield-checkmark-outline"
            label="Terms of Service"
            onPress={() => Linking.openURL(TERMS_URL)}
            isLast
          />
        </View>
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#FAFAFA',
  },
  scrollContent: {
    paddingTop: 20,
    paddingBottom: 60,
    paddingHorizontal: 20,
  },

  section: {
    marginBottom: 24,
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

  // FAQ
  faqDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#EBEBEB',
  },
  faqItem: {
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  faqRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  faqQuestion: {
    flex: 1,
    fontSize: 15,
    fontWeight: '500',
    color: '#111111',
    letterSpacing: -0.1,
    paddingRight: 12,
  },
  faqAnswer: {
    marginTop: 10,
    fontSize: 14,
    color: '#666666',
    lineHeight: 20,
    fontWeight: '400',
  },

  // Contact / Legal rows
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#EBEBEB',
  },
  rowLast: {
    borderBottomWidth: 0,
  },
  rowIconWrap: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: '#F4F4F4',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  rowText: {
    flex: 1,
  },
  rowLabel: {
    fontSize: 15,
    fontWeight: '500',
    color: '#111111',
    letterSpacing: -0.1,
  },
  rowSub: {
    fontSize: 12,
    color: '#AAAAAA',
    marginTop: 1,
  },
});

export default HelpCenterScreen;
