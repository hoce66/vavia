import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { apiConfigured, apiGet, apiPost, COOKIE_SESSION, type BackendStatus } from './api';
import type { RoleMembership } from './roles';

export type ShippingZone = { name: string; price: number };
export type Variant = { name: string; color?: string; size?: string; image?: string; price: number; quota: number; claimed: number; shippingEnabled?: boolean; shippingFlat?: number; shippingZones?: ShippingZone[] };
export type Phase = 'open' | 'funded' | 'cancelled' | 'failed' | 'production' | 'shipped' | 'completed' | 'disputed' | 'resolved' | 'unknown';
export type ProductKind = 'physical' | 'digital';
export type VariantCategory = 'physical-size-color' | 'physical-no-size' | 'digital';
export type FulfillmentStatus = 'open' | 'minimum_reached' | 'in_production' | 'ready_to_ship' | 'ready_for_pickup'
  | 'digital_ready' | 'shipped' | 'delivered' | 'completed' | 'refunded' | 'disputed' | 'cancelled' | 'failed';
export const FULFILLMENT_STATUSES: FulfillmentStatus[] = ['open', 'minimum_reached', 'in_production', 'ready_to_ship',
  'ready_for_pickup', 'digital_ready', 'shipped', 'delivered', 'completed', 'refunded', 'disputed', 'cancelled', 'failed'];
const STATUS_LABELS: Record<string, string> = {
  open: 'Open', minimum_reached: 'Minimum reached', in_production: 'In production', production: 'In production',
  ready_to_ship: 'Ready to ship', ready_for_pickup: 'Ready for pickup', digital_ready: 'Digital ready',
  shipped: 'Shipped', delivered: 'Delivered', completed: 'Completed', refunded: 'Refunded',
  disputed: 'Disputed', cancelled: 'Cancelled', failed: 'Failed', funded: 'Minimum reached',
  resolved: 'Completed', joined: 'Open', received: 'Delivered',
};
// One human label for every status string the backend or chain may
// send, so no page ever shows a raw snake_case status to a buyer.
export const statusLabel = (status?: string | null): string => {
  const key = String(status || '').trim().toLowerCase();
  return STATUS_LABELS[key] || (key ? key.replace(/_/g, ' ').replace(/^./, (ch) => ch.toUpperCase()) : 'Open');
};
export type Campaign = {
  id: number; contractCampaignId: number | null; contractAddress: string; variantCategory: VariantCategory; title: string; seller: string; supplier: string; arbiter: string; description: string;
  variants: Variant[]; softUnits: number; softFunds: number; hardUnits: number; hardFunds: number;
  raised: number; productRaised: number; shippingTotal: number; units: number; buyers: number; phase: Phase;
  productKind: ProductKind; fulfillmentStatus: FulfillmentStatus | '';
  feePaid: number; productionPaid: number; finalPaid: number; refunded: number;
  shipsBy: string; deadlineDays: number; deadlineEpoch: number; reviewDays: number;
  shippingEnabled: boolean; shippingFlat: number; shippingZones: ShippingZone[]; images: string[];
  sellerName: string; sellerAvatarColor: string; sellerAvatarImage: string;
  sellerIdentities: { provider: string; handle: string; displayName: string }[];
  identityVerified: boolean; officialLinkUrl: string; officialLinkStatus: string;
};
export type OrderItem = { variant_id: number; name: string; qty: number; price: number };
export type BackendOrder = {
  id: string; campaign_id: number; buyer: string; variant_id: number; qty: number; items?: OrderItem[];
  amount_stroops: number; shipping_zone?: string; shipping_stroops?: number; receipt: string; title: string; received_at?: number; dispute_deadline?: number; status?: string;
  order_status?: string; tx_hash?: string; product_kind?: string; fulfillment_status?: string; created_at?: string;
};

// The status a buyer or seller should see. Backend fulfillment wins,
// then the order row, then a derivation from phase and progress for
// legacy rows that predate fulfillment tracking.
export function effectiveStatus(campaign: Campaign, order?: BackendOrder | null): FulfillmentStatus {
  const fromOrder = String(order?.fulfillment_status || order?.order_status || '').toLowerCase();
  if ((FULFILLMENT_STATUSES as string[]).includes(fromOrder)) return fromOrder as FulfillmentStatus;
  if (campaign.fulfillmentStatus) return campaign.fulfillmentStatus;
  if (order?.received_at) return 'delivered';
  switch (campaign.phase) {
    case 'cancelled': return 'cancelled';
    case 'failed': return 'failed';
    case 'production': return 'in_production';
    case 'shipped': return 'shipped';
    case 'disputed': return 'disputed';
    case 'completed': case 'resolved': return 'completed';
    default:
      return campaign.softUnits > 0 && campaign.units >= campaign.softUnits && campaign.productRaised >= campaign.softFunds ? 'minimum_reached' : 'open';
  }
}
export const orderProductKind = (campaign: Campaign, order?: BackendOrder | null): ProductKind =>
  (String(order?.product_kind || '').toLowerCase() === 'digital' || campaign.productKind === 'digital') ? 'digital' : 'physical';

