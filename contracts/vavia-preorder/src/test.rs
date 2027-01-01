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

// Default campaign: 0.1 XLM, min 3, max 5, deadline 2000, t=1000.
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
            &0,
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
        &0,
    )
}

#[test]
fn variant_matrix_allows_thirty_combinations_and_rejects_thirty_one() {
    let f = setup();
    let mut thirty = vec![&f.env];
    for _ in 0..30 {
        thirty.push_back(variant(&f.env, 1_000_000, 1));
    }
    let id = f.client.create_campaign(
        &f.seller, &f.arbiter, &None, &thirty, &1, &1_000_000, &30, &0,
        &2_000, &6_000, &86_400, &604_800, &hash(&f.env, 7), &0,
    );
    assert_eq!(f.client.get_campaign(&id).variants.len(), 30);
    // A cart may touch the last matrix cell, not only the first eight.
    f.client.contribute(&f.buyers[0], &id, &29, &1);

    let mut thirty_one = thirty.clone();
    thirty_one.push_back(variant(&f.env, 1_000_000, 1));
    assert!(f.client.try_create_campaign(
        &f.seller, &f.arbiter, &None, &thirty_one, &1, &1_000_000, &30, &0,
        &2_000, &6_000, &86_400, &604_800, &hash(&f.env, 8), &0,
    ).is_err());
}

#[test]
fn failed_campaign_refunds_every_buyer_in_full_no_fee() {
    let f = setup();
    let id = create(&f);
    f.client.contribute(&f.buyers[0], &id, &0, &1);
    f.client.contribute(&f.buyers[1], &id, &0, &1);
    assert_eq!(f.token.balance(&f.client.address), 2_000_000);
    assert!(f.client.try_claim_refund(&f.buyers[0], &id).is_err());
    f.env.ledger().set_timestamp(2_001);
    assert!(f.client.try_release_production(&f.seller, &id).is_err());
    assert!(f.client.try_contribute(&f.buyers[2], &id, &0, &1).is_err());
    f.client.finalize_failed(&id);
    assert_eq!(f.client.get_campaign(&id).status, Status::Failed);
    let before0 = f.token.balance(&f.buyers[0]);
    assert_eq!(f.client.claim_refund(&f.buyers[0], &id), 1_000_000);
    assert_eq!(f.token.balance(&f.buyers[0]), before0 + 1_000_000);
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
    assert!(f.client.try_contribute(&f.buyers[0], &id, &0, &2).is_err());
    assert!(f.client.try_contribute(&f.seller, &id, &0, &1).is_err());
    assert!(f.client.try_contribute(&f.arbiter, &id, &0, &1).is_err());
    assert!(f.client.try_release_production(&f.seller, &id).is_err());
    f.env.ledger().set_timestamp(2_001);
    assert!(f.client.try_claim_refund(&f.buyers[0], &id).is_err());
    assert!(f.client.try_finalize_failed(&id).is_err());
    assert!(f
        .client
        .try_release_production(&f.buyers[0], &id)
        .is_err());
    // total 4_000_000; fee 2% = 80_000; net 3_920_000;
    // production 60% of net = 2_352_000; remaining 1_568_000.
    assert_eq!(f.client.release_production(&f.seller, &id), 2_352_000);
    assert_eq!(f.token.balance(&f.fee), 80_000);
    assert_eq!(f.token.balance(&f.seller), 2_352_000);
    assert_eq!(f.token.balance(&f.client.address), 1_568_000);
    assert!(f.client.try_release_production(&f.seller, &id).is_err());
    assert!(f
        .client
        .try_mark_shipped(&f.buyers[0], &id, &hash(&f.env, 2))
        .is_err());
    assert!(f
        .client
        .try_mark_shipped(&f.seller, &id, &hash(&f.env, 0))
        .is_err());
    f.client.mark_shipped(&f.seller, &id, &hash(&f.env, 2));
    assert!(f.client.try_release_final(&id).is_err());
    f.client.confirm_received(&f.buyers[0], &id);
    assert!(f.client.try_confirm_received(&f.buyers[0], &id).is_err());
    assert_eq!(f.token.balance(&f.client.address), 1_568_000);
    f.client.confirm_received(&f.buyers[1], &id);
    f.client.confirm_received(&f.buyers[2], &id);
    assert_eq!(f.token.balance(&f.seller), 2_352_000 + 1_568_000);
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
    // total 3_000_000 fee 60_000 net 2_940_000 production 1_764_000
    // remaining 1_176_000
    assert_eq!(f.client.release_final(&id), 1_176_000);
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
    assert!(f.client.try_dispute(&f.buyers[2], &id).is_err());
    f.client.dispute(&f.buyers[0], &id);
    assert!(f.client.try_confirm_received(&f.buyers[1], &id).is_err());
    f.env.ledger().set_timestamp(2_001 + 86_400 + 1);
    assert!(f.client.try_release_final(&id).is_err());
    assert!(f
        .client
        .try_resolve_dispute(&f.seller, &id, &5_000)
        .is_err());
    assert!(f
        .client
        .try_resolve_dispute(&f.arbiter, &id, &10_001)
        .is_err());
    // remaining 1_568_000; seller 25% = 392_000; buyer pool 1_176_000,
    // each buyer 2 of 4 units = 588_000.
    let seller_before = f.token.balance(&f.seller);
    assert_eq!(f.client.resolve_dispute(&f.arbiter, &id, &2_500), 392_000);
    assert_eq!(f.token.balance(&f.seller), seller_before + 392_000);
    assert_eq!(f.client.claim_dispute_share(&f.buyers[0], &id), 588_000);
    assert!(f
        .client
        .try_claim_dispute_share(&f.buyers[0], &id)
        .is_err());
    assert_eq!(f.client.claim_dispute_share(&f.buyers[1], &id), 588_000);
    assert_eq!(f.token.balance(&f.client.address), 0);
    assert_eq!(f.token.balance(&f.fee), 80_000);
    assert_eq!(f.client.get_campaign(&id).fee_paid, 80_000);
}

