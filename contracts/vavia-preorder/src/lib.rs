#![no_std]
//! Group preorder escrow. Buyer funds lock here, never with the seller:
//! full refund if the target fails, staged release if it succeeds.
//! No admin can move funds or edit terms. Released production money
//! cannot be clawed back, and the named arbiter is trusted with the
//! remainder. Addresses and tracking stay off-chain; only hashes land here.
//! Flat shipping is charged once per active buyer on top of the product
//! price. It never counts toward the target, the fee, or production;
//! it stays in the locked remainder until final release, dispute, or
//! refund, so a buyer who never receives goods can recover it.
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, vec, Address,
    BytesN, Env, Vec,
};

pub const FEE_BPS: u32 = 200; // 2 percent, successful campaigns only
// Bounds keep staged release real: some funds for production,
// at least 30 percent locked until delivery or a timeout path.
pub const MIN_PRODUCTION_BPS: u32 = 1_000;
pub const MAX_PRODUCTION_BPS: u32 = 7_000;
// TTLs outlast the longest silent gap (52 days to production,
// 141 days full lifecycle) so rescue paths cannot archive shut.
// Rent is an operator cost; extend-ttl/restore in the CLI top it up.
const TTL_THRESHOLD: u32 = 1_300_000;
const TTL_EXTEND: u32 = 2_900_000;
const INSTANCE_TTL_THRESHOLD: u32 = 1_100_000;
const INSTANCE_TTL_EXTEND: u32 = 1_200_000;
const MAX_DEADLINE_SECS: u64 = 45 * 24 * 3600;
const MIN_REVIEW_SECS: u64 = 24 * 3600;
const MAX_REVIEW_SECS: u64 = 14 * 24 * 3600;
const MIN_SHIP_SECS: u64 = 24 * 3600;
const MAX_SHIP_SECS: u64 = 45 * 24 * 3600;
const PRODUCTION_RELEASE_WINDOW_SECS: u64 = 7 * 24 * 3600;
const ARBITER_TIMEOUT_SECS: u64 = 30 * 24 * 3600;
const MAX_UNITS: u32 = 1_000_000;
// 30 combinations cover a Shopee-style matrix such as 5 sizes by
// 6 colours without letting one campaign bloat storage or carts.
const MAX_VARIANTS: u32 = 30;
// One cart entry per variant is enough; duplicates still aggregate.
const MAX_CART_ITEMS: u32 = MAX_VARIANTS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidPrice = 1,
    InvalidUnits = 2,
    InvalidDeadline = 3,
    InvalidShare = 4,
    InvalidReview = 5,
    SameParty = 6,
    ZeroHash = 7,
    NotFound = 8,
    WrongStatus = 9,
    TooLate = 10,
    TooEarly = 11,
    ExceedsMax = 12,
    TargetNotMet = 13,
    TargetMet = 14,
    NotSeller = 15,
    NotArbiter = 16,
    NotBuyer = 17,
    AlreadyClaimed = 18,
    AlreadyConfirmed = 19,
    TransferMismatch = 20,
    Overflow = 21,
    PartyCannotBuy = 22,
    SellerCannotDispute = 23,
    InvalidShipWindow = 24,
    InvalidVariant = 25,
    VariantCapReached = 26,
    SoftCapReached = 27,
    InvalidSoftCap = 28,
    InvalidShipping = 29,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Status {
    Open,
    Cancelled,
    Failed,
    Production,
    Shipped,
    Disputed,
    Resolved,
    Completed,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Campaign {
    pub seller: Address,
    pub arbiter: Address,
    pub fee_recipient: Address,
    // Locked at creation; production pays here, remainder to seller.
    pub supplier: Option<Address>,
    // Soft cap is units and raise together; units alone can underfund.
    pub min_units: u32,
    pub min_raised: i128,
    pub max_units: u32,
    pub max_raised: i128,
    // Flat per active buyer, immutable. Zero means free shipping.
    // min_raised/max_raised bound product money only, never shipping.
    pub shipping_flat: i128,
    pub variants: Vec<Variant>,
    pub deadline: u64,
    pub production_bps: u32,
    pub review_secs: u64,
    pub ship_secs: u64,
    pub terms_hash: BytesN<32>,
    pub total_units: u32,
    // Product plus shipping of active contributions. Product alone is
    // total_raised - shipping_total; target, fee, and production use
    // that, so shipping can never fake a met target or inflate a cut.
    pub total_raised: i128,
    pub shipping_total: i128,
    pub remaining_locked: i128,
    pub fee_paid: i128,
    pub production_paid: i128,
    pub final_paid: i128,
    pub refunded_total: i128,
    pub confirmed_units: u32,
    pub shipment_hash: Option<BytesN<32>>,
    pub shipped_at: u64,
    // Also marks the success fee as settled.
    pub production_released_at: u64,
    pub disputed_by: Option<Address>,
    pub disputed_at: u64,
    pub dispute_buyer_pool: i128,
    // Snapshot of active, unconfirmed buyer amounts when the pool is
    // frozen. Confirmed buyers neither claim nor dilute the pool.
    pub dispute_eligible_total: i128,
    pub dispute_seller_paid: i128,
    pub buyer_count: u32,
    pub last_update_hash: Option<BytesN<32>>,
    pub last_update_at: u64,
    pub update_count: u32,
    pub status: Status,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Variant {
    pub price: i128,
    pub max_units: u32,
    pub sold_units: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Contribution {
    pub buyer: Address,
    pub qty: u32,
    // Total paid: product plus shipping_amount. Refunds and dispute
    // shares use this, so shipping follows the buyer automatically.
    pub amount: i128,
    // Shipping charged to this buyer; equals shipping_flat while the
    // contribution is active, zero after a cancel.
    pub shipping_amount: i128,
    pub variant_qtys: Vec<u32>,
    // Hash only. The address itself never goes on-chain.
    pub survey_hash: Option<BytesN<32>>,
    pub survey_at: u64,
    // Salted hash only; tracking stays private to that buyer.
    pub shipment_hash: Option<BytesN<32>>,
    pub shipment_at: u64,
    pub refunded: bool,
    pub confirmed: bool,
    pub dispute_claimed: bool,
    pub cancelled: bool,
    pub listed: bool,
}

#[contractevent]
pub struct CampaignCreated {
    #[topic]
    pub id: u64,
    pub min_units: u32,
    pub max_units: u32,
}
#[contractevent]
pub struct Contributed {
    #[topic]
    pub id: u64,
    pub variant_id: u32,
    pub qty: u32,
    pub total_units: u32,
}
#[contractevent]
pub struct CartContributed {
    #[topic]
    pub id: u64,
    pub qty: u32,
    pub total_units: u32,
    // Charged in this call: product plus shipping if newly active.
    pub amount: i128,
}
#[contractevent]
pub struct ContributionCancelled {
    #[topic]
    pub id: u64,
    pub amount: i128,
}
#[contractevent]
pub struct SurveySubmitted {
    #[topic]
    pub id: u64,
}
#[contractevent]
pub struct BuyerShipmentSet {
    #[topic]
    pub id: u64,
}
#[contractevent]
pub struct UpdatePosted {
    #[topic]
    pub id: u64,
    pub update_count: u32,
}
#[contractevent]
pub struct Cancelled {
    #[topic]
    pub id: u64,
}
#[contractevent]
pub struct Failed {
    #[topic]
    pub id: u64,
    pub total_units: u32,
}
#[contractevent]
pub struct Refunded {
    #[topic]
    pub id: u64,
    pub amount: i128,
}
#[contractevent]
pub struct ProductionReleased {
    #[topic]
    pub id: u64,
    pub fee: i128,
    pub production: i128,
    pub remaining: i128,
}
#[contractevent]
pub struct Shipped {
    #[topic]
    pub id: u64,
}
#[contractevent]
pub struct Confirmed {
    #[topic]
    pub id: u64,
    pub confirmed_units: u32,
}
#[contractevent]
pub struct FinalReleased {
    #[topic]
    pub id: u64,
    pub amount: i128,
}
#[contractevent]
pub struct Disputed {
    #[topic]
    pub id: u64,
    pub remaining: i128,
}
#[contractevent]
pub struct DisputeResolved {
    #[topic]
    pub id: u64,
    pub seller_bps: u32,
    pub seller_amount: i128,
    pub fee: i128,
    pub buyer_pool: i128,
}
#[contractevent]
pub struct DisputeTimedOut {
    #[topic]
    pub id: u64,
    pub buyer_pool: i128,
}
#[contractevent]
pub struct ShipTimedOut {
    #[topic]
    pub id: u64,
    pub buyer_pool: i128,
}
#[contractevent]
pub struct DisputeShareClaimed {
    #[topic]
    pub id: u64,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Token,
    FeeRecipient,
    NextId,
    Campaign(u64),
    Contribution(u64, Address),
    BuyerAt(u64, u32),
}

#[contract]
pub struct VaviaPreorder;

#[contractimpl]
impl VaviaPreorder {
    // Fee recipient locks here so a seller cannot redirect the fee.
    pub fn __constructor(env: Env, token: Address, fee_recipient: Address) {
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage()
            .instance()
            .set(&DataKey::FeeRecipient, &fee_recipient);
        env.storage().instance().set(&DataKey::NextId, &1u64);
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND);
    }

    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Token).unwrap()
    }

    pub fn fee_recipient(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&DataKey::FeeRecipient)
            .unwrap()
    }

    #[allow(clippy::too_many_arguments)]
    // Terms are immutable once created.
    pub fn create_campaign(
        env: Env,
        seller: Address,
        arbiter: Address,
        supplier: Option<Address>,
        variants: Vec<Variant>,
        min_units: u32,
        min_raised: i128,
        max_units: u32,
        max_raised: i128,
        deadline: u64,
        production_bps: u32,
        review_secs: u64,
        ship_secs: u64,
        terms_hash: BytesN<32>,
        // Last so existing callers only append one argument.
        shipping_flat: i128,
    ) -> Result<u64, Error> {
        seller.require_auth();
        let fee_recipient: Address = env
            .storage()
            .instance()
            .get(&DataKey::FeeRecipient)
            .unwrap();
        let now = env.ledger().timestamp();
        if min_units == 0 || max_units < min_units || max_units > MAX_UNITS {
            return Err(Error::InvalidUnits);
        }
        if min_raised <= 0 || max_raised < 0 || (max_raised > 0 && max_raised < min_raised) {
            return Err(Error::InvalidSoftCap);
        }
        if shipping_flat < 0 {
            return Err(Error::InvalidShipping);
        }
        if variants.is_empty() || variants.len() > MAX_VARIANTS {
            return Err(Error::InvalidVariant);
        }
        let mut clean_variants = vec![&env];
        for variant in variants.iter() {
            if variant.price <= 0 {
                return Err(Error::InvalidPrice);
            }
            if variant.max_units == 0 || variant.max_units > MAX_UNITS {
                return Err(Error::InvalidVariant);
            }
            // Worst case is every unit at this price plus one shipping
            // per unit; that total must fit i128 for bps math.
            variant
                .price
                .checked_add(shipping_flat)
                .ok_or(Error::Overflow)?
                .checked_mul(max_units as i128)
                .ok_or(Error::Overflow)?;
            clean_variants.push_back(Variant {
                price: variant.price,
                max_units: variant.max_units,
                sold_units: 0,
            });
        }
        // Reject campaigns that can never meet their own target:
        // variant capacity below min_units, the priciest allocation
        // within max_units below min_raised, or the cheapest way to
        // reach min_units already above a nonzero max_raised.
        let capacity: u32 = clean_variants.iter().map(|v| v.max_units).sum();
        if capacity < min_units {
            return Err(Error::InvalidUnits);
        }
        let mut by_price: Vec<Variant> = clean_variants.clone();
        // Insertion sort: at most MAX_VARIANTS entries.
        for i in 1..by_price.len() {
            let mut j = i;
            while j > 0
                && by_price.get(j - 1).unwrap().price > by_price.get(j).unwrap().price
            {
                let a = by_price.get(j - 1).unwrap();
                let b = by_price.get(j).unwrap();
                by_price.set(j - 1, b);
                by_price.set(j, a);
                j -= 1;
            }
        }
        let mut remaining = min_units;
        let mut cheapest_min: i128 = 0;
        for variant in by_price.iter() {
            let take = variant.max_units.min(remaining);
            cheapest_min = cheapest_min
                .checked_add(variant.price.checked_mul(take as i128).ok_or(Error::Overflow)?)
                .ok_or(Error::Overflow)?;
            remaining -= take;
            if remaining == 0 {
                break;
            }
        }
        if max_raised > 0 && cheapest_min > max_raised {
            return Err(Error::InvalidSoftCap);
        }
        let mut remaining = max_units;
        let mut priciest_max: i128 = 0;
        for i in (0..by_price.len()).rev() {
            let variant = by_price.get(i).unwrap();
            let take = variant.max_units.min(remaining);
            priciest_max = priciest_max
                .checked_add(variant.price.checked_mul(take as i128).ok_or(Error::Overflow)?)
                .ok_or(Error::Overflow)?;
            remaining -= take;
            if remaining == 0 {
                break;
            }
        }
        if priciest_max < min_raised {
            return Err(Error::InvalidSoftCap);
        }
        if deadline <= now || deadline > now + MAX_DEADLINE_SECS {
            return Err(Error::InvalidDeadline);
        }
        if !(MIN_PRODUCTION_BPS..=MAX_PRODUCTION_BPS).contains(&production_bps) {
            return Err(Error::InvalidShare);
        }
        if !(MIN_REVIEW_SECS..=MAX_REVIEW_SECS).contains(&review_secs) {
            return Err(Error::InvalidReview);
        }
        if !(MIN_SHIP_SECS..=MAX_SHIP_SECS).contains(&ship_secs) {
            return Err(Error::InvalidShipWindow);
        }
        if terms_hash == BytesN::from_array(&env, &[0u8; 32]) {
            return Err(Error::ZeroHash);
        }
        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        let contract_addr = env.current_contract_address();
        let mut parties = vec![&env, seller.clone(), arbiter.clone(), fee_recipient.clone()];
        if let Some(supplier_addr) = &supplier {
            parties.push_back(supplier_addr.clone());
        }
        for i in 0..parties.len() {
            let party = parties.get(i).unwrap();
            if party == token_addr || party == contract_addr {
                return Err(Error::SameParty);
            }
            for j in (i + 1)..parties.len() {
                if party == parties.get(j).unwrap() {
                    return Err(Error::SameParty);
                }
            }
        }

        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap();
        env.storage()
            .instance()
            .set(&DataKey::NextId, &(id + 1));
        let campaign = Campaign {
            seller,
            arbiter,
            fee_recipient,
            supplier,
            min_units,
            min_raised,
            max_units,
            max_raised,
            shipping_flat,
            variants: clean_variants,
            deadline,
            production_bps,
            review_secs,
            ship_secs,
            terms_hash,
            total_units: 0,
            total_raised: 0,
            shipping_total: 0,
            remaining_locked: 0,
            fee_paid: 0,
            production_paid: 0,
            final_paid: 0,
            refunded_total: 0,
            confirmed_units: 0,
            shipment_hash: None,
            shipped_at: 0,
            production_released_at: 0,
            disputed_by: None,
            disputed_at: 0,
            dispute_buyer_pool: 0,
            dispute_eligible_total: 0,
            dispute_seller_paid: 0,
            buyer_count: 0,
            last_update_hash: None,
            last_update_at: 0,
            update_count: 0,
            status: Status::Open,
        };
        Self::save(&env, id, &campaign);
        CampaignCreated {
            id,
            min_units,
            max_units,
        }
        .publish(&env);
        Ok(id)
    }

    // Returns the amount charged: product, plus shipping_flat if this
    // buyer was not already active in the campaign.
    pub fn contribute(
        env: Env,
        buyer: Address,
        id: u64,
        variant_id: u32,
        qty: u32,
    ) -> Result<i128, Error> {
        let items = vec![&env, (variant_id, qty)];
        let (amount, _qty, total_units) =
            Self::contribute_inner(&env, &buyer, id, &items)?;
        Contributed {
            id,
            variant_id,
            qty,
            total_units,
        }
        .publish(&env);
        Ok(amount)
    }

    // Atomic cart: every (variant_id, qty) entry is validated before
    // any state changes or the single transfer, so a bad entry rejects
    // the whole cart with nothing charged, shipping included.
    pub fn contribute_cart(
        env: Env,
        buyer: Address,
        id: u64,
        items: Vec<(u32, u32)>,
    ) -> Result<i128, Error> {
        let (amount, qty, total_units) =
            Self::contribute_inner(&env, &buyer, id, &items)?;
        CartContributed {
            id,
            qty,
            total_units,
            amount,
        }
        .publish(&env);
        Ok(amount)
    }

    // Returns (charged, cart qty, campaign total units).
    fn contribute_inner(
        env: &Env,
        buyer: &Address,
        id: u64,
        items: &Vec<(u32, u32)>,
    ) -> Result<(i128, u32, u32), Error> {
        buyer.require_auth();
        let mut campaign = Self::load(env, id)?;
        if campaign.status != Status::Open {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() > campaign.deadline {
            return Err(Error::TooLate);
        }
        if items.is_empty() || items.len() > MAX_CART_ITEMS {
            return Err(Error::InvalidUnits);
        }
        if *buyer == campaign.seller
            || *buyer == campaign.arbiter
            || *buyer == campaign.fee_recipient
            || campaign.supplier.as_ref() == Some(buyer)
        {
            return Err(Error::PartyCannotBuy);
        }
        // Aggregate duplicates first; caps and price apply to the
        // aggregated quantity per variant, never entry by entry.
        let mut cart_qtys = Self::zero_qtys(env, campaign.variants.len());
        let mut cart_qty: u32 = 0;
        for (variant_id, qty) in items.iter() {
            if qty == 0 {
                return Err(Error::InvalidUnits);
            }
            if variant_id >= campaign.variants.len() {
                return Err(Error::InvalidVariant);
            }
            let aggregated = cart_qtys
                .get(variant_id)
                .unwrap_or(0)
                .checked_add(qty)
                .ok_or(Error::Overflow)?;
            cart_qtys.set(variant_id, aggregated);
            cart_qty = cart_qty.checked_add(qty).ok_or(Error::Overflow)?;
        }
        let mut product_amount: i128 = 0;
        for variant_id in 0..campaign.variants.len() {
            let qty = cart_qtys.get(variant_id).unwrap_or(0);
            if qty == 0 {
                continue;
            }
            let variant = campaign.variants.get(variant_id).unwrap();
            if variant.sold_units.checked_add(qty).ok_or(Error::Overflow)?
                > variant.max_units
            {
                return Err(Error::VariantCapReached);
            }
            product_amount = product_amount
                .checked_add(
                    variant
                        .price
                        .checked_mul(qty as i128)
                        .ok_or(Error::Overflow)?,
                )
                .ok_or(Error::Overflow)?;
        }
        let new_total_units = campaign
            .total_units
            .checked_add(cart_qty)
            .ok_or(Error::Overflow)?;
        if new_total_units > campaign.max_units {
            return Err(Error::ExceedsMax);
        }
        // Hard cap bounds product money only; shipping rides on top.
        let new_product_raised = Self::product_raised(&campaign)
            .checked_add(product_amount)
            .ok_or(Error::Overflow)?;
        if campaign.max_raised > 0 && new_product_raised > campaign.max_raised {
            return Err(Error::ExceedsMax);
        }

        let key = DataKey::Contribution(id, buyer.clone());
        let mut contribution: Contribution = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Contribution {
                buyer: buyer.clone(),
                qty: 0,
                amount: 0,
                shipping_amount: 0,
                variant_qtys: Self::zero_qtys(env, campaign.variants.len()),
                survey_hash: None,
                survey_at: 0,
                shipment_hash: None,
                shipment_at: 0,
                refunded: false,
                confirmed: false,
                dispute_claimed: false,
                cancelled: false,
                listed: false,
            });
        if contribution.cancelled {
            // A cancelled buyer may join again as a fresh order, and
            // pays shipping again as a newly active buyer.
            contribution.cancelled = false;
            contribution.refunded = false;
            contribution.confirmed = false;
            contribution.dispute_claimed = false;
            contribution.shipping_amount = 0;
            contribution.survey_hash = None;
            contribution.survey_at = 0;
            contribution.shipment_hash = None;
            contribution.shipment_at = 0;
        }
        // Shipping once per active buyer: top-ups and extra cart calls
        // by an already active buyer never pay it twice.
        let shipping_charge = if contribution.qty == 0 {
            campaign.shipping_flat
        } else {
            0
        };
        let amount = product_amount
            .checked_add(shipping_charge)
            .ok_or(Error::Overflow)?;
        let new_total_raised = campaign
            .total_raised
            .checked_add(amount)
            .ok_or(Error::Overflow)?;
        let new_shipping_total = campaign
            .shipping_total
            .checked_add(shipping_charge)
            .ok_or(Error::Overflow)?;

        if contribution.variant_qtys.len() != campaign.variants.len() {
            contribution.variant_qtys =
                Self::zero_qtys(env, campaign.variants.len());
        }
        for variant_id in 0..campaign.variants.len() {
            let qty = cart_qtys.get(variant_id).unwrap_or(0);
            if qty == 0 {
                continue;
            }
            let owned = contribution.variant_qtys.get(variant_id).unwrap_or(0);
            contribution.variant_qtys.set(
                variant_id,
                owned.checked_add(qty).ok_or(Error::Overflow)?,
            );
            let mut variant = campaign.variants.get(variant_id).unwrap();
            variant.sold_units += qty;
            campaign.variants.set(variant_id, variant);
        }
        contribution.qty = contribution
            .qty
            .checked_add(cart_qty)
            .ok_or(Error::Overflow)?;
        contribution.amount = contribution
            .amount
            .checked_add(amount)
            .ok_or(Error::Overflow)?;
        contribution.shipping_amount = contribution
            .shipping_amount
            .checked_add(shipping_charge)
            .ok_or(Error::Overflow)?;
        if !contribution.listed {
            contribution.listed = true;
            let buyer_key = DataKey::BuyerAt(id, campaign.buyer_count);
            env.storage().persistent().set(&buyer_key, buyer);
            env.storage()
                .persistent()
                .extend_ttl(&buyer_key, TTL_THRESHOLD, TTL_EXTEND);
            campaign.buyer_count += 1;
        }
        campaign.total_units = new_total_units;
        campaign.total_raised = new_total_raised;
        campaign.shipping_total = new_shipping_total;

        // Effects before interaction; a failed or short transfer
        // reverts the whole transaction, so state never diverges.
        env.storage().persistent().set(&key, &contribution);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        Self::save(env, id, &campaign);

        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        let token = token::Client::new(env, &token_addr);
        let contract_addr = env.current_contract_address();
        let before = token.balance(&contract_addr);
        token.transfer(buyer, &contract_addr, &amount);
        if token.balance(&contract_addr) - before != amount {
            return Err(Error::TransferMismatch);
        }
        Ok((amount, cart_qty, new_total_units))
    }

    // Full refund, only before the soft cap locks the order.
    pub fn cancel_contribution(env: Env, buyer: Address, id: u64) -> Result<i128, Error> {
        buyer.require_auth();
        let mut campaign = Self::load(&env, id)?;
        if campaign.status != Status::Open {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() > campaign.deadline {
            return Err(Error::TooLate);
        }
        if Self::target_met(&campaign) {
            return Err(Error::SoftCapReached);
        }
        let key = DataKey::Contribution(id, buyer.clone());
        let mut contribution: Contribution = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NotBuyer)?;
        if contribution.cancelled || contribution.qty == 0 {
            return Err(Error::AlreadyClaimed);
        }
        let amount = contribution.amount;
        for variant_id in 0..campaign.variants.len() {
            let qty = contribution.variant_qtys.get(variant_id).unwrap_or(0);
            if qty > 0 {
                let mut variant = campaign.variants.get(variant_id).unwrap();
                variant.sold_units -= qty;
                campaign.variants.set(variant_id, variant);
            }
        }
        campaign.total_units -= contribution.qty;
        // amount includes shipping, so the buyer recovers both and
        // the campaign totals drop by both.
        campaign.total_raised -= amount;
        campaign.shipping_total -= contribution.shipping_amount;
        campaign.refunded_total += amount;
        contribution.qty = 0;
        contribution.amount = 0;
        contribution.shipping_amount = 0;
        contribution.variant_qtys = Self::zero_qtys(&env, campaign.variants.len());
        contribution.survey_hash = None;
        contribution.survey_at = 0;
        contribution.shipment_hash = None;
        contribution.shipment_at = 0;
        contribution.cancelled = true;
        contribution.refunded = true;
        env.storage().persistent().set(&key, &contribution);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        Self::save(&env, id, &campaign);
        if amount > 0 {
            Self::pay(&env, &buyer, amount)?;
        }
        ContributionCancelled { id, amount }.publish(&env);
        Ok(amount)
    }

    pub fn cancel_campaign(env: Env, seller: Address, id: u64) -> Result<(), Error> {
        seller.require_auth();
        let mut campaign = Self::load(&env, id)?;
        if seller != campaign.seller {
            return Err(Error::NotSeller);
        }
        if campaign.status != Status::Open {
            return Err(Error::WrongStatus);
        }
        if Self::target_met(&campaign) {
            return Err(Error::SoftCapReached);
        }
        campaign.status = Status::Cancelled;
        Self::save(&env, id, &campaign);
        Cancelled { id }.publish(&env);
        Ok(())
    }

    pub fn submit_survey(
        env: Env,
        buyer: Address,
        id: u64,
        survey_hash: BytesN<32>,
    ) -> Result<(), Error> {
        buyer.require_auth();
        let campaign = Self::load(&env, id)?;
        if survey_hash == BytesN::from_array(&env, &[0u8; 32]) {
            return Err(Error::ZeroHash);
        }
        let funded_open = campaign.status == Status::Open
            && env.ledger().timestamp() > campaign.deadline
            && Self::target_met(&campaign);
        if !funded_open && campaign.status != Status::Production {
            return Err(Error::WrongStatus);
        }
        let key = DataKey::Contribution(id, buyer.clone());
        let mut contribution: Contribution = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NotBuyer)?;
        if contribution.qty == 0 || contribution.cancelled {
            return Err(Error::NotBuyer);
        }
        contribution.survey_hash = Some(survey_hash);
        contribution.survey_at = env.ledger().timestamp();
        env.storage().persistent().set(&key, &contribution);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        SurveySubmitted { id }.publish(&env);
        Ok(())
    }

    pub fn post_update(
        env: Env,
        caller: Address,
        id: u64,
        update_hash: BytesN<32>,
    ) -> Result<(), Error> {
        caller.require_auth();
        let mut campaign = Self::load(&env, id)?;
        if caller != campaign.seller && campaign.supplier.as_ref() != Some(&caller) {
            return Err(Error::NotSeller);
        }
        if update_hash == BytesN::from_array(&env, &[0u8; 32]) {
            return Err(Error::ZeroHash);
        }
        match campaign.status {
            Status::Open | Status::Production | Status::Shipped => {}
            _ => return Err(Error::WrongStatus),
        }
        campaign.last_update_hash = Some(update_hash);
        campaign.last_update_at = env.ledger().timestamp();
        campaign.update_count += 1;
        let update_count = campaign.update_count;
        Self::save(&env, id, &campaign);
        UpdatePosted { id, update_count }.publish(&env);
        Ok(())
    }

    pub fn set_buyer_shipment(
        env: Env,
        caller: Address,
        id: u64,
        buyer: Address,
        shipment_hash: BytesN<32>,
    ) -> Result<(), Error> {
        caller.require_auth();
        let campaign = Self::load(&env, id)?;
        if caller != campaign.seller && campaign.supplier.as_ref() != Some(&caller) {
            return Err(Error::NotSeller);
        }
        if shipment_hash == BytesN::from_array(&env, &[0u8; 32]) {
            return Err(Error::ZeroHash);
        }
        if campaign.status != Status::Production && campaign.status != Status::Shipped {
            return Err(Error::WrongStatus);
        }
        let key = DataKey::Contribution(id, buyer.clone());
        let mut contribution: Contribution = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NotBuyer)?;
        if contribution.qty == 0 || contribution.cancelled {
            return Err(Error::NotBuyer);
        }
        contribution.shipment_hash = Some(shipment_hash);
        contribution.shipment_at = env.ledger().timestamp();
        env.storage().persistent().set(&key, &contribution);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        BuyerShipmentSet { id }.publish(&env);
        Ok(())
    }

    pub fn finalize_failed(env: Env, id: u64) -> Result<(), Error> {
        let mut campaign = Self::load(&env, id)?;
        if campaign.status != Status::Open {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() <= campaign.deadline {
            return Err(Error::TooEarly);
        }
        if Self::target_met(&campaign) {
            return Err(Error::TargetMet);
        }
        campaign.status = Status::Failed;
        let total_units = campaign.total_units;
        Self::save(&env, id, &campaign);
        Failed { id, total_units }.publish(&env);
        Ok(())
    }

    pub fn claim_refund(env: Env, buyer: Address, id: u64) -> Result<i128, Error> {
        buyer.require_auth();
        let mut campaign = Self::load(&env, id)?;
        match campaign.status {
            Status::Cancelled => {}
            Status::Open | Status::Failed => {
                if env.ledger().timestamp() <= campaign.deadline {
                    return Err(Error::TooEarly);
                }
                if Self::target_met(&campaign) {
                    return Err(Error::TargetMet);
                }
            }
            _ => return Err(Error::WrongStatus),
        }
        let key = DataKey::Contribution(id, buyer.clone());
        let mut contribution: Contribution = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NotBuyer)?;
        if contribution.refunded {
            return Err(Error::AlreadyClaimed);
        }
        let amount = contribution.amount;
        contribution.refunded = true;
        if campaign.status != Status::Cancelled {
            campaign.status = Status::Failed;
        }
        campaign.refunded_total += amount;
        env.storage().persistent().set(&key, &contribution);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        Self::save(&env, id, &campaign);
        Self::pay(&env, &buyer, amount)?;
        Refunded { id, amount }.publish(&env);
        Ok(amount)
    }

    pub fn release_production(env: Env, seller: Address, id: u64) -> Result<i128, Error> {
        seller.require_auth();
        let mut campaign = Self::load(&env, id)?;
        if seller != campaign.seller {
            return Err(Error::NotSeller);
        }
        if campaign.status != Status::Open {
            return Err(Error::WrongStatus);
        }
        let now = env.ledger().timestamp();
        if now <= campaign.deadline {
            return Err(Error::TooEarly);
        }
        if now > campaign.deadline + PRODUCTION_RELEASE_WINDOW_SECS {
            return Err(Error::TooLate);
        }
        if !Self::target_met(&campaign) {
            return Err(Error::TargetNotMet);
        }
        // Fee and production come from product money only. Shipping
        // stays fully in the locked remainder until final release,
        // dispute, or a timeout refund path.
        let product = Self::product_raised(&campaign);
        let fee = Self::bps_of(product, FEE_BPS);
        let net = product - fee;
        let production = Self::bps_of(net, campaign.production_bps);
        let remaining = net - production + campaign.shipping_total;
        campaign.fee_paid = fee;
        campaign.production_paid = production;
        campaign.production_released_at = now;
        campaign.remaining_locked = remaining;
        campaign.status = if remaining == 0 {
            Status::Completed
        } else {
            Status::Production
        };
        let fee_recipient = campaign.fee_recipient.clone();
        let production_payee = campaign
            .supplier
            .clone()
            .unwrap_or_else(|| seller.clone());
        Self::save(&env, id, &campaign);
        if fee > 0 {
            Self::pay(&env, &fee_recipient, fee)?;
        }
        if production > 0 {
            Self::pay(&env, &production_payee, production)?;
        }
        ProductionReleased {
            id,
            fee,
            production,
            remaining,
        }
        .publish(&env);
        Ok(production)
    }

    pub fn mark_shipped(
        env: Env,
        caller: Address,
        id: u64,
        shipment_hash: BytesN<32>,
    ) -> Result<(), Error> {
        caller.require_auth();
        let mut campaign = Self::load(&env, id)?;
        if caller != campaign.seller && campaign.supplier.as_ref() != Some(&caller) {
            return Err(Error::NotSeller);
        }
        if campaign.status != Status::Production {
            return Err(Error::WrongStatus);
        }
        if shipment_hash == BytesN::from_array(&env, &[0u8; 32]) {
            return Err(Error::ZeroHash);
        }
        let now = env.ledger().timestamp();
        if now > campaign.production_released_at + campaign.ship_secs {
            return Err(Error::TooLate);
        }
        campaign.shipment_hash = Some(shipment_hash);
        campaign.shipped_at = now;
        campaign.status = Status::Shipped;
        Self::save(&env, id, &campaign);
        Shipped { id }.publish(&env);
        Ok(())
    }

    pub fn finalize_ship_timeout(env: Env, id: u64) -> Result<i128, Error> {
        let mut campaign = Self::load(&env, id)?;
        if campaign.status != Status::Production {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp()
            <= campaign.production_released_at + campaign.ship_secs
        {
            return Err(Error::TooEarly);
        }
        let buyer_pool = campaign.remaining_locked;
        campaign.dispute_eligible_total = Self::eligible_total(&env, id, &campaign);
        campaign.remaining_locked = 0;
        campaign.dispute_buyer_pool = buyer_pool;
        campaign.dispute_seller_paid = 0;
        campaign.status = Status::Resolved;
        Self::save(&env, id, &campaign);
        ShipTimedOut { id, buyer_pool }.publish(&env);
        Ok(buyer_pool)
    }

    pub fn confirm_received(env: Env, buyer: Address, id: u64) -> Result<(), Error> {
        buyer.require_auth();
        let mut campaign = Self::load(&env, id)?;
        if campaign.status != Status::Shipped {
            return Err(Error::WrongStatus);
        }
        let key = DataKey::Contribution(id, buyer.clone());
        let mut contribution: Contribution = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NotBuyer)?;
        if contribution.qty == 0 || contribution.cancelled {
            return Err(Error::NotBuyer);
        }
        if contribution.confirmed {
            return Err(Error::AlreadyConfirmed);
        }
        contribution.confirmed = true;
        campaign.confirmed_units += contribution.qty;
        let confirmed_units = campaign.confirmed_units;
        env.storage().persistent().set(&key, &contribution);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        Confirmed {
            id,
            confirmed_units,
        }
        .publish(&env);
        if campaign.confirmed_units >= campaign.total_units {
            Self::release_final_inner(&env, id, &mut campaign)?;
        } else {
            Self::save(&env, id, &campaign);
        }
        Ok(())
    }

    pub fn release_final(env: Env, id: u64) -> Result<i128, Error> {
        let mut campaign = Self::load(&env, id)?;
        if campaign.status != Status::Shipped {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() < campaign.shipped_at + campaign.review_secs {
            return Err(Error::TooEarly);
        }
        Self::release_final_inner(&env, id, &mut campaign)
    }

    // Timing stops either side pre-empting staged release or the fee.
    pub fn dispute(env: Env, caller: Address, id: u64) -> Result<(), Error> {
        caller.require_auth();
        let mut campaign = Self::load(&env, id)?;
        let is_seller = caller == campaign.seller;
        let caller_contribution: Option<Contribution> = env
            .storage()
            .persistent()
            .get(&DataKey::Contribution(id, caller.clone()));
        let is_buyer = caller_contribution
            .as_ref()
            .map(|c| c.qty > 0 && !c.cancelled)
            .unwrap_or(false);
        if !is_seller && !is_buyer {
            return Err(Error::NotBuyer);
        }
        // The seller may dispute only once shipped: earlier, the
        // seller controls production and shipment, so a seller
        // dispute would freeze buyer funds over the seller's own
        // inaction. Buyer dispute timing is unchanged. After the
        // review window expires final release is due, so dispute
        // closes at that exact boundary instead of racing it.
        if is_seller && campaign.status != Status::Shipped {
            return Err(Error::SellerCannotDispute);
        }
        match campaign.status {
            Status::Production => {}
            Status::Shipped => {
                if env.ledger().timestamp()
                    >= campaign.shipped_at + campaign.review_secs
                {
                    return Err(Error::TooLate);
                }
            }
            Status::Open => {
                if env.ledger().timestamp()
                    <= campaign.deadline + PRODUCTION_RELEASE_WINDOW_SECS
                {
                    return Err(Error::TooEarly);
                }
                if !Self::target_met(&campaign) {
                    return Err(Error::TargetNotMet);
                }
                // Seller never released production: the whole raise
                // is the frozen remainder for the arbiter.
                campaign.remaining_locked = campaign.total_raised;
            }
            _ => return Err(Error::WrongStatus),
        }
        campaign.dispute_eligible_total = Self::eligible_total(&env, id, &campaign);
        campaign.status = Status::Disputed;
        campaign.disputed_at = env.ledger().timestamp();
        if is_buyer {
            env.storage().persistent().extend_ttl(
                &DataKey::Contribution(id, caller.clone()),
                TTL_THRESHOLD,
                TTL_EXTEND,
            );
        }
        campaign.disputed_by = Some(caller);
        let remaining = campaign.remaining_locked;
        Self::save(&env, id, &campaign);
        Disputed { id, remaining }.publish(&env);
        Ok(())
    }

    // Pre-production resolves still cut the fee from the seller share.
    pub fn resolve_dispute(
        env: Env,
        arbiter: Address,
        id: u64,
        seller_bps: u32,
    ) -> Result<i128, Error> {
        arbiter.require_auth();
        let mut campaign = Self::load(&env, id)?;
        if arbiter != campaign.arbiter {
            return Err(Error::NotArbiter);
        }
        if campaign.status != Status::Disputed {
            return Err(Error::WrongStatus);
        }
        if seller_bps > 10_000 {
            return Err(Error::InvalidShare);
        }
        if env.ledger().timestamp() >= campaign.disputed_at + ARBITER_TIMEOUT_SECS {
            return Err(Error::TooLate);
        }
        let remaining = campaign.remaining_locked;
        let (seller_gross, fee) = if campaign.production_released_at == 0 {
            // Pre-production the remainder is the whole raise. Split
            // product and shipping separately so the fee cuts only
            // the seller's product share, never shipping; the buyer
            // pool absorbs rounding dust, conserving the total.
            let seller_product =
                Self::bps_of(Self::product_raised(&campaign), seller_bps);
            let seller_shipping = Self::bps_of(campaign.shipping_total, seller_bps);
            (
                seller_product + seller_shipping,
                Self::bps_of(seller_product, FEE_BPS),
            )
        } else {
            // Fee already settled at production release; the arbiter
            // splits what is left, shipping included.
            (Self::bps_of(remaining, seller_bps), 0)
        };
        let seller_net = seller_gross - fee;
        let buyer_pool = remaining - seller_gross;
        campaign.remaining_locked = 0;
        campaign.fee_paid += fee;
        campaign.dispute_seller_paid = seller_net;
        campaign.dispute_buyer_pool = buyer_pool;
        campaign.status = Status::Resolved;
        let seller = campaign.seller.clone();
        let fee_recipient = campaign.fee_recipient.clone();
        Self::save(&env, id, &campaign);
        if fee > 0 {
            Self::pay(&env, &fee_recipient, fee)?;
        }
        if seller_net > 0 {
            Self::pay(&env, &seller, seller_net)?;
        }
        DisputeResolved {
            id,
            seller_bps,
            seller_amount: seller_net,
            fee,
            buyer_pool,
        }
        .publish(&env);
        Ok(seller_net)
    }

    pub fn finalize_dispute_timeout(env: Env, id: u64) -> Result<i128, Error> {
        let mut campaign = Self::load(&env, id)?;
        if campaign.status != Status::Disputed {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() < campaign.disputed_at + ARBITER_TIMEOUT_SECS {
            return Err(Error::TooEarly);
        }
        let buyer_pool = campaign.remaining_locked;
        campaign.remaining_locked = 0;
        campaign.dispute_buyer_pool = buyer_pool;
        campaign.dispute_seller_paid = 0;
        campaign.status = Status::Resolved;
        Self::save(&env, id, &campaign);
        DisputeTimedOut { id, buyer_pool }.publish(&env);
        Ok(buyer_pool)
    }

    // Pro-rata by amount paid. Division dust stays locked.
    pub fn claim_dispute_share(env: Env, buyer: Address, id: u64) -> Result<i128, Error> {
        buyer.require_auth();
        let campaign = Self::load(&env, id)?;
        if campaign.status != Status::Resolved {
            return Err(Error::WrongStatus);
        }
        let key = DataKey::Contribution(id, buyer.clone());
        let mut contribution: Contribution = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NotBuyer)?;
        if contribution.qty == 0 || contribution.cancelled {
            return Err(Error::NotBuyer);
        }
        if contribution.confirmed {
            return Err(Error::AlreadyConfirmed);
        }
        if contribution.dispute_claimed {
            return Err(Error::AlreadyClaimed);
        }
        if campaign.dispute_eligible_total <= 0 {
            return Err(Error::WrongStatus);
        }
        // Pro-rata by money paid, not units: variants have different
        // prices, so a per-unit split would let cheap-variant buyers
        // take from expensive-variant buyers. The denominator is the
        // snapshot of unconfirmed amounts taken when the pool froze,
        // so confirmed buyers do not dilute unconfirmed claims.
        // Amounts include shipping, so shipping in the pool returns
        // in the same proportion it was paid.
        let eligible = campaign.dispute_eligible_total;
        let share = campaign.dispute_buyer_pool / eligible * contribution.amount
            + campaign.dispute_buyer_pool % eligible * contribution.amount / eligible;
        contribution.dispute_claimed = true;
        env.storage().persistent().set(&key, &contribution);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        if share > 0 {
            Self::pay(&env, &buyer, share)?;
        }
        DisputeShareClaimed { id, amount: share }.publish(&env);
        Ok(share)
    }

    pub fn get_campaign(env: Env, id: u64) -> Result<Campaign, Error> {
        Self::load(&env, id)
    }

    pub fn get_contribution(
        env: Env,
        id: u64,
        buyer: Address,
    ) -> Result<Contribution, Error> {
        let key = DataKey::Contribution(id, buyer);
        let contribution: Contribution = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NotFound)?;
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        Ok(contribution)
    }

    pub fn get_buyer_at(env: Env, id: u64, index: u32) -> Result<Address, Error> {
        let campaign = Self::load(&env, id)?;
        if index >= campaign.buyer_count {
            return Err(Error::NotFound);
        }
        let key = DataKey::BuyerAt(id, index);
        let buyer: Address = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NotFound)?;
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        Ok(buyer)
    }
}