const stroops = (v: unknown) => Number(v || 0) / 10_000_000;
function mapCampaign(raw: Record<string, any>): Campaign {
  const deadline = Number(raw.deadline || 0);
  return {
    id: Number(raw.campaign_id),
    // On-chain id saved at creation; null on legacy rows created before it.
    contractCampaignId: raw.contract_campaign_id != null && Number(raw.contract_campaign_id) >= 1
      ? Number(raw.contract_campaign_id) : null,
    // Each campaign names the contract holding its funds. Legacy
    // campaigns stay on the old contract after a redeploy.
    contractAddress: String(raw.contract_id || ''),
    variantCategory: (['physical-size-color', 'physical-no-size', 'digital'].includes(String(raw.variant_category || ''))
      ? String(raw.variant_category)
      : String(raw.product_kind || '').toLowerCase() === 'digital' ? 'digital'
      : (Array.isArray(raw.variants) && raw.variants.some((v: any) => v?.size) && raw.variants.some((v: any) => v?.color))
        ? 'physical-size-color' : 'physical-no-size') as VariantCategory,
    title: String(raw.title || 'Untitled campaign'),
    seller: String(raw.seller || ''), supplier: String(raw.supplier || ''), arbiter: String(raw.arbiter || ''),
    description: String(raw.description || ''),
    variants: (Array.isArray(raw.variants) ? raw.variants : []).map((v: any) => ({
      name: String(v.name || [v.color, v.size].filter(Boolean).join(' / ') || 'Variant'),
      color: v.color ? String(v.color) : undefined, size: v.size ? String(v.size) : undefined,
      image: v.image ? String(v.image) : undefined,
      price: Number(v.price || 0), quota: Number(v.quota || v.stock || v.max_units || 0),
      claimed: Number(v.claimed || v.sold_units || 0),
      shippingEnabled: typeof v.shipping_enabled === 'boolean' ? v.shipping_enabled : undefined,
      shippingFlat: v.shipping_flat !== undefined || v.shipping_zones?.[0]?.price !== undefined ? Number(v.shipping_flat ?? v.shipping_zones[0].price) : undefined,
      shippingZones: Array.isArray(v.shipping_zones) ? v.shipping_zones.map((z: any) => ({ name: String(z.name || 'Flat'), price: Number(z.price || 0) })) : undefined,
    })),
    softUnits: Number(raw.soft_units || 0), softFunds: stroops(raw.soft_funds_stroops),
    hardUnits: Number(raw.hard_units || 0), hardFunds: stroops(raw.hard_funds_stroops),
    raised: stroops(raw.raised_stroops),
    // Minimum, fee, and production are product-money only. Prefer the
    // backend shipping total; legacy rows estimate one flat shipping
    // charge per buyer and cap it at total locked.
    shippingTotal: Math.min(stroops(raw.raised_stroops), raw.shipping_total_stroops != null
      ? stroops(raw.shipping_total_stroops)
      : Number(raw.buyers || 0) * Number(raw.shipping_flat ?? raw.shipping_zones?.[0]?.price ?? 0)),
    productRaised: Math.max(0, stroops(raw.raised_stroops) - Math.min(stroops(raw.raised_stroops), raw.shipping_total_stroops != null
      ? stroops(raw.shipping_total_stroops)
      : Number(raw.buyers || 0) * Number(raw.shipping_flat ?? raw.shipping_zones?.[0]?.price ?? 0))),
    units: Number(raw.units || 0), buyers: Number(raw.buyers || 0),
    phase: (['open','cancelled','failed','production','shipped','disputed','resolved','completed'][Number(raw.phase)] || String(raw.phase || 'open').toLowerCase()) as Phase,
    productKind: String(raw.product_kind || '').toLowerCase() === 'digital' ? 'digital' : 'physical',
    fulfillmentStatus: (FULFILLMENT_STATUSES as string[]).includes(String(raw.fulfillment_status || '').toLowerCase())
      ? String(raw.fulfillment_status).toLowerCase() as FulfillmentStatus : '',
    feePaid: stroops(raw.fee_paid_stroops), productionPaid: stroops(raw.production_paid_stroops),
    finalPaid: stroops(raw.final_paid_stroops), refunded: stroops(raw.refunded_stroops),
    shipsBy: String(raw.ships_by || 'Not set'),
    deadlineEpoch: deadline, deadlineDays: deadline ? Math.max(0, Math.ceil((deadline * 1000 - Date.now()) / 86_400_000)) : 0,
    reviewDays: Number(raw.review_days || 7),
    shippingEnabled: Boolean(raw.shipping_enabled),
    shippingFlat: Number(raw.shipping_flat ?? raw.shipping_zones?.[0]?.price ?? 0),
    shippingZones: Array.isArray(raw.shipping_zones) ? raw.shipping_zones.map((z: any) => ({ name: String(z.name || 'Flat'), price: Number(z.price || 0) })) : [],
    images: (Array.isArray(raw.image_urls) ? raw.image_urls : raw.image_url ? [raw.image_url] : []).filter((x: unknown) => typeof x === 'string').slice(0, 3),
    sellerName: String(raw.seller_name || ''), sellerAvatarColor: String(raw.seller_avatar_color || ''), sellerAvatarImage: String(raw.seller_avatar_image || ''),
    sellerIdentities: Array.isArray(raw.seller_identities) ? raw.seller_identities.filter((x: any) => x.provider === 'x' || x.provider === 'youtube').map((x: any) => ({ provider: String(x.provider || ''), handle: String(x.handle || ''), displayName: String(x.display_name || '') })) : [],
    identityVerified: Boolean(raw.identity_verified), officialLinkUrl: String(raw.official_link_url || ''), officialLinkStatus: String(raw.official_link_status || 'not_submitted'),
  };
}