#[test]
fn seller_silence_after_target_dispute_freezes_full_raise() {
    let f = setup();
    let id = create(&f);
    for b in &f.buyers {
        f.client.contribute(b, &id, &0, &1);
    }
    assert!(f.client.try_dispute(&f.buyers[0], &id).is_err());
    f.env.ledger().set_timestamp(2_001);
    assert!(f.client.try_dispute(&f.buyers[0], &id).is_err());
    f.env.ledger().set_timestamp(2_000 + 7 * 86_400 + 1);
    f.client.dispute(&f.buyers[0], &id);
    let c = f.client.get_campaign(&id);
    assert_eq!(c.remaining_locked, 3_000_000);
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

    let id2 = create(&f);
    f.client.contribute(&f.buyers[0], &id2, &0, &1);
    f.client.cancel_campaign(&f.seller, &id2);
    assert_eq!(f.client.get_campaign(&id2).status, Status::Cancelled);
    assert_eq!(f.client.claim_refund(&f.buyers[0], &id2), 1_000_000);
    assert_eq!(f.token.balance(&f.client.address), 0);

    let id3 = create(&f);
    for b in &f.buyers {
        f.client.contribute(b, &id3, &0, &1);
    }
    assert!(f.client.try_cancel_campaign(&f.seller, &id3).is_err());

    let h = hash(&f.env, 1);
    let v = vec![&f.env, variant(&f.env, 1_000_000, 5)];
    assert!(f.client.try_create_campaign(&f.seller, &f.seller, &None, &v, &3, &3_000_000, &5, &0, &2_000, &5_000, &86_400, &604_800, &h, &0).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &Some(f.seller.clone()), &v, &3, &3_000_000, &5, &0, &2_000, &5_000, &86_400, &604_800, &h, &0).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &vec![&f.env, variant(&f.env, 0, 5)], &3, &3_000_000, &5, &0, &2_000, &5_000, &86_400, &604_800, &h, &0).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &vec![&f.env], &3, &3_000_000, &5, &0, &2_000, &5_000, &86_400, &604_800, &h, &0).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &vec![&f.env, variant(&f.env, 1_000_000, 0)], &3, &3_000_000, &5, &0, &2_000, &5_000, &86_400, &604_800, &h, &0).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &v, &3, &0, &5, &0, &2_000, &5_000, &86_400, &604_800, &h, &0).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &v, &3, &3_000_000, &5, &2_000_000, &2_000, &5_000, &86_400, &604_800, &h, &0).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &v, &5, &3_000_000, &3, &0, &2_000, &5_000, &86_400, &604_800, &h, &0).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &v, &3, &3_000_000, &5, &0, &999, &5_000, &86_400, &604_800, &h, &0).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &v, &3, &3_000_000, &5, &0, &2_000, &10_001, &86_400, &604_800, &h, &0).is_err());
    assert!(f.client.try_create_campaign(&f.seller, &f.arbiter, &None, &v, &3, &3_000_000, &5, &0, &2_000, &5_000, &86_400, &604_800, &hash(&f.env, 0), &0).is_err());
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
    assert!(!try_create(&f, 2_000, 0, day, 7 * day));
    assert!(!try_create(&f, 2_000, 999, day, 7 * day));
    assert!(try_create(&f, 2_000, 1_000, day, 7 * day));
    assert!(try_create(&f, 2_000, 7_000, day, 7 * day));
    assert!(!try_create(&f, 2_000, 7_001, day, 7 * day));
    assert!(!try_create(&f, 2_000, 10_000, day, 7 * day));
    assert!(!try_create(&f, 2_000, 6_000, 1, 7 * day));
    assert!(!try_create(&f, 2_000, 6_000, day - 1, 7 * day));
    assert!(try_create(&f, 2_000, 6_000, 14 * day, 7 * day));
    assert!(!try_create(&f, 2_000, 6_000, 14 * day + 1, 7 * day));
    assert!(!try_create(&f, 2_000, 6_000, day, day - 1));
    assert!(try_create(&f, 2_000, 6_000, day, 45 * day));
    assert!(!try_create(&f, 2_000, 6_000, day, 45 * day + 1));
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
    assert!(f.client.try_dispute(&f.seller, &id).is_err());
    assert!(f.client.try_dispute(&f.buyers[0], &id).is_err());
    f.env.ledger().set_timestamp(2_000 + 7 * 86_400 + 1);
    assert!(f.client.try_dispute(&f.seller, &id).is_err());
    f.client.dispute(&f.buyers[0], &id);
    // Arbiter gives the seller everything: fee 2% of the seller
    // share is still cut, seller nets 98% of the 3_000_000 raise.
    assert_eq!(
        f.client.resolve_dispute(&f.arbiter, &id, &10_000),
        2_940_000
    );
    assert_eq!(f.token.balance(&f.seller), 2_940_000);
    assert_eq!(f.token.balance(&f.fee), 60_000);
    let c = f.client.get_campaign(&id);
    assert_eq!(c.fee_paid, 60_000);
    assert_eq!(c.dispute_seller_paid, 2_940_000);
    assert_eq!(c.dispute_buyer_pool, 0);
    assert_eq!(f.client.claim_dispute_share(&f.buyers[0], &id), 0);
    assert_eq!(f.token.balance(&f.client.address), 0);

    // Partial split: seller gross 50% of 3_000_000, fee 2% of that
    let g = setup();
    let id = create(&g);
    for b in &g.buyers {
        g.client.contribute(b, &id, &0, &1);
    }
    g.env.ledger().set_timestamp(2_000 + 7 * 86_400 + 1);
    g.client.dispute(&g.buyers[1], &id);
    assert_eq!(g.client.resolve_dispute(&g.arbiter, &id, &5_000), 1_470_000);
    assert_eq!(g.token.balance(&g.fee), 30_000);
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
    f.env.ledger().set_timestamp(2_000 + 7 * 86_400 + 1);
    assert!(f.client.try_release_production(&f.seller, &id).is_err());
    assert!(f.client.try_dispute(&f.seller, &id).is_err());
    f.client.dispute(&f.buyers[0], &id);
    assert!(f.client.try_finalize_dispute_timeout(&id).is_err());
    f.env
        .ledger()
        .set_timestamp(2_000 + 7 * 86_400 + 1 + 30 * 86_400);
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
    assert_eq!(f.client.release_production(&f.seller, &id), 2_352_000);
    assert!(f.client.try_finalize_ship_timeout(&id).is_err());
    f.env.ledger().set_timestamp(2_001 + 604_800 + 1);
    assert!(f
        .client
        .try_mark_shipped(&f.seller, &id, &hash(&f.env, 5))
        .is_err());
    assert_eq!(f.client.finalize_ship_timeout(&id), 1_568_000);
    assert!(f.client.try_finalize_ship_timeout(&id).is_err());
    assert!(f.client.try_dispute(&f.seller, &id).is_err());
    assert_eq!(f.client.claim_dispute_share(&f.buyers[0], &id), 784_000);
    assert!(f
        .client
        .try_claim_dispute_share(&f.buyers[0], &id)
        .is_err());
    assert_eq!(f.client.claim_dispute_share(&f.buyers[1], &id), 392_000);
    assert_eq!(f.client.claim_dispute_share(&f.buyers[2], &id), 392_000);
    assert_eq!(f.token.balance(&f.client.address), 0);
    assert_eq!(f.token.balance(&f.seller), 2_352_000);
    assert_eq!(f.token.balance(&f.fee), 80_000);
}

