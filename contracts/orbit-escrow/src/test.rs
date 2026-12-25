#![cfg(test)]
extern crate std;
use super::*;
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, Bytes, BytesN, Env, IntoVal,
};
use std::vec::Vec;

fn setup(env: &Env) -> (OrbitEscrowClient<'_>, TokenClient<'_>, Address, Address, Address) {
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let admin = Address::generate(env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let token = TokenClient::new(env, &sac.address());
    let contract_id = env.register(OrbitEscrow, (sac.address(),));
    let client_addr = Address::generate(env);
    let worker = Address::generate(env);
    let arbiter = Address::generate(env);
    StellarAssetClient::new(env, &sac.address()).mint(&client_addr, &1_000_000);
    (OrbitEscrowClient::new(env, &contract_id), token, client_addr, worker, arbiter)
}
fn hash(env: &Env, b: u8) -> BytesN<32> { BytesN::from_array(env, &[b; 32]) }

fn accept_std(escrow: &OrbitEscrowClient, id: u64) {
    let e = escrow.get_escrow(&id);
    escrow.accept(&id, &e.terms_hash, &e.arbiter, &e.review_secs, &e.amount);
}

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
    let (escrow, token, client, worker, arbiter) = setup(&env);
    let attacker = Address::generate(&env);
    let id = escrow.create(&client, &worker, &arbiter, &400_000, &2_000, &100, &hash(&env, 1));

    only_auth(&env, &escrow, &client, "deliver", id);
    assert!(escrow.try_deliver(&id, &hash(&env, 2)).is_err());
    only_auth(&env, &escrow, &attacker, "deliver", id);
    assert!(escrow.try_deliver(&id, &hash(&env, 2)).is_err());
    env.mock_auths(&[]);
    assert!(escrow.try_deliver(&id, &hash(&env, 2)).is_err());

    env.mock_all_auths();
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 2));

    only_auth(&env, &escrow, &worker, "release", id);
    assert!(escrow.try_release(&id).is_err());
    only_auth(&env, &escrow, &attacker, "release", id);
    assert!(escrow.try_release(&id).is_err());
    env.mock_auths(&[]);
    assert!(escrow.try_release(&id).is_err());
    assert_eq!(token.balance(&escrow.address), 400_000);
    assert_eq!(token.balance(&worker), 0);

    env.mock_all_auths();
    escrow.release(&id);
    assert_eq!(token.balance(&worker), 400_000);
    assert_eq!(escrow.get_escrow(&id).status, Status::Released);
}

#[test]
fn i3_i4_i9_i10_refund_timing_double_spend_terminal() {
    let env = Env::default();
    let (escrow, token, client, worker, arbiter) = setup(&env);
    let id = escrow.create(&client, &worker, &arbiter, &100_000, &2_000, &100, &hash(&env, 1));
    assert!(escrow.try_refund(&id).is_err());
    assert!(escrow.try_deliver(&id, &hash(&env, 0)).is_err());
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 2));
    assert!(escrow.try_deliver(&id, &hash(&env, 3)).is_err());
    env.ledger().set_timestamp(2_001);
    assert!(escrow.try_refund(&id).is_err());
    escrow.release(&id);
    assert!(escrow.try_release(&id).is_err());
    assert!(escrow.try_refund(&id).is_err());
    assert!(escrow.try_auto_release(&id).is_err());
    assert!(escrow.try_dispute(&id).is_err());
    assert!(escrow.try_deliver(&id, &hash(&env, 4)).is_err());
    assert_eq!(token.balance(&worker), 100_000);

    env.ledger().set_timestamp(1_000);
    let id2 = escrow.create(&client, &worker, &arbiter, &50_000, &2_000, &100, &hash(&env, 1));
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
    let (escrow, token, client, worker, arbiter) = setup(&env);
    let id = escrow.create(&client, &worker, &arbiter, &400_000, &2_000, &100, &hash(&env, 1));
    assert_eq!(token.balance(&client), 600_000);
    assert_eq!(token.balance(&escrow.address), 400_000);
    let before = escrow.get_escrow(&id);
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 2));
    let after = escrow.get_escrow(&id);
    assert_eq!(before.client, after.client);
    assert_eq!(before.worker, after.worker);
    assert_eq!(before.arbiter, after.arbiter);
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
    let (escrow, token, client, worker, arbiter) = setup(&env);
    let a = escrow.create(&client, &worker, &arbiter, &100_000, &2_000, &100, &hash(&env, 1));
    let b = escrow.create(&client, &worker, &arbiter, &200_000, &2_000, &100, &hash(&env, 1));
    let c = escrow.create(&client, &worker, &arbiter, &300_000, &9_000, &100, &hash(&env, 1));
    assert_eq!(token.balance(&escrow.address), 600_000);
    accept_std(&escrow, a);
    escrow.deliver(&a, &hash(&env, 2));
    escrow.release(&a);
    assert_eq!(token.balance(&escrow.address), 500_000);
    env.ledger().set_timestamp(2_001);
    escrow.refund(&b);
    assert_eq!(token.balance(&escrow.address), 300_000);
    assert_eq!(token.balance(&worker), 100_000);
    assert_eq!(token.balance(&client), 600_000);
    accept_std(&escrow, c);
    escrow.deliver(&c, &hash(&env, 2));
    escrow.release(&c);
    assert_eq!(token.balance(&escrow.address), 0);
    assert_eq!(token.balance(&client) + token.balance(&worker), 1_000_000);
}

