import { useEffect, useRef, useState } from 'react';

import FounderPlayerAnalytics from '../components/FounderPlayerAnalytics.jsx';
import FounderAcquisitionAnalytics from '../components/FounderAcquisitionAnalytics.jsx';
import FounderGoogleReporting from '../components/FounderGoogleReporting.jsx';
import { StyleSheet, Text, View } from 'react-native';

import {
  ActionButton,
  Badge,
  EmptyState,
  HubScreen,
  Section,
  StatPill,
  Surface,
} from '../components/hub-ui.jsx';
import { fetchPlayerAccount, fetchSiteAnalytics } from '../lib/tournamentHostingClient.js';
import { theme } from '../lib/theme.js';
import AnalyticsFilterBar from '../components/AnalyticsFilterBar.jsx';
import AnalyticsDailyChart from '../components/AnalyticsDailyChart.jsx';

const REPORT_DAYS = 30;

const ANALYTICS_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'players', label: 'Players' },
  { id: 'traffic', label: 'Traffic' },
  { id: 'google', label: 'Google' },
  { id: 'health', label: 'Health' },
];

function AnalyticsPanel({ active, children }) {
  return (
    <View style={{
      display: active ? 'flex' : 'none',
      gap: 16,
    }}>
      {children}
    </View>
  );
}
const ACCOUNT_CHANGED_EVENT =
  'one-v-one-tournaments-player-account-changed';

function formatVitalValue(metric, value) {
  if (typeof value !== 'number' ||
      !Number.isFinite(value)) return 'Not yet provided';
  if (metric === 'CLS') return Number(value).toFixed(3);
  return `${Math.round(Number(value))} ms`;
}

