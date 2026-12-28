import { useState } from 'react';
import { go } from '../components/ui';
import { useStore } from '../lib/state';
export default function Create() {
  const { create } = useStore();
  const [f, setF] = useState({ title: 'Indie Comic, Volume 1', seller: 'Paper Trail Press', supplier: 'Northgate Print House', price: 80, days: 14, softUnits: 50, softFunds: 4000, hardUnits: 113, hardFunds: 9000, variant: 'Standard', quota: 113, production: 60, review: 7 });
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: isNaN(Number(v)) || v === '' ? v : Number(v) }));
  const field = (label: string, k: keyof typeof f, type = 'text') => (
    <label>{label}<input type={type} value={f[k]} onChange={(e) => set(k, e.target.value)} /></label>
  );
  return (<section className="section narrow">
    <p className="eyebrow">Seller</p><h1 className="page-title">Start a preorder.</h1>
    <p className="muted">Set the numbers, share your link, fund production before you spend. Terms lock at the first contribution.</p>
    <form className="panel" onSubmit={(e) => { e.preventDefault(); create({ title: String(f.title), seller: String(f.seller), supplier: String(f.supplier), softUnits: Number(f.softUnits), softFunds: Number(f.softFunds), hardUnits: Number(f.hardUnits), hardFunds: Number(f.hardFunds), variants: [{ name: String(f.variant), price: Number(f.price), quota: Number(f.quota), claimed: 0 }] }); go('/campaign'); }}>
      <div className="form-grid">
        {field('Product', 'title')}{field('Seller', 'seller')}
        {field('Price (XLM)', 'price', 'number')}{field('Deadline (days)', 'days', 'number')}
        {field('Soft cap units', 'softUnits', 'number')}{field('Soft cap XLM', 'softFunds', 'number')}
        {field('Hard cap units', 'hardUnits', 'number')}{field('Hard cap XLM', 'hardFunds', 'number')}
        {field('Variant', 'variant')}{field('Variant quota', 'quota', 'number')}
        {field('Supplier', 'supplier')}{field('Production %', 'production', 'number')}
        {field('Review days', 'review', 'number')}
      </div>
      <p className="muted">Fee 2.5% only on success, paid by the seller. Failed target: zero fee, full refunds.</p>
      <button className="btn btn-primary btn-wide" type="submit">Create campaign preview</button>
    </form>
  </section>);
}