#[test]
fn seller_dispute_only_after_shipped_and_arbiter_timeout() {
    let f = setup();
    let id = create(&f);
    for b in &f.buyers {
        f.client.contribute(b, &id, &0, &1);
    }
    f.env.ledger().set_timestamp(2_001);
    f.client.release_production(&f.seller, &id);
    // Production is the seller's own stage; no seller dispute yet.
    assert!(f.client.try_dispute(&f.seller, &id).is_err());
    f.client.mark_shipped(&f.seller, &id, &hash(&f.env, 6));
    f.client.dispute(&f.seller, &id);
    assert!(f.client.try_finalize_dispute_timeout(&id).is_err());
    f.env.ledger().set_timestamp(2_001 + 30 * 86_400);
    assert_eq!(f.client.finalize_dispute_timeout(&id), 1_176_000);
    for b in &f.buyers {
        assert_eq!(f.client.claim_dispute_share(b, &id), 392_000);
    }
    assert_eq!(f.token.balance(&f.client.address), 0);
    assert_eq!(f.token.balance(&f.fee), 60_000);
}

#[test]
fn buyer_dispute_open_waits_for_production_release_window() {
    let day = 86_400u64;
    let f = setup();
    let id = create(&f); // deadline 2000
    for b in &f.buyers {
        f.client.contribute(b, &id, &0, &1);
    }
    f.env.ledger().set_timestamp(2_000 + 7 * day);
    assert!(f.client.try_dispute(&f.buyers[0], &id).is_err());
    assert_eq!(f.client.release_production(&f.seller, &id), 1_764_000);
    f.client.dispute(&f.buyers[0], &id);
    assert_eq!(f.client.get_campaign(&id).status, Status::Disputed);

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
    // Threshold is the TTL guaranteed after any interaction.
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
    assert!(INSTANCE_TTL_THRESHOLD as u64 * 5 >= gap_create_to_release * 6);
    assert!(INSTANCE_TTL_EXTEND > INSTANCE_TTL_THRESHOLD);
    assert!(INSTANCE_TTL_EXTEND <= 3_110_400);
    assert!(TTL_EXTEND <= 3_110_400);
    assert!(TTL_EXTEND as u64 > 141 * ledgers_per_day);
}