#[test]
fn i8_invalid_inputs_rejected() {
    let env = Env::default();
    let (escrow, _token, client, worker, arbiter) = setup(&env);
    assert!(escrow.try_create(&client, &worker, &arbiter, &0, &2_000, &100, &hash(&env, 1)).is_err());
    assert!(escrow.try_create(&client, &worker, &arbiter, &-10, &2_000, &100, &hash(&env, 1)).is_err());
    assert!(escrow.try_create(&client, &worker, &arbiter, &10, &500, &100, &hash(&env, 1)).is_err());
    assert!(escrow.try_create(&client, &worker, &arbiter, &10, &1_000, &100, &hash(&env, 1)).is_err());
    // Deadline cap: 60 days from now (now = 1_000).
    assert!(escrow.try_create(&client, &worker, &arbiter, &10, &(1_000 + 61 * 24 * 3600), &100, &hash(&env, 1)).is_err());
    assert!(escrow.try_create(&client, &client, &arbiter, &10, &2_000, &100, &hash(&env, 1)).is_err());
    // Arbiter must differ from both parties.
    assert!(escrow.try_create(&client, &worker, &client, &10, &2_000, &100, &hash(&env, 1)).is_err());
    assert!(escrow.try_create(&client, &worker, &worker, &10, &2_000, &100, &hash(&env, 1)).is_err());
    assert!(escrow.try_create(&client, &worker, &arbiter, &10, &2_000, &100, &hash(&env, 0)).is_err());
    assert!(escrow.try_create(&client, &worker, &arbiter, &10, &2_000, &0, &hash(&env, 1)).is_err());
    assert!(escrow.try_create(&client, &worker, &arbiter, &10, &2_000, &(31 * 24 * 3600), &hash(&env, 1)).is_err());
    assert!(escrow.try_get_escrow(&99).is_err());
    assert!(escrow.try_deliver(&99, &hash(&env, 2)).is_err());
    assert!(escrow.try_release(&99).is_err());
}

#[test]
fn i11_auto_release_only_after_review_from_delivered() {
    let env = Env::default();
    let (escrow, token, client, worker, arbiter) = setup(&env);
    let id = escrow.create(&client, &worker, &arbiter, &50_000, &9_000, &100, &hash(&env, 1));
    assert!(escrow.try_auto_release(&id).is_err());
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 2));
    assert!(escrow.try_auto_release(&id).is_err());
    env.ledger().set_timestamp(1_100);
    assert!(escrow.try_auto_release(&id).is_err());
    env.ledger().set_timestamp(1_101);
    escrow.auto_release(&id);
    assert_eq!(token.balance(&worker), 50_000);
}

#[test]
fn events_published_per_transition() {
    let env = Env::default();
    let (escrow, _token, client, worker, arbiter) = setup(&env);
    let id = escrow.create(&client, &worker, &arbiter, &10_000, &2_000, &100, &hash(&env, 1));
    assert_eq!(env.events().all().filter_by_contract(&escrow.address).events().len(), 1);
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 2));
    assert_eq!(env.events().all().filter_by_contract(&escrow.address).events().len(), 1);
    escrow.dispute(&id);
    assert_eq!(env.events().all().filter_by_contract(&escrow.address).events().len(), 1);
    escrow.resolve_dispute(&id, &5_000);
    assert_eq!(env.events().all().filter_by_contract(&escrow.address).events().len(), 1);
}

