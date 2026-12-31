import { socket } from './socketClient';
import { refreshSession } from './apiClient';
import { useAuthStore } from '../stores/auth.store';

const INITIAL_RETRY_MS = 5_000;
const MAX_RETRY_MS = 5 * 60_000;

let installed = false;

/**
 * socket.io retries network failures itself, but gives up when the server
 * rejects the handshake (e.g. an expired access token). Refresh the token and
 * reconnect: immediately the first time, then with backoff so a server that
 * keeps rejecting us never causes a tight loop.
 */
export function installSocketAuthRecovery(): void {
  if (installed) return;
  installed = true;

  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let recovering = false;
  let failures = 0;

  const isCurrent = (epoch: number) => {
    const { isAuthenticated, sessionEpoch } = useAuthStore.getState();
    return isAuthenticated && sessionEpoch === epoch;
  };

  const recover = async (epoch: number) => {
    if (recovering || !isCurrent(epoch)) return;
    recovering = true;
    try {
      await refreshSession();
      if (isCurrent(epoch) && !socket.connected) socket.connect();
    } catch {
      // A rejected refresh has already logged the user out; anything else is
      // temporary, so try again later.
      scheduleRecovery(epoch);
    } finally {
      recovering = false;
    }
  };

  const scheduleRecovery = (epoch: number) => {
    if (retryTimer || !isCurrent(epoch)) return;
    const delay = Math.min(INITIAL_RETRY_MS * 2 ** Math.max(0, failures - 1), MAX_RETRY_MS);
    failures++;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      recover(epoch);
    }, delay);
  };

  socket.on('connect', () => {
    failures = 0;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
  });

  socket.on('connect_error', () => {
    if (socket.active) return; // network failure: socket.io is already retrying
    const epoch = useAuthStore.getState().sessionEpoch;
    if (failures === 0) {
      failures = 1;
      recover(epoch);
    } else {
      scheduleRecovery(epoch);
    }
  });

  // A new session starts with a clean slate.
  useAuthStore.subscribe((state, previous) => {
    if (state.sessionEpoch === previous.sessionEpoch) return;
    failures = 0;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
  });
}
