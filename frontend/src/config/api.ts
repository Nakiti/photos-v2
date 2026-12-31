// Backend address for the REST API and the Socket.IO connection.
//
// These values are *publishable* (they ship in the app bundle), so they live
// here as constants rather than behind a native env system.
import { Platform } from 'react-native';

// Address of the production backend, e.g. 'https://api.your-domain.com'.
// Required for release builds: scripts/check-release-config.js fails the build
// while this is empty or not https.
export const PRODUCTION_API_URL: string = '';

// Development only; ignored by release builds. Set it to use a backend that is
// not on this machine (e.g. from a physical phone): 'http://<your-lan-ip>:4000'.
// Don't commit a value here.
const DEV_API_URL_OVERRIDE: string = '';

// The Android emulator reaches the host machine through 10.0.2.2.
const DEV_HOST = Platform.OS === 'android' ? '10.0.2.2' : 'localhost';
const DEV_API_URL = DEV_API_URL_OVERRIDE || `http://${DEV_HOST}:4000`;

// Always ends with one slash: callers build URLs as `${API_URL}api/v1/...`.
export const API_URL = `${(__DEV__ ? DEV_API_URL : PRODUCTION_API_URL).replace(/\/+$/, '')}/`;
