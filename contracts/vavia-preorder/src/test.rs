#![cfg(test)]
extern crate std;
use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    vec,
    token::{Client as TokenClient, StellarAssetClient},
    Address, BytesN, Env,
};

struct Fixture<'a> {
    env: Env,
    client: VaviaPreorderClient<'a>,
    token: TokenClient<'a>,
    seller: Address,
    arbiter: Address,
    fee: Address,
    supplier: Address,
    buyers: [Address; 3],
}

// price 1_000_000 stroops (0.1 XLM), min 3, max 5, deadline 2000,
// production 60 percent of net, review 1 day, ship window 7 days.
// Start t=1000.
fn setup<'a>() -> Fixture<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let token = TokenClient::new(&env, &sac.address());
    let fee = Address::generate(&env);
    let contract_id = env.register(VaviaPreorder, (sac.address(), fee.clone()));
    let client = VaviaPreorderClient::new(&env, &contract_id);
    let seller = Address::generate(&env);
    let arbiter = Address::generate(&env);
    let supplier = Address::generate(&env);
    let buyers = [
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    ];
    for b in &buyers {
        StellarAssetClient::new(&env, &sac.address()).mint(b, &10_000_000);
    }
    Fixture {
        env,
        client,
        token,
        seller,
        arbiter,
        fee,
        supplier,
        buyers,
    }
}

fn hash(env: &Env, b: u8) -> BytesN<32> {
    BytesN::from_array(env, &[b; 32])
}

fn variant(env: &Env, price: i128, max_units: u32) -> Variant {
    Variant {
        price,
        max_units,
        sold_units: 0,
    }
}

fn try_create(
    f: &Fixture,
    deadline: u64,
    production_bps: u32,
    review_secs: u64,
    ship_secs: u64,
) -> bool {
    f.client
        .try_create_campaign(
            &f.seller,
            &f.arbiter,
            &None,
            &vec![&f.env, variant(&f.env, 1_000_000, 5)],
            &3,
            &3_000_000,
            &5,
            &0,
            &deadline,
            &production_bps,
            &review_secs,
            &ship_secs,
            &hash(&f.env, 1),
        )
        .is_ok()
}

fn create(f: &Fixture) -> u64 {
    f.client.create_campaign(
        &f.seller,
        &f.arbiter,
        &None,
        &vec![&f.env, variant(&f.env, 1_000_000, 5)],
        &3,
        &3_000_000,
        &5,
        &0,
        &2_000,
        &6_000,
        &86_400,
        &604_800,
        &hash(&f.env, 1),
    )
}

#[test]
fn failed_campaign_refunds_every_buyer_in_full_no_fee() {
    let f = setup();
    let id = create(&f);
    f.client.contribute(&f.buyers[0], &id, &0, &1);
    f.client.contribute(&f.buyers[1], &id, &0, &1);
    assert_eq!(f.token.balance(&f.client.address), 2_000_000);
    // Too early, and production release impossible below target.
    assert!(f.client.try_claim_refund(&f.buyers[0], &id).is_err());
    f.env.ledger().set_timestamp(2_001);
    assert!(f.client.try_release_production(&f.seller, &id).is_err());
    // Late contribution rejected.
    assert!(f.client.try_contribute(&f.buyers[2], &id, &0, &1).is_err());
    f.client.finalize_failed(&id);
    assert_eq!(f.client.get_campaign(&id).status, Status::Failed);
    let before0 = f.token.balance(&f.buyers[0]);
    assert_eq!(f.client.claim_refund(&f.buyers[0], &id), 1_000_000);
    assert_eq!(f.token.balance(&f.buyers[0]), before0 + 1_000_000);
    // Double refund rejected; non-buyer rejected.
    assert!(f.client.try_claim_refund(&f.buyers[0], &id).is_err());
    assert!(f.client.try_claim_refund(&f.buyers[2], &id).is_err());
    assert_eq!(f.client.claim_refund(&f.buyers[1], &id), 1_000_000);
    assert_eq!(f.token.balance(&f.client.address), 0);
    assert_eq!(f.token.balance(&f.fee), 0);
    assert_eq!(f.token.balance(&f.seller), 0);
    let c = f.client.get_campaign(&id);
    assert_eq!(c.refunded_total, 2_000_000);
    assert_eq!(c.fee_paid, 0);
}