export type Profile = { displayName: string; avatarColor: string; avatarImage: string };
export const AVATAR_COLORS = ['#f04e23', '#d97706', '#15803d', '#0f766e', '#2563eb', '#7c3aed', '#db2777', '#292524'];
type Store = {
  profile: Profile;
  saveProfile: (p: Profile) => Promise<void>;
  c: Campaign | null;
  campaigns: Campaign[];
  backendStatus: BackendStatus;
  backendToken: string;
  sessionRestoring: boolean;
  restoredAddress: string;
  roles: RoleMembership[];
  rolesLoaded: boolean;
  orders: BackendOrder[];
  toast: { text: string; kind: 'info' | 'error' | 'success' } | null;
  say: (t: string, kind?: 'info' | 'error' | 'success') => void;
  refresh: () => Promise<void>;
  setBackendToken: (token: string) => void;
  loadOrders: () => Promise<void>;
};

const Ctx = createContext<Store | null>(null);
export const useStore = () => {
  const s = useContext(Ctx);
  if (!s) throw new Error('store missing');
  return s;
};
export const feeOf = (raised: number) => Math.round(raised * 0.02);
export const productionOf = (raised: number) => Math.round((raised - feeOf(raised)) * 0.6);
export const fmt = (n: number) => n.toLocaleString('en-US');

