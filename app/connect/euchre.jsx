import { useLocalSearchParams } from 'expo-router';

import EuchreAccountConnectScreen from '../../src/screens/EuchreAccountConnectScreen.jsx';
import { readPasswordRecoveryFragment } from '../../src/lib/accountConnect.js';
import {
  EUCHRE_ACCOUNT_DESTINATION,
  normalizeEuchreAccountDestination,
  normalizeEuchreAccountMode,
} from '../../src/lib/euchreAccountConnect.js';

export default function EuchreAccountConnectRoute() {
  const { mode, returnTo } = useLocalSearchParams();
  const recovery = readPasswordRecoveryFragment();
  const destination = normalizeEuchreAccountDestination(returnTo ?? EUCHRE_ACCOUNT_DESTINATION);

  return (
    <EuchreAccountConnectScreen
      initialEmail={recovery.email}
      initialMode={normalizeEuchreAccountMode(mode)}
      initialRecoveryToken={recovery.token}
      destination={destination}
    />
  );
}