#[test]
fn successful_campaign_staged_release_fee_and_confirm_final() {
    let f = setup();
    let id = create(&f);
    f.client.contribute(&f.buyers[0], &id, &0, &2);
    f.client.contribute(&f.buyers[1], &id, &0, &1);
    f.client.contribute(&f.buyers[2], &id, &0, &1);
    // Over max rejected (4 + 2 > 5), seller/arbiter/fee cannot buy.
    assert!(f.client.try_contribute(&f.buyers[0], &id, &0, &2).is_err());
    assert!(f.client.try_contribute(&f.seller, &id, &0, &1).is_err());
    assert!(f.client.try_contribute(&f.arbiter, &id, &0, &1).is_err());
    // Production before deadline rejected; refund when target met rejected later.
    assert!(f.client.try_release_production(&f.seller, &id).is_err());
    f.env.ledger().set_timestamp(2_001);
    assert!(f.client.try_claim_refund(&f.buyers[0], &id).is_err());
    assert!(f.client.try_finalize_failed(&id).is_err());
    // Non-seller production release rejected.
    assert!(f
        .client
        .try_release_production(&f.buyers[0], &id)
        .is_err());
    // total 4_000_000; fee 2.5% = 100_000; net 3_900_000;
    // production 60% of net = 2_340_000; remaining 1_560_000.
    assert_eq!(f.client.release_production(&f.seller, &id), 2_340_000);
    assert_eq!(f.token.balance(&f.fee), 100_000);
    assert_eq!(f.token.balance(&f.seller), 2_340_000);
    assert_eq!(f.token.balance(&f.client.address), 1_560_000);
    // Double production release rejected.
    assert!(f.client.try_release_production(&f.seller, &id).is_err());
    // Ship only by seller, nonzero hash.
    assert!(f
        .client
        .try_mark_shipped(&f.buyers[0], &id, &hash(&f.env, 2))
        .is_err());
    assert!(f
        .client
        .try_mark_shipped(&f.seller, &id, &hash(&f.env, 0))
        .is_err());
    f.client.mark_shipped(&f.seller, &id, &hash(&f.env, 2));
    // Final release before review window rejected.
    assert!(f.client.try_release_final(&id).is_err());
    // Confirmations: partial keeps locked, double confirm rejected,
    // last unit releases the remainder.
    f.client.confirm_received(&f.buyers[0], &id);
    assert!(f.client.try_confirm_received(&f.buyers[0], &id).is_err());
    assert_eq!(f.token.balance(&f.client.address), 1_560_000);
    f.client.confirm_received(&f.buyers[1], &id);
    f.client.confirm_received(&f.buyers[2], &id);
    assert_eq!(f.token.balance(&f.seller), 2_340_000 + 1_560_000);
    assert_eq!(f.token.balance(&f.client.address), 0);
    let c = f.client.get_campaign(&id);
    assert_eq!(c.status, Status::Completed);
    assert_eq!(c.fee_paid + c.production_paid + c.final_paid, c.total_raised);
}

#[test]
fn review_window_expiry_releases_final_without_confirms() {
    let f = setup();
    let id = create(&f);
    for b in &f.buyers {
        f.client.contribute(b, &id, &0, &1);
    }
    f.env.ledger().set_timestamp(2_001);
    f.client.release_production(&f.seller, &id);
    f.client.mark_shipped(&f.seller, &id, &hash(&f.env, 3));
    f.env.ledger().set_timestamp(2_001 + 86_400);
    // total 3_000_000 fee 75_000 net 2_925_000 production 1_755_000
    // remaining 1_170_000
    assert_eq!(f.client.release_final(&id), 1_170_000);
    assert!(f.client.try_release_final(&id).is_err());
    assert_eq!(f.token.balance(&f.client.address), 0);
}

#[test]
fn dispute_freezes_remainder_arbiter_splits_buyers_claim() {
    let f = setup();
    let id = create(&f);
    f.client.contribute(&f.buyers[0], &id, &0, &2);
    f.client.contribute(&f.buyers[1], &id, &0, &2);
    f.env.ledger().set_timestamp(2_001);
    f.client.release_production(&f.seller, &id);
    f.client.mark_shipped(&f.seller, &id, &hash(&f.env, 4));
    // Stranger cannot dispute; buyer can.
    assert!(f.client.try_dispute(&f.buyers[2], &id).is_err());
    f.client.dispute(&f.buyers[0], &id);
    // Frozen: confirm and final release both rejected even after review.
    assert!(f.client.try_confirm_received(&f.buyers[1], &id).is_err());
    f.env.ledger().set_timestamp(2_001 + 86_400 + 1);
    assert!(f.client.try_release_final(&id).is_err());
    // Only arbiter resolves, bps bounded.
    assert!(f
        .client
        .try_resolve_dispute(&f.seller, &id, &5_000)
        .is_err());
    assert!(f
        .client
        .try_resolve_dispute(&f.arbiter, &id, &10_001)
        .is_err());
    // remaining 1_560_000; seller 25% = 390_000; buyer pool 1_170_000,
    // each buyer 2 of 4 units = 585_000.
    let seller_before = f.token.balance(&f.seller);
    assert_eq!(f.client.resolve_dispute(&f.arbiter, &id, &2_500), 390_000);
    assert_eq!(f.token.balance(&f.seller), seller_before + 390_000);
    assert_eq!(f.client.claim_dispute_share(&f.buyers[0], &id), 585_000);
    assert!(f
        .client
        .try_claim_dispute_share(&f.buyers[0], &id)
        .is_err());
    assert_eq!(f.client.claim_dispute_share(&f.buyers[1], &id), 585_000);
    assert_eq!(f.token.balance(&f.client.address), 0);
    // Fee was settled at production release; resolve cuts no second fee.
    assert_eq!(f.token.balance(&f.fee), 100_000);
    assert_eq!(f.client.get_campaign(&id).fee_paid, 100_000);
}