#[test]
fn variants_soft_cap_units_and_raise_supplier_survey_update_export() {
    let f = setup();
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
        &0,
    );
    assert!(f.client.try_contribute(&f.supplier, &id, &0, &1).is_err());
    assert!(f.client.try_contribute(&f.buyers[0], &id, &3, &1).is_err());
    assert!(f.client.try_contribute(&f.buyers[0], &id, &2, &3).is_err());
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
    assert_eq!(f.client.get_buyer_at(&id, &0), f.buyers[0]);
    assert_eq!(f.client.get_buyer_at(&id, &2), f.buyers[2]);
    assert!(f.client.try_get_buyer_at(&id, &3).is_err());
    let contrib = f.client.get_contribution(&id, &f.buyers[1]);
    assert_eq!(contrib.variant_qtys.get(1).unwrap(), 1);
    assert_eq!(contrib.amount, 1_500_000);
    assert!(f.client.try_contribute(&f.buyers[0], &id, &2, &2).is_err());

    f.env.ledger().set_timestamp(2_001);
    // total 5_500_000 fee 110_000 net 5_392_000 production 60% of
    // net 3_234_000 to the supplier, remaining 2_156_000.
    assert_eq!(f.client.release_production(&f.seller, &id), 3_234_000);
    assert_eq!(f.token.balance(&f.supplier), 3_234_000);
    assert_eq!(f.token.balance(&f.seller), 0);
    assert_eq!(f.token.balance(&f.fee), 110_000);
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
    f.client.mark_shipped(&f.supplier, &id, &hash(&f.env, 6));
    assert!(f
        .client
        .try_submit_survey(&f.buyers[1], &id, &hash(&f.env, 7))
        .is_err());
    for b in &f.buyers {
        f.client.confirm_received(b, &id);
    }
    assert_eq!(f.token.balance(&f.seller), 2_156_000);
    assert_eq!(f.token.balance(&f.client.address), 0);
    assert_eq!(f.client.get_campaign(&id).status, Status::Completed);
}

#[test]
fn soft_cap_raise_missed_refunds_even_when_units_met() {
    let f = setup();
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
        &0,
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
    assert!(g.client.try_cancel_contribution(&g.buyers[0], &id).is_err());
    g.client.contribute(&g.buyers[0], &id, &0, &1);
    assert_eq!(g.client.get_campaign(&id).buyer_count, 2);
    assert_eq!(g.client.get_contribution(&id, &g.buyers[0]).qty, 1);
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
        &0,
    );
    f.client.contribute(&f.buyers[0], &id, &0, &2);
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
    assert!(f.client.try_dispute(&f.buyers[0], &id).is_err());
    f.client.mark_shipped(&f.seller, &id, &hash(&f.env, 7));
    assert!(f.client.try_confirm_received(&f.buyers[0], &id).is_err());
    assert!(f.client.try_claim_dispute_share(&f.buyers[0], &id).is_err());
    assert_eq!(f.client.fee_recipient(), f.fee);
    assert_eq!(f.client.get_campaign(&id).fee_recipient, f.fee);
}

#[test]
fn dispute_pool_splits_by_amount_paid_not_units() {
    let f = setup();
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
        &0,
    );
    f.client.contribute(&f.buyers[0], &id, &0, &1);
    f.client.contribute(&f.buyers[1], &id, &1, &1);
    f.env.ledger().set_timestamp(2_001);
    f.client.release_production(&f.seller, &id);
    f.client.dispute(&f.buyers[0], &id);
    f.client.resolve_dispute(&f.arbiter, &id, &0);
    let pool = f.client.get_campaign(&id).dispute_buyer_pool;
    let cheap = f.client.claim_dispute_share(&f.buyers[0], &id);
    let expensive = f.client.claim_dispute_share(&f.buyers[1], &id);
    assert!(expensive >= cheap * 3 - 2);
    assert!(cheap + expensive <= pool);
    assert!(cheap < pool / 2);
}

#[allow(clippy::too_many_arguments)]
fn create_shipping(
    f: &Fixture,
    variants: Vec<Variant>,
    min_units: u32,
    min_raised: i128,
    max_units: u32,
    max_raised: i128,
    shipping_flat: i128,
) -> u64 {
    f.client.create_campaign(
        &f.seller,
        &f.arbiter,
        &None,
        &variants,
        &min_units,
        &min_raised,
        &max_units,
        &max_raised,
        &2_000,
        &6_000,
        &86_400,
        &604_800,
        &hash(&f.env, 1),
        &shipping_flat,
    )
}

