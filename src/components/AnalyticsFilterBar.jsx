import {
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';

import { theme } from '../lib/theme.js';

export default function AnalyticsFilterBar({
  options,
  selected,
  onSelect,
  minButtonWidth = 70,
}) {
  const { width } = useWindowDimensions();
  const compact = width < 600;

  return (
    <View style={styles.container}>
      {options.map(option => {
        const active = selected === option.value;

        return (
          <Pressable
            key={String(option.value)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={option.label}
            onPress={() => onSelect(option.value)}
            style={({ pressed }) => [
              styles.control,
              compact
                ? {
                    flexBasis: minButtonWidth,
                    flexGrow: 1,
                  }
                : {
                    minWidth: minButtonWidth,
                  },
              active && styles.active,
              pressed && styles.pressed,
            ]}
          >
            <Text style={[
              styles.label,
              active && styles.activeLabel,
            ]}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  control: {
    minWidth: 0,
    maxWidth: '100%',
    minHeight: 44,
    flexShrink: 1,
    paddingHorizontal: 8,
    paddingVertical: 8,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 9,
    borderColor: theme.colors.lineStrong,
  },
  active: {
    backgroundColor: theme.colors.accent,
    borderColor: theme.colors.accent,
  },
  pressed: {
    opacity: 0.8,
  },
  label: {
    fontSize: 12,
    fontWeight: '800',
    textAlign: 'center',
    color: theme.colors.text,
  },
  activeLabel: {
    color: '#080808',
  },
});