#[test]
fn seller_silence_after_target_dispute_freezes_full_raise() {
    let f = setup();
    let id = create(&f);
    for b in &f.buyers {
        f.client.contribute(b, &id, &0, &1);
    }
    // Dispute too early while open before deadline, and still too
    // early inside the seller's 7 day production release window.
    assert!(f.client.try_dispute(&f.buyers[0], &id).is_err());
    f.env.ledger().set_timestamp(2_001);
    assert!(f.client.try_dispute(&f.buyers[0], &id).is_err());
    // Seller silent past the whole window: dispute freezes the raise.
    f.env.ledger().set_timestamp(2_000 + 7 * 86_400 + 1);
    f.client.dispute(&f.buyers[0], &id);
    let c = f.client.get_campaign(&id);
    assert_eq!(c.remaining_locked, 3_000_000);
    // Arbiter refunds buyers in full (seller_bps 0).
    assert_eq!(f.client.resolve_dispute(&f.arbiter, &id, &0), 0);
    for b in &f.buyers {
        assert_eq!(f.client.claim_dispute_share(b, &id), 1_000_000);
    }
    assert_eq!(f.token.balance(&f.client.address), 0);
    assert_eq!(f.token.balance(&f.fee), 0);
}

#[test]
fn cancel_before_soft_cap_and_create_validation() {
    let f = setup();
    let id = create(&f);
    assert!(f.client.try_cancel_campaign(&f.buyers[0], &id).is_err());
    f.client.cancel_campaign(&f.seller, &id);
    assert!(f.client.try_contribute(&f.buyers[0], &id, &0, &1).is_err());

    // Seller cancel with contributions before the soft cap: buyers
    // claim full refunds immediately, no deadline wait.
    let id2 = create(&f);
    f.client.contribute(&f.buyers[0], &id2, &0, &1);
    f.client.cancel_campaign(&f.seller, &id2);
    assert_eq!(f.client.get_campaign(&id2).status, Status::Cancelled);
    assert_eq!(f.client.claim_refund(&f.buyers[0], &id2), 1_000_000);
    assert_eq!(f.token.balance(&f.client.address), 0);

    // After the soft cap the seller is committed.
    let id3 = create(&f);
    for b in &f.buyers {
        f.client.contribute(b, &id3, &0, &1);
    }
    assert!(f.client.try_cancel_campaign(&f.seller, &id3).is_err());

    // Invalid creates.
    let h = hash(&f.env, 1);
    let v = vec![&f.env, variant(&f.env, 1_000_000, 5)];
    // Same party twice, supplier equal to seller.
    assert!(f.client.try_create_campaign(&f.seller, &f.seller, &None, &v, &3, &3_000_000, &5, &0, &2_000, &5_000, &86_400, &604_800, &h).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &Some(f.seller.clone()), &v, &3, &3_000_000, &5, &0, &2_000, &5_000, &86_400, &604_800, &h).is_err());
    // Zero variant price, empty variants, zero variant cap.
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &vec![&f.env, variant(&f.env, 0, 5)], &3, &3_000_000, &5, &0, &2_000, &5_000, &86_400, &604_800, &h).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &vec![&f.env], &3, &3_000_000, &5, &0, &2_000, &5_000, &86_400, &604_800, &h).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &vec![&f.env, variant(&f.env, 1_000_000, 0)], &3, &3_000_000, &5, &0, &2_000, &5_000, &86_400, &604_800, &h).is_err());
    // Soft cap raise zero, hard cap raise below soft cap.
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &v, &3, &0, &5, &0, &2_000, &5_000, &86_400, &604_800, &h).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &v, &3, &3_000_000, &5, &2_000_000, &2_000, &5_000, &86_400, &604_800, &h).is_err());
    // Max below min, past deadline, production share over bound, zero hash.
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &v, &5, &3_000_000, &3, &0, &2_000, &5_000, &86_400, &604_800, &h).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &v, &3, &3_000_000, &5, &0, &999, &5_000, &86_400, &604_800, &h).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &v, &3, &3_000_000, &5, &0, &2_000, &10_001, &86_400, &604_800, &h).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &v, &3, &3_000_000, &5, &0, &2_000, &5_000, &86_400, &604_800, &hash(&f.env, 0)).is_err());
}

