import { useEffect, useState } from 'react';

import {
  StyleSheet,
  Text,
  View,
} from 'react-native';

import {
  Section,
  StatPill,
  Surface,
} from './hub-ui.jsx';

import { theme } from '../lib/theme.js';
import AnalyticsFilterBar from './AnalyticsFilterBar.jsx';
import AnalyticsDailyChart from './AnalyticsDailyChart.jsx';

import {
  GOOGLE_SITES,
  formatGoogleMetric,
  validateGoogleReportingView,
} from '../lib/googleReportingView.js';

const ENDPOINT =
  '/.netlify/functions/founder-google-reporting';

const EMPTY_STATE = {
  status: 'loading',
  result: null,
};

function Metric({ label, value, kind, tone }) {
  return (
    <StatPill
      label={label}
      value={formatGoogleMetric(value, kind)}
      tone={tone}
    />
  );
}

function Note({ children }) {
  return (
    <Text style={styles.note}>
      {children}
    </Text>
  );
}

function Heading({ children }) {
  return (
    <Text style={styles.title}>
      {children}
    </Text>
  );
}

function Ga4Report({ report }) {
  const totals = report.totals;

  return (
    <>
      <Heading>Google Analytics</Heading>

      <Note>
        Website activity measured by GA4.
        Dates use {report.timezone}.
      </Note>

      {report.limited ? (
        <Note>
          Google flagged potential reporting limitations,
          such as thresholding, sampling or restricted data.
        </Note>
      ) : null}

      {!totals ? (
        <Note>
          No period totals returned by Google yet.
          Missing data is not zero.
        </Note>
      ) : null}

      <View style={styles.statGrid}>
        <Metric
          label="Active users"
          value={totals?.activeUsers}
          tone="accent"
        />

        <Metric
          label="New users"
          value={totals?.newUsers}
          tone="blue"
        />

        <Metric
          label="Sessions"
          value={totals?.sessions}
          tone="green"
        />

        <Metric
          label="Page views"
          value={totals?.views}
          tone="neutral"
        />
      </View>

      <Heading>Daily website activity</Heading>

      <AnalyticsDailyChart
  rows={[...report.daily].sort((a, b) => a.date.localeCompare(b.date)).slice(-14)}
  metric="views"
  label="Page views"
>
{report.daily.length ? (
        [...report.daily]
          .sort((a, b) => b.date.localeCompare(a.date))
          .slice(0, 14)
          .map(row => (
            <View key={row.date} style={styles.row}>
              <Text style={styles.date}>
                {row.date}
              </Text>

              <Text style={styles.value}>
                {formatGoogleMetric(row.activeUsers)} users
                {' · '}
                {formatGoogleMetric(row.sessions)} sessions
                {' · '}
                {formatGoogleMetric(row.views)} views
              </Text>
            </View>
          ))
      ) : (
        <Note>No daily report rows returned yet.</Note>
      )}
</AnalyticsDailyChart>

      <Note>
        Daily active users are not summed to calculate
        period active users. Repeat visits can overlap
        across days and platforms.
      </Note>
    </>
  );
}

function SearchReport({ report }) {
  const totals = report.totals;

  return (
    <>
      <Heading>Google Search Console</Heading>

      <Note>
        Organic Google web search performance.
        Dates use Pacific Time.
      </Note>

      {!totals ? (
        <Note>
          Google has not returned search totals
          for this period yet.
        </Note>
      ) : null}

      <View style={styles.statGrid}>
        <Metric
          label="Organic clicks"
          value={totals?.clicks}
          tone="accent"
        />

        <Metric
          label="Impressions"
          value={totals?.impressions}
          tone="blue"
        />

        <Metric
          label="Click-through rate"
          value={totals?.ctr}
          kind="percent"
          tone="green"
        />

        <Metric
          label="Average position"
          value={
            totals?.impressions > 0
              ? totals.position
              : null
          }
          kind="position"
          tone="neutral"
        />
      </View>

      <Heading>Daily organic search</Heading>

      <AnalyticsDailyChart
  rows={[...report.daily].sort((a, b) => a.date.localeCompare(b.date)).slice(-14)}
  metric="impressions"
  label="Search impressions"
>
{report.daily.length ? (
        [...report.daily]
          .sort((a, b) => b.date.localeCompare(a.date))
          .slice(0, 14)
          .map(row => (
            <View key={row.date} style={styles.row}>
              <Text style={styles.date}>
                {row.date}
              </Text>

              <Text style={styles.value}>
                {formatGoogleMetric(row.clicks)} clicks
                {' · '}
                {formatGoogleMetric(row.impressions)} impressions
              </Text>
            </View>
          ))
      ) : (
        <Note>No daily search rows returned yet.</Note>
      )}
</AnalyticsDailyChart>
    </>
  );
}

