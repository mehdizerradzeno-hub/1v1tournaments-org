import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import {
  Section,
  StatPill,
  Surface,
} from './hub-ui.jsx';

import { theme } from '../lib/theme.js';
import AnalyticsFilterBar from './AnalyticsFilterBar.jsx';
import AnalyticsDailyChart from './AnalyticsDailyChart.jsx';

const SOURCE_LABELS = {
  linkedin: 'LinkedIn',
  google: 'Google',
  reddit: 'Reddit',
  discord: 'Discord',
  facebook: 'Facebook',
  instagram: 'Instagram',
  youtube: 'YouTube',
  bing: 'Bing',
  x: 'X',
  email: 'Email',
  partner: 'Partner',
  other_referral: 'Other referral',
  direct_unknown: 'Direct / unknown',
  other_campaign: 'Other campaign',
};

function count(value) {
  return Number.isSafeInteger(value) && value >= 0
    ? value.toLocaleString('en-US')
    : '—';
}

export default function FounderAcquisitionAnalytics({
  days = 30,
  setDays,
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
          `/.netlify/functions/founder-acquisition-analytics?days=${days}`,
          {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            redirect: 'error',
            signal: controller.signal,
          }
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
          typeof report.collectionEnabled !== 'boolean' ||
          report.measurement?.unit !== 'consenting_browser' ||
          !report.summary?.totals ||
          !report.summary?.period ||
          !Array.isArray(report.summary.sources) ||
          !Array.isArray(report.summary.daily)
        ) {
          throw new Error('Invalid acquisition report');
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
  }, [days, revision]);

  const refresh = () => {
    setState({
      status: 'loading',
      report: null,
    });
    setRevision(value => value + 1);
  };

  if (state.status === 'hidden') return null;

  const report = state.report;
  const summary = report?.summary;
  const totals = summary?.totals;

  return (
    <Section
      title="Website acquisition"
      description="Optional browser measurement and first-touch traffic attribution."
    >
      <Surface style={styles.panel}>
        <View style={[styles.heading, { width: '100%', minWidth: 0 }]}>
          <View style={[styles.periods, { width: '100%', minWidth: 0 }]}>
            <AnalyticsFilterBar
              options={[7, 30, 90].map(period => ({
                value: period,
                label: period + ' days',
              }))}
              selected={days}
              minButtonWidth={66}
              onSelect={period => {
                setState({
                  status: 'loading',
                  report: null,
                });
                setDays(period);
                refresh();
              }}
            />
          </View>


        </View>

        {state.status === 'loading' ? (
          <Text style={styles.note}>
            Loading acquisition report...
          </Text>
        ) : state.status === 'unavailable' ? (
          <Text style={styles.note}>
            Acquisition reporting is temporarily
            unavailable. Missing data is not zero.
          </Text>
        ) : (
          <>
            <Text style={styles.note}>
              {summary.period.startDate} through
              {' '}{summary.period.endDate} (UTC).
            </Text>

            <Text style={styles.note}>
              {report.collectionEnabled
                ? 'Server collection is enabled. Coverage depends on browser consent and availability.'
                : 'Server collection is disabled. Only previously recorded, unexpired data is shown.'}
            </Text>

            <View style={styles.statGrid}>
              <StatPill
                label="Unique browsers"
                value={count(totals.uniqueBrowsers)}
                tone="accent"
              />

              <StatPill
                label="New browsers"
                value={count(totals.newBrowsers)}
                tone="blue"
              />

              <StatPill
                label="Returning browsers"
                value={count(totals.returningBrowsers)}
                tone="green"
              />

              <StatPill
                label="Repeat visitors"
                value={count(totals.repeatVisitBrowsers)}
                tone="neutral"
              />
            </View>

            <Text style={styles.note}>
              Browsers are not unique people. Returning
              browsers were first measured before the
              selected period. Repeat visitors visited on
              multiple days within the period.
            </Text>

            <Text style={styles.title}>
              Traffic sources
            </Text>

            {summary.sources.length ? (
              summary.sources.map(row => (
                <View key={row.source} style={styles.row}>
                  <Text style={styles.label}>
                    {SOURCE_LABELS[row.source] ||
                      'Other source'}
                  </Text>

                  <Text style={styles.value}>
                    {count(row.uniqueBrowsers)}
                  </Text>
                </View>
              ))
            ) : (
              <Text style={styles.note}>
                No confirmed browser attribution
                recorded in this period.
              </Text>
            )}

            <Text style={styles.title}>
              Daily unique browsers
            </Text>

            <AnalyticsDailyChart
  rows={summary.daily.slice(-14)}
  metric="uniqueBrowsers"
  label="Unique browsers"
>
{summary.daily.length ? (
              summary.daily.slice(-14).reverse().map(row => (
                <View key={row.date} style={styles.row}>
                  <Text style={styles.label}>
                    {row.date}
                  </Text>

                  <Text style={styles.value}>
                    {count(row.uniqueBrowsers)}
                  </Text>
                </View>
              ))
            ) : (
              <Text style={styles.note}>
                No daily acquisition data recorded.
              </Text>
            )}
</AnalyticsDailyChart>

            <Text style={styles.title}>
              Conversion tracking
            </Text>

            <View style={styles.row}>
              <Text style={styles.label}>
                Visitor to registration
              </Text>

              <Text style={styles.note}>
                Not collected
              </Text>
            </View>

            <View style={styles.row}>
              <Text style={styles.label}>
                Registration to first game
              </Text>

              <Text style={styles.note}>
                Not collected
              </Text>
            </View>

            <Text style={styles.note}>
              Acquisition data is consent-based,
              limited to a 90-day identifier lifetime,
              and excludes known internal accounts.
              Historical visitor counts are not backfilled.
            </Text>
          </>
        )}
      </Surface>
    </Section>
  );
}

const styles = StyleSheet.create({
  panel: {
    gap: 14,
  },
  heading: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: 10,
  },
  periods: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  statGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  title: {
    color: theme.colors.text,
    fontWeight: '800',
    fontSize: 16,
    marginTop: 6,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.line,
  },
  label: {
    color: theme.colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  value: {
    color: theme.colors.text,
    fontSize: 14,
    fontWeight: '800',
  },
  note: {
    color: theme.colors.muted,
    fontSize: 13,
    lineHeight: 20,
  },
});