#[test]
fn shipping_once_per_active_buyer_fee_production_product_only() {
    let f = setup();
    // Negative shipping is rejected at creation.
    assert!(f
        .client
        .try_create_campaign(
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
            &-1,
        )
        .is_err());
    let id = create_shipping(
        &f,
        vec![
            &f.env,
            variant(&f.env, 1_000_000, 5),
            variant(&f.env, 2_000_000, 5),
        ],
        3,
        3_200_000,
        5,
        0,
        500_000,
    );
    // Cart: product 3_000_000 plus one shipping 500_000.
    assert_eq!(
        f.client
            .contribute_cart(&f.buyers[0], &id, &vec![&f.env, (0, 1), (1, 1)]),
        3_500_000
    );
    let contrib = f.client.get_contribution(&id, &f.buyers[0]);
    assert_eq!(contrib.amount, 3_500_000);
    assert_eq!(contrib.shipping_amount, 500_000);
    assert_eq!(contrib.qty, 2);
    let c = f.client.get_campaign(&id);
    assert_eq!(c.shipping_flat, 500_000);
    assert_eq!(c.total_raised, 3_500_000);
    assert_eq!(c.shipping_total, 500_000);
    // Top-ups by an active buyer pay no second shipping, by either
    // entry point.
    assert_eq!(f.client.contribute(&f.buyers[0], &id, &0, &1), 1_000_000);
    assert_eq!(
        f.client
            .contribute_cart(&f.buyers[0], &id, &vec![&f.env, (1, 1)]),
        2_000_000
    );
    assert_eq!(
        f.client.get_contribution(&id, &f.buyers[0]).shipping_amount,
        500_000
    );
    // A second buyer pays their own shipping once.
    assert_eq!(f.client.contribute(&f.buyers[1], &id, &0, &1), 1_500_000);
    let c = f.client.get_campaign(&id);
    // product 7_000_000, shipping 1_000_000, total 8_000_000.
    assert_eq!(c.total_units, 5);
    assert_eq!(c.total_raised, 8_000_000);
    assert_eq!(c.shipping_total, 1_000_000);
    assert_eq!(f.token.balance(&f.client.address), 8_000_000);

    f.env.ledger().set_timestamp(2_001);
    // Fee 2% of product only: 140_000, not 160_000 of the total.
    // Net product 6_860_000; production 60% of net = 4_116_000;
    // remaining is the rest of net plus all shipping: 3_744_000.
    assert_eq!(f.client.release_production(&f.seller, &id), 4_116_000);
    assert_eq!(f.token.balance(&f.fee), 140_000);
    assert_eq!(f.token.balance(&f.seller), 4_116_000);
    assert_eq!(f.token.balance(&f.client.address), 3_744_000);
    assert_eq!(f.client.get_campaign(&id).remaining_locked, 3_744_000);
    // Shipping reaches the seller only at final release.
    f.client.mark_shipped(&f.seller, &id, &hash(&f.env, 2));
    f.client.confirm_received(&f.buyers[0], &id);
    assert_eq!(f.token.balance(&f.client.address), 3_744_000);
    f.client.confirm_received(&f.buyers[1], &id);
    assert_eq!(f.token.balance(&f.seller), 4_116_000 + 3_744_000);
    assert_eq!(f.token.balance(&f.client.address), 0);
    let c = f.client.get_campaign(&id);
    assert_eq!(c.status, Status::Completed);
    assert_eq!(c.shipping_flat, 500_000);
    assert_eq!(c.fee_paid + c.production_paid + c.final_paid, c.total_raised);
}