#[test]
fn terms_immutable_and_contribution_recorded() {
    let f = setup();
    let id = create(&f);
    let before = f.client.get_campaign(&id);
    f.client.contribute(&f.buyers[0], &id, &0, &2);
    f.client.contribute(&f.buyers[0], &id, &0, &1);
    let after = f.client.get_campaign(&id);
    assert_eq!(before.seller, after.seller);
    assert_eq!(before.arbiter, after.arbiter);
    assert_eq!(before.fee_recipient, after.fee_recipient);
    assert_eq!(before.variants.get(0).unwrap().price, after.variants.get(0).unwrap().price);
    assert_eq!(before.min_raised, after.min_raised);
    assert_eq!(before.supplier, after.supplier);
    assert_eq!(before.min_units, after.min_units);
    assert_eq!(before.max_units, after.max_units);
    assert_eq!(before.deadline, after.deadline);
    assert_eq!(before.production_bps, after.production_bps);
    assert_eq!(before.terms_hash, after.terms_hash);
    let contrib = f.client.get_contribution(&id, &f.buyers[0]);
    assert_eq!(contrib.qty, 3);
    assert_eq!(contrib.amount, 3_000_000);
    assert!(f
        .client
        .try_get_contribution(&id, &f.buyers[1])
        .is_err());
    assert!(f.client.try_get_campaign(&999).is_err());
}

#[test]
fn create_bounds_production_review_ship_deadline() {
    let f = setup(); // t = 1000
    let day = 86_400u64;
    // Production share: 10 to 70 percent of net, both ends allowed.
    assert!(!try_create(&f, 2_000, 0, day, 7 * day));
    assert!(!try_create(&f, 2_000, 999, day, 7 * day));
    assert!(try_create(&f, 2_000, 1_000, day, 7 * day));
    assert!(try_create(&f, 2_000, 7_000, day, 7 * day));
    assert!(!try_create(&f, 2_000, 7_001, day, 7 * day));
    assert!(!try_create(&f, 2_000, 10_000, day, 7 * day));
    // Review window: at least one day, at most fourteen.
    assert!(!try_create(&f, 2_000, 6_000, 1, 7 * day));
    assert!(!try_create(&f, 2_000, 6_000, day - 1, 7 * day));
    assert!(try_create(&f, 2_000, 6_000, 14 * day, 7 * day));
    assert!(!try_create(&f, 2_000, 6_000, 14 * day + 1, 7 * day));
    // Ship window: at least one day, at most forty-five.
    assert!(!try_create(&f, 2_000, 6_000, day, day - 1));
    assert!(try_create(&f, 2_000, 6_000, day, 45 * day));
    assert!(!try_create(&f, 2_000, 6_000, day, 45 * day + 1));
    // Deadline: at most forty-five days out, aligned with the TTL bound.
    assert!(try_create(&f, 1_000 + 45 * day, 6_000, day, 7 * day));
    assert!(!try_create(&f, 1_000 + 45 * day + 1, 6_000, day, 7 * day));
    assert!(!try_create(&f, 1_000 + 180 * day, 6_000, day, 7 * day));
}

#[test]
fn seller_cannot_dispute_open_and_resolve_pre_production_cuts_fee() {
    let f = setup();
    let id = create(&f);
    for b in &f.buyers {
        f.client.contribute(b, &id, &0, &1);
    }
    f.env.ledger().set_timestamp(2_001);
    // Seller dispute on Open is the fee-bypass route; rejected.
    // Buyer dispute inside the release window is also rejected.
    assert!(f.client.try_dispute(&f.seller, &id).is_err());
    assert!(f.client.try_dispute(&f.buyers[0], &id).is_err());
    f.env.ledger().set_timestamp(2_000 + 7 * 86_400 + 1);
    assert!(f.client.try_dispute(&f.seller, &id).is_err());
    f.client.dispute(&f.buyers[0], &id);
    // Arbiter gives the seller everything: fee 2.5% of the seller
    // share is still cut, seller nets 97.5% of the 3_000_000 raise.
    assert_eq!(
        f.client.resolve_dispute(&f.arbiter, &id, &10_000),
        2_925_000
    );
    assert_eq!(f.token.balance(&f.seller), 2_925_000);
    assert_eq!(f.token.balance(&f.fee), 75_000);
    let c = f.client.get_campaign(&id);
    assert_eq!(c.fee_paid, 75_000);
    assert_eq!(c.dispute_seller_paid, 2_925_000);
    assert_eq!(c.dispute_buyer_pool, 0);
    assert_eq!(f.client.claim_dispute_share(&f.buyers[0], &id), 0);
    assert_eq!(f.token.balance(&f.client.address), 0);

    // Partial split: seller gross 50% of 3_000_000, fee 2.5% of that
    // share, buyers split the other half pro-rata.
    let g = setup();
    let id = create(&g);
    for b in &g.buyers {
        g.client.contribute(b, &id, &0, &1);
    }
    g.env.ledger().set_timestamp(2_000 + 7 * 86_400 + 1);
    g.client.dispute(&g.buyers[1], &id);
    assert_eq!(g.client.resolve_dispute(&g.arbiter, &id, &5_000), 1_462_500);
    assert_eq!(g.token.balance(&g.fee), 37_500);
    for b in &g.buyers {
        assert_eq!(g.client.claim_dispute_share(b, &id), 500_000);
    }
    assert_eq!(g.token.balance(&g.client.address), 0);
}

