import { useEffect } from 'react';
import { Platform } from 'react-native';
import { usePathname } from 'expo-router';

import {
  installGoogleLifecycle,
  synchronizeGoogleAnalytics,
  suspendGoogleAnalytics
} from '../lib/googleAnalyticsRuntime.js';

export default function GoogleAnalyticsLifecycle() {
  const pathname = usePathname();

  useEffect(() => {
    if (Platform.OS !== 'web') return undefined;

    return installGoogleLifecycle();
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'web') return undefined;

    void synchronizeGoogleAnalytics();

    return suspendGoogleAnalytics;
  }, [pathname]);

  return null;
}