export function StoreProvider({ children }: { children: ReactNode }) {
  const [c, setC] = useState<Campaign | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [backendStatus, setBackendStatus] = useState<BackendStatus>(apiConfigured ? 'loading' : 'unconfigured');
  const [backendToken, setBackendTokenState] = useState(''); // memory only, never browser storage
  const [sessionRestoring, setSessionRestoring] = useState(apiConfigured);
  const [restoredAddress, setRestoredAddress] = useState('');
  const [roles, setRoles] = useState<RoleMembership[]>([]);
  const [rolesLoaded, setRolesLoaded] = useState(false);
  const [orders, setOrders] = useState<BackendOrder[]>([]);
  const [profile, setProfile] = useState<Profile>({ displayName: '', avatarColor: AVATAR_COLORS[0], avatarImage: '' });
  const [toast, setToast] = useState<{ text: string; kind: 'info' | 'error' | 'success' } | null>(null);
  const say = useCallback((t: string, kind: 'info' | 'error' | 'success' = 'info') => {
    setToast({ text: t, kind });
    window.setTimeout(() => setToast((cur) => (cur && cur.text === t ? null : cur)), kind === 'error' ? 9000 : 6200);
  }, []);

  const refresh = useCallback(async () => {
    if (!apiConfigured) { setBackendStatus('unconfigured'); setC(null); setCampaigns([]); return; }
    try {
      const [featured, list] = await Promise.all([
        apiGet('/public/featured').catch(() => ({ campaign: null })),
        apiGet('/public/campaigns').catch(() => ({ campaigns: [] })),
      ]);
      const rows = (Array.isArray(list.campaigns) ? list.campaigns : []).map(mapCampaign);
      setCampaigns(rows);
      setC(featured.campaign ? mapCampaign(featured.campaign) : rows[0] || null);
      setBackendStatus('ready');
    } catch {
      setC(null); setCampaigns([]);
      setBackendStatus('unreachable');
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  // Remember me: the server session cookie survives a refresh for 5
  // hours. Restore quietly; a 401 just means nobody is signed in.
  useEffect(() => {
    if (!apiConfigured) { setSessionRestoring(false); return; }
    let live = true;
    apiGet('/auth/session')
      .then((data) => {
        if (!live || !data.address) return;
        setRestoredAddress(String(data.address));
        setBackendTokenState(COOKIE_SESSION);
      })
      .catch(() => undefined)
      .finally(() => { if (live) setSessionRestoring(false); });
    return () => { live = false; };
  }, []);

  const loadOrders = useCallback(async () => {
    if (!backendToken) { setOrders([]); return; }
    const data = await apiGet('/me/orders', backendToken);
    setOrders(data.orders || []);
  }, [backendToken]);

  const setBackendToken = useCallback((token: string) => {
    // Any account/context change clears private rows first, so a new
    // wallet never briefly renders the previous account's orders,
    // profile, or roles while fresh data loads.
    setBackendTokenState(token);
    setRoles([]);
    setRolesLoaded(false);
    setOrders([]);
    setProfile({ displayName: '', avatarColor: AVATAR_COLORS[0], avatarImage: '' });
    if (!token) setRestoredAddress('');
  }, []);

  useEffect(() => {
    if (!backendToken) return;
    let live = true;
    apiGet('/me/profile', backendToken).then((data) => {
      if (!live) return;
      const p = data.profile || {};
      setProfile({ displayName: String(p.display_name || ''), avatarColor: AVATAR_COLORS.includes(p.avatar_color) ? p.avatar_color : AVATAR_COLORS[0], avatarImage: String(p.avatar_image || '') });
    }).catch(() => undefined);
    return () => { live = false; };
  }, [backendToken]);

  const saveProfile = useCallback(async (p: Profile) => {
    const data = await apiPost('/me/profile', backendToken, { display_name: p.displayName.trim(), avatar_color: p.avatarColor, avatar_image: p.avatarImage || '' });
    const saved = data.profile || {};
    setProfile({ displayName: String(saved.display_name || ''), avatarColor: String(saved.avatar_color || p.avatarColor), avatarImage: String(saved.avatar_image ?? p.avatarImage ?? '') });
    await refresh();
  }, [backendToken, refresh]);

  useEffect(() => {
    if (!backendToken) return;
    let live = true;
    apiGet('/me/roles', backendToken)
      .then((data) => {
        if (!live) return;
        const rows = Array.isArray(data.roles) ? data.roles : [];
        setRoles(rows.map((row: any) => ({
          role: String(row.role || ''),
          campaign_id: row.campaign_id == null ? null : Number(row.campaign_id),
        })));
      })
      .catch(() => { if (live) setRoles([]); })
      .finally(() => { if (live) setRolesLoaded(true); });
    return () => { live = false; };
  }, [backendToken]);

  const store = useMemo<Store>(() => ({
    c, campaigns, backendStatus, backendToken, sessionRestoring, restoredAddress, roles, rolesLoaded, orders, profile, saveProfile, toast, say, refresh, setBackendToken, loadOrders,
  }), [c, campaigns, backendStatus, backendToken, sessionRestoring, restoredAddress, roles, rolesLoaded, orders, profile, saveProfile, toast, say, refresh, setBackendToken, loadOrders]);

  return <Ctx.Provider value={store}>{children}</Ctx.Provider>;
}

// Remember-me choice from the connect panel. Default on: refresh
// stays signed in for 5 hours through the server session cookie.
let rememberMe = true;
export const setRememberMe = (value: boolean) => { rememberMe = value; };
export const getRememberMe = () => rememberMe;

export async function backendLogin(address: string, sign: (message: string) => Promise<string>) {
  const challenge = await apiPost('/auth/challenge', '', { address });
  const signature = await sign(challenge.message);
  const login = await apiPost('/auth/login', '', { address, signature, remember: rememberMe });
  return String(login.token);
}

export async function backendLogout(token: string) {
  if (!apiConfigured) return;
  await apiPost('/auth/logout', token, {});
}