#[test]
fn production_release_window_and_arbiter_timeout_return_to_buyers() {
    let f = setup();
    let id = create(&f);
    for b in &f.buyers {
        f.client.contribute(b, &id, &0, &1);
    }
    // Seven days after the deadline, production release is closed.
    f.env.ledger().set_timestamp(2_000 + 7 * 86_400 + 1);
    assert!(f.client.try_release_production(&f.seller, &id).is_err());
    assert!(f.client.try_dispute(&f.seller, &id).is_err());
    f.client.dispute(&f.buyers[0], &id);
    // Arbiter timeout not mature yet.
    assert!(f.client.try_finalize_dispute_timeout(&id).is_err());
    f.env
        .ledger()
        .set_timestamp(2_000 + 7 * 86_400 + 1 + 30 * 86_400);
    // A late resolve cannot race the matured timeout.
    assert!(f
        .client
        .try_resolve_dispute(&f.arbiter, &id, &10_000)
        .is_err());
    assert_eq!(f.client.finalize_dispute_timeout(&id), 3_000_000);
    assert!(f.client.try_finalize_dispute_timeout(&id).is_err());
    for b in &f.buyers {
        assert_eq!(f.client.claim_dispute_share(b, &id), 1_000_000);
    }
    assert_eq!(f.token.balance(&f.client.address), 0);
    assert_eq!(f.token.balance(&f.seller), 0);
    assert_eq!(f.token.balance(&f.fee), 0);
}

#[test]
fn ship_deadline_timeout_returns_remainder_pro_rata() {
    let f = setup();
    let id = create(&f); // ship window 7 days
    f.client.contribute(&f.buyers[0], &id, &0, &2);
    f.client.contribute(&f.buyers[1], &id, &0, &1);
    f.client.contribute(&f.buyers[2], &id, &0, &1);
    f.env.ledger().set_timestamp(2_001);
    assert_eq!(f.client.release_production(&f.seller, &id), 2_340_000);
    // Timeout before the ship deadline is rejected.
    assert!(f.client.try_finalize_ship_timeout(&id).is_err());
    f.env.ledger().set_timestamp(2_001 + 604_800 + 1);
    // Marking shipment after the deadline is rejected.
    assert!(f
        .client
        .try_mark_shipped(&f.seller, &id, &hash(&f.env, 5))
        .is_err());
    assert_eq!(f.client.finalize_ship_timeout(&id), 1_560_000);
    assert!(f.client.try_finalize_ship_timeout(&id).is_err());
    assert!(f.client.try_dispute(&f.seller, &id).is_err());
    assert_eq!(f.client.claim_dispute_share(&f.buyers[0], &id), 780_000);
    assert!(f
        .client
        .try_claim_dispute_share(&f.buyers[0], &id)
        .is_err());
    assert_eq!(f.client.claim_dispute_share(&f.buyers[1], &id), 390_000);
    assert_eq!(f.client.claim_dispute_share(&f.buyers[2], &id), 390_000);
    assert_eq!(f.token.balance(&f.client.address), 0);
    assert_eq!(f.token.balance(&f.seller), 2_340_000);
    assert_eq!(f.token.balance(&f.fee), 100_000);
}

#[test]
fn seller_dispute_after_production_and_arbiter_timeout() {
    let f = setup();
    let id = create(&f);
    for b in &f.buyers {
        f.client.contribute(b, &id, &0, &1);
    }
    f.env.ledger().set_timestamp(2_001);
    f.client.release_production(&f.seller, &id);
    // Seller dispute is allowed once production released.
    f.client.dispute(&f.seller, &id);
    assert!(f.client.try_finalize_dispute_timeout(&id).is_err());
    f.env.ledger().set_timestamp(2_001 + 30 * 86_400);
    // Remaining 1_170_000 returns to buyers pro-rata, no second fee.
    assert_eq!(f.client.finalize_dispute_timeout(&id), 1_170_000);
    for b in &f.buyers {
        assert_eq!(f.client.claim_dispute_share(b, &id), 390_000);
    }
    assert_eq!(f.token.balance(&f.client.address), 0);
    assert_eq!(f.token.balance(&f.fee), 75_000);
}