#[test]
fn contribute_cart_atomic_and_max_raised_product_only() {
    let f = setup();
    let id = create_shipping(
        &f,
        vec![
            &f.env,
            variant(&f.env, 1_000_000, 2),
            variant(&f.env, 2_000_000, 1),
        ],
        1,
        1_000_000,
        5,
        0,
        500_000,
    );
    let before = f.token.balance(&f.buyers[0]);
    assert!(f
        .client
        .try_contribute_cart(&f.buyers[0], &id, &vec![&f.env])
        .is_err());
    assert!(f
        .client
        .try_contribute_cart(&f.buyers[0], &id, &vec![&f.env, (0, 0)])
        .is_err());
    assert!(f
        .client
        .try_contribute_cart(&f.buyers[0], &id, &vec![&f.env, (9, 1)])
        .is_err());
    // One bad entry rejects the whole cart, valid entry included.
    assert!(f
        .client
        .try_contribute_cart(&f.buyers[0], &id, &vec![&f.env, (0, 1), (1, 2)])
        .is_err());
    // Duplicates aggregate before the variant cap applies.
    assert!(f
        .client
        .try_contribute_cart(&f.buyers[0], &id, &vec![&f.env, (0, 1), (0, 2)])
        .is_err());
    assert!(f
        .client
        .try_contribute_cart(&f.seller, &id, &vec![&f.env, (0, 1)])
        .is_err());
    let c = f.client.get_campaign(&id);
    assert_eq!(c.total_units, 0);
    assert_eq!(c.total_raised, 0);
    assert_eq!(c.shipping_total, 0);
    assert_eq!(c.buyer_count, 0);
    assert_eq!(f.token.balance(&f.buyers[0]), before);
    assert!(f.client.try_get_contribution(&id, &f.buyers[0]).is_err());

    // Aggregated duplicates succeed as one charge with one shipping:
    // product 4_000_000 plus 500_000.
    assert_eq!(
        f.client.contribute_cart(
            &f.buyers[0],
            &id,
            &vec![&f.env, (0, 1), (0, 1), (1, 1)]
        ),
        4_500_000
    );
    let contrib = f.client.get_contribution(&id, &f.buyers[0]);
    assert_eq!(contrib.qty, 3);
    assert_eq!(contrib.variant_qtys.get(0).unwrap(), 2);
    assert_eq!(contrib.variant_qtys.get(1).unwrap(), 1);
    let before = f.token.balance(&f.buyers[0]);
    assert!(f
        .client
        .try_contribute_cart(&f.buyers[0], &id, &vec![&f.env, (0, 1)])
        .is_err());
    assert_eq!(f.token.balance(&f.buyers[0]), before);

    // max_raised caps product only: product exactly at the cap plus
    // shipping on top is accepted, one more product unit is not.
    let g = setup();
    let id = create_shipping(
        &g,
        vec![&g.env, variant(&g.env, 1_000_000, 5)],
        1,
        1_000_000,
        5,
        2_000_000,
        500_000,
    );
    assert_eq!(
        g.client
            .contribute_cart(&g.buyers[0], &id, &vec![&g.env, (0, 2)]),
        2_500_000
    );
    assert!(g.client.try_contribute(&g.buyers[1], &id, &0, &1).is_err());
    assert_eq!(g.client.get_campaign(&id).total_raised, 2_500_000);
    assert_eq!(g.client.get_campaign(&id).shipping_total, 500_000);
}

#[test]
fn shipping_cancel_refund_and_target_product_only() {
    // Cancel before the target: product and shipping both return,
    // totals drop by both, rejoining charges shipping again.
    let f = setup();
    let id = create_shipping(
        &f,
        vec![&f.env, variant(&f.env, 1_000_000, 5)],
        4,
        4_000_000,
        5,
        0,
        500_000,
    );
    assert_eq!(
        f.client
            .contribute_cart(&f.buyers[0], &id, &vec![&f.env, (0, 2)]),
        2_500_000
    );
    assert_eq!(f.client.contribute(&f.buyers[1], &id, &0, &1), 1_500_000);
    let before = f.token.balance(&f.buyers[0]);
    assert_eq!(f.client.cancel_contribution(&f.buyers[0], &id), 2_500_000);
    assert_eq!(f.token.balance(&f.buyers[0]), before + 2_500_000);
    let c = f.client.get_campaign(&id);
    assert_eq!(c.total_units, 1);
    assert_eq!(c.total_raised, 1_500_000);
    assert_eq!(c.shipping_total, 500_000);
    assert_eq!(c.refunded_total, 2_500_000);
    let contrib = f.client.get_contribution(&id, &f.buyers[0]);
    assert_eq!(contrib.qty, 0);
    assert_eq!(contrib.amount, 0);
    assert_eq!(contrib.shipping_amount, 0);
    assert_eq!(f.client.contribute(&f.buyers[0], &id, &0, &1), 1_500_000);
    let c = f.client.get_campaign(&id);
    assert_eq!(c.buyer_count, 2);
    assert_eq!(c.total_raised, 3_000_000);
    assert_eq!(c.shipping_total, 1_000_000);

    // Shipping cannot meet min_raised: units met and total including
    // shipping above min_raised, product below it, so the campaign
    // fails and refunds product plus shipping with no fee.
    let g = setup();
    let id = create_shipping(
        &g,
        vec![&g.env, variant(&g.env, 1_000_000, 5)],
        2,
        2_500_000,
        5,
        0,
        500_000,
    );
    g.client.contribute(&g.buyers[0], &id, &0, &1);
    g.client.contribute(&g.buyers[1], &id, &0, &1);
    assert_eq!(g.client.get_campaign(&id).total_raised, 3_000_000);
    g.env.ledger().set_timestamp(2_001);
    assert!(g.client.try_release_production(&g.seller, &id).is_err());
    g.client.finalize_failed(&id);
    assert_eq!(g.client.claim_refund(&g.buyers[0], &id), 1_500_000);
    assert!(g.client.try_claim_refund(&g.buyers[0], &id).is_err());
    assert_eq!(g.client.claim_refund(&g.buyers[1], &id), 1_500_000);
    assert_eq!(g.token.balance(&g.client.address), 0);
    assert_eq!(g.token.balance(&g.fee), 0);
    assert_eq!(g.token.balance(&g.seller), 0);

    // Seller-cancelled campaign refunds shipping too.
    let h = setup();
    let id = create_shipping(
        &h,
        vec![&h.env, variant(&h.env, 1_000_000, 5)],
        3,
        3_000_000,
        5,
        0,
        500_000,
    );
    h.client.contribute(&h.buyers[0], &id, &0, &1);
    h.client.cancel_campaign(&h.seller, &id);
    assert_eq!(h.client.claim_refund(&h.buyers[0], &id), 1_500_000);
    assert_eq!(h.token.balance(&h.client.address), 0);
    assert_eq!(h.token.balance(&h.fee), 0);
}