// ---- Dispute path (H-2) ----

#[test]
fn dispute_freezes_payment_and_arbiter_splits() {
    let env = Env::default();
    let (escrow, token, client, worker, arbiter) = setup(&env);
    let id = escrow.create(&client, &worker, &arbiter, &100_000, &9_000, &100, &hash(&env, 1));
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 9)); // junk hash
    escrow.dispute(&id);
    assert_eq!(escrow.get_escrow(&id).status, Status::Disputed);
    // Frozen: auto-release cannot pay while disputed. The arbiter
    // resolves inside its one review window (audit K-1).
    env.ledger().set_timestamp(1_050);
    assert!(escrow.try_auto_release(&id).is_err());
    assert!(escrow.try_refund(&id).is_err());
    // Arbiter awards the worker a quarter for partial work.
    escrow.resolve_dispute(&id, &2_500);
    assert_eq!(token.balance(&worker), 25_000);
    assert_eq!(token.balance(&client), 975_000);
    assert_eq!(escrow.get_escrow(&id).status, Status::Split);
    // Terminal.
    assert!(escrow.try_resolve_dispute(&id, &5_000).is_err());
    assert!(escrow.try_claim_dispute_timeout(&id).is_err());
}

#[test]
fn dispute_timeout_splits_half_late_dispute_rejected() {
    let env = Env::default();
    let (escrow, token, client, worker, arbiter) = setup(&env);
    let id = escrow.create(&client, &worker, &arbiter, &100_000, &9_000, &100, &hash(&env, 1));
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 9));
    escrow.dispute(&id);
    assert!(escrow.try_claim_dispute_timeout(&id).is_err()); // arbiter still has time
    env.ledger().set_timestamp(1_101);
    escrow.claim_dispute_timeout(&id);
    assert_eq!(token.balance(&worker), 50_000);
    assert_eq!(token.balance(&client), 950_000);
    assert_eq!(escrow.get_escrow(&id).status, Status::Split);

    // A dispute after the review window is too late; silence pays.
    let id2 = escrow.create(&client, &worker, &arbiter, &10_000, &9_000, &100, &hash(&env, 1));
    accept_std(&escrow, id2);
    escrow.deliver(&id2, &hash(&env, 2));
    env.ledger().set_timestamp(1_202);
    assert!(escrow.try_dispute(&id2).is_err());
    escrow.auto_release(&id2);
    assert_eq!(token.balance(&worker), 60_000);
}

