import { GameAccountConnectScreen } from './SpadesAccountConnectScreen.jsx';
import {
  resolveEuchreAccountDestination,
  EUCHRE_ACCOUNT_ENTRY_ROUTE,
  EUCHRE_SIGNED_OUT_ACCOUNT_ACTIONS,
  prepareEuchreAccountReturn,
} from '../lib/euchreAccountConnect.js';

export default function EuchreAccountConnectScreen({
  initialEmail = '',
  initialMode = 'signin',
  initialRecoveryToken = '',
}) {
  let requestedDestination = null;

  try {
    requestedDestination = new URLSearchParams(
      globalThis.location?.search || '',
    ).get('returnTo');
  } catch {
    requestedDestination = null;
  }

  const destination = resolveEuchreAccountDestination(
    requestedDestination,
  );

  return (
    <GameAccountConnectScreen
      accountActions={EUCHRE_SIGNED_OUT_ACCOUNT_ACTIONS}
      badgeLabel="1V1 EUCHRE"
      destination={destination}
      gameName="Euchre"
      initialEmail={initialEmail}
      initialMode={initialMode}
      initialRecoveryToken={initialRecoveryToken}
      passwordRecoveryPath={EUCHRE_ACCOUNT_ENTRY_ROUTE}
      prepareReturn={() =>
        prepareEuchreAccountReturn(globalThis.fetch, destination)
      }
      requireAccountSelection={true}
      signedOutManageFallback
      switchAccountActionLabel="Use another account"
    />
  );
}