impl VaviaPreorder {
    // Product money only. Shipping is a pass-through held for
    // delivery, never part of the raise the target measures.
    fn product_raised(campaign: &Campaign) -> i128 {
        campaign.total_raised - campaign.shipping_total
    }

    fn eligible_total(env: &Env, id: u64, campaign: &Campaign) -> i128 {
        let mut total: i128 = 0;
        for index in 0..campaign.buyer_count {
            let Some(buyer) = env
                .storage()
                .persistent()
                .get::<DataKey, Address>(&DataKey::BuyerAt(id, index))
            else {
                continue;
            };
            if let Some(contribution) = env
                .storage()
                .persistent()
                .get::<DataKey, Contribution>(&DataKey::Contribution(id, buyer))
            {
                if contribution.qty > 0 && !contribution.cancelled && !contribution.confirmed {
                    total += contribution.amount;
                }
            }
        }
        total
    }

    fn target_met(campaign: &Campaign) -> bool {
        campaign.total_units >= campaign.min_units
            && Self::product_raised(campaign) >= campaign.min_raised
    }

    fn zero_qtys(env: &Env, len: u32) -> Vec<u32> {
        let mut qtys = vec![env];
        for _ in 0..len {
            qtys.push_back(0);
        }
        qtys
    }

    fn load(env: &Env, id: u64) -> Result<Campaign, Error> {
        let key = DataKey::Campaign(id);
        let campaign: Campaign = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NotFound)?;
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND);
        Ok(campaign)
    }

    fn save(env: &Env, id: u64, campaign: &Campaign) {
        let key = DataKey::Campaign(id);
        env.storage().persistent().set(&key, campaign);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND);
    }

    // Balance-delta check: a short-changing token reverts the payout.
    fn pay(env: &Env, to: &Address, amount: i128) -> Result<(), Error> {
        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        let token = token::Client::new(env, &token_addr);
        let before = token.balance(to);
        token.transfer(&env.current_contract_address(), to, &amount);
        if token.balance(to) - before != amount {
            return Err(Error::TransferMismatch);
        }
        Ok(())
    }

    // Split so a large amount cannot overflow.
    fn bps_of(amount: i128, bps: u32) -> i128 {
        let bps = bps as i128;
        amount / 10_000 * bps + amount % 10_000 * bps / 10_000
    }

    fn release_final_inner(
        env: &Env,
        id: u64,
        campaign: &mut Campaign,
    ) -> Result<i128, Error> {
        let amount = campaign.remaining_locked;
        campaign.remaining_locked = 0;
        campaign.final_paid = amount;
        campaign.status = Status::Completed;
        let seller = campaign.seller.clone();
        Self::save(env, id, campaign);
        if amount > 0 {
            Self::pay(env, &seller, amount)?;
        }
        FinalReleased { id, amount }.publish(env);
        Ok(amount)
    }

}

mod test;