#[test]
fn only_arbiter_resolves_and_share_bounded() {
    let env = Env::default();
    let (escrow, token, client, worker, arbiter) = setup(&env);
    let id = escrow.create(&client, &worker, &arbiter, &100_000, &9_000, &100, &hash(&env, 1));
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 9));
    // Worker and third party cannot dispute as the client.
    only_auth(&env, &escrow, &worker, "dispute", id);
    assert!(escrow.try_dispute(&id).is_err());
    env.mock_all_auths();
    escrow.dispute(&id);
    // Client/worker auth does not satisfy the arbiter check.
    env.mock_auths(&[MockAuth {
        address: &client,
        invoke: &MockAuthInvoke {
            contract: &escrow.address,
            fn_name: "resolve_dispute",
            args: (id, 0u32).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    assert!(escrow.try_resolve_dispute(&id, &0).is_err());
    env.mock_all_auths();
    assert!(escrow.try_resolve_dispute(&id, &10_001).is_err());
    // Client can still release in full from Disputed (work fixed).
    escrow.release(&id);
    assert_eq!(token.balance(&worker), 100_000);
    assert_eq!(escrow.get_escrow(&id).status, Status::Released);
}

// ---- Post-quantum path (H-1, M-1, M-2) ----

type PqKey = ml_dsa::SigningKey<ml_dsa::MlDsa65>;

fn pq_key(seed: u8) -> PqKey {
    ml_dsa::SigningKey::<ml_dsa::MlDsa65>::from_seed(&ml_dsa::Seed::from([seed; 32]))
}
fn pq_pk(env: &Env, sk: &PqKey) -> BytesN<1952> {
    use ml_dsa::Keypair as _;
    let enc = sk.verifying_key().encode();
    let mut buf = [0u8; 1952];
    buf.copy_from_slice(&enc);
    BytesN::from_array(env, &buf)
}

/// Mirror of the contract's canonical v2 message, for signing in tests.
#[allow(clippy::too_many_arguments)]
fn pq_msg(
    env: &Env, ctx: &[u8], escrow: &OrbitEscrowClient, token: &TokenClient,
    client: &Address, worker: &Address, arbiter: &Address, id: u64, amount: i128,
    deadline: u64, review: u64, terms: u8, delivery: Option<u8>, pk: &BytesN<1952>, nonce: u64,
) -> Vec<u8> {
    let mut m = Vec::new();
    m.extend_from_slice(ctx);
    m.extend_from_slice(&env.ledger().network_id().to_array());
    for addr in [&escrow.address, client, worker, arbiter, &token.address] {
        let s = addr.to_string();
        let len = s.len() as u32;
        m.extend_from_slice(&len.to_be_bytes());
        let mut buf = [0u8; 56];
        s.copy_into_slice(&mut buf[..len as usize]);
        m.extend_from_slice(&buf[..len as usize]);
    }
    m.extend_from_slice(&id.to_be_bytes());
    m.extend_from_slice(&amount.to_be_bytes());
    m.extend_from_slice(&deadline.to_be_bytes());
    m.extend_from_slice(&review.to_be_bytes());
    m.extend_from_slice(&[terms; 32]);
    m.extend_from_slice(&[delivery.unwrap_or(0); 32]);
    let key_hash = env.crypto().sha256(&Bytes::from_slice(env, &pk.to_array()));
    m.extend_from_slice(&key_hash.to_array());
    m.extend_from_slice(&nonce.to_be_bytes());
    m
}

fn pq_sign(env: &Env, sk: &PqKey, ctx: &[u8], msg: &[u8]) -> BytesN<3309> {
    let sig = sk.expanded_key().sign_deterministic(msg, ctx).unwrap().encode();
    let mut buf = [0u8; 3309];
    buf.copy_from_slice(&sig);
    BytesN::from_array(env, &buf)
}

/// Create a PQ escrow with the standard test terms:
/// amount 100_000, deadline 9_000, review 100, terms hash [1; 32].
fn create_pq_std(
    env: &Env, escrow: &OrbitEscrowClient, token: &TokenClient,
    client: &Address, worker: &Address, arbiter: &Address, sk: &PqKey, nonce: u64,
) -> u64 {
    let pk = pq_pk(env, sk);
    let msg = pq_msg(env, b"keptly-pop-v2", escrow, token, client, worker, arbiter,
                     0, 100_000, 9_000, 100, 1, None, &pk, nonce);
    let pop = pq_sign(env, sk, b"keptly-pop-v2", &msg);
    escrow.create_pq(client, worker, arbiter, &100_000, &9_000, &100, &hash(env, 1),
                     &pk, &pop, &nonce)
}

fn pq_action_sig(
    env: &Env, escrow: &OrbitEscrowClient, token: &TokenClient,
    client: &Address, worker: &Address, arbiter: &Address, sk: &PqKey,
    ctx: &[u8], id: u64, delivery: u8,
) -> (BytesN<1952>, BytesN<3309>) {
    let pk = pq_pk(env, sk);
    let msg = pq_msg(env, ctx, escrow, token, client, worker, arbiter,
                     id, 100_000, 9_000, 100, 1, Some(delivery), &pk, 0);
    let sig = pq_sign(env, sk, ctx, &msg);
    (pk, sig)
}

#[test]
fn pq_create_requires_proof_of_possession() {
    let env = Env::default();
    let (escrow, token, client, worker, arbiter) = setup(&env);
    let sk = pq_key(7);
    let pk = pq_pk(&env, &sk);

    // Junk key: random bytes as the public key, signature by a real
    // key over the junk key's hash. Verification must trap and no
    // funds may move, so a lost/junk key can never be bound (M-2).
    let junk_pk = BytesN::from_array(&env, &[42u8; 1952]);
    let msg = pq_msg(&env, b"keptly-pop-v2", &escrow, &token, &client, &worker, &arbiter,
                     0, 100_000, 9_000, 100, 1, None, &junk_pk, 1);
    let pop = pq_sign(&env, &sk, b"keptly-pop-v2", &msg);
    assert!(escrow.try_create_pq(&client, &worker, &arbiter, &100_000, &9_000, &100,
                                 &hash(&env, 1), &junk_pk, &pop, &1).is_err());
    assert_eq!(token.balance(&client), 1_000_000);

    // Right key, wrong nonce in the signed message.
    let msg = pq_msg(&env, b"keptly-pop-v2", &escrow, &token, &client, &worker, &arbiter,
                     0, 100_000, 9_000, 100, 1, None, &pk, 999);
    let pop = pq_sign(&env, &sk, b"keptly-pop-v2", &msg);
    assert!(escrow.try_create_pq(&client, &worker, &arbiter, &100_000, &9_000, &100,
                                 &hash(&env, 1), &pk, &pop, &1).is_err());
    assert_eq!(token.balance(&client), 1_000_000);

    // Valid proof-of-possession binds the key and records the scheme.
    let id = create_pq_std(&env, &escrow, &token, &client, &worker, &arbiter, &sk, 1);
    let view = escrow.get_escrow(&id);
    assert_eq!(view.pq_scheme, 65);
    assert!(view.pq_key_hash.is_some());
    assert_eq!(token.balance(&escrow.address), 100_000);
}

#[test]
fn pq_release_hybrid_no_bypass_message_bound() {
    let env = Env::default();
    let (escrow, token, client, worker, arbiter) = setup(&env);
    let sk = pq_key(7);
    let attacker = pq_key(8);
    let id = create_pq_std(&env, &escrow, &token, &client, &worker, &arbiter, &sk, 1);
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 2));

    // No plain bypasses: release, dispute, auto-release all rejected,
    // even long after the review window (H-1).
    assert!(escrow.try_release(&id).is_err());
    assert!(escrow.try_dispute(&id).is_err());
    env.ledger().set_timestamp(5_000);
    assert!(escrow.try_auto_release(&id).is_err());
    env.ledger().set_timestamp(1_000);

    // Attacker's key is not the bound key.
    let (apk, asig) = pq_action_sig(&env, &escrow, &token, &client, &worker, &arbiter,
                                    &attacker, b"keptly-release-v2", id, 2);
    assert!(escrow.try_release_pq(&id, &apk, &asig).is_err());

    // Right key, corrupted signature traps in host verification.
    let (pk, sig) = pq_action_sig(&env, &escrow, &token, &client, &worker, &arbiter,
                                  &sk, b"keptly-release-v2", id, 2);
    let mut bad = sig.to_array();
    bad[100] ^= 1;
    assert!(escrow.try_release_pq(&id, &pk, &BytesN::from_array(&env, &bad)).is_err());

    // Replay: a valid approval for a second escrow (same parties,
    // amount, delivery hash) does not release the first (M-1).
    let id2 = create_pq_std(&env, &escrow, &token, &client, &worker, &arbiter, &sk, 2);
    accept_std(&escrow, id2);
    escrow.deliver(&id2, &hash(&env, 2));
    let (pk2, sig2) = pq_action_sig(&env, &escrow, &token, &client, &worker, &arbiter,
                                    &sk, b"keptly-release-v2", id2, 2);
    assert!(escrow.try_release_pq(&id, &pk2, &sig2).is_err());
    // Cross-context: a dispute signature is not a release signature.
    let (pkd, sigd) = pq_action_sig(&env, &escrow, &token, &client, &worker, &arbiter,
                                    &sk, b"keptly-dispute-v2", id, 2);
    assert!(escrow.try_release_pq(&id, &pkd, &sigd).is_err());
    assert_eq!(token.balance(&worker), 0);

    // Valid hybrid approval pays exactly, on both escrows.
    escrow.release_pq(&id, &pk, &sig);
    assert_eq!(token.balance(&worker), 100_000);
    assert_eq!(escrow.get_escrow(&id).status, Status::Released);
    escrow.release_pq(&id2, &pk2, &sig2);
    assert_eq!(token.balance(&worker), 200_000);
}

#[test]
fn pq_dispute_freezes_and_arbiter_refunds_junk() {
    let env = Env::default();
    let (escrow, token, client, worker, arbiter) = setup(&env);
    let sk = pq_key(7);
    let id = create_pq_std(&env, &escrow, &token, &client, &worker, &arbiter, &sk, 1);
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 9)); // junk hash
    let (pk, sig) = pq_action_sig(&env, &escrow, &token, &client, &worker, &arbiter,
                                  &sk, b"keptly-dispute-v2", id, 9);
    escrow.dispute_pq(&id, &pk, &sig);
    assert_eq!(escrow.get_escrow(&id).status, Status::Disputed);
    env.ledger().set_timestamp(1_050);
    assert!(escrow.try_auto_release(&id).is_err());
    assert!(escrow.try_escalate_silence(&id).is_err());
    escrow.resolve_dispute(&id, &0);
    assert_eq!(token.balance(&worker), 0);
    assert_eq!(token.balance(&client), 1_000_000);
    assert_eq!(escrow.get_escrow(&id).status, Status::Refunded);
}

