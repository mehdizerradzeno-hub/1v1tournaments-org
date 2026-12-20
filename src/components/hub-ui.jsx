import { startTransition, useEffect, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Link, useLocalSearchParams, usePathname } from 'expo-router';
import Head from 'expo-router/head';

import { theme } from '../lib/theme.js';
import '../styles/publicMobileNav.css';
import { buildTournamentAccountPath, returningToCheckIn } from '../lib/accountConnect.js';
import { handleTabKeyNavigation } from '../lib/accessibleTabs.js';
import { formatPlacement, formatResultDate, formatShortDate } from '../lib/format.js';
import { fetchPlayerAccount, fetchTournamentEvents } from '../lib/tournamentHostingClient.js';
import { getNextFutureTournament, getPublicTournamentCatalog } from '../lib/tournamentCatalog.js';
import { getCheckInPath, getTournamentPath, getUpcomingTournaments } from '../lib/siteData.js';
import { ensureSitePerformanceTracking, trackSiteEvent } from '../lib/siteObservability.js';
import { useHydrated } from '../lib/useHydrated.js';
import AcquisitionPreferences from './AcquisitionPreferences.jsx';
import GoogleAnalyticsPreferences from './GoogleAnalyticsPreferences.jsx';
import { PlayerHeader } from './PlayerDirectory.jsx';

const PLAYER_ACCOUNT_CHANGED_EVENT = 'one-v-one-tournaments-player-account-changed';

function buildPrimaryPaths(slug = null) {
  if (!slug) {
    return {
      tournamentPath: '/next',
      checkInPath: '/next',
      matchPath: '/next',
    };
  }

  const tournamentPath = getTournamentPath(slug);
  const checkInPath = getCheckInPath(slug);

  return {
    tournamentPath,
    checkInPath,
    matchPath: `${tournamentPath}#my-match`,
  };
}

function getNextNavTournamentSlug(hostedTournaments = []) {
  const tournaments = getPublicTournamentCatalog(getUpcomingTournaments(), hostedTournaments);
  const liveTournament = tournaments.find((tournament) => tournament.status === 'live');

  return liveTournament?.slug
    || getNextFutureTournament(tournaments.filter((tournament) => tournament.status === 'upcoming'))?.slug
    || null;
}

function getNavItems(paths) {
  return [
    { label: 'Compete', href: '/games' },
    { label: 'Tournaments', href: '/tournaments' },
    { label: 'Leagues', href: '/leagues' },
    { label: 'Rankings', href: '/leaderboard' },
    { label: 'Results', href: '/results' },
    { label: 'Profile', href: '/account' },
    { label: 'My Match', href: paths.matchPath, activePath: paths.tournamentPath },
  ];
}

function getPublicNavItems(paths) {
  return [
    { label: 'Games', href: '/games' },
    { label: 'Tournaments', href: '/tournaments' },
    { label: 'Host', href: '/hosting' },
    { label: 'Watch', href: '/stream' },
    { label: 'Rankings', href: '/leaderboard' },
    { label: 'Results', href: '/results' },
    { label: 'Profile', href: '/account' },
    { label: 'My Match', href: paths.matchPath, activePath: paths.tournamentPath },
  ];
}

function getPublicMobileNavItems(paths) {
  return [
    { label: 'Games', href: '/games' },
    { label: 'Match', href: paths.matchPath, activePath: paths.tournamentPath },
    { label: 'Events', href: '/tournaments' },
    { label: 'Host', href: '/hosting' },
    { label: 'Results', href: '/results' },
    { label: 'Profile', href: '/account' },
  ];
}

function getMobileNavItems(paths) {
  return [
    { label: 'Compete', href: '/games' },
    { label: 'Match', href: paths.matchPath, activePath: paths.tournamentPath },
    { label: 'Events', href: '/tournaments' },
    { label: 'Leagues', href: '/leagues' },
    { label: 'Profile', href: '/account' },
  ];
}

function getStickyActionItems(paths) {
  return [
    { label: 'Join', href: paths.checkInPath, tone: 'primary' },
    { label: 'My Match', href: paths.matchPath, tone: 'secondary', activePath: paths.tournamentPath },
    { label: 'Watch', href: '/stream', tone: 'secondary' },
  ];
}

const DISPLAY_FONT = Platform.select({ ios: 'System', android: 'sans-serif', default: 'DM Sans, Arial, sans-serif' });
const MONO_FONT = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'DM Mono, monospace' });

function isInternalHref(href) {
  return typeof href === 'string' && href.startsWith('/');
}

function isActivePath(pathname, href) {
  if (href === '/') {
    return pathname === '/';
  }

  return pathname === href || pathname.startsWith(`${href}/`);
}

function isNavItemActive(pathname, item) {
  return isActivePath(pathname, item.activePath || item.href);
}

function getToneColor(tone) {
  if (tone === 'blue') return theme.colors.blue;
  if (tone === 'green') return theme.colors.green;
  if (tone === 'rose') return theme.colors.rose;
  if (tone === 'neutral') return theme.colors.lineStrong;
  return theme.colors.accent;
}

function shortAccountName(account) {
  const name = String(account?.username || account?.playerHandle || account?.email || '').trim();

  if (!name) {
    return 'Player';
  }

  return name.length > 18 ? `${name.slice(0, 17)}...` : name;
}

function getDocumentTitle(title) {
  const cleanTitle = String(title || '1v1 Tournaments').trim();

  return cleanTitle.toLowerCase().includes('1v1 tournaments')
    ? cleanTitle
    : `${cleanTitle} | 1v1 Tournaments`;
}

function LinkShell({ href, children, style, accessibilityLabel, accessibilityState, onPress, variant = 'primary', external = false, disabled = false }) {
  const linkStyles = ({ pressed }) => [
    styles.button,
    variant === 'secondary' && styles.buttonSecondary,
    variant === 'ghost' && styles.buttonGhost,
    pressed && !disabled && styles.buttonPressed,
    disabled && styles.buttonDisabled,
    style,
  ];

  if (href && isInternalHref(href) && !external && !disabled) {
    return (
      <Link accessibilityLabel={accessibilityLabel} href={href} asChild>
        <Pressable
          accessibilityRole="link"
          accessibilityState={accessibilityState}
          onPress={() => {
            trackSiteEvent('link_click', {
              external: false,
              from: globalThis.location?.pathname || '/',
              to: href,
            });
            onPress?.();
          }}
          style={linkStyles}>
          {children}
        </Pressable>
      </Link>
    );
  }

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={href ? 'link' : 'button'}
      accessibilityState={{ ...accessibilityState, disabled }}
      disabled={disabled}
      onPress={() => {
        if (disabled) {
          return;
        }

        if (onPress) {
          onPress();
          return;
        }

        if (href) {
          trackSiteEvent('link_click', {
            external: true,
            from: globalThis.location?.pathname || '/',
            to: href,
          });
          Linking.openURL(href).catch(() => {});
        }
      }}
      style={linkStyles}>
      {children}
    </Pressable>
  );
}

function CardLink({ href, children, style, accent = theme.colors.accent, external = false, accessibilityLabel, onPress }) {
  return (
    <LinkShell
      accessibilityLabel={accessibilityLabel}
      external={external}
      href={href}
      onPress={onPress}
      style={style}>
      <View style={[styles.card, { borderColor: accent }]}>{children}</View>
    </LinkShell>
  );
}

export function Surface({ children, style }) {
  return <View style={[styles.surface, style]}>{children}</View>;
}

export function PlayerRouteStrip({ title = 'Player path', body = 'Join first, then use My Match after the bracket is live.' }) {
  const paths = buildPrimaryPaths();

  return (
    <Surface style={styles.playerRouteStrip}>
      <View style={styles.playerRouteCopy}>
        <Text style={styles.playerRouteLabel}>{title}</Text>
        <Text style={styles.playerRouteBody}>{body}</Text>
      </View>
      <View style={styles.playerRouteActions}>
        <ActionButton href={paths.tournamentPath}>Event</ActionButton>
        <ActionButton href={paths.matchPath} variant="secondary">My Match</ActionButton>
        <ActionButton href="/stream" variant="secondary">Watch</ActionButton>
      </View>
    </Surface>
  );
}

export function Badge({ children, tone = 'neutral', style }) {
  return (
    <View style={[styles.badge, styles[`badge${tone[0].toUpperCase()}${tone.slice(1)}`], style]}>
      <Text style={[styles.badgeText, tone === 'neutral' && styles.badgeTextNeutral]}>{children}</Text>
    </View>
  );
}

