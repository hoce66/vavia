import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

export type Variant = { name: string; price: number; quota: number; claimed: number };
export type Phase = 'open' | 'funded' | 'failed' | 'shipped' | 'completed' | 'disputed' | 'resolved';
export type Campaign = {
  title: string; seller: string; supplier: string; variants: Variant[];
  softUnits: number; softFunds: number; hardUnits: number; hardFunds: number;
  raised: number; units: number; buyers: number; phase: Phase;
  feePaid: number; productionPaid: number; finalPaid: number; refunded: number;
  mine: number; mineQty: number; receipt: string; update: string;
  tracking: string; courier: string; trackingUrl: string; surveySaved: boolean;
  shipsBy: string; deadlineDays: number;
};

const seed: Campaign = {
  title: 'Community Hoodie, Batch 02', seller: 'Harborline Collective', supplier: 'Meridian Print Works',
  variants: [
    { name: 'Early bird', price: 100, quota: 16, claimed: 14 },
    { name: 'Standard', price: 120, quota: 90, claimed: 57 },
    { name: 'Premium heavyweight', price: 160, quota: 24, claimed: 10 },
  ],
  softUnits: 65, softFunds: 8000, hardUnits: 130, hardFunds: 15000,
  raised: 9840, units: 81, buyers: 76, phase: 'open',
  feePaid: 0, productionPaid: 0, finalPaid: 0, refunded: 0,
  mine: 0, mineQty: 0, receipt: '', update: '', tracking: '', courier: '', trackingUrl: '',
  surveySaved: false, shipsBy: 'Feb 3, 2027', deadlineDays: 6,
};

type Store = {
  c: Campaign; toast: string;
  contribute: (variant: number, qty: number) => void;
  simulate: (win: boolean) => void;
  releaseProduction: () => void;
  ship: (courier: string, tracking: string, url: string) => void;
  confirm: () => void; autoRelease: () => void; dispute: () => void; resolve: () => void;
  refund: () => void; create: (patch: Partial<Campaign>) => void;
  postUpdate: (text: string) => void; saveSurvey: () => void; say: (t: string) => void;
};

const Ctx = createContext<Store | null>(null);
export const useStore = () => {
  const s = useContext(Ctx);
  if (!s) throw new Error('store missing');
  return s;
};
export const feeOf = (raised: number) => Math.round(raised * 0.025);
export const productionOf = (raised: number) => Math.round((raised - feeOf(raised)) * 0.6);
export const fmt = (n: number) => n.toLocaleString('en-US');

export function StoreProvider({ children }: { children: ReactNode }) {
  const [c, setC] = useState<Campaign>(seed);
  const [toast, setToast] = useState('');
  const say = (t: string) => { setToast(t); window.setTimeout(() => setToast(''), 5200); };

  const store = useMemo<Store>(() => ({
    c, toast, say,
    contribute(variant, qty) {
      setC((p) => {
        const v = p.variants[variant];
        if (!v || p.phase !== 'open') return p;
        const amount = v.price * qty;
        const variants = p.variants.map((x, i) => (i === variant ? { ...x, claimed: x.claimed + qty } : x));
        return {
          ...p, variants, raised: p.raised + amount, units: p.units + qty,
          buyers: p.buyers + (p.mine === 0 ? 1 : 0), mine: p.mine + amount, mineQty: p.mineQty + qty,
          receipt: `Receipt VV-DEMO-${String(p.buyers + 1).padStart(4, '0')} · ${fmt(amount)} XLM locked (demo)`,
        };
      });
      say('Locked in the contract (demo). Not sent to the seller.');
    },
    simulate(win) {
      setC((p) => win
        ? { ...p, phase: 'funded', raised: Math.max(p.raised, 9960), units: Math.max(p.units, 82) }
        : { ...p, phase: 'failed', raised: 5160, units: 43, buyers: 43 });
      say(win ? 'Soft cap reached. Production can release.' : 'Soft cap missed. Full refunds open, fee zero.');
    },
    releaseProduction() {
      setC((p) => (p.phase === 'funded'
        ? { ...p, phase: 'funded', feePaid: feeOf(p.raised), productionPaid: productionOf(p.raised) }
        : p));
      say('Production released to the supplier. Fee 2.5% from the seller side.');
    },
    ship(courier, tracking, url) {
      setC((p) => ({ ...p, phase: 'shipped', courier, tracking, trackingUrl: url }));
      say('Shipped. Tracking is private to each buyer.');
    },
    confirm() {
      setC((p) => ({ ...p, phase: 'completed', finalPaid: p.raised - p.feePaid - p.productionPaid }));
      say('Receipt confirmed. Final release paid to the seller.');
    },
    autoRelease() {
      setC((p) => ({ ...p, phase: 'completed', finalPaid: p.raised - p.feePaid - p.productionPaid }));
      say('Review window expired. Final release paid automatically.');
    },
    dispute() { setC((p) => ({ ...p, phase: 'disputed' })); say('Dispute opened. Remaining funds are frozen.'); },
    resolve() { setC((p) => ({ ...p, phase: 'resolved' })); say('Arbiter split the remaining locked funds.'); },
    refund() {
      setC((p) => ({ ...p, refunded: p.mine, mine: 0 }));
      say('Refund claimed: 100% of principal (demo).');
    },
    create(patch) {
      setC((p) => ({ ...seed, ...patch, raised: 0, units: 0, buyers: 0, phase: 'open', mine: 0, mineQty: 0 }));
      say('Campaign preview created. Terms lock at the first contribution.');
    },
    postUpdate(text) { setC((p) => ({ ...p, update: text })); say('Production update posted.'); },
    saveSurvey() { setC((p) => ({ ...p, surveySaved: true })); say('Survey saved locally in this demo. Nothing was sent.'); },
  }), [c, toast]);

  return <Ctx.Provider value={store}>{children}</Ctx.Provider>;
}