#[test]
fn pq_silence_escalation_pays_worker_eventually() {
    let env = Env::default();
    let (escrow, token, client, worker, arbiter) = setup(&env);
    let sk = pq_key(7);
    let id = create_pq_std(&env, &escrow, &token, &client, &worker, &arbiter, &sk, 1);
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 2)); // delivered at t=1_000, review 100
    // Too early: review window, then grace window must both pass.
    env.ledger().set_timestamp(1_101);
    assert!(escrow.try_escalate_silence(&id).is_err());
    env.ledger().set_timestamp(1_200);
    assert!(escrow.try_escalate_silence(&id).is_err());
    env.ledger().set_timestamp(1_201);
    escrow.escalate_silence(&id);
    assert_eq!(escrow.get_escrow(&id).status, Status::Disputed);
    // Arbiter gets a full review window before the timeout pays.
    assert!(escrow.try_claim_dispute_timeout(&id).is_err());
    env.ledger().set_timestamp(1_302);
    escrow.claim_dispute_timeout(&id);
    assert_eq!(token.balance(&worker), 100_000);
    assert_eq!(escrow.get_escrow(&id).status, Status::Released);
}

#[test]
fn pq_client_returning_during_silence_dispute_converts_it() {
    let env = Env::default();
    let (escrow, token, client, worker, arbiter) = setup(&env);
    let sk = pq_key(7);
    let id = create_pq_std(&env, &escrow, &token, &client, &worker, &arbiter, &sk, 1);
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 9)); // junk, client initially silent
    env.ledger().set_timestamp(1_201);
    escrow.escalate_silence(&id);
    // Client returns and disputes with the ML-DSA key: the timeout
    // outcome becomes the 50/50 split, not full payment.
    let (pk, sig) = pq_action_sig(&env, &escrow, &token, &client, &worker, &arbiter,
                                  &sk, b"keptly-dispute-v2", id, 9);
    escrow.dispute_pq(&id, &pk, &sig);
    env.ledger().set_timestamp(1_302);
    escrow.claim_dispute_timeout(&id);
    assert_eq!(token.balance(&worker), 50_000);
    assert_eq!(token.balance(&client), 950_000);
    assert_eq!(escrow.get_escrow(&id).status, Status::Split);
}