#[test]
fn buyer_dispute_open_waits_for_production_release_window() {
    let day = 86_400u64;
    // At the exact end of the window the seller can still release
    // and a buyer still cannot dispute: the boundary belongs to
    // the seller, matching release_production's own bound.
    let f = setup();
    let id = create(&f); // deadline 2000
    for b in &f.buyers {
        f.client.contribute(b, &id, &0, &1);
    }
    f.env.ledger().set_timestamp(2_000 + 7 * day);
    assert!(f.client.try_dispute(&f.buyers[0], &id).is_err());
    assert_eq!(f.client.release_production(&f.seller, &id), 1_755_000);
    // After production release a buyer dispute is immediate again.
    f.client.dispute(&f.buyers[0], &id);
    assert_eq!(f.client.get_campaign(&id).status, Status::Disputed);

    // One second past the window with a silent seller, release is
    // closed and the buyer dispute freezes the whole raise.
    let g = setup();
    let id = create(&g);
    for b in &g.buyers {
        g.client.contribute(b, &id, &0, &1);
    }
    g.env.ledger().set_timestamp(2_000 + 7 * day + 1);
    assert!(g.client.try_release_production(&g.seller, &id).is_err());
    g.client.dispute(&g.buyers[2], &id);
    let c = g.client.get_campaign(&id);
    assert_eq!(c.status, Status::Disputed);
    assert_eq!(c.remaining_locked, 3_000_000);
}

#[test]
fn ttl_guarantee_covers_longest_silent_gap() {
    // Nominal Stellar ledger rate used for sizing; the guarantee
    // must exceed every bounded silent gap with margin, because
    // threshold (not extend) is the remaining TTL guaranteed after
    // any interaction.
    let ledgers_per_day = 17_280u64;
    let gap_create_to_release = (MAX_DEADLINE_SECS
        + PRODUCTION_RELEASE_WINDOW_SECS)
        / 86_400
        * ledgers_per_day;
    assert_eq!(gap_create_to_release, 52 * ledgers_per_day);
    for gap_days in [
        52u64, // deadline 45 + release window 7
        MAX_SHIP_SECS / 86_400,
        ARBITER_TIMEOUT_SECS / 86_400,
        MAX_REVIEW_SECS / 86_400,
    ] {
        assert!(
            INSTANCE_TTL_THRESHOLD as u64 > gap_days * ledgers_per_day,
            "instance guarantee must exceed {gap_days} day gap"
        );
        assert!(TTL_THRESHOLD as u64 > gap_days * ledgers_per_day);
    }
    // At least 20 percent margin over the worst gap, so ledgers
    // closing faster than the nominal 5 seconds still cannot
    // archive a live campaign before its rescue path matures.
    assert!(INSTANCE_TTL_THRESHOLD as u64 * 5 >= gap_create_to_release * 6);
    assert!(INSTANCE_TTL_EXTEND > INSTANCE_TTL_THRESHOLD);
    // Network maximum entry TTL on testnet and mainnet config.
    assert!(INSTANCE_TTL_EXTEND <= 3_110_400);
    assert!(TTL_EXTEND <= 3_110_400);
    // Persistent entries cover the full bounded lifecycle plus a
    // claim window: 45 + 7 + 45 + 14 + 30 = 141 days.
    assert!(TTL_EXTEND as u64 > 141 * ledgers_per_day);
}

