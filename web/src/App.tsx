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
    : route === '/create' ? <Guard title="Start your preorder" hint="Open a group preorder your buyers can follow."><Create /></Guard>
    : route === '/seller' ? <Guard title="Seller dashboard" hint="Track campaigns, releases, and orders."><Seller /></Guard>
    : route === '/buyer' ? <Guard title="Your preorder" hint="Your preorders, refunds, and delivery."><Buyer /></Guard>
    : route === '/how' ? <How />
    : route === '/agent' ? <Guard title="Agent console" hint="Read campaigns and prepare transactions."><Agent /></Guard>
    : route === '/owner' ? <Guard title="Owner console" hint="Aggregate numbers only, no private data."><Owner /></Guard>
    : route === '/overlay' ? <Guard title="Stream overlay" hint="Live preorder progress for your stream."><Overlay /></Guard>
    : route === '/support' ? <Guard title="Support" hint="Help, identity, and notifications."><Support /></Guard>
    : <Home />;
  return <Layout route={route}><div key={route} className="page-in">{page}</div></Layout>;
}
