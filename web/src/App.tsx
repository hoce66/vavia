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
  // Homepage and How are public. Campaign shows a limited preview;
  // every dashboard and action opens only after Freighter connects.
  const page = route === '/campaign' ? <Campaign />
    : route === '/create' ? <Guard title="Start your preorder"><Create /></Guard>
    : route === '/seller' ? <Guard title="Seller dashboard"><Seller /></Guard>
    : route === '/buyer' ? <Guard title="Your preorder"><Buyer /></Guard>
    : route === '/how' ? <How />
    : route === '/agent' ? <Guard title="Agent console"><Agent /></Guard>
    : route === '/owner' ? <Guard title="Owner console"><Owner /></Guard>
    : route === '/overlay' ? <Guard title="Stream overlay"><Overlay /></Guard>
    : route === '/support' ? <Guard title="Support"><Support /></Guard>
    : <Home />;
  return <Layout route={route}><div key={route} className="page-in">{page}</div></Layout>;
}