#[test]
fn pq_functions_rejected_on_classic_escrow() {
    let env = Env::default();
    let (escrow, _token, client, worker, arbiter) = setup(&env);
    let sk = pq_key(7);
    let id = escrow.create(&client, &worker, &arbiter, &100_000, &9_000, &100, &hash(&env, 1));
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 2));
    let (pk, sig) = pq_action_sig(&env, &escrow, &_token, &client, &worker, &arbiter,
                                  &sk, b"keptly-release-v2", id, 2);
    assert!(escrow.try_release_pq(&id, &pk, &sig).is_err());
    assert!(escrow.try_dispute_pq(&id, &pk, &sig).is_err());
    env.ledger().set_timestamp(5_000);
    assert!(escrow.try_escalate_silence(&id).is_err());
    escrow.auto_release(&id);
}

#[test]
fn late_conversion_and_resolve_cannot_race_matured_timeout() {
    // Audit K-1 regression: after disputed_at + review_secs, neither a
    // returning PQ client nor a late arbiter may change the vested
    // timeout outcome.
    let env = Env::default();
    let (escrow, token, client, worker, arbiter) = setup(&env);
    let sk = pq_key(7);
    let id = create_pq_std(&env, &escrow, &token, &client, &worker, &arbiter, &sk, 1);
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 9));
    env.ledger().set_timestamp(1_201);
    escrow.escalate_silence(&id); // disputed_at = 1_201, review = 100
    env.ledger().set_timestamp(1_302); // timeout matured
    let (pk, sig) = pq_action_sig(&env, &escrow, &token, &client, &worker, &arbiter,
                                  &sk, b"keptly-dispute-v2", id, 9);
    assert!(escrow.try_dispute_pq(&id, &pk, &sig).is_err());
    assert!(escrow.try_resolve_dispute(&id, &0).is_err());
    escrow.claim_dispute_timeout(&id);
    assert_eq!(token.balance(&worker), 100_000);
    assert_eq!(escrow.get_escrow(&id).status, Status::Released);
}

