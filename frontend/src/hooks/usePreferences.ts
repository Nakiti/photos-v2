import { useEffect, useState } from 'react';
import { AppPreferences, getPreferences, subscribePreferences } from '../services/preferences.service';

/** Live app preferences; null until they have been read from disk. */
export const usePreferences = (): AppPreferences | null => {
  const [preferences, setPreferences] = useState<AppPreferences | null>(null);

  useEffect(() => {
    const unsubscribe = subscribePreferences(setPreferences);
    // A change that lands during the read is newer than what was read.
    getPreferences().then(prefs => setPreferences(current => current ?? prefs));
    return unsubscribe;
  }, []);

  return preferences;
};
