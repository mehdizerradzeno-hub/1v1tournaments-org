import {
  useEffect,
  useState,
} from 'react';

import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import {
  createAcquisitionClient,
} from '../lib/acquisitionClient.js';

import {
  ACQUISITION_STATE_KEY,
  readAcquisitionState,
} from '../lib/acquisitionCredentialStorage.js';

import {
  acquisitionCollectionAllowed,
} from '../lib/acquisitionAnalytics.js';

const ACCOUNT_CHANGED =
  'one-v-one-tournaments-player-account-changed';

const PREFERENCES_CHANGED =
  'one-v-one-tournaments-acquisition-changed';

let browserClient = null;

function getClient() {
  if (!browserClient) {
    browserClient = createAcquisitionClient();
  }

  return browserClient;
}

function supportedOrigin() {
  return [
    'https://1v1tournaments.org',
    'https://www.1v1tournaments.org',
  ].includes(globalThis.location?.origin);
}

export default function AcquisitionPreferences({
  isHydrated,
  pathname,
}) {
  const [state, setState] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const enabled =
    Platform.OS === 'web' &&
    isHydrated &&
    supportedOrigin();

  const collectionEnabled =
    process.env.EXPO_PUBLIC_ACQUISITION_UI_ENABLED === '1';

  useEffect(() => {
    if (!enabled) return undefined;

    let active = true;

    function refresh() {
      if (active) {
        setState(readAcquisitionState());
      }
    }

    async function synchronize() {
      refresh();

      const current = readAcquisitionState();

      if (collectionEnabled) {
        await getClient().trackVisit();
      } else if (current?.pendingWithdrawal) {
        await getClient().deliverWithdrawal();
      }

      refresh();
    }

    function storageChanged(event) {
      if (
        event.key === ACQUISITION_STATE_KEY ||
        event.key === null
      ) {
        refresh();

        const current = readAcquisitionState();

        if (current?.pendingWithdrawal) {
          void getClient()
            .deliverWithdrawal()
            .then(refresh);
        }
      }
    }

    void synchronize();

    globalThis.addEventListener?.(
      'storage', storageChanged
    );

    globalThis.addEventListener?.(
      'online', synchronize
    );

    globalThis.addEventListener?.(
      'focus', synchronize
    );

    globalThis.addEventListener?.(
      ACCOUNT_CHANGED, synchronize
    );

    globalThis.addEventListener?.(
      PREFERENCES_CHANGED, refresh
    );

    return () => {
      active = false;

      globalThis.removeEventListener?.(
        'storage', storageChanged
      );

      globalThis.removeEventListener?.(
        'online', synchronize
      );

      globalThis.removeEventListener?.(
        'focus', synchronize
      );

      globalThis.removeEventListener?.(
        ACCOUNT_CHANGED, synchronize
      );

      globalThis.removeEventListener?.(
        PREFERENCES_CHANGED, refresh
      );
    };
  }, [enabled, collectionEnabled, pathname]);

  if (!enabled || !state) {
    return null;
  }

  if (state.internal && !state.pendingWithdrawal) {
    return null;
  }

  if (
    !collectionEnabled &&
    state.consent === 'undecided' &&
    !state.credential &&
    !state.pendingWithdrawal
  ) {
    return null;
  }

  const restricted = !acquisitionCollectionAllowed({
    consent: 'granted',
  });

  const coordinationSupported =
    typeof globalThis.navigator?.locks?.request
      === 'function';

  const canGrant =
    collectionEnabled &&
    !state.internal &&
    !restricted &&
    coordinationSupported;

  async function choose(consent) {
    if (busy) return;
    if (consent === 'granted' && !canGrant) return;

    setBusy(true);
    setMessage('');

    try {
      const result = await getClient()
        .updateConsent(consent);

      setState(readAcquisitionState());

      if (
        result.status === 'consent_denied'
      ) {
        setMessage(
          result.withdrawal === 'withdrawal_pending'
            ? 'Analytics disabled. Withdrawal will retry when you reconnect.'
            : result.withdrawal === 'withdrawn'
              ? 'Analytics disabled. Previous visitor history was removed.'
              : 'Optional visitor analytics is disabled.'
        );
      } else if (
        result.status === 'consent_granted'
      ) {
        setMessage(
          result.collection === 'recorded'
            ? 'Optional visitor analytics is enabled.'
            : 'Preference saved. Collection is not currently confirmed.'
        );
      } else {
        setMessage(
          'Analytics preference could not be applied.'
        );
      }

      if (typeof globalThis.Event === 'function') {
        globalThis.dispatchEvent?.(
          new globalThis.Event(
            PREFERENCES_CHANGED
          )
        );
      }
    } catch {
      setMessage(
        'Analytics preference could not be saved.'
      );
    } finally {
      setBusy(false);
    }
  }

  const showPanel =
    expanded || state.consent === 'undecided';

  return (
    <View style={styles.container}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{
          expanded: showPanel,
        }}
        onPress={() => setExpanded(!expanded)}
        style={styles.preferenceLink}
      >
        <Text style={styles.preferenceText}>
          Website analytics preferences
        </Text>
      </Pressable>

      {showPanel ? (
        <View style={styles.panel}>
          <Text style={styles.heading}>
            Website analytics
          </Text>

          <Text style={styles.copy}>
            Help us understand how visitors discover
            1v1 Tournaments. Optional analytics measures
            browser visits and traffic sources using a
            temporary browser identifier.
            Your choice does not affect gameplay.
          </Text>

          <Text style={styles.copy}>
            Browser identifiers expire after 90 days.
            You can change your preference here anytime.
            This is separate from account analytics.
          </Text>

          {restricted ? (
            <Text style={styles.copy}>
              Your browser privacy settings prevent
              optional visitor analytics.
            </Text>
          ) : null}

          {!coordinationSupported ? (
            <Text style={styles.copy}>
              Optional visitor measurement is unavailable
              in this browser.
            </Text>
          ) : null}

          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{
                disabled: busy || !canGrant,
              }}
              disabled={busy || !canGrant}
              onPress={() => choose('granted')}
              style={[
                styles.button,
                (busy || !canGrant) &&
                  styles.disabled,
              ]}
            >
              <Text style={styles.buttonText}>
                Allow analytics
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityState={{
                disabled: busy,
              }}
              disabled={busy}
              onPress={() => choose('denied')}
              style={[
                styles.button,
                busy && styles.disabled,
              ]}
            >
              <Text style={styles.buttonText}>
                {state.consent === 'granted'
                  ? 'Disable analytics'
                  : 'Decline'}
              </Text>
            </Pressable>
          </View>

          <Text style={styles.status}>
            Preference: {state.consent}
          </Text>

          {state.pendingWithdrawal ? (
            <Text style={styles.status}>
              Previous visitor history withdrawal pending.
            </Text>
          ) : null}
        </View>
      ) : null}

      {message ? (
        <Text
          accessibilityLiveRegion="polite"
          style={styles.status}
        >
          {message}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    gap: 8,
    marginVertical: 12,
  },
  preferenceLink: {
    alignSelf: 'flex-start',
    paddingVertical: 6,
  },
  preferenceText: {
    color: '#94a3b8',
    fontSize: 13,
    textDecorationLine: 'underline',
  },
  panel: {
    backgroundColor: '#101827',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 12,
    padding: 16,
    gap: 10,
  },
  heading: {
    color: '#f8fafc',
    fontSize: 16,
    fontWeight: '700',
  },
  copy: {
    color: '#cbd5e1',
    fontSize: 13,
    lineHeight: 20,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  button: {
    borderColor: '#64748b',
    borderWidth: 1,
    borderRadius: 8,
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  buttonText: {
    color: '#f8fafc',
    fontWeight: '600',
    fontSize: 13,
  },
  disabled: {
    opacity: 0.45,
  },
  status: {
    color: '#94a3b8',
    fontSize: 12,
    lineHeight: 18,
  },
});