export function ActionButton({ href, onPress, children, variant = 'primary', external = false, style, accessibilityLabel, accessibilityState, disabled = false }) {
  return (
    <LinkShell
      accessibilityLabel={accessibilityLabel}
      accessibilityState={accessibilityState}
      disabled={disabled}
      external={external}
      href={href}
      onPress={onPress}
      style={[styles.actionButtonWrap, style]}
      variant={variant}>
      <View
        style={[
          styles.actionButtonInner,
          variant === 'secondary' && styles.actionButtonInnerSecondary,
          variant === 'ghost' && styles.actionButtonInnerGhost,
          variant === 'danger' && styles.actionButtonInnerDanger,
          disabled && styles.actionButtonInnerDisabled,
        ]}>
        <Text
          style={[
            styles.actionButtonText,
            variant === 'secondary' && styles.actionButtonTextSecondary,
            variant === 'ghost' && styles.actionButtonTextSecondary,
            variant === 'danger' && styles.actionButtonTextDanger,
            disabled && styles.actionButtonTextDisabled,
          ]}>
          {children}
        </Text>
      </View>
    </LinkShell>
  );
}

function HeaderAccountChip({ account, loading, href }) {
  const signedIn = Boolean(account);
  const accountName = shortAccountName(account);
  const label = loading ? 'Checking' : signedIn ? 'Signed in' : 'Account';
  const value = loading ? 'One sec...' : signedIn ? accountName : 'Sign in';

  return (
    <LinkShell
      accessibilityLabel={signedIn ? `Signed in as ${accountName}. Switch account.` : 'Sign in to your tournament account'}
      href={href}
      style={styles.accountChipShell}
      variant={signedIn ? 'secondary' : 'primary'}>
      <View style={[styles.accountChip, signedIn ? styles.accountChipSignedIn : styles.accountChipSignedOut]}>
        <Text style={[styles.accountChipLabel, !signedIn && styles.accountChipLabelSignedOut]}>{label}</Text>
        <Text
          numberOfLines={1}
          style={[styles.accountChipValue, !signedIn && styles.accountChipValueSignedOut]}>
          {value}
        </Text>
      </View>
    </LinkShell>
  );
}

function MobileNav({ items, pathname, style }) {
  const compact = items.length > 5;
  return (
    <View accessibilityLabel="Primary" accessibilityRole="navigation" dataSet={{ publicMobileNav: compact ? 'true' : undefined }} style={style}>
      {items.map((item) => {
        const active = isNavItemActive(pathname, item);

        return (
          <LinkShell
            key={`mobile-${item.label}-${item.href}`}
            href={item.href}
            style={[styles.mobileBottomNavItem, compact && styles.mobileBottomNavItemCompact]}
            variant={active ? 'primary' : 'secondary'}>
            <View style={[styles.mobileBottomNavChip, active && styles.mobileBottomNavChipActive]}>
              <Text style={[styles.mobileBottomNavText, compact && styles.mobileBottomNavTextCompact, active && styles.mobileBottomNavTextActive]}>
                {item.label}
              </Text>
            </View>
          </LinkShell>
        );
      })}
    </View>
  );
}

export function StatPill({ label, value, tone = 'neutral' }) {
  return (
    <View style={[styles.statPill, styles[`stat${tone[0].toUpperCase()}${tone.slice(1)}`]]}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={styles.statValue}>{value}</Text>
    </View>
  );
}

export function Section({ eyebrow, title, description, action, children, style, nativeID }) {
  return (
    <View nativeID={nativeID} style={[styles.section, style]}>
      <View style={styles.sectionHead}>
        <View style={styles.sectionTitleGroup}>
          {eyebrow ? <Text style={styles.sectionEyebrow}>{eyebrow}</Text> : null}
          <Text accessibilityRole="header" aria-level={2} style={styles.sectionTitle}>{title}</Text>
          {description ? <Text style={styles.sectionDescription}>{description}</Text> : null}
        </View>
        {action ? <View style={styles.sectionAction}>{action}</View> : null}
      </View>
      {children}
    </View>
  );
}

