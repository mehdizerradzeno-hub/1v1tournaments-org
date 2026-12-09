
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import {
  ActionButton,
  Section,
  StatPill,
  Surface,
} from './hub-ui.jsx';

import { theme } from '../lib/theme.js';
import AnalyticsDailyChart from './AnalyticsDailyChart.jsx';

function count(value) {
  return Number.isSafeInteger(value) && value >= 0
    ? value.toLocaleString('en-US')
    : '—';
}

function ActivityRow({ label, metrics }) {
  return (
    <View style={styles.row}>
      <Text style={styles.game}>{label}</Text>
      <Text style={styles.value}>{count(metrics?.dau)}</Text>
      <Text style={styles.value}>{count(metrics?.wau)}</Text>
      <Text style={styles.value}>{count(metrics?.mau)}</Text>
    </View>
  );
}

export default function FounderPlayerAnalytics({
  compact = false,
}) {
  const [revision, setRevision] = useState(0);

  const [state, setState] = useState({
    status: 'loading',
    report: null,
  });

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      try {
        const response = await fetch(
          '/.netlify/functions/founder-player-analytics',
          {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            signal: controller.signal,
          },
        );

        if ([401, 403, 404].includes(response.status)) {
          if (!controller.signal.aborted) {
            setState({
              status: 'hidden',
              report: null,
            });
          }
          return;
        }

        if (!response.ok) {
          throw new Error('Report unavailable');
        }

        const report = await response.json();

        if (
          report?.ok !== true ||
          !report.registration ||
          !report.playerActivity
        ) {
          throw new Error('Invalid report');
        }

        if (!controller.signal.aborted) {
          setState({
            status: 'ready',
            report,
          });
        }

      } catch {
        if (!controller.signal.aborted) {
          setState({
            status: 'unavailable',
            report: null,
          });
        }
      }
    }

    void load();

    return () => controller.abort();

  }, [revision]);

  const refresh = () => {
    setState({
      status: 'loading',
      report: null,
    });
    setRevision(value => value + 1);
  };

  // Authorization is determined by the server.
  // Ordinary tournament hosts receive no founder data.
  if (
    state.status === 'hidden' ||
    state.status === 'loading'
  ) {
    return null;
  }

  if (state.status === 'unavailable') {
    return (
      <Section title="Private player analytics">
        <Surface>
          <Text style={styles.note}>
            Player reporting is temporarily unavailable.
          </Text>
          <ActionButton onPress={refresh}>
            Retry report
          </ActionButton>
        </Surface>
      </Section>
    );
  }

  const { registration, playerActivity } = state.report;

  const connected =
    playerActivity.status === 'recorded_activity';

  const coverageStatus = playerActivity.coverage?.status || 'unavailable';
  const coverageMessage = coverageStatus === 'not_collected'
    ? 'Optional player analytics is not collected. Missing data is not zero.'
    : coverageStatus === 'unavailable'
      ? 'Player activity sources are unavailable. Missing data is not zero.'
      : coverageStatus === 'recorded_activity_mature'
        ? 'Recorded authenticated human activity has mature 30-day coverage from the reported start boundary.'
        : 'Recorded authenticated human activity has partial coverage. Historical activity before the collection boundary is not inferred.';

  const combined = connected
    ? playerActivity.combined
    : null;

  const history = Array.isArray(
    registration.dailyRegistrations
  )
    ? registration.dailyRegistrations
    : [];

  return (
    <Section
      title={compact
        ? 'Business performance'
        : 'Founder player analytics'}
      description="Private business reporting across 1V1 Spades and 1V1 Euchre."
    >
      <Surface style={styles.panel}>
        <View style={styles.heading}>
          <Text style={styles.title}>
            {compact
              ? 'Player activity and registrations'
              : 'Platform overview'}
          </Text>

        </View>

        <View style={styles.statGrid}>
          <StatPill
            label="DAU"
            value={count(combined?.dau)}
            tone="accent"
          />
          <StatPill
            label="WAU"
            value={count(combined?.wau)}
            tone="blue"
          />
          <StatPill
            label="MAU"
            value={count(combined?.mau)}
            tone="green"
          />
          <StatPill
            label="Registered accounts"
            value={count(
              registration.currentRegisteredAccounts
            )}
            tone="neutral"
          />
          <StatPill
            label="Outside internal lists"
            value={count(
              registration.currentAccountsOutsideKnownInternalLists
            )}
            tone="blue"
          />
          <StatPill
            label="Outside internal lists · today"
            value={count(
              registration.registrationsOutsideKnownInternalListsToday
            )}
            tone="green"
          />
          {compact ? (
            <StatPill
              label="Outside internal lists · 30 days"
              value={count(
                registration.registrationsOutsideKnownInternalLists30d
              )}
              tone="accent"
            />
          ) : null}

        </View>

        <Text style={styles.note}>
          DAU: today. WAU: today and the prior six days.
          MAU: today and the prior 29 days.
          All windows use America/New_York.
        </Text>

        <Text style={styles.note}>{coverageMessage}</Text>
        {connected ? (
          <Text style={styles.note}>
            Counts represent consenting authenticated human accounts. Today&apos;s window is incomplete.
          </Text>
        ) : null}
      </Surface>

      {!compact ? (
<Surface style={styles.panel}>
        <Text style={styles.title}>
          Activity by game
        </Text>

        <View style={styles.row}>
          <Text style={styles.game}>Game</Text>
          <Text style={styles.value}>DAU</Text>
          <Text style={styles.value}>WAU</Text>
          <Text style={styles.value}>MAU</Text>
        </View>

        <ActivityRow
          label="Spades"
          metrics={connected ? playerActivity.spades : null}
        />

        <ActivityRow
          label="Euchre"
          metrics={connected ? playerActivity.euchre : null}
        />

        <ActivityRow
          label="Combined unique"
          metrics={combined}
        />

        <ActivityRow
          label="Both games"
          metrics={connected ? playerActivity.overlap : null}
        />

        <Text style={styles.note}>
          Combined totals deduplicate shared canonical
          accounts. Anonymous visitors, bots and classified
          developer and QA accounts are excluded.
        </Text>
      </Surface>
) : null}

      {!compact ? (
<Surface style={styles.panel}>
        <Text style={styles.title}>
          Registration history
        </Text>

        <View style={styles.statGrid}>
          <StatPill
            label="Outside internal lists · 30 days"
            value={count(
              registration.registrationsOutsideKnownInternalLists30d
            )}
            tone="accent"
          />

          <StatPill
            label="Proven email verification"
            value={count(
              registration.provenVerifiedAccounts
            )}
            tone="green"
          />

            <StatPill
              label="Known internal accounts"
              value={count(registration.currentKnownInternalAccounts)}
              tone="neutral"
            />

            <StatPill
              label="Legacy verification unknown"
              value={count(registration.legacyUnknownVerificationAccounts)}
              tone="neutral"
            />

            <StatPill
              label="Verification required"
              value={count(registration.verificationRequiredAccounts)}
              tone="neutral"
            />

            <StatPill
              label="Unresolved verification"
              value={count(registration.unresolvedVerificationAccounts)}
              tone="neutral"
            />

            <StatPill
              label="Recent registrations now verified"
              value={count(registration.recentlyRegisteredProvenVerifiedAccounts)}
              tone="green"
            />
        </View>

        <AnalyticsDailyChart
  rows={history.slice(-30)}
  metric="registrations"
  label="Registrations"
>
{history.slice(-30).reverse().map(day => (
          <View key={day.date} style={styles.row}>
            <Text style={styles.game}>{day.date}</Text>
            <Text style={styles.value}>
              {count(day.registrations)}
            </Text>
          </View>
        ))}
</AnalyticsDailyChart>

        <Text style={styles.note}>
          Registration history reflects surviving Hub accounts outside
            configured internal exclusion lists. Email verification does
            not establish organic acquisition or unique human ownership.
            Confirmed organic acquisition is not yet established.
          Previously deleted accounts are not included.
          Unknown registration dates: {
            count(
              registration.unknownRegistrationDatesOutsideKnownInternalLists
            )
          }.
        </Text>
      </Surface>
) : null}

      <Text style={styles.note}>
        Account-based player reporting is separate from
        anonymous website traffic analytics.
        Only aggregate business metrics are returned to
        this dashboard.
      </Text>
    </Section>
  );
}

const styles = StyleSheet.create({
  panel: {
    gap: 12,
    marginBottom: 12,
  },
  heading: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  title: {
    color: theme.colors.text,
    fontSize: 18,
    fontWeight: '900',
  },
  statGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.line,
    paddingVertical: 12,
    gap: 4,
  },
  game: {
    flex: 2,
    color: theme.colors.text,
    fontSize: 13,
    fontWeight: '800',
  },
  value: {
    flex: 1,
    color: theme.colors.accent,
    textAlign: 'right',
    fontSize: 13,
    fontWeight: '800',
  },
  note: {
    color: theme.colors.muted,
    fontSize: 13,
    lineHeight: 20,
  },
});
