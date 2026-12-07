import {
  useEffect,
  useState
} from 'react';

import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View
} from 'react-native';

import {
  GOOGLE_CONSENT_CHANGED,
  readGoogleConsent,
  googlePrivacyAllowed
} from '../lib/googleAnalyticsConsent.js';

import {
  readAcquisitionState
} from '../lib/acquisitionCredentialStorage.js';

import {
  googleAnalyticsAvailable,
  setGooglePreference
} from '../lib/googleAnalyticsRuntime.js';

export default function GoogleAnalyticsPreferences({
  isHydrated
}) {
  const [consent, setConsent] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const [message, setMessage] = useState('');

  const available =
    Platform.OS === 'web' &&
    isHydrated &&
    googleAnalyticsAvailable();

  useEffect(() => {
    if (!available) return undefined;

    function refresh() {
      setConsent(readGoogleConsent());
    }

    refresh();

    globalThis.addEventListener(
      'storage', refresh
    );

    globalThis.addEventListener(
      GOOGLE_CONSENT_CHANGED, refresh
    );

    return () => {
      globalThis.removeEventListener(
        'storage', refresh
      );

      globalThis.removeEventListener(
        GOOGLE_CONSENT_CHANGED, refresh
      );
    };
  }, [available]);

  if (!available || consent === null) {
    return null;
  }

  const internal =
    readAcquisitionState()?.internal === true;

  const restricted =
    !googlePrivacyAllowed({ internal });

  const showPanel =
    expanded || consent === 'undecided';

  function choose(value) {
    if (value === 'granted' && restricted) {
      return;
    }

    const result = setGooglePreference(value);

    setConsent(readGoogleConsent());

    if (!result.saved) {
      setMessage(
        'Preference could not be saved. ' +
        'Google measurement has been suspended ' +
        'in this page. Please check browser storage.'
      );

      return;
    }

    if (value === 'denied') {
      setMessage(
        'Google Analytics disabled. ' +
        'Previously transmitted data is not automatically erased.'
      );

      return;
    }

    setMessage(
      result.reloadRequired
        ? 'Preference saved. Reload this page to enable Google Analytics.'
        : 'Google Analytics preference saved.'
    );
  }

  return (
    <View style={styles.container}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{
          expanded: showPanel
        }}
        onPress={() => setExpanded(!expanded)}
      >
        <Text style={styles.link}>
          Google Analytics preferences
        </Text>
      </Pressable>

      {showPanel ? (
        <View style={styles.panel}>
          <Text style={styles.heading}>
            Optional Google Analytics
          </Text>

          <Text style={styles.copy}>
            With your permission, Google Analytics
            measures visits, public-page activity
            and traffic sources using cookies and
            browser information. Measurement data
            is sent to Google.
          </Text>

          <Text style={styles.copy}>
            This is separate from our first-party
            visitor analytics. Your choice does
            not affect gameplay. You may withdraw
            permission here at any time.
          </Text>

          <Text style={styles.copy}>
            Advertising personalization is disabled.
            Withdrawal stops future measurement
            but does not automatically delete
            previously transmitted Google data.
          </Text>

          {restricted ? (
            <Text style={styles.copy}>
              Google measurement is restricted
              for this browser or account.
            </Text>
          ) : null}

          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{
                disabled: restricted
              }}
              disabled={restricted}
              onPress={() => choose('granted')}
              style={[
                styles.button,
                restricted && styles.disabled
              ]}
            >
              <Text style={styles.buttonText}>
                Allow Google Analytics
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              onPress={() => choose('denied')}
              style={styles.button}
            >
              <Text style={styles.buttonText}>
                {consent === 'granted'
                  ? 'Disable Google Analytics'
                  : 'Decline Google Analytics'}
              </Text>
            </Pressable>
          </View>

          <Text style={styles.copy}>
            Google preference: {consent}
          </Text>
        </View>
      ) : null}

      {message ? (
        <Text
          accessibilityLiveRegion="polite"
          style={styles.copy}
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
    marginVertical: 12
  },

  link: {
    color: '#94a3b8',
    fontSize: 13,
    textDecorationLine: 'underline'
  },

  panel: {
    backgroundColor: '#101827',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 12,
    padding: 16,
    gap: 10
  },

  heading: {
    color: '#f8fafc',
    fontSize: 16,
    fontWeight: '700'
  },

  copy: {
    color: '#cbd5e1',
    fontSize: 13,
    lineHeight: 20
  },

  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10
  },

  button: {
    borderColor: '#64748b',
    borderWidth: 1,
    borderRadius: 8,
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 12,
    justifyContent: 'center',
    alignItems: 'center'
  },

  buttonText: {
    color: '#f8fafc',
    fontWeight: '600',
    fontSize: 13
  },

  disabled: {
    opacity: 0.45
  }
});