export function CompetitionFilterTabs({
  activeId,
  idPrefix = 'competition-filter-',
  items,
  label = 'Competition filter',
  onSelect,
}) {
  const tabIds = items.map((item) => item.id);

  return (
    <View accessibilityLabel={label} accessibilityRole="tablist" style={styles.filterTabs}>
      {items.map((item) => {
        const selected = item.id === activeId;

        return (
          <Pressable
            aria-controls="competition-filter-panel"
            aria-selected={selected}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            key={item.id}
            nativeID={`${idPrefix}${item.id}`}
            onKeyDown={(event) => handleTabKeyNavigation(event, {
              activeId,
              idPrefix,
              onSelect,
              tabIds,
            })}
            onPress={() => onSelect(item.id)}
            style={({ pressed }) => [
              styles.filterTab,
              selected && styles.filterTabSelected,
              pressed && styles.filterTabPressed,
            ]}>
            <Text style={[styles.filterTabLabel, selected && styles.filterTabLabelSelected]}>
              {item.label}
            </Text>
            {Number.isFinite(item.count) ? (
              <Text style={[styles.filterTabCount, selected && styles.filterTabCountSelected]}>
                {item.count}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

export function BulletList({ items, tone = 'accent', compact = false }) {
  if (!items?.length) {
    return null;
  }

  return (
    <View style={compact ? styles.listCompact : styles.list}>
      {items.map((item) => (
        <View key={item} style={styles.listItem}>
          <View style={[styles.listDot, styles[`listDot${tone[0].toUpperCase()}${tone.slice(1)}`]]} />
          <Text style={styles.listText}>{item}</Text>
        </View>
      ))}
    </View>
  );
}

export function AgendaList({ items }) {
  if (!items?.length) {
    return null;
  }

  return (
    <View style={styles.timeline}>
      {items.map((item, index) => (
        <View key={`${item.time}-${item.label}`} style={styles.timelineRow}>
          <View style={styles.timelineRail}>
            <View style={styles.timelineNode} />
            {index < items.length - 1 ? <View style={styles.timelineLine} /> : null}
          </View>
          <View style={styles.timelineContent}>
            <Text style={styles.timelineTime}>{item.time}</Text>
            <Text style={styles.timelineLabel}>{item.label}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}

export function EmptyState({ title, body, action }) {
  return (
    <Surface style={styles.emptyState}>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyBody}>{body}</Text>
      {action ? <View style={styles.emptyAction}>{action}</View> : null}
    </Surface>
  );
}

export function QuickActionCard({
  title,
  body,
  meta,
  href,
  actionLabel,
  tone = 'accent',
  external = false,
}) {
  const borderColor = getToneColor(tone);

  return (
    <View style={styles.quickActionWrap}>
      <CardLink accessibilityLabel={title} accent={borderColor} external={external} href={href}>
        <View style={styles.quickActionTopRow}>
          <Badge tone={tone}>{meta}</Badge>
          <Text style={styles.quickActionArrow}>Go</Text>
        </View>
        <Text style={styles.quickActionTitle}>{title}</Text>
        <Text style={styles.quickActionBody}>{body}</Text>
        {actionLabel ? <Text style={styles.quickActionCta}>{actionLabel}</Text> : null}
      </CardLink>
    </View>
  );
}

export function StepStrip({ steps }) {
  if (!steps?.length) {
    return null;
  }

  return (
    <View style={styles.stepStrip}>
      {steps.map((step, index) => (
        <View key={step.title} style={styles.stepItem}>
          <View style={styles.stepNumber}>
            <Text style={styles.stepNumberText}>{index + 1}</Text>
          </View>
          <View style={styles.stepCopy}>
            <Text style={styles.stepTitle}>{step.title}</Text>
            <Text style={styles.stepBody}>{step.body}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}

export function GameCard({ game, href }) {
  const card = (
    <>
      <View style={styles.cardTopRow}>
        <Badge tone={game.status === 'active' ? 'green' : 'blue'}>{game.badge}</Badge>
        <Text style={styles.cardStatus}>{game.status.toUpperCase()}</Text>
      </View>
      <Text style={styles.cardTitle}>{game.name}</Text>
      <Text style={styles.cardSubtitle}>{game.summary}</Text>
      <Text style={styles.cardHeroCopy}>{game.heroCopy}</Text>
      <View style={styles.factRow}>
        {game.quickFacts.map((fact) => (
          <StatPill key={fact.label} label={fact.label} value={fact.value} tone={game.status === 'active' ? 'green' : 'neutral'} />
        ))}
      </View>
      <BulletList items={game.highlights} />
    </>
  );

  if (!href) {
    return <Surface style={[styles.cardSurface, { borderColor: game.accent }]}>{card}</Surface>;
  }

  return (
    <CardLink accessibilityLabel={`${game.name} page`} accent={game.accent} href={href}>
      {card}
    </CardLink>
  );
}

export function TournamentCard({ tournament, gameName, href }) {
  const [month = '', day = ''] = formatShortDate(tournament.date, tournament.timeZone).split(' ');
  const card = (
    <>
      <View style={styles.cardTopRow}>
        <Badge tone={tournament.status === 'upcoming' ? 'accent' : 'neutral'}>{tournament.badge}</Badge>
        <Text style={styles.cardStatus}>{tournament.status.toUpperCase()}</Text>
      </View>
      <View style={styles.tournamentHeaderRow}>
        <View style={styles.dateBadge}>
          <Text style={styles.dateMonth}>{month}</Text>
          <Text style={styles.dateDay}>{day}</Text>
        </View>
        <View style={styles.tournamentHeaderCopy}>
          <Text style={styles.cardTitle}>{tournament.title}</Text>
          <Text style={styles.cardSubtitle}>{gameName}</Text>
        </View>
      </View>
      <Text style={styles.cardHeroCopy}>{tournament.summary}</Text>
      <View style={styles.factRow}>
        <StatPill label="Format" value={tournament.format} tone="neutral" />
        <StatPill label="Location" value={tournament.location} tone="neutral" />
      </View>
      {tournament.callout ? <Text style={styles.callout}>{tournament.callout}</Text> : null}
    </>
  );

  if (!href) {
    return <Surface style={styles.cardSurface}>{card}</Surface>;
  }

  return (
    <CardLink accessibilityLabel={`${tournament.title} details`} href={href}>
      {card}
    </CardLink>
  );
}

export function ResultCard({ result, href }) {
  const dateLabel = formatResultDate(result.date);
  const placements = result.placements || [];
  const card = (
    <>
      <View style={styles.cardTopRow}>
        <Badge tone="neutral">{result.badge}</Badge>
        <Text style={styles.cardStatus}>{result.status.toUpperCase()}</Text>
      </View>
      <Text style={styles.cardTitle}>{result.title}</Text>
      <View style={styles.resultScoreRow}>
        <View style={styles.resultSummaryBlock}>
          <Text style={styles.resultWinner}>{result.winner}</Text>
          <Text style={styles.cardSubtitle}>{result.summary}</Text>
        </View>
        <View style={styles.scoreBadge}>
          <Text style={styles.scoreValue}>{result.score}</Text>
        </View>
      </View>
      <Text style={styles.resultDate}>{dateLabel}</Text>
      <View style={styles.placementList}>
        {placements.map((placement, index) => (
          <View key={`${result.slug}-${placement.place}-${placement.name}-${index}`} style={styles.placementRow}>
            <Text style={styles.placementLabel}>{formatPlacement(placement.place)}</Text>
            <Text style={styles.placementName}>{placement.name}</Text>
          </View>
        ))}
      </View>
      {result.notes?.length ? <BulletList items={result.notes} compact /> : null}
    </>
  );

  if (!href) {
    return <Surface style={[styles.cardSurface, styles.resultSurface]}>{card}</Surface>;
  }

  return (
    <CardLink accessibilityLabel={`${result.title} results`} href={href}>
      {card}
    </CardLink>
  );
}

export function StreamCard({ stream }) {
  return (
    <Surface style={styles.streamCard}>
      <View style={styles.cardTopRow}>
        <Badge tone={stream.kind === 'live' ? 'rose' : 'blue'}>{stream.label}</Badge>
        <Text style={styles.cardStatus}>{stream.kind.toUpperCase()}</Text>
      </View>
      <Text style={styles.cardTitle}>{stream.title}</Text>
      <Text style={styles.cardHeroCopy}>{stream.description}</Text>
      <View style={styles.streamActionRow}>
        <ActionButton external href={stream.href}>
          Open link
        </ActionButton>
      </View>
    </Surface>
  );
}

function signupCountLabel(count = 0, loading = false) {
  if (loading) return 'Loading';
  return `${count} signed up`;
}

export function CheckInPanel({
  checkIn,
  checkInPath,
  registrationMeta = null,
  signupCount = 0,
  signupEnabled = true,
  signupError = '',
  signupLoading = false,
}) {
  if (!checkIn) {
    return (
      <EmptyState
        body="Add a check-in block to the tournament record and the signup flow will appear here."
        title="Check-in is not configured yet"
      />
    );
  }

  return (
    <Surface style={styles.checkInCard}>
      <View style={styles.checkInTopRow}>
        <Badge tone="green">{signupCountLabel(signupCount, signupLoading)}</Badge>
        <Text style={styles.checkInWindow}>{checkIn.window}</Text>
      </View>
      <Text style={styles.checkInTitle}>{checkIn.title || 'Signup and check-in'}</Text>
      {checkIn.note ? <Text style={styles.checkInCopy}>{checkIn.note}</Text> : null}
      {!signupEnabled && registrationMeta?.actionCopy ? (
        <Text style={styles.checkInWarning}>{registrationMeta.actionCopy}</Text>
      ) : null}
      {signupError ? <Text style={styles.checkInWarning}>{signupError}</Text> : null}
      <BulletList items={checkIn.steps} tone="blue" />
      <View style={styles.checkInActions}>
        {checkInPath ? (
          <ActionButton disabled={!signupEnabled} href={checkInPath}>
            {signupEnabled ? 'Join' : registrationMeta?.label || 'Registration closed'}
          </ActionButton>
        ) : null}
        <ActionButton href="/rules" variant="secondary">
          Review rules
        </ActionButton>
      </View>
    </Surface>
  );
}

export function BracketBoard({ bracket }) {
  if (!bracket?.rounds?.length) {
    return (
      <EmptyState
        body="Add a bracket object to the tournament record and the preview will appear here."
        title="Bracket preview is not configured yet"
      />
    );
  }

  return (
    <Surface style={styles.bracketCard}>
      <View style={styles.bracketHeader}>
        <Badge tone="accent">{bracket.title || 'Bracket preview'}</Badge>
        <Text style={styles.bracketStatus}>{bracket.rounds.length} rounds</Text>
      </View>
      {bracket.note ? <Text style={styles.bracketNote}>{bracket.note}</Text> : null}
      <View style={styles.bracketRounds}>
        {bracket.rounds.map((round) => (
          <View key={round.title} style={styles.bracketRound}>
            <Text style={styles.bracketRoundTitle}>{round.title}</Text>
            <View style={styles.bracketMatchList}>
              {round.matches.map((match) => (
                <View key={`${round.title}-${match.label}`} style={styles.bracketMatch}>
                  <View style={styles.bracketMatchTopRow}>
                    <Text style={styles.bracketMatchLabel}>{match.label}</Text>
                    {match.winner ? <Text style={styles.bracketWinnerLabel}>{match.winner}</Text> : null}
                  </View>
                  <Text style={styles.bracketMatchTeams}>{match.teams?.join(' vs ')}</Text>
                  {match.note ? <Text style={styles.bracketMatchNote}>{match.note}</Text> : null}
                </View>
              ))}
            </View>
          </View>
        ))}
      </View>
    </Surface>
  );
}

export function RuleBlock({ section }) {
  return (
    <Surface style={styles.ruleCard}>
      <Text style={styles.ruleTitle}>{section.title}</Text>
      <BulletList items={section.items} tone="blue" />
    </Surface>
  );
}

export function HubScreen({
  playerView = false,
  accountOverride,
  accountLoadingOverride,
  accountHref = null,
  eyebrow,
  title,
  subtitle,
  lead,
  actions = [],
  stats = [],
  children,
  footerNote,
  forceTopNav = false,
  showHero = true,
  showHeader = true,
  showNavigation = true,
  heroVariant = 'default',
  publicShell = false,
  stickyActions = true,
}) {
  const pathname = usePathname();
  const { width } = useWindowDimensions();
  const isHydrated = useHydrated();
  const [playerAccount, setPlayerAccount] = useState(null);
  const [playerAccountLoading, setPlayerAccountLoading] = useState(true);
  const [navTournamentSlug, setNavTournamentSlug] = useState(null);
  const [founderAccess, setFounderAccess] = useState(null);
  const hasAccountOverride = accountOverride !== undefined || accountLoadingOverride !== undefined;
  const resolvedPlayerAccount = hasAccountOverride ? accountOverride || null : playerAccount;
  const resolvedPlayerAccountLoading = hasAccountOverride
    ? Boolean(accountLoadingOverride)
    : playerAccountLoading;
  const { returnTo } = useLocalSearchParams();
  const leavingForEvent = returningToCheckIn(pathname, returnTo, resolvedPlayerAccount);
  const founderAccountId = resolvedPlayerAccount?.canonicalAccountId
    || resolvedPlayerAccount?.id || null;
  const canViewFounderAnalytics = Boolean(
    !leavingForEvent && !resolvedPlayerAccountLoading &&
    founderAccountId &&
    founderAccess?.accountId === founderAccountId &&
    founderAccess?.authorized === true
  );
  const primaryPaths = buildPrimaryPaths(navTournamentSlug);
  const fallbackAccountPath = navTournamentSlug
    ? buildTournamentAccountPath(
      primaryPaths.checkInPath,
      resolvedPlayerAccount ? 'manage' : 'signin',
    )
    : resolvedPlayerAccount
      ? '/account?mode=manage'
      : '/account?mode=signin';
  const accountPath = accountHref || fallbackAccountPath;
  const navItems = publicShell ? getPublicNavItems(primaryPaths) : getNavItems(primaryPaths);
  const mobileNavItems = publicShell
    ? getPublicMobileNavItems(primaryPaths)
    : getMobileNavItems(primaryPaths);
  const stickyActionItems = getStickyActionItems(primaryPaths);
  const hasHydratedViewport = isHydrated && width > 0;
  const showMobileNav = !forceTopNav && Platform.OS === 'web' && hasHydratedViewport && width < 720;
  const showTopNav = !playerView && showNavigation && (forceTopNav || !showMobileNav);
  const showLaptopLayout = Platform.OS === 'web' && hasHydratedViewport && width >= 1360;
  const showTinyHeader = hasHydratedViewport && width < 520;
  const showStickyActions = stickyActions && pathname !== '/admin' && !showMobileNav;
  const showDockedMobileNav = !playerView && showNavigation && showMobileNav && pathname !== '/admin';
  const showInlineMobileNav = false;
  const showStickyActionCopy = hasHydratedViewport && width >= 430;
  const compactHero = heroVariant === 'compact';
  useEffect(() => {
    // Clear previously granted access before revalidating the current session.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional fail-closed authorization reset
    setFounderAccess(null);

    if (!isHydrated || leavingForEvent || resolvedPlayerAccountLoading || !founderAccountId) {
      return undefined;
    }

    const controller = new AbortController();

    const clearAccess = () => {
      controller.abort();
      setFounderAccess(null);
    };

    globalThis.addEventListener?.(
      PLAYER_ACCOUNT_CHANGED_EVENT, clearAccess
    );

    async function checkFounderAccess() {
      try {
        const response = await fetch(
          '/.netlify/functions/founder-player-analytics?access=1',
          {
            credentials: 'include',
            cache: 'no-store',
            redirect: 'error',
            signal: controller.signal,
          }
        );

        if (!response.ok) return;

        const result = await response.json();

        if (!controller.signal.aborted && result?.authorized === true) {
          setFounderAccess({
            accountId: founderAccountId,
            authorized: true,
          });
        }
      } catch {
        // Fail closed: no founder navigation on request failure.
      }
    }

    void checkFounderAccess();

    return () => {
      controller.abort();
      globalThis.removeEventListener?.(
        PLAYER_ACCOUNT_CHANGED_EVENT, clearAccess
      );
    };
  }, [isHydrated, leavingForEvent, resolvedPlayerAccountLoading,
      founderAccountId, resolvedPlayerAccount]);

  const documentTitle = getDocumentTitle(title);
  const description = String(lead || subtitle || 'Competitive Spades and Euchre tournaments.').trim();
  const canonicalPath = pathname === '/' ? '' : pathname;
  const canonicalUrl = `https://1v1tournaments.org${canonicalPath}`;

  useEffect(() => {
    if (!isHydrated) return;

    trackSiteEvent('page_view', { path: pathname });
    ensureSitePerformanceTracking(pathname);
  }, [isHydrated, pathname]);

  useEffect(() => {
    if (!isHydrated || hasAccountOverride) {
      return undefined;
    }

    let active = true;

    async function loadPlayerAccount(fallbackAccount = null) {
      try {
        const result = await fetchPlayerAccount();

        if (active) {
          startTransition(() => {
            setPlayerAccount(result.account || fallbackAccount);
          });
        }
      } catch {
        if (active) {
          startTransition(() => {
            setPlayerAccount(fallbackAccount || null);
          });
        }
      } finally {
        if (active) {
          startTransition(() => {
            setPlayerAccountLoading(false);
          });
        }
      }
    }

    function refreshPlayerAccount(event) {
      const hasAccountHint = event?.detail && Object.prototype.hasOwnProperty.call(event.detail, 'account');
      const accountHint = hasAccountHint ? event.detail.account || null : null;

      if (active) {
        if (hasAccountHint) {
          startTransition(() => {
            setPlayerAccount(accountHint);
            setPlayerAccountLoading(false);
          });
        } else {
          startTransition(() => {
            setPlayerAccountLoading(true);
          });
        }
      }

      loadPlayerAccount(accountHint);
    }

    loadPlayerAccount();

    if (typeof globalThis.addEventListener === 'function') {
      globalThis.addEventListener(PLAYER_ACCOUNT_CHANGED_EVENT, refreshPlayerAccount);
    }

    return () => {
      active = false;

      if (typeof globalThis.removeEventListener === 'function') {
        globalThis.removeEventListener(PLAYER_ACCOUNT_CHANGED_EVENT, refreshPlayerAccount);
      }
    };
  }, [hasAccountOverride, isHydrated]);

  useEffect(() => {
    if (!isHydrated) {
      return undefined;
    }

    let active = true;

    async function loadNavTournament() {
      try {
        const result = await fetchTournamentEvents();

        if (active) {
          startTransition(() => {
            setNavTournamentSlug(getNextNavTournamentSlug(result.tournaments || []));
          });
        }
      } catch {
        if (active) {
          startTransition(() => {
            setNavTournamentSlug(getNextNavTournamentSlug([]));
          });
        }
      }
    }

    loadNavTournament();

    return () => {
      active = false;
    };
  }, [isHydrated]);

  return (
    <>
      <Head>
        <title>{documentTitle}</title>
        <meta name="description" content={description} />
        <meta property="og:title" content={documentTitle} />
        <meta property="og:description" content={description} />
        <meta property="og:type" content="website" />
        <meta property="og:url" content={canonicalUrl} />
        <link rel="canonical" href={canonicalUrl} />
      </Head>
      <View style={[styles.root, playerView && { backgroundColor: '#0b1011' }]}>
      {!playerView && <View style={styles.backdrop}>
        <View style={styles.backdropBandTop} />
        <View style={styles.backdropBandBottom} />
      </View>}
      <SafeAreaView edges={['top']} style={styles.safeArea}>
        <ScrollView
          contentContainerStyle={[
            styles.scrollContent,
            showStickyActions && styles.scrollContentWithStickyActions,
            showDockedMobileNav && styles.scrollContentWithMobileNav,
            showStickyActions && showDockedMobileNav && styles.scrollContentWithStickyActionsAndMobileNav,
          ]}
          style={styles.mainScroll}
          showsVerticalScrollIndicator={false}>
          <View dataSet={playerView ? { playerShell: 'true' } : undefined} style={[styles.page, showLaptopLayout && styles.pageLaptop]}>
            {playerView ? (
              <PlayerHeader
                account={resolvedPlayerAccount}
                loading={resolvedPlayerAccountLoading}
                accountPath={accountPath}
                founder={canViewFounderAnalytics}
                items={navItems}
              />
            ) : showHeader ? (
              <View style={[styles.brandRow, publicShell && styles.brandRowPublic, showLaptopLayout && styles.brandRowLaptop, showTinyHeader && styles.brandRowTiny]}>
                <Link href="/" asChild>
                  <Pressable accessibilityRole="link" style={showTinyHeader ? styles.brandLinkTiny : styles.brandLink}>
                    <View style={styles.brandMark}>
                      <Text style={styles.brandMarkText}>1v1</Text>
                    </View>
                    <View style={[styles.brandCopy, showTinyHeader && styles.brandCopyTiny]}>
                      <Text style={styles.brandTitle}>1v1 Tournaments</Text>
                      <Text style={styles.brandDomain}>{publicShell ? 'No partner. No excuses.' : 'Spades • Euchre • Competitive Play'}</Text>
                    </View>
                  </Pressable>
                </Link>
                <View style={styles.brandUtility}>
                  {canViewFounderAnalytics ? (
                    <ActionButton href="/admin/analytics"
                      variant="secondary" style={styles.brandButton}>
                      Analytics Hub
                    </ActionButton>
                  ) : null}
                  {resolvedPlayerAccount?.hostApproved ? (
                    <ActionButton href="/admin" variant="secondary" style={styles.brandButton}>
                      Admin
                    </ActionButton>
                  ) : null}
                  <HeaderAccountChip account={resolvedPlayerAccount} href={accountPath} loading={resolvedPlayerAccountLoading} />
                </View>
              </View>
            ) : null}

            {showTopNav ? (
              <View accessibilityLabel="Primary" accessibilityRole="navigation" style={[styles.navRow, showLaptopLayout && styles.navRowLaptop]}>
                {navItems.map((item) => {
                  const active = isNavItemActive(pathname, item);
                  return (
                    <LinkShell key={`${item.label}-${item.href}`} href={item.href} style={styles.navWrap} variant={active ? 'primary' : 'secondary'}>
                      <View style={[styles.navChip, active && styles.navChipActive]}>
                        <Text style={[styles.navText, active && styles.navTextActive]}>{item.label}</Text>
                      </View>
                    </LinkShell>
                  );
                })}
              </View>
            ) : null}

            {showInlineMobileNav ? (
              <MobileNav items={mobileNavItems} pathname={pathname} style={styles.mobileInlineNav} />
            ) : null}

            {showHero ? (
              <Surface style={[styles.heroSurface, compactHero && styles.heroSurfaceCompact, showLaptopLayout && styles.heroSurfaceLaptop]}>
                <View style={[styles.heroTopRow, compactHero && styles.heroTopRowCompact]}>
                  {eyebrow ? <Badge tone="accent">{eyebrow}</Badge> : null}
                  <Text style={styles.heroDomain}>Tournament hub</Text>
                </View>
                <Text accessibilityRole="header" style={[styles.heroTitle, compactHero && styles.heroTitleCompact, showLaptopLayout && styles.heroTitleLaptop]}>{title}</Text>
                {subtitle ? <Text style={[styles.heroSubtitle, compactHero && styles.heroSubtitleCompact, showLaptopLayout && styles.heroSubtitleLaptop]}>{subtitle}</Text> : null}
                {lead ? <Text style={[styles.heroLead, compactHero && styles.heroLeadCompact, showLaptopLayout && styles.heroLeadLaptop]}>{lead}</Text> : null}

                {actions.length ? (
                  <View style={[styles.actionRow, compactHero && styles.actionRowCompact, showLaptopLayout && styles.actionRowLaptop]}>
                    {actions.map((action) => (
                      <ActionButton
                        key={`${action.label}-${action.href || action.variant}`}
                        external={action.external}
                        href={action.href}
                        onPress={action.onPress}
                        variant={action.variant || 'primary'}>
                        {action.label}
                      </ActionButton>
                    ))}
                  </View>
                ) : null}

                {stats.length ? (
                  <View style={[styles.statsRow, compactHero && styles.statsRowCompact, showLaptopLayout && styles.statsRowLaptop]}>
                    {stats.map((stat) => (
                      <StatPill key={stat.label} label={stat.label} value={stat.value} tone={stat.tone || 'neutral'} />
                    ))}
                  </View>
                ) : null}
              </Surface>
            ) : null}

            {children}

            <AcquisitionPreferences
              isHydrated={isHydrated}
              pathname={pathname}
            />
            <GoogleAnalyticsPreferences isHydrated={isHydrated} />

            {footerNote ? (
              <Surface style={styles.footerSurface}>
                <Text style={styles.footerLabel}>1v1 Tournaments</Text>
                <Text style={styles.footerText}>{footerNote}</Text>
              </Surface>
            ) : null}
          </View>
        </ScrollView>
      </SafeAreaView>
      {showDockedMobileNav ? <MobileNav items={mobileNavItems} pathname={pathname} style={[styles.mobileBottomNav, publicShell && styles.mobileBottomNavPublic]} /> : null}
      {showStickyActions ? (
        <View style={[styles.stickyActionBar, showDockedMobileNav && styles.stickyActionBarWithMobileNav]}>
          {showStickyActionCopy ? (
            <View style={styles.stickyActionCopy}>
              <Text style={styles.stickyActionLabel}>Next event</Text>
              <Text numberOfLines={1} style={styles.stickyActionTitle}>Join or find your match</Text>
            </View>
          ) : null}
          <View style={styles.stickyActionButtons}>
            {stickyActionItems.map((item) => {
              const active = isNavItemActive(pathname, item);

              return (
                <LinkShell
                  key={`sticky-${item.label}-${item.href}`}
                  href={item.href}
                  style={styles.stickyActionButton}
                  variant={item.tone === 'primary' ? 'primary' : 'secondary'}>
                  <View style={[styles.stickyActionChip, active && styles.stickyActionChipActive, item.tone === 'primary' && styles.stickyActionChipPrimary]}>
                    <Text style={[styles.stickyActionText, item.tone === 'primary' && styles.stickyActionTextPrimary, active && styles.stickyActionTextActive]}>
                      {item.label}
                    </Text>
                  </View>
                </LinkShell>
              );
            })}
          </View>
        </View>
      ) : null}
      </View>
    </>
  );
}

const sharedCardShadow = {
  boxShadow: '0 8px 24px rgba(0, 0, 0, 0.16)',
  elevation: 4,
};

const styles = StyleSheet.create({
  filterTabs: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 18,
  },
  filterTab: {
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.035)',
    borderColor: theme.colors.line,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: 'row',
    flexGrow: 1,
    gap: 8,
    justifyContent: 'center',
    minHeight: 46,
    minWidth: 112,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  filterTabSelected: {
    backgroundColor: theme.colors.accentSoft,
    borderColor: theme.colors.accentGlow,
  },
  filterTabPressed: {
    opacity: 0.82,
  },
  filterTabLabel: {
    color: theme.colors.muted,
    fontSize: 13,
    fontWeight: '900',
  },
  filterTabLabelSelected: {
    color: theme.colors.text,
  },
  filterTabCount: {
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    borderRadius: 999,
    color: theme.colors.muted,
    fontSize: 11,
    fontWeight: '900',
    minWidth: 24,
    overflow: 'hidden',
    paddingHorizontal: 6,
    paddingVertical: 2,
    textAlign: 'center',
  },
  filterTabCountSelected: {
    backgroundColor: theme.colors.accentGlow,
    color: theme.colors.text,
  },
  root: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  safeArea: {
    flex: 1,
    minHeight: 0,
    overflow: 'hidden',
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    overflow: 'hidden',
    pointerEvents: 'none',
  },
  backdropBandTop: {
    position: 'absolute', top: 0, left: 0, right: 0, height: 140, backgroundColor: theme.colors.backgroundAlt,
  },
  backdropBandBottom: {
    position: 'absolute', left: 0, right: 0, bottom: 0, height: 0, backgroundColor: 'transparent',
  },
  mainScroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    flexGrow: 1,
    width: '100%',
    alignItems: 'stretch',
    paddingBottom: 40,
  },
  scrollContentWithStickyActions: {
    paddingBottom: 108,
  },
  scrollContentWithMobileNav: {
    paddingBottom: 32,
  },
  scrollContentWithStickyActionsAndMobileNav: {
    paddingBottom: 166,
  },
  page: {
    width: '100vw', maxWidth: 1200, alignSelf: 'center', flexShrink: 1, minWidth: 0, boxSizing: 'border-box', paddingHorizontal: 20, paddingTop: 12,
  },
  pageLaptop: {
    maxWidth: 1280, paddingHorizontal: 32, paddingTop: 16,
  },
  brandRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 8, paddingVertical: 10, backgroundColor: 'transparent',
  },
  brandRowPublic: {
    backgroundColor: 'transparent',
  },
  brandRowLaptop: {
    marginBottom: 8,
  },
  brandRowTiny: {
    flexWrap: 'nowrap', gap: 8, paddingVertical: 6,
  },
  brandLink: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  brandLinkTiny: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 0,
    flexShrink: 0,
    minWidth: 0,
  },
  brandMark: {
    width: 44, height: 44, borderRadius: theme.radius.sm, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.accent,
  },
  brandMarkText: {
    color: theme.colors.background, fontSize: 18, fontFamily: DISPLAY_FONT, fontWeight: '900', letterSpacing: -0.8,
  },
  brandCopy: {
    flex: 1,
    minWidth: 0,
    marginLeft: 12,
  },
  brandCopyTiny: {
    display: 'none',
  },
  brandTitle: {
    color: theme.colors.text, fontSize: 20, fontFamily: DISPLAY_FONT, fontWeight: '800', letterSpacing: -0.65,
  },
  brandDomain: {
    color: theme.colors.muted, fontSize: 11, marginTop: 4, letterSpacing: 0.35,
  },
  brandUtility: {
    alignItems: 'center', flexShrink: 0, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8,
  },
  brandButton: {
    marginRight: 0, marginLeft: 0, marginBottom: 0,
  },
  accountChipShell: {
    marginBottom: 0, marginLeft: 0, maxWidth: 178,
  },
  accountChip: {
    borderRadius: theme.radius.sm, borderWidth: 1, minHeight: 44, minWidth: 100, paddingHorizontal: 14, paddingVertical: 7,
  },
  accountChipSignedIn: {
    backgroundColor: theme.colors.surfaceLift, borderColor: theme.colors.lineStrong,
  },
  accountChipSignedOut: {
    backgroundColor: theme.colors.surface, borderColor: theme.colors.lineStrong,
  },
  accountChipLabel: {
    color: theme.colors.muted, fontSize: 9, fontWeight: '700', lineHeight: 12, letterSpacing: 0.6, textTransform: 'uppercase',
  },
  accountChipLabelSignedOut: {
    color: theme.colors.muted,
  },
  accountChipValue: {
    color: theme.colors.text, fontSize: 13, fontWeight: '700', lineHeight: 17, marginTop: 1,
  },
  accountChipValueSignedOut: {
    color: theme.colors.text, fontSize: 14,
  },
  navRow: {
    flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginBottom: 26, paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: theme.colors.lineStrong, alignSelf: 'stretch',
  },
  navRowLaptop: {
    marginBottom: 28,
  },
  navWrap: {
    marginRight: 0, marginBottom: 0,
  },
  navChip: {
    paddingHorizontal: 14, paddingVertical: 12, minHeight: 44, justifyContent: 'center', borderRadius: theme.radius.sm, backgroundColor: 'transparent', borderWidth: 1, borderColor: 'transparent',
  },
  navChipActive: {
    backgroundColor: theme.colors.accentSoft, borderColor: 'rgba(214, 162, 78, 0.24)',
  },
  navText: {
    color: theme.colors.muted, fontWeight: '600', fontSize: 13, letterSpacing: 0,
  },
  navTextActive: {
    color: theme.colors.accent,
  },
  mobileBottomNav: {
    flexShrink: 0, marginBottom: 10, marginHorizontal: 12, zIndex: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 5, borderRadius: theme.radius.md, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.lineStrong,
  },
  mobileBottomNavPublic: {
    marginHorizontal: 6, padding: 4,
  },
  mobileInlineNav: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
    padding: 4,
    borderRadius: 18,
    backgroundColor: 'rgba(9, 19, 17, 0.92)',
    borderWidth: 1,
    borderColor: theme.colors.lineStrong,
  },
  mobileBottomNavItem: {
    flex: 1,
    marginHorizontal: 2,
    minWidth: 0,
  },
  mobileBottomNavItemCompact: {
    marginHorizontal: 1,
  },
  mobileBottomNavChip: {
    alignItems: 'center', borderRadius: theme.radius.sm, minHeight: 48, justifyContent: 'center', paddingVertical: 8, paddingHorizontal: 3, backgroundColor: 'transparent', borderWidth: 1, borderColor: 'transparent',
  },
  mobileBottomNavChipActive: {
    backgroundColor: 'rgba(214, 162, 78, 0.14)',
    borderColor: 'rgba(214, 162, 78, 0.58)',
  },
  mobileBottomNavText: {
    color: theme.colors.muted, fontSize: 11, fontWeight: '700', letterSpacing: 0,
  },
  mobileBottomNavTextCompact: {
    fontSize: 10,
  },
  mobileBottomNavTextActive: {
    color: theme.colors.text,
  },
  stickyActionBar: {
    position: 'absolute', left: 16, right: 16, bottom: 12, zIndex: 30, alignItems: 'center', backgroundColor: theme.colors.surface, borderColor: theme.colors.lineStrong, borderRadius: theme.radius.md, borderWidth: 1, flexDirection: 'row', gap: 10, justifyContent: 'space-between', padding: 8, ...sharedCardShadow,
  },
  stickyActionBarWithMobileNav: {
    bottom: 76,
  },
  stickyActionCopy: {
    flex: 1,
    minWidth: 0,
    paddingLeft: 8,
  },
  stickyActionLabel: {
    color: theme.colors.accent,
    fontSize: 10,
    fontWeight: '900',
    letterSpacing: 0,
    textTransform: 'uppercase',
  },
  stickyActionTitle: {
    color: theme.colors.text,
    fontSize: 13,
    fontWeight: '900',
    lineHeight: 17,
    marginTop: 1,
  },
  stickyActionButtons: {
    alignItems: 'center',
    flexDirection: 'row',
    flexShrink: 0,
    gap: 6,
  },
  stickyActionButton: {
    marginBottom: 0,
    marginRight: 0,
  },
  stickyActionChip: {
    alignItems: 'center', backgroundColor: theme.colors.surfaceLift, borderColor: theme.colors.lineStrong, borderRadius: theme.radius.sm, borderWidth: 1, minHeight: 44, minWidth: 66, justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 10,
  },
  stickyActionChipPrimary: {
    backgroundColor: theme.colors.accent,
    borderColor: theme.colors.accent,
  },
  stickyActionChipActive: {
    borderColor: theme.colors.accent,
  },
  stickyActionText: {
    color: theme.colors.text,
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0,
    textTransform: 'uppercase',
  },
  stickyActionTextPrimary: {
    color: '#101010',
  },
  stickyActionTextActive: {
    color: theme.colors.text,
  },
  heroSurface: {
    padding: 24, borderRadius: theme.radius.lg, marginBottom: 28, borderColor: theme.colors.line, overflow: 'hidden',
  },
  heroSurfaceCompact: {
    paddingHorizontal: 20, paddingVertical: 18, borderRadius: theme.radius.md, marginBottom: 20,
  },
  heroSurfaceLaptop: {
    paddingHorizontal: 28, paddingVertical: 24, marginBottom: 28,
  },
  heroTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 14,
  },
  heroTopRowCompact: {
    marginBottom: 8,
  },
  heroDomain: {
    color: theme.colors.muted, fontFamily: MONO_FONT, fontSize: 10, letterSpacing: 1.2, textTransform: 'uppercase', flexShrink: 1,
  },
  heroTitle: {
    color: theme.colors.text, fontSize: 38, lineHeight: 44, fontFamily: DISPLAY_FONT, fontWeight: '800', letterSpacing: -1.2, maxWidth: 800,
  },
  heroTitleCompact: {
    fontSize: 30, lineHeight: 36, maxWidth: 860,
  },
  heroTitleLaptop: {
    maxWidth: 980,
  },
  heroSubtitle: {
    color: theme.colors.accent, fontSize: 14, fontWeight: '600', letterSpacing: 0, marginTop: 10,
  },
  heroSubtitleCompact: {
    fontSize: 12,
    lineHeight: 17,
    marginTop: 8,
  },
  heroSubtitleLaptop: {
    marginTop: 10,
  },
  heroLead: {
    color: theme.colors.muted, fontSize: 16, lineHeight: 25, marginTop: 8, maxWidth: 760,
  },
  heroLeadCompact: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 6,
    maxWidth: 900,
  },
  heroLeadLaptop: {
    maxWidth: 1040,
  },
  actionRow: {
    flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 20,
  },
  actionRowCompact: {
    marginTop: 12,
  },
  actionRowLaptop: {
    marginTop: 18,
  },
  actionButtonWrap: {
    marginRight: 10,
    marginBottom: 10,
  },
  button: {
    borderRadius: theme.radius.sm,
  },
  buttonPressed: {
    opacity: 0.86,
    transform: [{ translateY: 1 }],
  },
  buttonDisabled: {
    opacity: 0.55,
  },
  actionButtonInner: {
    alignItems: 'center', justifyContent: 'center', minHeight: 44, paddingHorizontal: 18, paddingVertical: 12, borderRadius: theme.radius.sm, backgroundColor: theme.colors.accent, borderWidth: 1, borderColor: theme.colors.accent,
  },
  actionButtonInnerSecondary: {
    backgroundColor: theme.colors.surfaceLift, borderColor: theme.colors.lineStrong,
  },
  actionButtonInnerGhost: {
    backgroundColor: 'transparent', borderColor: 'transparent',
  },
  actionButtonInnerDanger: {
    backgroundColor: 'rgba(143, 29, 44, 0.16)',
    borderColor: 'rgba(143, 29, 44, 0.72)',
  },
  actionButtonInnerDisabled: {
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    borderColor: theme.colors.line,
  },
  actionButtonText: {
    color: theme.colors.background, fontSize: 14, fontWeight: '700', fontFamily: DISPLAY_FONT, letterSpacing: 0, textAlign: 'center',
  },
  actionButtonTextSecondary: {
    color: theme.colors.text,
  },
  actionButtonTextDanger: {
    color: '#FFE5E0',
  },
  actionButtonTextDisabled: {
    color: theme.colors.muted,
  },
  statsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 18,
  },
  statsRowCompact: {
    marginTop: 8,
  },
  statsRowLaptop: {
    marginTop: 16,
  },
  statPill: {
    minWidth: 112,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 18,
    backgroundColor: theme.colors.surfaceLift,
    borderWidth: 1,
    borderColor: theme.colors.lineStrong,
    marginRight: 10,
    marginBottom: 10,
  },
  statNeutral: {
    backgroundColor: theme.colors.surface,
  },
  statAccent: {
    backgroundColor: theme.colors.accentSoft,
    borderColor: theme.colors.accent,
  },
  statBlue: {
    backgroundColor: theme.colors.blueSoft,
    borderColor: theme.colors.blue,
  },
  statGreen: {
    backgroundColor: theme.colors.greenSoft,
    borderColor: theme.colors.green,
  },
  statRose: {
    backgroundColor: theme.colors.roseSoft,
    borderColor: theme.colors.rose,
  },
  statLabel: {
    color: theme.colors.muted,
    fontSize: 11,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginBottom: 2,
    fontFamily: MONO_FONT,
  },
  statValue: {
    color: theme.colors.text,
    fontSize: 14,
    fontWeight: '800',
  },
  section: {
    marginBottom: 36,
  },
  sectionHead: {
    alignItems: 'flex-end', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 16, marginBottom: 18,
  },
  sectionTitleGroup: {
    flexGrow: 1, flexShrink: 1, maxWidth: 760,
  },
  sectionEyebrow: {
    color: theme.colors.accent, fontSize: 10, fontWeight: '600', letterSpacing: 1.7, textTransform: 'uppercase', marginBottom: 7, fontFamily: MONO_FONT,
  },
  sectionTitle: {
    color: theme.colors.text, fontSize: 26, lineHeight: 32, fontFamily: DISPLAY_FONT, fontWeight: '700', letterSpacing: -0.65,
  },
  sectionDescription: {
    color: theme.colors.muted, fontSize: 14, lineHeight: 22, marginTop: 6,
  },
  sectionAction: {
    marginTop: 0,
  },
  surface: {
    backgroundColor: theme.colors.surface, borderRadius: theme.radius.md, borderWidth: 1, borderColor: theme.colors.line, padding: 20, ...sharedCardShadow,
  },
  playerRouteStrip: {
    alignItems: 'center', backgroundColor: theme.colors.surface, borderColor: theme.colors.lineStrong, flexDirection: 'row', flexWrap: 'wrap', gap: 14, justifyContent: 'space-between', marginBottom: 24,
  },
  playerRouteCopy: {
    flex: 1,
    minWidth: 240,
  },
  playerRouteLabel: {
    color: theme.colors.accent,
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '900',
    letterSpacing: 0.9,
    lineHeight: 17,
    textTransform: 'uppercase',
  },
  playerRouteBody: {
    color: theme.colors.text,
    fontSize: 15,
    fontWeight: '700',
    lineHeight: 22,
    marginTop: 5,
  },
  playerRouteActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  card: {
    backgroundColor: theme.colors.surface, borderRadius: theme.radius.md, borderWidth: 1, padding: 20, overflow: 'hidden', ...sharedCardShadow,
  },
  cardTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 12,
  },
  cardStatus: {
    color: theme.colors.muted,
    flexShrink: 1,
    fontSize: 11,
    letterSpacing: 0.8,
    fontWeight: '800',
    fontFamily: MONO_FONT,
  },
  cardTitle: {
    color: theme.colors.text,
    fontSize: 22,
    lineHeight: 26,
    fontFamily: DISPLAY_FONT,
    fontWeight: '800',
    letterSpacing: 0,
  },
  cardSubtitle: {
    color: theme.colors.muted,
    fontSize: 14,
    lineHeight: 20,
    marginTop: 6,
  },
  cardHeroCopy: {
    color: theme.colors.text,
    fontSize: 15,
    lineHeight: 22,
    marginTop: 10,
  },
  factRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 14,
  },
  callout: {
    color: theme.colors.accent,
    fontSize: 13,
    lineHeight: 20,
    marginTop: 12,
    fontWeight: '700',
  },
  list: {
    marginTop: 14,
  },
  listCompact: {
    marginTop: 12,
  },
  listItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 8,
  },
  listDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
    marginTop: 7,
    marginRight: 10,
    backgroundColor: theme.colors.accent,
  },
  listDotAccent: {
    backgroundColor: theme.colors.accent,
  },
  listDotBlue: {
    backgroundColor: theme.colors.blue,
  },
  listDotGreen: {
    backgroundColor: theme.colors.green,
  },
  listDotRose: {
    backgroundColor: theme.colors.rose,
  },
  listText: {
    color: theme.colors.text,
    fontSize: 14,
    lineHeight: 21,
    flex: 1,
  },
  timeline: {
    marginTop: 12,
  },
  timelineRow: {
    flexDirection: 'row',
    marginBottom: 12,
  },
  timelineRail: {
    width: 20,
    alignItems: 'center',
    marginRight: 10,
  },
  timelineNode: {
    width: 12,
    height: 12,
    borderRadius: 999,
    backgroundColor: theme.colors.accent,
    borderWidth: 3,
    borderColor: theme.colors.surfaceLift,
  },
  timelineLine: {
    width: 2,
    flex: 1,
    backgroundColor: theme.colors.lineStrong,
    marginTop: 4,
  },
  timelineContent: {
    flex: 1,
    paddingBottom: 2,
  },
  timelineTime: {
    color: theme.colors.accent,
    fontSize: 12,
    fontFamily: MONO_FONT,
    letterSpacing: 0.7,
    textTransform: 'uppercase',
    marginBottom: 3,
  },
  timelineLabel: {
    color: theme.colors.text,
    fontSize: 15,
    lineHeight: 21,
  },
  emptyState: {
    marginTop: 4,
  },
  emptyTitle: {
    color: theme.colors.text, fontSize: 18, fontWeight: '700', fontFamily: DISPLAY_FONT,
  },
  emptyBody: {
    color: theme.colors.muted,
    fontSize: 14,
    lineHeight: 21,
    marginTop: 8,
  },
  emptyAction: {
    marginTop: 14,
  },
  quickActionWrap: {
    flexBasis: 240,
    flexGrow: 1,
    minWidth: 0,
    marginRight: 12,
    marginBottom: 12,
  },
  quickActionAccent: {
    borderColor: theme.colors.accent,
  },
  quickActionBlue: {
    borderColor: theme.colors.blue,
  },
  quickActionGreen: {
    borderColor: theme.colors.green,
  },
  quickActionRose: {
    borderColor: theme.colors.rose,
  },
  quickActionNeutral: {
    borderColor: theme.colors.lineStrong,
  },
  quickActionTopRow: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 14,
    gap: 10,
  },
  quickActionArrow: {
    color: theme.colors.muted,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
    fontFamily: MONO_FONT,
  },
  quickActionTitle: {
    color: theme.colors.text,
    fontSize: 20,
    lineHeight: 24,
    fontFamily: DISPLAY_FONT,
    fontWeight: '800',
  },
  quickActionBody: {
    color: theme.colors.muted,
    fontSize: 14,
    lineHeight: 21,
    marginTop: 8,
  },
  quickActionCta: {
    color: theme.colors.accent,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.7,
    marginTop: 14,
    textTransform: 'uppercase',
  },
  stepStrip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 12,
  },
  stepItem: {
    alignItems: 'flex-start',
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.line,
    borderRadius: 18,
    borderWidth: 1,
    flexBasis: 260,
    flexDirection: 'row',
    flexGrow: 1,
    marginBottom: 12,
    marginRight: 12,
    padding: 14,
  },
  stepNumber: {
    alignItems: 'center',
    backgroundColor: theme.colors.accentSoft,
    borderColor: theme.colors.accent,
    borderRadius: 999,
    borderWidth: 1,
    height: 34,
    justifyContent: 'center',
    marginRight: 12,
    width: 34,
  },
  stepNumberText: {
    color: theme.colors.text,
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '800',
  },
  stepCopy: {
    flex: 1,
    minWidth: 0,
  },
  stepTitle: {
    color: theme.colors.text,
    fontSize: 15,
    fontWeight: '800',
    lineHeight: 20,
  },
  stepBody: {
    color: theme.colors.muted,
    fontSize: 13,
    lineHeight: 19,
    marginTop: 4,
  },
  tournamentHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  dateBadge: {
    width: 72,
    height: 84,
    borderRadius: 20,
    backgroundColor: theme.colors.surfaceBright,
    borderWidth: 1,
    borderColor: theme.colors.lineStrong,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 14,
  },
  dateMonth: {
    color: theme.colors.accent,
    fontSize: 11,
    fontWeight: '800',
    fontFamily: MONO_FONT,
    letterSpacing: 0.9,
    textTransform: 'uppercase',
    marginBottom: 4,
  },
  dateDay: {
    color: theme.colors.text,
    fontSize: 24,
    lineHeight: 28,
    fontFamily: DISPLAY_FONT,
    fontWeight: '800',
  },
  tournamentHeaderCopy: {
    flex: 1,
  },
  resultScoreRow: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    justifyContent: 'space-between',
    marginTop: 12,
  },
  resultSummaryBlock: {
    flex: 1,
    minWidth: 210,
  },
  resultWinner: {
    color: theme.colors.text,
    fontSize: 18,
    fontWeight: '800',
    fontFamily: DISPLAY_FONT,
  },
  scoreBadge: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    minWidth: 92,
    maxWidth: '100%',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 18,
    backgroundColor: theme.colors.accentSoft,
    borderWidth: 1,
    borderColor: theme.colors.accent,
  },
  scoreValue: {
    color: theme.colors.text,
    fontSize: 15,
    fontWeight: '900',
    letterSpacing: 0.4,
    fontFamily: MONO_FONT,
    lineHeight: 20,
    textAlign: 'center',
  },
  resultDate: {
    color: theme.colors.muted,
    fontSize: 12,
    marginTop: 10,
    fontFamily: MONO_FONT,
    letterSpacing: 0.5,
  },
  placementList: {
    marginTop: 12,
  },
  placementRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: theme.colors.line,
  },
  placementLabel: {
    color: theme.colors.accent,
    fontWeight: '800',
    fontFamily: MONO_FONT,
    letterSpacing: 0.5,
  },
  placementName: {
    color: theme.colors.text,
    flex: 1,
    fontSize: 14,
    marginLeft: 12,
    textAlign: 'right',
  },
  resultSurface: {
    overflow: 'hidden',
  },
  streamCard: {
    marginBottom: 14,
  },
  streamActionRow: {
    marginTop: 16,
  },
  checkInActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 16,
  },
  checkInCard: {
    borderColor: 'rgba(94, 127, 163, 0.24)',
  },
  checkInCopy: {
    color: theme.colors.muted,
    fontSize: 14,
    lineHeight: 21,
    marginTop: 8,
  },
  checkInWarning: {
    color: theme.colors.accent,
    fontSize: 13,
    fontWeight: '700',
    lineHeight: 19,
    marginTop: 8,
  },
  checkInTitle: {
    color: theme.colors.text,
    fontSize: 22,
    lineHeight: 26,
    fontFamily: DISPLAY_FONT,
    fontWeight: '800',
    letterSpacing: 0,
  },
  checkInTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
    gap: 12,
  },
  checkInWindow: {
    color: theme.colors.blue,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.5,
    textAlign: 'right',
    flexShrink: 1,
  },
  bracketCard: {
    borderColor: 'rgba(214, 162, 78, 0.24)',
  },
  bracketHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
    gap: 12,
  },
  bracketStatus: {
    color: theme.colors.muted,
    fontSize: 11,
    letterSpacing: 0.8,
    fontWeight: '800',
    fontFamily: MONO_FONT,
  },
  bracketNote: {
    color: theme.colors.muted,
    fontSize: 14,
    lineHeight: 21,
    marginBottom: 14,
  },
  bracketRounds: {
    gap: 14,
  },
  bracketRound: {
    gap: 10,
  },
  bracketRoundTitle: {
    color: theme.colors.text,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '800',
    letterSpacing: 0.3,
    fontFamily: DISPLAY_FONT,
  },
  bracketMatchList: {
    gap: 10,
  },
  bracketMatch: {
    borderWidth: 1,
    borderColor: theme.colors.lineStrong,
    borderRadius: 18,
    backgroundColor: theme.colors.surfaceBright,
    padding: 14,
  },
  bracketMatchTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  bracketMatchLabel: {
    color: theme.colors.accent,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    fontFamily: MONO_FONT,
  },
  bracketWinnerLabel: {
    color: theme.colors.green,
    fontSize: 12,
    fontWeight: '800',
    textAlign: 'right',
    flexShrink: 1,
    fontFamily: MONO_FONT,
  },
  bracketMatchTeams: {
    color: theme.colors.text,
    fontSize: 15,
    lineHeight: 22,
    marginTop: 10,
    fontWeight: '700',
  },
  bracketMatchNote: {
    color: theme.colors.muted,
    fontSize: 13,
    lineHeight: 19,
    marginTop: 6,
  },
  ruleCard: {
    marginBottom: 14,
  },
  ruleTitle: {
    color: theme.colors.text,
    fontSize: 18,
    fontFamily: DISPLAY_FONT,
    fontWeight: '800',
    marginBottom: 8,
  },
  footerSurface: {
    marginTop: 6,
    marginBottom: 10,
  },
  footerLabel: {
    color: theme.colors.accent,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.9,
    textTransform: 'uppercase',
    fontFamily: MONO_FONT,
    marginBottom: 6,
  },
  footerText: {
    color: theme.colors.muted,
    fontSize: 14,
    lineHeight: 21,
  },
  badge: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: theme.radius.pill,
    borderWidth: 1,
  },
  badgeText: {
    color: theme.colors.text,
    flexShrink: 1,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    fontFamily: MONO_FONT,
  },
  badgeTextNeutral: {
    color: theme.colors.muted,
  },
  badgeNeutral: {
    backgroundColor: theme.colors.surfaceLift,
    borderColor: theme.colors.lineStrong,
  },
  badgeAccent: {
    backgroundColor: theme.colors.accentSoft,
    borderColor: theme.colors.accent,
  },
  badgeBlue: {
    backgroundColor: theme.colors.blueSoft,
    borderColor: theme.colors.blue,
  },
  badgeGreen: {
    backgroundColor: theme.colors.greenSoft,
    borderColor: theme.colors.green,
  },
  badgeRose: {
    backgroundColor: theme.colors.roseSoft,
    borderColor: theme.colors.rose,
  },
  cardSurface: {
    marginBottom: 14,
    padding: 18,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: theme.colors.line,
    backgroundColor: theme.colors.surface,
    ...sharedCardShadow,
  },
});