#[test]
fn variants_soft_cap_units_and_raise_supplier_survey_update_export() {
    let f = setup();
    // Three variants: S 1.0M cap 3, M 1.5M cap 2, L 2.0M cap 2.
    // Soft cap 3 units and 5.0M raise, hard cap 5 units / 8.0M.
    let id = f.client.create_campaign(
        &f.seller,
        &f.arbiter,
        &Some(f.supplier.clone()),
        &vec![
            &f.env,
            variant(&f.env, 1_000_000, 3),
            variant(&f.env, 1_500_000, 2),
            variant(&f.env, 2_000_000, 2),
        ],
        &3,
        &5_000_000,
        &5,
        &8_000_000,
        &2_000,
        &6_000,
        &86_400,
        &604_800,
        &hash(&f.env, 1),
    );
    // Supplier cannot buy; invalid variant and variant cap rejected.
    assert!(f.client.try_contribute(&f.supplier, &id, &0, &1).is_err());
    assert!(f.client.try_contribute(&f.buyers[0], &id, &3, &1).is_err());
    assert!(f.client.try_contribute(&f.buyers[0], &id, &2, &3).is_err());
    // Survey before funding rejected.
    assert!(f
        .client
        .try_submit_survey(&f.buyers[0], &id, &hash(&f.env, 9))
        .is_err());
    assert_eq!(f.client.contribute(&f.buyers[0], &id, &0, &2), 2_000_000);
    assert_eq!(f.client.contribute(&f.buyers[1], &id, &1, &1), 1_500_000);
    assert_eq!(f.client.contribute(&f.buyers[2], &id, &2, &1), 2_000_000);
    let c = f.client.get_campaign(&id);
    assert_eq!(c.total_units, 4);
    assert_eq!(c.total_raised, 5_500_000);
    assert_eq!(c.buyer_count, 3);
    assert_eq!(c.variants.get(0).unwrap().sold_units, 2);
    assert_eq!(c.variants.get(1).unwrap().sold_units, 1);
    assert_eq!(c.variants.get(2).unwrap().sold_units, 1);
    // Buyer enumeration for order export, in listing order.
    assert_eq!(f.client.get_buyer_at(&id, &0), f.buyers[0]);
    assert_eq!(f.client.get_buyer_at(&id, &2), f.buyers[2]);
    assert!(f.client.try_get_buyer_at(&id, &3).is_err());
    let contrib = f.client.get_contribution(&id, &f.buyers[1]);
    assert_eq!(contrib.variant_qtys.get(1).unwrap(), 1);
    assert_eq!(contrib.amount, 1_500_000);
    // Hard cap raise: one more L would pass units but break 8.0M? No:
    // 5.5M + 2.0M = 7.5M fits; a second unit breaks unit hard cap.
    assert!(f.client.try_contribute(&f.buyers[0], &id, &2, &2).is_err());

    f.env.ledger().set_timestamp(2_001);
    // total 5_500_000 fee 137_500 net 5_362_500 production 60% of
    // net 3_217_500 to the supplier, remaining 2_145_000.
    assert_eq!(f.client.release_production(&f.seller, &id), 3_217_500);
    assert_eq!(f.token.balance(&f.supplier), 3_217_500);
    assert_eq!(f.token.balance(&f.seller), 0);
    assert_eq!(f.token.balance(&f.fee), 137_500);
    // Survey hash commits, update by supplier, stranger rejected.
    f.client.submit_survey(&f.buyers[0], &id, &hash(&f.env, 7));
    let contrib = f.client.get_contribution(&id, &f.buyers[0]);
    assert_eq!(contrib.survey_hash, Some(hash(&f.env, 7)));
    assert!(f
        .client
        .try_post_update(&f.buyers[0], &id, &hash(&f.env, 8))
        .is_err());
    f.client.post_update(&f.supplier, &id, &hash(&f.env, 8));
    let c = f.client.get_campaign(&id);
    assert_eq!(c.update_count, 1);
    assert_eq!(c.last_update_hash, Some(hash(&f.env, 8)));
    // Per-buyer tracking hash: seller sets it, stranger cannot,
    // and only the hash is stored.
    assert!(f
        .client
        .try_set_buyer_shipment(&f.buyers[1], &id, &f.buyers[0], &hash(&f.env, 5))
        .is_err());
    f.client
        .set_buyer_shipment(&f.seller, &id, &f.buyers[0], &hash(&f.env, 5));
    assert_eq!(
        f.client.get_contribution(&id, &f.buyers[0]).shipment_hash,
        Some(hash(&f.env, 5))
    );
    assert_eq!(
        f.client.get_contribution(&id, &f.buyers[1]).shipment_hash,
        None
    );
    // Supplier marks shipment; survey locks after shipment.
    f.client.mark_shipped(&f.supplier, &id, &hash(&f.env, 6));
    assert!(f
        .client
        .try_submit_survey(&f.buyers[1], &id, &hash(&f.env, 7))
        .is_err());
    for b in &f.buyers {
        f.client.confirm_received(b, &id);
    }
    assert_eq!(f.token.balance(&f.seller), 2_145_000);
    assert_eq!(f.token.balance(&f.client.address), 0);
    assert_eq!(f.client.get_campaign(&id).status, Status::Completed);
}

#[test]
fn soft_cap_raise_missed_refunds_even_when_units_met() {
    let f = setup();
    // Units soft cap 3 met with cheap variant, raise soft cap not.
    let id = f.client.create_campaign(
        &f.seller,
        &f.arbiter,
        &None,
        &vec![&f.env, variant(&f.env, 1_000_000, 5)],
        &3,
        &4_000_000,
        &5,
        &0,
        &2_000,
        &6_000,
        &86_400,
        &604_800,
        &hash(&f.env, 1),
    );
    for b in &f.buyers {
        f.client.contribute(b, &id, &0, &1);
    }
    f.env.ledger().set_timestamp(2_001);
    assert!(f.client.try_release_production(&f.seller, &id).is_err());
    f.client.finalize_failed(&id);
    for b in &f.buyers {
        assert_eq!(f.client.claim_refund(b, &id), 1_000_000);
    }
    assert_eq!(f.token.balance(&f.client.address), 0);
    assert_eq!(f.token.balance(&f.fee), 0);
}