#[test]
fn shipping_dispute_and_ship_timeout_paths() {
    // After production, the dispute pool holds the shipping and
    // buyers recover it pro-rata to what they paid.
    let f = setup();
    let id = create_shipping(
        &f,
        vec![&f.env, variant(&f.env, 1_000_000, 5)],
        3,
        3_000_000,
        5,
        0,
        500_000,
    );
    f.client.contribute(&f.buyers[0], &id, &0, &2);
    f.client.contribute(&f.buyers[1], &id, &0, &2);
    f.env.ledger().set_timestamp(2_001);
    // product 4_000_000 fee 80_000 production 2_352_000
    // remaining 1_568_000 product remainder + 1_000_000 shipping.
    assert_eq!(f.client.release_production(&f.seller, &id), 2_352_000);
    assert_eq!(f.client.get_campaign(&id).remaining_locked, 2_568_000);
    f.client.dispute(&f.buyers[0], &id);
    assert_eq!(f.client.resolve_dispute(&f.arbiter, &id, &0), 0);
    assert_eq!(f.client.get_campaign(&id).dispute_buyer_pool, 2_568_000);
    assert_eq!(f.client.claim_dispute_share(&f.buyers[0], &id), 1_284_000);
    assert_eq!(f.client.claim_dispute_share(&f.buyers[1], &id), 1_284_000);
    assert_eq!(f.token.balance(&f.client.address), 0);
    assert_eq!(f.token.balance(&f.fee), 80_000);

    // Ship timeout returns the same remainder, shipping included.
    let g = setup();
    let id = create_shipping(
        &g,
        vec![&g.env, variant(&g.env, 1_000_000, 5)],
        3,
        3_000_000,
        5,
        0,
        500_000,
    );
    g.client.contribute(&g.buyers[0], &id, &0, &2);
    g.client.contribute(&g.buyers[1], &id, &0, &2);
    g.env.ledger().set_timestamp(2_001);
    g.client.release_production(&g.seller, &id);
    g.env.ledger().set_timestamp(2_001 + 604_800 + 1);
    assert_eq!(g.client.finalize_ship_timeout(&id), 2_568_000);
    assert_eq!(g.client.claim_dispute_share(&g.buyers[0], &id), 1_284_000);
    assert_eq!(g.client.claim_dispute_share(&g.buyers[1], &id), 1_284_000);
    assert_eq!(g.token.balance(&g.client.address), 0);

    // Seller silence pre-production, arbiter gives seller everything:
    // fee is 2% of product only, shipping passes to the seller whole.
    let h = setup();
    let id = create_shipping(
        &h,
        vec![&h.env, variant(&h.env, 1_000_000, 5)],
        3,
        3_000_000,
        5,
        0,
        500_000,
    );
    for b in &h.buyers {
        h.client.contribute(b, &id, &0, &1);
    }
    h.env.ledger().set_timestamp(2_000 + 7 * 86_400 + 1);
    h.client.dispute(&h.buyers[0], &id);
    assert_eq!(h.client.get_campaign(&id).remaining_locked, 4_500_000);
    // product 3_000_000, shipping 1_500_000, fee 60_000.
    assert_eq!(
        h.client.resolve_dispute(&h.arbiter, &id, &10_000),
        4_440_000
    );
    assert_eq!(h.token.balance(&h.seller), 4_440_000);
    assert_eq!(h.token.balance(&h.fee), 60_000);
    assert_eq!(h.client.get_campaign(&id).dispute_buyer_pool, 0);
    assert_eq!(h.client.claim_dispute_share(&h.buyers[0], &id), 0);
    assert_eq!(h.token.balance(&h.client.address), 0);

    // Partial pre-production split: seller gross is half the product
    // plus half the shipping, fee only on the product half.
    let k = setup();
    let id = create_shipping(
        &k,
        vec![&k.env, variant(&k.env, 1_000_000, 5)],
        3,
        3_000_000,
        5,
        0,
        500_000,
    );
    for b in &k.buyers {
        k.client.contribute(b, &id, &0, &1);
    }
    k.env.ledger().set_timestamp(2_000 + 7 * 86_400 + 1);
    k.client.dispute(&k.buyers[1], &id);
    // seller gross 1_500_000 product + 750_000 shipping, fee 30_000.
    assert_eq!(k.client.resolve_dispute(&k.arbiter, &id, &5_000), 2_220_000);
    assert_eq!(k.token.balance(&k.fee), 30_000);
    assert_eq!(k.client.get_campaign(&id).dispute_buyer_pool, 2_250_000);
    for b in &k.buyers {
        assert_eq!(k.client.claim_dispute_share(b, &id), 750_000);
    }
    assert_eq!(k.token.balance(&k.client.address), 0);
}


