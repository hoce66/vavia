import { Guard, Layout, useRoute } from './components/ui';
import Home from './pages/Home';
import Campaign from './pages/Campaign';
import Create from './pages/Create';
import Seller from './pages/Seller';
import Buyer from './pages/Buyer';
import How from './pages/How';
import Agent from './pages/Agent';
import Owner from './pages/Owner';
import Overlay from './pages/Overlay';
import Support from './pages/Support';

export default function App() {
  const route = useRoute();
  const page = route === '/campaign' ? <Campaign />
    : route === '/create' ? <Guard title="Open your preorder" hint="Set the target, price, and deadline. Buyers follow the rest."><Create /></Guard>
    : route === '/seller' ? <Guard title="Run your campaigns" hint="Releases, orders, and delivery in one place."><Seller /></Guard>
    : route === '/buyer' ? <Guard title="Orders you backed" hint="Refunds, delivery, and receipts, tied to your wallet."><Buyer /></Guard>
    : route === '/how' ? <How />
    : route === '/agent' ? <Guard title="Agent tools" hint="Read campaigns and prepare transactions. Signing stays with the wallet."><Agent /></Guard>
    : route === '/owner' ? <Guard requireOwner title="Vavia at a glance" hint="Totals and contract health. No private buyer data."><Owner /></Guard>
    : route === '/overlay' ? <Guard title="Show it live" hint="Put preorder progress on your stream."><Overlay /></Guard>
    : route === '/support' ? <Guard title="Need a hand?" hint="Help, linked identity, and notifications."><Support /></Guard>
    : <Home />;
  return <Layout route={route}><div key={route} className="page-in">{page}</div></Layout>;
}
