#![no_std]
//! Vavia group preorder escrow on Stellar (Soroban).
//!
//! Buyers fund a real product together, choosing priced variants
//! (size, colour, bundle) with per-variant caps. Their money is
//! locked in this contract, never sent straight to the seller. The
//! soft cap is units and raise together; if either is missed by the
//! deadline, every buyer reclaims 100 percent and the Vavia fee is
//! zero. If the soft cap is met, production release pays a staged
//! share of the net amount to the locked supplier when one is named,
//! else the seller, plus a 2.5 percent success fee to the fee
//! recipient. The remainder stays locked until shipment is marked
//! and buyers confirm receipt, or the review window expires. A
//! dispute freezes only the remaining locked funds for the arbiter
//! named before anyone contributed. Delivery surveys, production
//! updates, and tracking numbers stay private off-chain; only their
//! hashes are committed here. The campaign price is the locked
//! product price; delivery cost is outside this contract or
//! included in the seller's price, and shipment tracking is a
//! fulfillment status only, never a shipping-fund model. Vavia is
//! a group preorder escrow rail and seller campaign tool, not a
//! marketplace: no public catalog, product search, seller ranking,
//! cross-seller cart, or promise to find buyers; sellers bring
//! their own buyers through their campaign link. There is no
//! admin: no function can move buyer funds, edit terms, or pause
//! a campaign.
//!
//! Honest limits: this contract does not guarantee product quality,
//! production, or shipping. Production funds already released cannot
//! be clawed back by the contract. Campaign terms are immutable once
//! created; there is no admin and no function that edits them. The
//! seller, arbiter, and fee recipient must be different addresses and
//! cannot buy their own campaign, but one person can still control
//! other wallets, so a seller can fake part of the target with alt
//! wallets and the named arbiter must be trusted to split a disputed
//! remainder honestly (the arbiter timeout only bounds silence).
//! Refunds and dispute shares are pull claims: each buyer signs and
//! pays the network fee for their own claim transaction. Only a
//! standard SAC-like token is supported; fee-on-transfer, rebasing,
//! pausable, or blacklist tokens are not, and balance-delta checks
//! revert a payout such a token would short-change, which can leave
//! funds locked with no rescue path. Storage rent is real: every
//! interaction guarantees the contract instance and code stay live
//! past the longest bounded wait (see the TTL constants), an
//! operator should top the instance TTL up periodically, and a
//! contract left idle with no live campaign can archive until
//! someone restores it; archival never moves the locked funds.
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, vec, Address,
    BytesN, Env, Vec,
};

