#![cfg(test)]
use super::*;
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env, IntoVal,
};

fn setup(env: &Env) -> (OrbitEscrowClient<'_>, TokenClient<'_>, Address, Address) {
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = Address::generate(env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let token = TokenClient::new(env, &sac.address());
    let contract_id = env.register(OrbitEscrow, (sac.address(),));
    let client_addr = Address::generate(env);
    let worker = Address::generate(env);
    StellarAssetClient::new(env, &sac.address()).mint(&client_addr, &1_000_000);
    (OrbitEscrowClient::new(env, &contract_id), token, client_addr, worker)
}
fn hash(env: &Env, b: u8) -> BytesN<32> { BytesN::from_array(env, &[b; 32]) }

/// Authorize exactly one party for exactly one call, then restore mock-all.
/// This is the negative control mock_all_auths cannot provide: a worker or
/// third party holding a valid auth entry still cannot act as the client.
fn only_auth(env: &Env, escrow: &OrbitEscrowClient, who: &Address, fn_name: &'static str, id: u64) {
    env.mock_auths(&[MockAuth {
        address: who,
        invoke: &MockAuthInvoke {
            contract: &escrow.address,
            fn_name,
            args: (id,).into_val(env),
            sub_invokes: &[],
        },
    }]);
}

#[test]
fn i1_only_client_releases_i2_only_worker_delivers() {
    let env = Env::default();
    let (escrow, token, client, worker) = setup(&env);
    let attacker = Address::generate(&env);
    let id = escrow.create(&client, &worker, &400_000, &2_000, &100, &hash(&env, 1));

    // I2 negative: client and third party cannot deliver.
    only_auth(&env, &escrow, &client, "deliver", id);
    assert!(escrow.try_deliver(&id, &hash(&env, 2)).is_err());
    only_auth(&env, &escrow, &attacker, "deliver", id);
    assert!(escrow.try_deliver(&id, &hash(&env, 2)).is_err());
    // No auth at all cannot deliver either.
    env.mock_auths(&[]);
    assert!(escrow.try_deliver(&id, &hash(&env, 2)).is_err());

    env.mock_all_auths();
    escrow.deliver(&id, &hash(&env, 2));

    // I1 negative: worker and third party cannot release.
    only_auth(&env, &escrow, &worker, "release", id);
    assert!(escrow.try_release(&id).is_err());
    only_auth(&env, &escrow, &attacker, "release", id);
    assert!(escrow.try_release(&id).is_err());
    env.mock_auths(&[]);
    assert!(escrow.try_release(&id).is_err());
    assert_eq!(token.balance(&escrow.address), 400_000);
    assert_eq!(token.balance(&worker), 0);

    // Positive control: the recorded client releases.
    env.mock_all_auths();
    escrow.release(&id);
    assert_eq!(token.balance(&worker), 400_000);
    assert_eq!(escrow.get_escrow(&id).status, Status::Released);
}

#[test]
fn i3_i4_i9_i10_refund_timing_double_spend_terminal() {
    let env = Env::default();
    let (escrow, token, client, worker) = setup(&env);
    let id = escrow.create(&client, &worker, &100_000, &2_000, &100, &hash(&env, 1));
    assert!(escrow.try_refund(&id).is_err()); // I3 too early
    assert!(escrow.try_deliver(&id, &hash(&env, 0)).is_err()); // zero hash
    escrow.deliver(&id, &hash(&env, 2));
    assert!(escrow.try_deliver(&id, &hash(&env, 3)).is_err()); // I9 second deliver
    env.ledger().set_timestamp(2_001);
    assert!(escrow.try_refund(&id).is_err()); // I3 delivered cannot refund
    escrow.release(&id);
    // I4/I10 terminal Released rejects every mutation.
    assert!(escrow.try_release(&id).is_err());
    assert!(escrow.try_refund(&id).is_err());
    assert!(escrow.try_auto_release(&id).is_err());
    assert!(escrow.try_deliver(&id, &hash(&env, 4)).is_err());
    assert_eq!(token.balance(&worker), 100_000);

    // Refunded is terminal too, and late deliver fails (I9).
    env.ledger().set_timestamp(1_000);
    let id2 = escrow.create(&client, &worker, &50_000, &2_000, &100, &hash(&env, 1));
    env.ledger().set_timestamp(2_001);
    assert!(escrow.try_deliver(&id2, &hash(&env, 2)).is_err());
    escrow.refund(&id2);
    assert!(escrow.try_refund(&id2).is_err());
    assert!(escrow.try_release(&id2).is_err());
    assert!(escrow.try_auto_release(&id2).is_err());
    assert!(escrow.try_deliver(&id2, &hash(&env, 2)).is_err());
}

#[test]
fn i5_record_immutable_i7_exact_pull() {
    let env = Env::default();
    let (escrow, token, client, worker) = setup(&env);
    let id = escrow.create(&client, &worker, &400_000, &2_000, &100, &hash(&env, 1));
    // I7 exact pull.
    assert_eq!(token.balance(&client), 600_000);
    assert_eq!(token.balance(&escrow.address), 400_000);
    let before = escrow.get_escrow(&id);
    escrow.deliver(&id, &hash(&env, 2));
    let after = escrow.get_escrow(&id);
    // I5 recorded terms never move across transitions.
    assert_eq!(before.client, after.client);
    assert_eq!(before.worker, after.worker);
    assert_eq!(before.amount, after.amount);
    assert_eq!(before.deadline, after.deadline);
    assert_eq!(before.review_secs, after.review_secs);
    assert_eq!(before.terms_hash, after.terms_hash);
    escrow.release(&id);
    let done = escrow.get_escrow(&id);
    assert_eq!(done.amount, 400_000);
    assert_eq!(done.terms_hash, hash(&env, 1));
}

#[test]
fn i6_conservation_many_escrows() {
    let env = Env::default();
    let (escrow, token, client, worker) = setup(&env);
    let a = escrow.create(&client, &worker, &100_000, &2_000, &100, &hash(&env, 1));
    let b = escrow.create(&client, &worker, &200_000, &2_000, &100, &hash(&env, 1));
    let c = escrow.create(&client, &worker, &300_000, &9_000, &100, &hash(&env, 1));
    assert_eq!(token.balance(&escrow.address), 600_000);
    escrow.deliver(&a, &hash(&env, 2));
    escrow.release(&a);
    assert_eq!(token.balance(&escrow.address), 500_000); // b + c still locked
    env.ledger().set_timestamp(2_001);
    escrow.refund(&b);
    assert_eq!(token.balance(&escrow.address), 300_000); // only c
    assert_eq!(token.balance(&worker), 100_000);
    assert_eq!(token.balance(&client), 600_000);
    escrow.deliver(&c, &hash(&env, 2));
    escrow.release(&c);
    assert_eq!(token.balance(&escrow.address), 0);
    assert_eq!(token.balance(&client) + token.balance(&worker), 1_000_000);
}

#[test]
fn i8_invalid_inputs_rejected() {
    let env = Env::default();
    let (escrow, _token, client, worker) = setup(&env);
    assert!(escrow.try_create(&client, &worker, &0, &2_000, &100, &hash(&env, 1)).is_err());
    assert!(escrow.try_create(&client, &worker, &-10, &2_000, &100, &hash(&env, 1)).is_err());
    assert!(escrow.try_create(&client, &worker, &10, &500, &100, &hash(&env, 1)).is_err());
    assert!(escrow.try_create(&client, &worker, &10, &1_000, &100, &hash(&env, 1)).is_err());
    assert!(escrow.try_create(&client, &client, &10, &2_000, &100, &hash(&env, 1)).is_err());
    assert!(escrow.try_create(&client, &worker, &10, &2_000, &100, &hash(&env, 0)).is_err());
    assert!(escrow.try_create(&client, &worker, &10, &2_000, &0, &hash(&env, 1)).is_err());
    assert!(escrow.try_create(&client, &worker, &10, &2_000, &(31 * 24 * 3600), &hash(&env, 1)).is_err());
    assert!(escrow.try_get_escrow(&99).is_err());
    assert!(escrow.try_deliver(&99, &hash(&env, 2)).is_err());
    assert!(escrow.try_release(&99).is_err());
}

#[test]
fn i11_auto_release_only_after_review_from_delivered() {
    let env = Env::default();
    let (escrow, token, client, worker) = setup(&env);
    let id = escrow.create(&client, &worker, &50_000, &9_000, &100, &hash(&env, 1));
    assert!(escrow.try_auto_release(&id).is_err()); // Funded
    escrow.deliver(&id, &hash(&env, 2));
    assert!(escrow.try_auto_release(&id).is_err()); // too early
    env.ledger().set_timestamp(1_100);
    assert!(escrow.try_auto_release(&id).is_err()); // boundary still early
    env.ledger().set_timestamp(1_101);
    escrow.auto_release(&id);
    assert_eq!(token.balance(&worker), 50_000);
}

#[test]
fn events_published_per_transition() {
    let env = Env::default();
    let (escrow, _token, client, worker) = setup(&env);
    // env.events() holds the last invocation only, so check each step.
    let id = escrow.create(&client, &worker, &10_000, &2_000, &100, &hash(&env, 1));
    assert_eq!(env.events().all().filter_by_contract(&escrow.address).events().len(), 1);
    escrow.deliver(&id, &hash(&env, 2));
    assert_eq!(env.events().all().filter_by_contract(&escrow.address).events().len(), 1);
    escrow.release(&id);
    assert_eq!(env.events().all().filter_by_contract(&escrow.address).events().len(), 1);
}
