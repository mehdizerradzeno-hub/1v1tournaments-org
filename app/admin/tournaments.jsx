import AdminScreen from '../../src/screens/AdminScreen.jsx';
import { useHydrated } from '../../src/lib/useHydrated.js';

export default function TournamentAdminRoute() {
  const hydrated = useHydrated();
  return hydrated ? <AdminScreen /> : null;
}