#[test]
fn cancel_contribution_before_soft_cap_only() {
    let f = setup();
    let id = create(&f);
    f.client.contribute(&f.buyers[0], &id, &0, &2);
    f.client.contribute(&f.buyers[1], &id, &0, &1);
    // Soft cap not met yet (3 units but buyer0 cancel drops below;
    // actually 3 units and 3.0M meets it, so cancel must reject).
    assert!(f.client.try_cancel_contribution(&f.buyers[0], &id).is_err());

    let g = setup();
    let id = create(&g);
    g.client.contribute(&g.buyers[0], &id, &0, &1);
    g.client.contribute(&g.buyers[1], &id, &0, &1);
    let before = g.token.balance(&g.buyers[0]);
    assert_eq!(g.client.cancel_contribution(&g.buyers[0], &id), 1_000_000);
    assert_eq!(g.token.balance(&g.buyers[0]), before + 1_000_000);
    let c = g.client.get_campaign(&id);
    assert_eq!(c.total_units, 1);
    assert_eq!(c.total_raised, 1_000_000);
    assert_eq!(c.variants.get(0).unwrap().sold_units, 1);
    // Double cancel rejected; rejoin works and stays listed once.
    assert!(g.client.try_cancel_contribution(&g.buyers[0], &id).is_err());
    g.client.contribute(&g.buyers[0], &id, &0, &1);
    assert_eq!(g.client.get_campaign(&id).buyer_count, 2);
    assert_eq!(g.client.get_contribution(&id, &g.buyers[0]).qty, 1);
    // After deadline cancel is closed; refund path takes over.
    g.env.ledger().set_timestamp(2_001);
    assert!(g.client.try_cancel_contribution(&g.buyers[1], &id).is_err());
    assert_eq!(g.client.claim_refund(&g.buyers[1], &id), 1_000_000);
}

#[test]
fn hard_cap_raise_rejects_over_max_raised() {
    let f = setup();
    let id = f.client.create_campaign(
        &f.seller,
        &f.arbiter,
        &None,
        &vec![&f.env, variant(&f.env, 1_000_000, 5)],
        &1,
        &1_000_000,
        &5,
        &2_500_000,
        &2_000,
        &6_000,
        &86_400,
        &604_800,
        &hash(&f.env, 1),
    );
    f.client.contribute(&f.buyers[0], &id, &0, &2);
    // Units and variant cap still have room; raise hard cap does not.
    assert!(f.client.try_contribute(&f.buyers[1], &id, &0, &1).is_err());
    assert_eq!(f.client.get_campaign(&id).total_raised, 2_000_000);
}

#[test]
fn cancelled_buyer_cannot_dispute_confirm_or_claim_share() {
    let f = setup();
    let id = create(&f);
    f.client.contribute(&f.buyers[0], &id, &0, &1);
    f.client.cancel_contribution(&f.buyers[0], &id);
    f.client.contribute(&f.buyers[1], &id, &0, &2);
    f.client.contribute(&f.buyers[2], &id, &0, &2);
    f.env.ledger().set_timestamp(2_001);
    f.client.release_production(&f.seller, &id);
    // Cancelled buyer has no funds in the campaign: no griefing.
    assert!(f.client.try_dispute(&f.buyers[0], &id).is_err());
    f.client.mark_shipped(&f.seller, &id, &hash(&f.env, 7));
    assert!(f.client.try_confirm_received(&f.buyers[0], &id).is_err());
    assert!(f.client.try_claim_dispute_share(&f.buyers[0], &id).is_err());
    // Fee recipient is the deployment-locked official address.
    assert_eq!(f.client.fee_recipient(), f.fee);
    assert_eq!(f.client.get_campaign(&id).fee_recipient, f.fee);
}

#[test]
fn dispute_pool_splits_by_amount_paid_not_units() {
    let f = setup();
    // Cheap variant 1.0M, expensive variant 3.0M, one unit each.
    let id = f.client.create_campaign(
        &f.seller,
        &f.arbiter,
        &None,
        &vec![
            &f.env,
            variant(&f.env, 1_000_000, 5),
            variant(&f.env, 3_000_000, 5),
        ],
        &2,
        &4_000_000,
        &5,
        &0,
        &2_000,
        &6_000,
        &86_400,
        &604_800,
        &hash(&f.env, 1),
    );
    f.client.contribute(&f.buyers[0], &id, &0, &1);
    f.client.contribute(&f.buyers[1], &id, &1, &1);
    f.env.ledger().set_timestamp(2_001);
    f.client.release_production(&f.seller, &id);
    f.client.dispute(&f.buyers[0], &id);
    // Arbiter gives the whole remainder to the buyer pool.
    f.client.resolve_dispute(&f.arbiter, &id, &0);
    let pool = f.client.get_campaign(&id).dispute_buyer_pool;
    let cheap = f.client.claim_dispute_share(&f.buyers[0], &id);
    let expensive = f.client.claim_dispute_share(&f.buyers[1], &id);
    // Expensive buyer paid 3x, so receives 3x the share (dust aside),
    // never the equal per-unit split.
    assert!(expensive >= cheap * 3 - 2);
    assert!(cheap + expensive <= pool);
    assert!(cheap < pool / 2);
}