#[test]
fn party_equal_to_contract_or_token_rejected_and_classic_late_resolve() {
    // Audit K-3 and K-1 classic-dispute regression.
    let env = Env::default();
    let (escrow, token, client, worker, arbiter) = setup(&env);
    assert!(escrow.try_create(&client, &escrow.address, &arbiter, &10, &2_000, &100, &hash(&env, 1)).is_err());
    assert!(escrow.try_create(&client, &worker, &token.address, &10, &2_000, &100, &hash(&env, 1)).is_err());
    let id = escrow.create(&client, &worker, &arbiter, &100_000, &9_000, &100, &hash(&env, 1));
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 9));
    escrow.dispute(&id); // disputed_at = 1_000, review = 100
    env.ledger().set_timestamp(1_101);
    assert!(escrow.try_resolve_dispute(&id, &0).is_err());
    escrow.claim_dispute_timeout(&id);
    assert_eq!(token.balance(&worker), 50_000);
}

#[test]
fn accept_binds_terms_arbiter_review_amount_sybil_cannot_resolve() {
    // Bounty-audit High chain regression: the client names a sybil
    // arbiter. Without worker acceptance there is no delivery, no
    // dispute, and nothing for the sybil to resolve.
    let env = Env::default();
    let (escrow, token, client, worker, _arbiter) = setup(&env);
    let sybil = Address::generate(&env);
    let id = escrow.create(&client, &worker, &sybil, &100_000, &9_000, &100, &hash(&env, 1));
    // Deliver before accept is rejected.
    assert!(escrow.try_deliver(&id, &hash(&env, 2)).is_err());
    // Accept with any wrong expected value is rejected.
    assert!(escrow.try_accept(&id, &hash(&env, 9), &sybil, &100, &100_000).is_err());
    let other = Address::generate(&env);
    assert!(escrow.try_accept(&id, &hash(&env, 1), &other, &100, &100_000).is_err());
    assert!(escrow.try_accept(&id, &hash(&env, 1), &sybil, &999, &100_000).is_err());
    assert!(escrow.try_accept(&id, &hash(&env, 1), &sybil, &100, &1).is_err());
    // Sybil cannot resolve or dispute an unaccepted escrow.
    assert!(escrow.try_resolve_dispute(&id, &0).is_err());
    assert!(escrow.try_dispute(&id).is_err());
    assert_eq!(token.balance(&escrow.address), 100_000);
    // Exact accept binds the rules; second accept is rejected.
    escrow.accept(&id, &hash(&env, 1), &sybil, &100, &100_000);
    assert!(escrow.get_escrow(&id).accepted);
    assert!(escrow.try_accept(&id, &hash(&env, 1), &sybil, &100, &100_000).is_err());
    escrow.deliver(&id, &hash(&env, 2));
    escrow.release(&id);
    assert_eq!(token.balance(&worker), 100_000);
}

#[test]
fn conversion_keeps_original_disputed_at() {
    // Audit N-3 regression: converting a silence dispute in the last
    // second of the arbiter window must not restart the clock.
    let env = Env::default();
    let (escrow, token, client, worker, arbiter) = setup(&env);
    let sk = pq_key(7);
    let id = create_pq_std(&env, &escrow, &token, &client, &worker, &arbiter, &sk, 1);
    accept_std(&escrow, id);
    escrow.deliver(&id, &hash(&env, 9));
    env.ledger().set_timestamp(1_201);
    escrow.escalate_silence(&id); // disputed_at = 1_201, review = 100
    env.ledger().set_timestamp(1_300); // last second of arbiter window
    let (pk, sig) = pq_action_sig(&env, &escrow, &token, &client, &worker, &arbiter,
                                  &sk, b"keptly-dispute-v2", id, 9);
    escrow.dispute_pq(&id, &pk, &sig);
    assert_eq!(escrow.get_escrow(&id).disputed_at, 1_201);
    env.ledger().set_timestamp(1_302);
    escrow.claim_dispute_timeout(&id);
    assert_eq!(token.balance(&worker), 50_000);
    assert_eq!(escrow.get_escrow(&id).status, Status::Split);
}