pub const FEE_BPS: u32 = 250; // 2.5 percent, successful campaigns only
// Staged release is the product promise, so the production share is
// bounded: at least 10 percent of the net can fund production, and at
// least 30 percent of the net always stays locked until delivery,
// review expiry, dispute, or a timeout path.
pub const MIN_PRODUCTION_BPS: u32 = 1_000;
pub const MAX_PRODUCTION_BPS: u32 = 7_000;
// Storage TTL, sized against the longest silent gap between two
// interactions, because an archived instance or code entry blocks
// every rescue path (ship timeout, dispute timeout, pull claims)
// until someone restores it. At the nominal 17,280 ledgers per day:
//   create/contribute -> production release or buyer dispute:
//     deadline up to 45 days + 7 day release window = 52 days
//   production release -> shipment or ship timeout: 45 days
//   shipment -> final release: review up to 14 days
//   dispute -> arbiter resolve or timeout: 30 days
//   resolution/failure -> pull claims: no contract bound, so the
//     guarantee below is also the minimum claim window.
// extend_ttl(threshold, extend) only fires when the remaining TTL
// is below threshold, so threshold is the guaranteed remaining TTL
// after any interaction. The instance threshold of 1,100,000
// ledgers (about 63.7 days nominal) exceeds the 52 day worst gap
// with margin for ledgers closing faster than 5 seconds, and every
// load/save re-checks it, so a live campaign cannot archive before
// its next rescue path matures. Extending the instance also rents
// the contract code entry, measured on testnet at roughly 35 XLM
// per 1,000,000 ledgers for instance plus code at the current
// wasm size (about 0.6 XLM per day of life; the evidence file
// records the actual deploy and keeper fees): the deployer pays
// the initial extension to 1,200,000 ledgers, an operator keeper
// should top the instance up with the CLI extend-ttl command
// before it decays to the threshold, and if nobody does, the
// first interaction after that pays the roughly 100,000-ledger
// top-up (about 3.5 XLM testnet)
// as rent. That lump is rent for elapsed time, not a fee to Vavia.
// Persistent campaign/contribution entries extend to 2,900,000
// ledgers (about 168 days nominal, below the network maximum entry
// TTL of 3,110,400), covering the longest bounded lifecycle
// (45 + 7 + 45 + 14 + 30 = 141 days) plus a claim window. A buyer
// inactive beyond that can still face archival on a pull claim;
// the CLI restore command is the backstop, and an idle contract
// with no live campaign can archive and be restored the same way.
const TTL_THRESHOLD: u32 = 1_300_000;
const TTL_EXTEND: u32 = 2_900_000;
const INSTANCE_TTL_THRESHOLD: u32 = 1_100_000;
const INSTANCE_TTL_EXTEND: u32 = 1_200_000;
const MAX_DEADLINE_SECS: u64 = 45 * 24 * 3600;
const MIN_REVIEW_SECS: u64 = 24 * 3600;
const MAX_REVIEW_SECS: u64 = 14 * 24 * 3600;
const MIN_SHIP_SECS: u64 = 24 * 3600;
const MAX_SHIP_SECS: u64 = 45 * 24 * 3600;
/// Seller must release production within this window after the
/// deadline; after it, only the buyer dispute path remains.
const PRODUCTION_RELEASE_WINDOW_SECS: u64 = 7 * 24 * 3600;
/// Arbiter silence bound: after this, the frozen remainder becomes a
/// buyer pool claimed pro-rata and a late resolve is rejected.
const ARBITER_TIMEOUT_SECS: u64 = 30 * 24 * 3600;
const MAX_UNITS: u32 = 1_000_000;
const MAX_VARIANTS: u32 = 8;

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
    /// Optional production payee locked at creation. When set, the
    /// production release pays the supplier directly instead of the
    /// seller; the final remainder still pays the seller.
    pub supplier: Option<Address>,
    /// Soft cap: both must be met by the deadline or every buyer
    /// refunds in full. Units alone can underfund production when
    /// variants have different prices, so the raise is capped too.
    pub min_units: u32,
    pub min_raised: i128,
    /// Hard cap: total units, and total raise when max_raised > 0.
    pub max_units: u32,
    pub max_raised: i128,
    /// 1 to 8 variants (size, colour, bundle), each with its own
    /// price and unit cap, locked at creation.
    pub variants: Vec<Variant>,
    pub deadline: u64,
    /// Seller production share of the net (after fee) amount, bps.
    pub production_bps: u32,
    pub review_secs: u64,
    /// Seller-chosen shipment window after production release. If it
    /// passes without shipment, the locked remainder becomes a buyer
    /// pool claimed pro-rata.
    pub ship_secs: u64,
    pub terms_hash: BytesN<32>,
    pub total_units: u32,
    pub total_raised: i128,
    /// Funds still locked for the final stage / dispute. Zero until
    /// production release; then net minus production share.
    pub remaining_locked: i128,
    pub fee_paid: i128,
    pub production_paid: i128,
    pub final_paid: i128,
    pub refunded_total: i128,
    pub confirmed_units: u32,
    pub shipment_hash: Option<BytesN<32>>,
    pub shipped_at: u64,
    /// Zero until production release; also marks whether the success
    /// fee has been settled, for dispute resolves before production.
    pub production_released_at: u64,
    pub disputed_by: Option<Address>,
    pub disputed_at: u64,
    /// Buyer pool set by resolve_dispute, claimed pro-rata by qty.
    pub dispute_buyer_pool: i128,
    pub dispute_seller_paid: i128,
    /// Distinct buyers ever listed, for order export enumeration.
    pub buyer_count: u32,
    pub last_update_hash: Option<BytesN<32>>,
    pub last_update_at: u64,
    pub update_count: u32,
    pub status: Status,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Variant {
    /// Price per unit in token base units (stroops for XLM SAC).
    pub price: i128,
    pub max_units: u32,
    pub sold_units: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Contribution {
    pub buyer: Address,
    pub qty: u32,
    pub amount: i128,
    /// Quantity per variant index, same length as campaign variants.
    pub variant_qtys: Vec<u32>,
    /// Private delivery survey commitment: the address and contact
    /// details stay off-chain with the seller, only this hash is
    /// public, so a buyer can prove what they submitted.
    pub survey_hash: Option<BytesN<32>>,
    pub survey_at: u64,
    /// Private per-buyer tracking commitment: courier and tracking
    /// number stay off-chain and are shown only to that buyer; the
    /// chain holds only this salted hash and the shipped status.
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
    /// The official Vavia fee recipient is locked at deployment.
    /// A seller can never point the 2.5 percent fee at their own
    /// alt wallet: create_campaign does not accept a fee recipient.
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

    /// Open a campaign with immutable terms: soft cap in units and
    /// raise, hard cap in units and optionally raise, 1 to 8 priced
    /// variants with per-variant caps, an optional supplier who
    /// receives the production release directly, and the arbiter
    /// named before anyone contributes. Nothing here can be edited
    /// later; there is no admin function at all.
    #[allow(clippy::too_many_arguments)]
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
            // Total raise must fit i128 with headroom for bps math.
            variant
                .price
                .checked_mul(max_units as i128)
                .ok_or(Error::Overflow)?;
            clean_variants.push_back(Variant {
                price: variant.price,
                max_units: variant.max_units,
                sold_units: 0,
            });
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
            variants: clean_variants,
            deadline,
            production_bps,
            review_secs,
            ship_secs,
            terms_hash,
            total_units: 0,
            total_raised: 0,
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

    pub fn contribute(
        env: Env,
        buyer: Address,
        id: u64,
        variant_id: u32,
        qty: u32,
    ) -> Result<i128, Error> {
        buyer.require_auth();
        let mut campaign = Self::load(&env, id)?;
        if campaign.status != Status::Open {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() > campaign.deadline {
            return Err(Error::TooLate);
        }
        if qty == 0 {
            return Err(Error::InvalidUnits);
        }
        if buyer == campaign.seller
            || buyer == campaign.arbiter
            || buyer == campaign.fee_recipient
            || campaign.supplier.as_ref() == Some(&buyer)
        {
            return Err(Error::PartyCannotBuy);
        }
        let mut variant = campaign
            .variants
            .get(variant_id)
            .ok_or(Error::InvalidVariant)?;
        if variant.sold_units.checked_add(qty).ok_or(Error::Overflow)? > variant.max_units {
            return Err(Error::VariantCapReached);
        }
        let new_total = campaign
            .total_units
            .checked_add(qty)
            .ok_or(Error::Overflow)?;
        if new_total > campaign.max_units {
            return Err(Error::ExceedsMax);
        }
        let amount = variant
            .price
            .checked_mul(qty as i128)
            .ok_or(Error::Overflow)?;
        let new_raised = campaign
            .total_raised
            .checked_add(amount)
            .ok_or(Error::Overflow)?;
        if campaign.max_raised > 0 && new_raised > campaign.max_raised {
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
                variant_qtys: Self::zero_qtys(&env, campaign.variants.len()),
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
            // A cancelled buyer may join again as a fresh order.
            contribution.cancelled = false;
            contribution.refunded = false;
            contribution.confirmed = false;
            contribution.dispute_claimed = false;
            contribution.survey_hash = None;
            contribution.survey_at = 0;
            contribution.shipment_hash = None;
            contribution.shipment_at = 0;
        }
        if contribution.variant_qtys.len() != campaign.variants.len() {
            contribution.variant_qtys = Self::zero_qtys(&env, campaign.variants.len());
        }
        let variant_qty = contribution.variant_qtys.get(variant_id).unwrap_or(0);
        contribution
            .variant_qtys
            .set(variant_id, variant_qty.checked_add(qty).ok_or(Error::Overflow)?);
        contribution.qty = contribution.qty.checked_add(qty).ok_or(Error::Overflow)?;
        contribution.amount = contribution
            .amount
            .checked_add(amount)
            .ok_or(Error::Overflow)?;
        if !contribution.listed {
            contribution.listed = true;
            let buyer_key = DataKey::BuyerAt(id, campaign.buyer_count);
            env.storage().persistent().set(&buyer_key, &buyer);
            env.storage()
                .persistent()
                .extend_ttl(&buyer_key, TTL_THRESHOLD, TTL_EXTEND);
            campaign.buyer_count += 1;
        }
        variant.sold_units += qty;
        campaign.variants.set(variant_id, variant);
        campaign.total_units = new_total;
        campaign.total_raised = new_raised;

        // Effects before interaction; a failed or short transfer
        // reverts the whole transaction, so state never diverges.
        env.storage().persistent().set(&key, &contribution);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        Self::save(&env, id, &campaign);

        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        let token = token::Client::new(&env, &token_addr);
        let contract_addr = env.current_contract_address();
        let before = token.balance(&contract_addr);
        token.transfer(&buyer, &contract_addr, &amount);
        if token.balance(&contract_addr) - before != amount {
            return Err(Error::TransferMismatch);
        }
        Contributed {
            id,
            variant_id,
            qty,
            total_units: new_total,
        }
        .publish(&env);
        Ok(amount)
    }

    /// Buyer cancels their whole contribution for a full refund,
    /// only while the campaign is Open, before the deadline, and
    /// before the soft cap is reached. Once the soft cap is met the
    /// order is locked, so progress cannot be played after the
    /// production decision is made.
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
        campaign.total_raised -= amount;
        campaign.refunded_total += amount;
        contribution.qty = 0;
        contribution.amount = 0;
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

    /// Seller cancels before the soft cap is reached; every buyer
    /// then claims a full refund. After the soft cap the seller is
    /// committed and this is rejected.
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

    /// Buyer commits their private delivery survey (address and
    /// contact stay off-chain) once the soft cap is met, and may
    /// update it until shipment locks fulfillment.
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

    /// Seller or supplier posts a production update commitment.
    /// The text and photos stay off-chain; the hash and time make
    /// the update history tamper-evident.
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

    /// Seller or supplier commits one buyer's tracking hash. The
    /// courier and tracking number stay off-chain and are shown
    /// only to that buyer; exports and dashboards expose at most a
    /// shipped count, never every buyer's tracking commitment.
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

    /// Permissionless marker once the deadline passed below target.
    /// Refunds work with or without it; it only locks the state label.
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

    /// Full 100 percent refund for one buyer of a failed campaign,
    /// or of a campaign the seller cancelled before the soft cap.
    /// Every buyer claims their own; no fee is taken.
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

    /// After the deadline with the soft cap met, and within 7 days
    /// after it: 2.5 percent fee to the fee recipient, production
    /// share of the net to the supplier when one is locked in, else
    /// the seller, and the rest stays locked. Only the seller can
    /// trigger it. A seller who misses the window leaves buyers the
    /// dispute path over the whole raise.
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
        let fee = Self::bps_of(campaign.total_raised, FEE_BPS);
        let net = campaign.total_raised - fee;
        let production = Self::bps_of(net, campaign.production_bps);
        let remaining = net - production;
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

    /// Seller or locked supplier marks shipment with the tracking
    /// commitment hash; the tracking number itself stays private
    /// to each buyer off-chain.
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

    /// Permissionless: the seller-chosen shipment window passed with
    /// no shipment marked. The locked remainder becomes a buyer pool
    /// claimed pro-rata by qty; production funds already released
    /// cannot be clawed back. A seller who shipped but never marked
    /// it on-chain loses the remainder, so marking is part of the
    /// terms buyers saw.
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
        campaign.remaining_locked = 0;
        campaign.dispute_buyer_pool = buyer_pool;
        campaign.dispute_seller_paid = 0;
        campaign.status = Status::Resolved;
        Self::save(&env, id, &campaign);
        ShipTimedOut { id, buyer_pool }.publish(&env);
        Ok(buyer_pool)
    }

    /// A buyer confirms receipt. When every contributed unit is
    /// confirmed, the remaining locked funds release to the seller.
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

    /// Permissionless final release once the review window after
    /// shipment has expired and no dispute froze the remainder.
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

    /// A contributing buyer freezes the remaining locked funds, or
    /// the seller does after production release or shipment. The
    /// seller cannot dispute an Open campaign: that would let the
    /// seller freeze the whole raise and route it through the
    /// arbiter instead of the staged release and its fee. A buyer
    /// can dispute Open only after the seller's whole 7 day
    /// production release window has passed with the target met
    /// and production never released, so one buyer cannot pre-empt
    /// the staged release the moment the deadline passes. After
    /// that window the seller is silent by definition and the
    /// whole raise is frozen for the arbiter.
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
        match campaign.status {
            Status::Production | Status::Shipped => {}
            Status::Open => {
                if is_seller {
                    return Err(Error::SellerCannotDispute);
                }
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

    /// Arbiter splits the frozen remainder: seller_bps of it is the
    /// seller share, the rest becomes a buyer pool claimed pro-rata
    /// by qty. If production never released, the 2.5 percent success
    /// fee is cut from the seller share before paying it, so routing
    /// a successful campaign through dispute cannot bypass the fee.
    /// Returns the net amount paid to the seller. Once the arbiter
    /// timeout has matured, only the timeout path settles.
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
        let seller_gross = Self::bps_of(remaining, seller_bps);
        let fee = if campaign.production_released_at == 0 {
            Self::bps_of(seller_gross, FEE_BPS)
        } else {
            0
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

    /// Permissionless arbiter timeout: 30 days after the dispute
    /// with no resolve, the whole frozen remainder becomes a buyer
    /// pool claimed pro-rata by qty. The seller gets none of the
    /// remainder and no fee is cut from money returning to buyers.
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

    /// One buyer's pro-rata share of the dispute buyer pool. Buyers
    /// who already confirmed receipt still share pro-rata; confirming
    /// is not treated as waiving a dispute share.
    /// Integer division can leave dust below one base unit per buyer
    /// locked; it is never redirected to the seller or arbiter.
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
        if contribution.dispute_claimed {
            return Err(Error::AlreadyClaimed);
        }
        // Pro-rata by money paid, not units: variants have different
        // prices, so a per-unit split would let cheap-variant buyers
        // take from expensive-variant buyers. total_raised excludes
        // cancelled contributions.
        let share = campaign.dispute_buyer_pool / campaign.total_raised
            * contribution.amount
            + campaign.dispute_buyer_pool % campaign.total_raised
                * contribution.amount
                / campaign.total_raised;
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

    /// Buyer address by listing index, for order export and the
    /// seller dashboard. Addresses and amounts are public on
    /// Stellar; delivery details never are.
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
    /// Soft cap is units and raise together.
    fn target_met(campaign: &Campaign) -> bool {
        campaign.total_units >= campaign.min_units
            && campaign.total_raised >= campaign.min_raised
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

    /// Pay and verify the recipient balance rose by exactly amount,
    /// mirroring the contribution-side delta check. A token that
    /// short-changes the recipient reverts the whole transaction.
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

    /// amount * bps / 10_000, split so a large amount cannot overflow.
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