export default function FounderGoogleReporting({
  site = 'spades',
  setSite,
}) {


  const [state, setState] = useState(EMPTY_STATE);

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      try {
        const response = await fetch(ENDPOINT, {
          method: 'GET',
          credentials: 'include',
          cache: 'no-store',
          redirect: 'error',
          signal: controller.signal,
        });

        if ([401, 403, 404].includes(response.status)) {
          if (!controller.signal.aborted) {
            setState({
              status: 'hidden',
              result: null,
            });
          }

          return;
        }

        if (!response.ok) {
          throw new Error('Report unavailable');
        }

        const result = validateGoogleReportingView(
          await response.json()
        );

        if (!controller.signal.aborted) {
          setState({
            status: result.status,
            result,
          });
        }
      } catch {
        if (!controller.signal.aborted) {
          setState({
            status: 'unavailable',
            result: null,
          });
        }
      }
    }

    void load();

    return () => controller.abort();
  }, []);



  if (state.status === 'hidden') return null;

  const report = state.result?.report;
  const platform = report?.sites?.[site];

  return (
    <Section
      title="Google performance"
      description="Private GA4 and Search Console reporting for all three platforms."
    >
      <Surface style={styles.panel}>
        <View style={[styles.controls, { width: '100%', minWidth: 0 }]}>
          <View style={[styles.controls, { width: '100%', minWidth: 0 }]}>
            <AnalyticsFilterBar
              options={GOOGLE_SITES.map(option => ({
                value: option.id,
                label: option.label,
              }))}
              selected={site}
              minButtonWidth={96}
              onSelect={setSite}
            />
          </View>


        </View>

        {state.status === 'loading' ? (
          <Note>Loading private Google reporting...</Note>
        ) : state.status === 'unavailable' ? (
          <Note>
            Google reporting is temporarily unavailable.
            Missing data is not zero.
          </Note>
        ) : state.status === 'missing' ? (
          <Note>
            No reporting snapshot has been uploaded yet.
          </Note>
        ) : platform ? (
          <>
            {state.status === 'stale' ? (
              <Note>
                This snapshot is more than 48 hours old.
                The last successful report is shown.
              </Note>
            ) : null}

            <Note>
              {report.startDate} through {report.endDate}.
              Rolling 30-day reporting period.
            </Note>

            <Note>
              Last saved: {state.result.receivedAt}
            </Note>

            <Ga4Report report={platform.ga4} />

            <SearchReport report={platform.search} />

            <Note>
              Recent dates are excluded to allow time for
              Google processing. Figures may include
              testing activity and do not represent
              active players or unique people across
              the three platforms.
            </Note>

            <Note>
              Reloading this section retrieves the saved
              snapshot. It does not directly query Google.
            </Note>
          </>
        ) : (
          <Note>No report is available for this platform.</Note>
        )}
      </Surface>
    </Section>
  );
}

const styles = StyleSheet.create({
  panel: {
    gap: 14,
  },

  controls: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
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

  date: {
    color: theme.colors.text,
    fontSize: 14,
    fontWeight: '600',
  },

  value: {
    color: theme.colors.text,
    fontSize: 13,
    fontWeight: '700',
  },

  note: {
    color: theme.colors.muted,
    fontSize: 13,
    lineHeight: 20,
  },
});