#[test]
fn confirmed_buyers_excluded_from_dispute_pool_snapshot() {
    let f = setup();
    let id = create(&f);
    for b in &f.buyers {
        f.client.contribute(b, &id, &0, &1);
    }
    f.env.ledger().set_timestamp(2_001);
    f.client.release_production(&f.seller, &id);
    f.client.mark_shipped(&f.seller, &id, &hash(&f.env, 8));
    f.client.confirm_received(&f.buyers[0], &id);
    f.client.dispute(&f.buyers[1], &id);
    let c = f.client.get_campaign(&id);
    // Buyer 0 confirmed, so only buyers 1 and 2 are in the snapshot.
    assert_eq!(c.dispute_eligible_total, 2_000_000);
    assert_eq!(f.client.resolve_dispute(&f.arbiter, &id, &0), 0);
    assert_eq!(f.client.get_campaign(&id).dispute_buyer_pool, 1_176_000);
    assert!(f.client.try_claim_dispute_share(&f.buyers[0], &id).is_err());
    assert_eq!(f.client.claim_dispute_share(&f.buyers[1], &id), 588_000);
    assert_eq!(f.client.claim_dispute_share(&f.buyers[2], &id), 588_000);
    assert_eq!(f.token.balance(&f.client.address), 0);
}

#[test]
fn dispute_closes_at_review_expiry_boundary() {
    let f = setup();
    let id = create(&f);
    for b in &f.buyers {
        f.client.contribute(b, &id, &0, &1);
    }
    f.env.ledger().set_timestamp(2_001);
    f.client.release_production(&f.seller, &id);
    f.client.mark_shipped(&f.seller, &id, &hash(&f.env, 9));
    // One second before expiry a buyer dispute still freezes.
    f.env.ledger().set_timestamp(2_001 + 86_400 - 1);
    f.client.dispute(&f.buyers[0], &id);
    assert_eq!(f.client.get_campaign(&id).status, Status::Disputed);

    let g = setup();
    let id = create(&g);
    for b in &g.buyers {
        g.client.contribute(b, &id, &0, &1);
    }
    g.env.ledger().set_timestamp(2_001);
    g.client.release_production(&g.seller, &id);
    g.client.mark_shipped(&g.seller, &id, &hash(&g.env, 9));
    // At expiry final release is due; neither side can dispute.
    g.env.ledger().set_timestamp(2_001 + 86_400);
    assert!(g.client.try_dispute(&g.buyers[0], &id).is_err());
    assert!(g.client.try_dispute(&g.seller, &id).is_err());
    assert_eq!(g.client.release_final(&id), 1_176_000);
    assert_eq!(g.client.get_campaign(&id).status, Status::Completed);
}

#[test]
fn impossible_campaign_terms_rejected() {
    let f = setup();
    let h = hash(&f.env, 1);
    // Variant capacity 2 cannot reach min_units 3.
    assert!(f.client.try_create_campaign(
        &f.seller, &f.arbiter, &None,
        &vec![&f.env, variant(&f.env, 1_000_000, 2)],
        &3, &3_000_000, &5, &0, &2_000, &6_000, &86_400, &604_800, &h, &0,
    ).is_err());
    // Priciest allocation within max_units is 5_000_000 < min_raised.
    assert!(f.client.try_create_campaign(
        &f.seller, &f.arbiter, &None,
        &vec![&f.env, variant(&f.env, 1_000_000, 5)],
        &3, &6_000_000, &5, &0, &2_000, &6_000, &86_400, &604_800, &h, &0,
    ).is_err());
    // Cheapest 3 units cost 3_000_000, already above max_raised.
    assert!(f.client.try_create_campaign(
        &f.seller, &f.arbiter, &None,
        &vec![&f.env, variant(&f.env, 1_000_000, 5)],
        &3, &2_000_000, &5, &2_500_000, &2_000, &6_000, &86_400, &604_800, &h, &0,
    ).is_err());
    // Mixed prices: priciest 2 units are 2 x 2_000_000, so a
    // 4_500_000 target is impossible even though capacity is ample.
    assert!(f.client.try_create_campaign(
        &f.seller, &f.arbiter, &None,
        &vec![
            &f.env,
            variant(&f.env, 1_000_000, 5),
            variant(&f.env, 2_000_000, 5),
        ],
        &1, &4_500_000, &2, &0, &2_000, &6_000, &86_400, &604_800, &h, &0,
    ).is_err());
    // Boundary-feasible terms still create.
    assert!(f.client.try_create_campaign(
        &f.seller, &f.arbiter, &None,
        &vec![&f.env, variant(&f.env, 1_000_000, 3)],
        &3, &3_000_000, &3, &3_000_000, &2_000, &6_000, &86_400, &604_800, &h, &0,
    ).is_ok());
}
