import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ActionButton } from './hub-ui.jsx';
import { theme } from '../lib/theme.js';

export default function AnalyticsDailyChart({
  rows,
  metric,
  label,
  children,
}) {
  const [expanded, setExpanded] = useState(false);

  const points = (Array.isArray(rows) ? rows : [])
    .filter(row => (
      typeof row?.date === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(row.date)
    ))
    .map(row => ({
      date: row.date,
      value: Number.isSafeInteger(row[metric]) &&
        row[metric] >= 0
        ? row[metric]
        : null,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const values = points
    .map(point => point.value)
    .filter(value => value !== null);

  const maximum = Math.max(0, ...values);
  const scale = Math.max(1, maximum);

  return (
    <View style={styles.container}>
      {values.length ? (
        <>
          <View style={styles.axis}>
            <Text style={styles.note}>{label}</Text>
            <Text style={styles.note}>
              Peak: {maximum.toLocaleString('en-US')}
            </Text>
          </View>
          <View style={styles.plot}>
            {points.map(point => (
              <View
                key={point.date}
                accessible
                accessibilityLabel={
                  point.date + ': ' +
                  (point.value === null
                    ? 'Unavailable'
                    : point.value + ' ' + label)
                }
                style={styles.column}
              >
                {point.value !== null ? (
                  <View style={[
                    styles.bar,
                    {
                      height: point.value === 0
                        ? 2
                        : Math.max(1, point.value / scale * 88),
                      backgroundColor: point.value === 0
                        ? theme.colors.muted
                        : theme.colors.accent,
                    },
                  ]} />
                ) : null}
              </View>
            ))}
          </View>
          <View style={styles.axis}>
            <Text style={styles.note}>
              {points[0].date}
            </Text>
            <Text style={styles.note}>
              {points[points.length - 1].date}
            </Text>
          </View>
          <Text style={styles.note}>
            Zero values use muted baseline markers.
            Returned dates only. Missing observations
            are not treated as zero.
          </Text>
        </>
      ) : (
        <Text style={styles.note}>
          No numerical observations available.
        </Text>
      )}

      <ActionButton
        variant="secondary"
        onPress={() => setExpanded(value => !value)}
      >
        {expanded
          ? 'Hide daily records'
          : 'View daily records'}
      </ActionButton>

      {expanded ? children : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 10,
    width: '100%',
  },
  axis: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  plot: {
    height: 100,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 3,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.lineStrong,
  },
  column: {
    alignItems: 'center',
    flex: 1,
    minWidth: 0,
    justifyContent: 'flex-end',
  },
  bar: {
    width: '100%',
    maxWidth: 36,
    borderRadius: 2,
    backgroundColor: theme.colors.accent,
  },
  note: {
    color: theme.colors.muted,
    fontSize: 12,
    lineHeight: 18,
  },
});