function formatDate(value) {
  if (!value) return 'No data yet';

  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${value}T12:00:00Z`));
}

function goodRate(vital) {
  return vital?.samples
    ? Math.round(((vital.ratings?.good || 0) / vital.samples) * 100)
    : 0;
}

function MetricCard({ vital }) {
  return (
    <Surface style={styles.metricCard}>
      <View style={styles.rowBetween}>
        <Badge tone={goodRate(vital) >= 75 ? 'green' : goodRate(vital) >= 50 ? 'blue' : 'accent'}>
          {vital.metric}
        </Badge>
        <Text style={styles.metricSamples}>{vital.samples} sample{vital.samples === 1 ? '' : 's'}</Text>
      </View>
      <Text style={styles.metricValue}>{formatVitalValue(vital.metric, vital.average)}</Text>
      <Text style={styles.metricLabel}>Average</Text>
      <View style={styles.metricFooter}>
        {vital.samples > 0 ? (
          <>
            <Text style={styles.goodText}>
              {goodRate(vital)}% good
            </Text>
            <Text style={styles.mutedText}>
              {vital.ratings?.['needs-improvement'] || 0} improve • {vital.ratings?.poor || 0} poor
            </Text>
          </>
        ) : (
          <Text style={styles.mutedText}>
            No samples yet
          </Text>
        )}
      </View>
    </Surface>
  );
}

function DataRow({ label, value, meta }) {
  return (
    <View style={styles.dataRow}>
      <View style={styles.dataCopy}>
        <Text numberOfLines={2} style={styles.dataLabel}>{label}</Text>
        {meta ? <Text numberOfLines={2} style={styles.dataMeta}>{meta}</Text> : null}
      </View>
      <Text style={styles.dataValue}>{value}</Text>
    </View>
  );
}

export default function AnalyticsAdminScreen() {
  const [tab, setTab] = useState('overview');
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [acquisitionDays, setAcquisitionDays] = useState(30);
  const [googleSite, setGoogleSite] = useState('spades');
  const showTelemetry = [
    'overview', 'traffic', 'health'
  ].includes(tab);

  const [accountState, setAccountState] = useState({ loading: true, account: null, error: '' });
  const [reportState, setReportState] = useState({ loading: false, report: null, error: '' });
  const [sessionRevision, setSessionRevision] = useState(0);
  const requestGeneration = useRef(0);
  const account = accountState.account;
  const canReview = accountState.founderAuthorized === true;
  const summary = reportState.report?.summary || null;

  function refreshAllReports() {
    if (!canReview || accountState.loading || !account) return;

    setRefreshRevision(value => value + 1);
    void loadReport();
  }

  async function loadReport() {
    if (!canReview) return;

    const generation = ++requestGeneration.current;
    setReportState((current) => ({ ...current, loading: true, error: '' }));

    try {
      const report = await fetchSiteAnalytics({ days: REPORT_DAYS });
      if (generation !== requestGeneration.current) return;
      setReportState({ loading: false, report, error: '' });
    } catch (error) {
      if (generation !== requestGeneration.current) return;
      setReportState({
        loading: false,
        report: null,
        error: error instanceof Error ? error.message : 'Site analytics could not be loaded.',
      });
    }
  }

  useEffect(() => {
    const invalidateSession = () => {
      requestGeneration.current++;
      setAccountState({
        loading: true,
        account: null,
        founderAuthorized: false,
        error: '',
      });
      setReportState({
        loading: false,
        report: null,
        error: '',
      });
      setSessionRevision(value => value + 1);
    };

    globalThis.addEventListener?.(
      ACCOUNT_CHANGED_EVENT, invalidateSession
    );
    globalThis.addEventListener?.(
      'focus', invalidateSession
    );

    return () => {
      requestGeneration.current++;
      globalThis.removeEventListener?.(
        ACCOUNT_CHANGED_EVENT, invalidateSession
      );
      globalThis.removeEventListener?.(
        'focus', invalidateSession
      );
    };
  }, []);

  useEffect(() => {
    let active = true;
    const generation = ++requestGeneration.current;
    const isCurrent = () =>
      active && generation === requestGeneration.current;

    async function load() {
      try {
        const result = await fetchPlayerAccount();
        const nextAccount = result.account || null;

        if (!isCurrent()) return;
        let founderAuthorized = false;

        if (nextAccount) {
          const access = await fetch(
            '/.netlify/functions/founder-player-analytics?access=1',
            {
              credentials: 'include',
              cache: 'no-store',
              redirect: 'error',
            }
          );

          if (access.ok) {
            const result = await access.json();
            founderAuthorized = result?.authorized === true;
          }
        }

        if (!isCurrent()) return;

        setAccountState({
          loading: false,
          account: nextAccount,
          founderAuthorized,
          error: '',
        });

        if (founderAuthorized) {
          setReportState((current) => ({ ...current, loading: true, error: '' }));

          try {
            const report = await fetchSiteAnalytics({ days: REPORT_DAYS });
            if (isCurrent()) setReportState({ loading: false, report, error: '' });
          } catch (error) {
            if (isCurrent()) {
              setReportState({
                loading: false,
                report: null,
                error: error instanceof Error ? error.message : 'Site analytics could not be loaded.',
              });
            }
          }
        }
      } catch (error) {
        if (isCurrent()) {
          setAccountState({
            loading: false,
            account: null,
            error: error instanceof Error ? error.message : 'Account lookup failed.',
          });
        }
      }
    }

    load();
    return () => {
      active = false;
    };
  }, [sessionRevision]);

  const totalActivity = (summary?.totals?.pageViews || 0) + (summary?.totals?.linkClicks || 0);
  const hasData = totalActivity > 0 || (summary?.totals?.vitalSamples || 0) > 0;

  return (
    <HubScreen
      actions={[
        { label: 'Tournament admin', href: '/admin', variant: 'secondary' },
        ...(canReview && !accountState.loading && account
          ? [{
              label: 'Refresh all reports',
              onPress: refreshAllReports,
            }]
          : []),
      ]}
      eyebrow="Founder workspace"
      footerNote="Website telemetry, optional browser acquisition, and player analytics are separate measurement systems with distinct privacy and retention controls."
      heroVariant="compact"
      lead="Player growth, traffic, search and platform health."
      stickyActions={false}
      subtitle="Private business and platform reporting"
      title="Analytics Hub">

      {!accountState.loading && canReview && account ? (
        <Surface style={[
          styles.tabCard,
          { padding: 12, marginBottom: 12 },
        ]}>
          <View style={[
            styles.tabNavigation,
            { width: '100%', minWidth: 0 },
          ]}>
            <AnalyticsFilterBar
              options={ANALYTICS_TABS.map(option => ({
                value: option.id,
                label: option.label,
              }))}
              selected={tab}
              onSelect={setTab}
            />
          </View>
        </Surface>
      ) : null}

      <AnalyticsPanel key={'players:' + refreshRevision} active={!accountState.loading && canReview && account && (tab === 'overview' || tab === 'players')}>
        {!accountState.loading && canReview && account ? (
          <FounderPlayerAnalytics
          key={account.canonicalAccountId || account.id}
          compact={tab === 'overview'}
          />
        ) : null}
      </AnalyticsPanel>

      <AnalyticsPanel key={'acquisition:' + refreshRevision + ':' + acquisitionDays} active={!accountState.loading && canReview && account && (tab === 'traffic')}>
        {!accountState.loading && canReview && account ? (
          <FounderAcquisitionAnalytics
            key={`${account.canonicalAccountId || account.id}:${sessionRevision}`}
            days={acquisitionDays}
            setDays={setAcquisitionDays}
          />
        ) : null}
      </AnalyticsPanel>

      <AnalyticsPanel key={'google:' + refreshRevision} active={!accountState.loading && canReview && account && (tab === 'google')}>
        {!accountState.loading && canReview && account ? (
          <FounderGoogleReporting
            key={`${account.canonicalAccountId || account.id}:${sessionRevision}`}
            site={googleSite}
            setSite={setGoogleSite}
          />
        ) : null}
      </AnalyticsPanel>

      {accountState.loading ? (
        <EmptyState body="Checking your founder authorization." title="Loading analytics access" />
      ) : !canReview ? (
        <EmptyState
          action={<ActionButton href="/account">Sign in</ActionButton>}
          body={accountState.error || 'This private workspace requires an authorized founder account.'}
          title="Founder access required"
        />
      ) : !showTelemetry ? null : reportState.error ? (
        <EmptyState
          action={<ActionButton onPress={loadReport}>Try again</ActionButton>}
          body={reportState.error}
          title="Analytics are unavailable"
        />
      ) : reportState.loading && !summary ? (
        <EmptyState body="Loading the latest anonymous daily aggregates." title="Building the report" />
      ) : !hasData ? (
        <EmptyState
          action={<ActionButton onPress={loadReport}>Refresh report</ActionButton>}
          body="Collection starts after this release reaches production. No historical activity has been invented or backfilled."
          title="No aggregate data yet"
        />
      ) : (
        <>
          {(tab === 'overview' || tab === 'traffic') ? (
<Section
            description={`${formatDate(summary.period.startDate)} through ${formatDate(summary.period.endDate)}. Counts are activity, not unique people.`}
            title="Website activity">
            <Surface style={styles.overviewCard}>
              <View style={styles.statGrid}>
                <StatPill label="Page views" value={String(summary.totals.pageViews)} tone="accent" />
                <StatPill label="Tracked clicks" value={String(summary.totals.linkClicks)} tone="blue" />
                {tab === 'traffic' ? (<StatPill label="Vital samples" value={String(summary.totals.vitalSamples)} tone="green" />) : null}
                {tab === 'traffic' ? (<StatPill label="Days with data" value={String(summary.period.daysWithData)} tone="neutral" />) : null}
              </View>
            </Surface>
          </Section>
) : null}

          {tab === 'health' ? (
<Section
            description="Real browser measurements collected when a page session ends or moves to the background."
            title="Core Web Vitals">
            {summary.vitalMetrics.length ? (
              <View style={styles.metricGrid}>
                {summary.vitalMetrics.map((vital) => <MetricCard key={vital.metric} vital={vital} />)}
              </View>
            ) : (
              <EmptyState body="Field vital samples will appear after production page sessions complete." title="No vital samples yet" />
            )}
          </Section>
) : null}

          {tab === 'traffic' ? (
<Section
            description="Use this to prioritize the pages receiving the most real activity."
            title="Top routes">
            <Surface style={styles.listCard}>
              {summary.pages.slice(0, 12).map((page) => (
                <DataRow key={page.path} label={page.path} value={String(page.views)} meta="views" />
              ))}
            </Surface>
          </Section>
) : null}

          {tab === 'traffic' ? (
<Section
            description="Destinations are reduced to internal paths or external origins before storage."
            title="Navigation clicks">
            {summary.links.length ? (
              <Surface style={styles.listCard}>
                {summary.links.slice(0, 12).map((link) => (
                  <DataRow
                    key={`${link.from}-${link.to}-${link.external}`}
                    label={link.to}
                    meta={`from ${link.from}${link.external ? ' • external' : ''}`}
                    value={String(link.count)}
                  />
                ))}
              </Surface>
            ) : (
              <EmptyState body="Navigation activity will appear after tracked links are used." title="No clicks yet" />
            )}
          </Section>
) : null}

          {tab === 'traffic' ? (
<Section
            description="The latest fourteen aggregate days, newest first."
            title="Daily activity">
            <Surface style={styles.listCard}>
              <AnalyticsDailyChart
  rows={summary.daily.slice(-14)}
  metric="pageViews"
  label="Page views"
>
{summary.daily.slice(-14).reverse().map((day) => (
                <DataRow
                  key={day.date}
                  label={formatDate(day.date)}
                  meta={`${day.linkClicks} clicks • ${day.vitalSamples} vital samples`}
                  value={`${day.pageViews} views`}
                />
              ))}
</AnalyticsDailyChart>
            </Surface>
          </Section>
) : null}
        </>
      )}

      {canReview && tab === 'health' ? (
<Section
        description="These limits apply to the original anonymous website telemetry, separately from optional browser and player analytics."
        title="Anonymous telemetry privacy guardrails">
        <View style={styles.privacyGrid}>
          <Surface style={styles.privacyCard}>
            <Badge tone="green">Stored</Badge>
            <Text style={styles.privacyTitle}>Daily totals</Text>
            <Text style={styles.privacyBody}>Sanitized paths, destination origins, click counts, and vital summaries.</Text>
          </Surface>
          <Surface style={styles.privacyCard}>
            <Badge tone="accent">Not stored</Badge>
            <Text style={styles.privacyTitle}>Personal or raw data</Text>
            <Text style={styles.privacyBody}>No names, emails, account IDs, cookies, IPs, user agents, query strings, or raw event logs.</Text>
          </Surface>
          <Surface style={styles.privacyCard}>
            <Badge tone="blue">Respected</Badge>
            <Text style={styles.privacyTitle}>Browser privacy signals</Text>
            <Text style={styles.privacyBody}>Global Privacy Control and Do Not Track disable network collection.</Text>
          </Surface>
        </View>
      </Section>
) : null}
    </HubScreen>
  );
}

const styles = StyleSheet.create({
  tabCard: {
    borderColor: theme.colors.lineStrong,
  },
  tabNavigation: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },

  dataCopy: {
    flex: 1,
    minWidth: 180,
  },
  dataLabel: {
    color: theme.colors.text,
    fontSize: 14,
    fontWeight: '800',
    lineHeight: 20,
  },
  dataMeta: {
    color: theme.colors.muted,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 2,
  },
  dataRow: {
    alignItems: 'center',
    borderBottomColor: theme.colors.line,
    borderBottomWidth: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    justifyContent: 'space-between',
    paddingVertical: 12,
  },
  dataValue: {
    color: theme.colors.accent,
    fontFamily: 'monospace',
    fontSize: 13,
    fontWeight: '900',
  },
  goodText: {
    color: theme.colors.success,
    fontSize: 12,
    fontWeight: '900',
  },
  listCard: {
    borderColor: theme.colors.lineStrong,
    paddingVertical: 4,
  },
  metricCard: {
    borderColor: theme.colors.lineStrong,
    flexBasis: 220,
    flexGrow: 1,
    minWidth: 210,
  },
  metricFooter: {
    borderTopColor: theme.colors.line,
    borderTopWidth: 1,
    gap: 4,
    marginTop: 14,
    paddingTop: 12,
  },
  metricGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  metricLabel: {
    color: theme.colors.muted,
    fontSize: 12,
    fontWeight: '800',
    textTransform: 'uppercase',
  },
  metricSamples: {
    color: theme.colors.muted,
    fontFamily: 'monospace',
    fontSize: 11,
  },
  metricValue: {
    color: theme.colors.text,
    fontSize: 28,
    fontWeight: '900',
    lineHeight: 34,
    marginTop: 14,
  },
  mutedText: {
    color: theme.colors.muted,
    fontSize: 12,
    lineHeight: 18,
  },
  overviewCard: {
    borderColor: theme.colors.accentSoft,
  },
  privacyBody: {
    color: theme.colors.muted,
    fontSize: 13,
    lineHeight: 20,
    marginTop: 6,
  },
  privacyCard: {
    borderColor: theme.colors.lineStrong,
    flexBasis: 240,
    flexGrow: 1,
    minWidth: 220,
  },
  privacyGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  privacyTitle: {
    color: theme.colors.text,
    fontSize: 17,
    fontWeight: '900',
    lineHeight: 22,
    marginTop: 12,
  },
  rowBetween: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'space-between',
  },
  statGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
});
