#![no_std]
//! Vavia: milestone escrow for human and agent work on Stellar.
//! The payment promise that keeps itself even if the other side
//! disappears, protected by ML-DSA on the post-quantum path. The crate and contract type keep
//! the technical name orbit-escrow / OrbitEscrow.
//! No admin. Funds move only by the rules recorded at create time.
//!
//! Every escrow names an arbiter up front. The client can dispute a
//! delivery inside the review window, which freezes payment until the
//! arbiter splits the funds or the dispute timeout splits them 50/50,
//! so a junk delivery hash is never paid in full by waiting and an
//! honest worker is never zeroed by a malicious dispute.
//!
//! Post-quantum escrows (create_pq) require a hybrid approval: the
//! client's classic account auth AND an ML-DSA-65 signature (FIPS 204,
//! CAP-87) for both release and dispute. There is no plain-release or
//! auto-release bypass. If the client vanishes, anyone can escalate
//! after the review window plus an equal grace window; the arbiter
//! then decides, and if the arbiter also stays silent for one more
//! review window the worker is paid in full. Funds cannot lock
//! forever, and no one can force early payment without the ML-DSA key.
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Bytes,
    BytesN, Env,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidAmount = 1,
    InvalidDeadline = 2,
    SameParty = 3,
    ZeroHash = 4,
    NotFound = 5,
    WrongStatus = 6,
    TooLate = 7,
    TooEarly = 8,
    TransferMismatch = 9,
    InvalidReview = 10,
    /// A plain (non-PQ) exit was called on an escrow that requires an
    /// ML-DSA approval; use the _pq variant or the silence escalation.
    PqRequired = 11,
    /// A _pq function was called on an escrow with no ML-DSA key bound.
    PqNotBound = 12,
    /// The ML-DSA public key does not hash to the bound key hash.
    PqKeyMismatch = 13,
    /// worker_bps above 10_000.
    InvalidShare = 14,
    /// Worker accept values do not match the recorded escrow.
    TermsMismatch = 15,
    /// Deliver attempted before the worker accepted the terms.
    NotAccepted = 16,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Status {
    Funded,
    Delivered,
    Disputed,
    Released,
    Refunded,
    Split,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Escrow {
    pub client: Address,
    pub worker: Address,
    /// Named by the client at create time; the worker binds this
    /// exact arbiter in accept() before delivery is possible.
    pub arbiter: Address,
    pub amount: i128,
    pub deadline: u64,
    pub review_secs: u64,
    pub terms_hash: BytesN<32>,
    /// SHA-256 of the client's ML-DSA public key, when the escrow
    /// requires a post-quantum approval. None for classic escrows.
    pub pq_key_hash: Option<BytesN<32>>,
    /// ML-DSA parameter set recorded per escrow (65 today, 0 classic),
    /// so a future deployment can move to a higher set per escrow
    /// instead of hard-coding one key length forever.
    pub pq_scheme: u32,
    pub delivery_hash: Option<BytesN<32>>,
    pub delivered_at: u64,
    pub disputed_at: u64,
    /// True when the dispute came from client silence on a PQ escrow
    /// rather than an active client dispute; the timeout outcome
    /// differs (worker paid in full vs 50/50 split).
    pub dispute_silence: bool,
    /// True once the worker accepted the recorded terms hash,
    /// arbiter, review window, and amount on-chain. Deliver is
    /// impossible before this, so a client-named sybil arbiter can
    /// never resolve an escrow the worker did not agree to.
    pub accepted: bool,
    pub status: Status,
}

#[contractevent]
pub struct Created { #[topic] pub id: u64, pub amount: i128 }
#[contractevent]
pub struct Accepted { #[topic] pub id: u64 }
#[contractevent]
pub struct Delivered { #[topic] pub id: u64 }
#[contractevent]
pub struct Disputed { #[topic] pub id: u64, pub silence: bool }
#[contractevent]
pub struct Resolved { #[topic] pub id: u64, pub worker_bps: u32 }
#[contractevent]
pub struct Released { #[topic] pub id: u64 }
#[contractevent]
pub struct Refunded { #[topic] pub id: u64 }

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Token,
    NextId,
    Escrow(u64),
}

// About 29 days of ledgers at 5s. Every transition and every
// get_escrow call extends the entry, so a keeper touch roughly once
// a month keeps a long escrow live; an archived entry is restorable
// by anyone and funds are never lost to archival.
const TTL_THRESHOLD: u32 = 250_000;
const TTL_EXTEND: u32 = 500_000;
const MAX_REVIEW_SECS: u64 = 30 * 24 * 3600;
const MAX_DEADLINE_SECS: u64 = 60 * 24 * 3600;

// Legacy context strings from the pre-Vavia working name. They are
// part of the signed ML-DSA message and the FIPS 204 context
// parameter of the deployed contract; renaming them would break
// verification against that deployment, so they stay byte-for-byte.
const CTX_POP: &[u8] = b"keptly-pop-v2";
const CTX_RELEASE: &[u8] = b"keptly-release-v2";
const CTX_DISPUTE: &[u8] = b"keptly-dispute-v2";

#[contract]
pub struct OrbitEscrow;

#[contractimpl]
impl OrbitEscrow {
    pub fn __constructor(env: Env, token: Address) {
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::NextId, &1u64);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
    }

    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Token).unwrap()
    }

    pub fn create(
        env: Env,
        client: Address,
        worker: Address,
        arbiter: Address,
        amount: i128,
        deadline: u64,
        review_secs: u64,
        terms_hash: BytesN<32>,
    ) -> Result<u64, Error> {
        Self::create_inner(
            env, client, worker, arbiter, amount, deadline, review_secs, terms_hash, None, false,
        )
    }

    /// Like create(), but binds the escrow to the client's ML-DSA-65
    /// public key (FIPS 204, 1952 bytes; only its SHA-256 hash and the
    /// parameter set are stored). The client must prove possession of
    /// the key at create time by signing the canonical proof-of-
    /// possession message over every create parameter plus a nonce,
    /// so a junk or lost key can never be bound. Release and dispute
    /// then require the hybrid approval: classic account auth plus an
    /// ML-DSA signature verified on-chain through CAP-87.
    pub fn create_pq(
        env: Env,
        client: Address,
        worker: Address,
        arbiter: Address,
        amount: i128,
        deadline: u64,
        review_secs: u64,
        terms_hash: BytesN<32>,
        pq_public_key: BytesN<1952>,
        pop_signature: BytesN<3309>,
        pop_nonce: u64,
    ) -> Result<u64, Error> {
        client.require_auth();
        Self::validate_create(&env, &client, &worker, &arbiter, amount, deadline, review_secs, &terms_hash)?;
        let pq_key_hash: BytesN<32> = env
            .crypto()
            .sha256(&Bytes::from_slice(&env, &pq_public_key.to_array()))
            .into();
        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        let message = Self::pq_message(
            &env, CTX_POP, 0, &client, &worker, &arbiter, &token_addr, amount, deadline,
            review_secs, &terms_hash, None, &pq_key_hash, pop_nonce,
        );
        // Traps on a bad signature, before any funds move.
        env.crypto().ml_dsa_65_verify(
            &pq_public_key,
            &message,
            &pop_signature,
            &Bytes::from_slice(&env, CTX_POP),
        );
        Self::create_inner(
            env, client, worker, arbiter, amount, deadline, review_secs, terms_hash,
            Some(pq_key_hash), true,
        )
    }

    fn validate_create(
        env: &Env,
        client: &Address,
        worker: &Address,
        arbiter: &Address,
        amount: i128,
        deadline: u64,
        review_secs: u64,
        terms_hash: &BytesN<32>,
    ) -> Result<(), Error> {
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let now = env.ledger().timestamp();
        if deadline <= now || deadline > now + MAX_DEADLINE_SECS {
            return Err(Error::InvalidDeadline);
        }
        if review_secs == 0 || review_secs > MAX_REVIEW_SECS {
            return Err(Error::InvalidReview);
        }
        if client == worker || arbiter == client || arbiter == worker {
            return Err(Error::SameParty);
        }
        // Audit K-3: a party that is this contract or the token can
        // never act or be paid out, and would strand the amount.
        let self_addr = env.current_contract_address();
        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        if *client == self_addr || *worker == self_addr || *arbiter == self_addr
            || *client == token_addr || *worker == token_addr || *arbiter == token_addr
        {
            return Err(Error::SameParty);
        }
        if *terms_hash == BytesN::from_array(env, &[0u8; 32]) {
            return Err(Error::ZeroHash);
        }
        Ok(())
    }

    fn create_inner(
        env: Env,
        client: Address,
        worker: Address,
        arbiter: Address,
        amount: i128,
        deadline: u64,
        review_secs: u64,
        terms_hash: BytesN<32>,
        pq_key_hash: Option<BytesN<32>>,
        already_authed: bool,
    ) -> Result<u64, Error> {
        if !already_authed {
            client.require_auth();
        }
        Self::validate_create(&env, &client, &worker, &arbiter, amount, deadline, review_secs, &terms_hash)?;
        let pq_scheme = if pq_key_hash.is_some() { 65 } else { 0 };
        // Effects before interaction: record the escrow, then pull.
        // A failed pull rolls the whole invocation back.
        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap();
        env.storage().instance().set(&DataKey::NextId, &(id + 1));
        let escrow = Escrow {
            client: client.clone(),
            worker,
            arbiter,
            amount,
            deadline,
            review_secs,
            terms_hash,
            pq_key_hash,
            pq_scheme,
            delivery_hash: None,
            delivered_at: 0,
            disputed_at: 0,
            dispute_silence: false,
            accepted: false,
            status: Status::Funded,
        };
        Self::save(&env, id, &escrow);
        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        let token = token::Client::new(&env, &token_addr);
        let contract_addr = env.current_contract_address();
        let before = token.balance(&contract_addr);
        token.transfer(&client, &contract_addr, &amount);
        if token.balance(&contract_addr) - before != amount {
            return Err(Error::TransferMismatch);
        }
        Created { id, amount }.publish(&env);
        Ok(id)
    }

    /// Worker acceptance, binding the exact rules the client chose
    /// at create: terms hash, arbiter, review window, and amount.
    /// Any mismatch reverts, and deliver is impossible before this
    /// step, so the worker (human or agent) agrees on-chain to the
    /// arbiter who may later split the funds. A sybil arbiter named
    /// by the client can therefore never resolve an unaccepted
    /// escrow, because it can never reach delivery or dispute.
    pub fn accept(
        env: Env,
        id: u64,
        expected_terms_hash: BytesN<32>,
        expected_arbiter: Address,
        expected_review_secs: u64,
        expected_amount: i128,
    ) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        escrow.worker.require_auth();
        if escrow.status != Status::Funded || escrow.accepted {
            return Err(Error::WrongStatus);
        }
        if expected_terms_hash != escrow.terms_hash
            || expected_arbiter != escrow.arbiter
            || expected_review_secs != escrow.review_secs
            || expected_amount != escrow.amount
        {
            return Err(Error::TermsMismatch);
        }
        escrow.accepted = true;
        Self::save(&env, id, &escrow);
        Accepted { id }.publish(&env);
        Ok(())
    }

    pub fn deliver(env: Env, id: u64, delivery_hash: BytesN<32>) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        escrow.worker.require_auth();
        if escrow.status != Status::Funded {
            return Err(Error::WrongStatus);
        }
        if !escrow.accepted {
            return Err(Error::NotAccepted);
        }
        if env.ledger().timestamp() > escrow.deadline {
            return Err(Error::TooLate);
        }
        if delivery_hash == BytesN::from_array(&env, &[0u8; 32]) {
            return Err(Error::ZeroHash);
        }
        escrow.delivery_hash = Some(delivery_hash);
        escrow.delivered_at = env.ledger().timestamp();
        escrow.status = Status::Delivered;
        Self::save(&env, id, &escrow);
        Delivered { id }.publish(&env);
        Ok(())
    }

    /// Classic release. Also allowed from Disputed, so a worker who
    /// fixes the delivery off-chain can still be paid in full by the
    /// client without waiting for the arbiter.
    pub fn release(env: Env, id: u64) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        escrow.client.require_auth();
        if escrow.status != Status::Delivered && escrow.status != Status::Disputed {
            return Err(Error::WrongStatus);
        }
        if escrow.pq_key_hash.is_some() {
            return Err(Error::PqRequired);
        }
        let to = escrow.worker.clone();
        Self::settle_full(&env, id, &mut escrow, Status::Released, to);
        Released { id }.publish(&env);
        Ok(())
    }

    /// Release a post-quantum escrow: classic auth AND an ML-DSA-65
    /// signature over the canonical v2 message binding network,
    /// contract, escrow, parties, arbiter, token, amount, deadline,
    /// review window, terms hash, delivery hash, and key hash.
    pub fn release_pq(
        env: Env,
        id: u64,
        pq_public_key: BytesN<1952>,
        pq_signature: BytesN<3309>,
    ) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        escrow.client.require_auth();
        if escrow.status != Status::Delivered && escrow.status != Status::Disputed {
            return Err(Error::WrongStatus);
        }
        Self::verify_pq(&env, id, &escrow, CTX_RELEASE, &pq_public_key, &pq_signature)?;
        let to = escrow.worker.clone();
        Self::settle_full(&env, id, &mut escrow, Status::Released, to);
        Released { id }.publish(&env);
        Ok(())
    }

    /// Classic dispute: the client rejects a delivery inside the
    /// review window. Payment freezes until the arbiter resolves or
    /// the dispute timeout splits 50/50.
    pub fn dispute(env: Env, id: u64) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        escrow.client.require_auth();
        if escrow.status != Status::Delivered {
            return Err(Error::WrongStatus);
        }
        if escrow.pq_key_hash.is_some() {
            return Err(Error::PqRequired);
        }
        if env.ledger().timestamp() > escrow.delivered_at + escrow.review_secs {
            return Err(Error::TooLate);
        }
        Self::open_dispute(&env, id, &mut escrow, false, false);
        Ok(())
    }

    /// Post-quantum dispute: same freeze, but the client must also
    /// sign with the bound ML-DSA key, so a forged classic signature
    /// cannot freeze or split a PQ escrow. The window is the review
    /// window plus an equal grace window, matching the silence
    /// escalation; a client who returns during a silence dispute can
    /// convert it into an active dispute with this call.
    pub fn dispute_pq(
        env: Env,
        id: u64,
        pq_public_key: BytesN<1952>,
        pq_signature: BytesN<3309>,
    ) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        escrow.client.require_auth();
        let converting = escrow.status == Status::Disputed && escrow.dispute_silence;
        if escrow.status != Status::Delivered && !converting {
            return Err(Error::WrongStatus);
        }
        if escrow.status == Status::Delivered
            && env.ledger().timestamp() > escrow.delivered_at + 2 * escrow.review_secs
        {
            return Err(Error::TooLate);
        }
        // Audit K-1: once the silence-dispute timeout has matured, the
        // worker's full-payment claim is vested. A late conversion must
        // not reset the clock or downgrade it to a split.
        if converting
            && env.ledger().timestamp() > escrow.disputed_at + escrow.review_secs
        {
            return Err(Error::TooLate);
        }
        Self::verify_pq(&env, id, &escrow, CTX_DISPUTE, &pq_public_key, &pq_signature)?;
        // Audit N-3: converting a silence dispute keeps the original
        // disputed_at, so the arbiter window never restarts.
        Self::open_dispute(&env, id, &mut escrow, false, converting);
        Ok(())
    }

    /// Fair exit for a PQ escrow whose client vanished: after the
    /// review window plus an equal grace window with no release and
    /// no dispute, anyone escalates to the arbiter. The arbiter can
    /// still split; only if the arbiter also stays silent for a full
    /// review window does the timeout pay the worker in full.
    pub fn escalate_silence(env: Env, id: u64) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        if escrow.status != Status::Delivered {
            return Err(Error::WrongStatus);
        }
        if escrow.pq_key_hash.is_none() {
            return Err(Error::PqNotBound);
        }
        if env.ledger().timestamp() <= escrow.delivered_at + 2 * escrow.review_secs {
            return Err(Error::TooEarly);
        }
        Self::open_dispute(&env, id, &mut escrow, true, false);
        Ok(())
    }

    /// The named arbiter resolves a dispute by choosing the worker's
    /// share in basis points (0 refunds the client, 10_000 pays the
    /// worker in full, anything between splits).
    pub fn resolve_dispute(env: Env, id: u64, worker_bps: u32) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        escrow.arbiter.require_auth();
        if escrow.status != Status::Disputed {
            return Err(Error::WrongStatus);
        }
        if worker_bps > 10_000 {
            return Err(Error::InvalidShare);
        }
        // Audit K-1: the arbiter's window is one review window. After
        // it, only claim_dispute_timeout settles, so a late resolve
        // cannot race the vested timeout outcome.
        if env.ledger().timestamp() > escrow.disputed_at + escrow.review_secs {
            return Err(Error::TooLate);
        }
        Self::settle_split(&env, id, &mut escrow, worker_bps);
        Resolved { id, worker_bps }.publish(&env);
        Ok(())
    }

    /// Anyone may settle a dispute the arbiter ignored for a full
    /// review window. An active client dispute splits 50/50 (neither
    /// side proved its case to anyone); a silence escalation pays the
    /// worker in full (the client had three windows to object).
    pub fn claim_dispute_timeout(env: Env, id: u64) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        if escrow.status != Status::Disputed {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() <= escrow.disputed_at + escrow.review_secs {
            return Err(Error::TooEarly);
        }
        if escrow.dispute_silence {
            let to = escrow.worker.clone();
            Self::settle_full(&env, id, &mut escrow, Status::Released, to);
            Released { id }.publish(&env);
        } else {
            Self::settle_split(&env, id, &mut escrow, 5_000);
            Resolved { id, worker_bps: 5_000 }.publish(&env);
        }
        Ok(())
    }

    /// Anyone may release a classic escrow after the review window,
    /// so a vanished client cannot lock a delivered escrow forever.
    /// PQ escrows reject this; their silence path is escalate_silence.
    pub fn auto_release(env: Env, id: u64) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        if escrow.status != Status::Delivered {
            return Err(Error::WrongStatus);
        }
        if escrow.pq_key_hash.is_some() {
            return Err(Error::PqRequired);
        }
        if env.ledger().timestamp() <= escrow.delivered_at + escrow.review_secs {
            return Err(Error::TooEarly);
        }
        let to = escrow.worker.clone();
        Self::settle_full(&env, id, &mut escrow, Status::Released, to);
        Released { id }.publish(&env);
        Ok(())
    }

    /// Anyone may refund after the deadline if nothing was delivered;
    /// funds can only go back to the recorded client.
    pub fn refund(env: Env, id: u64) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        if escrow.status != Status::Funded {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() <= escrow.deadline {
            return Err(Error::TooEarly);
        }
        let to = escrow.client.clone();
        Self::settle_full(&env, id, &mut escrow, Status::Refunded, to);
        Refunded { id }.publish(&env);
        Ok(())
    }

    pub fn get_escrow(env: Env, id: u64) -> Result<Escrow, Error> {
        Self::load(&env, id)
    }
}

impl OrbitEscrow {
    fn load(env: &Env, id: u64) -> Result<Escrow, Error> {
        let key = DataKey::Escrow(id);
        let escrow: Escrow = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NotFound)?;
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
        Ok(escrow)
    }

    fn save(env: &Env, id: u64, escrow: &Escrow) {
        let key = DataKey::Escrow(id);
        env.storage().persistent().set(&key, escrow);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
    }

    fn open_dispute(env: &Env, id: u64, escrow: &mut Escrow, silence: bool, keep_clock: bool) {
        escrow.status = Status::Disputed;
        if !keep_clock {
            escrow.disputed_at = env.ledger().timestamp();
        }
        escrow.dispute_silence = silence;
        Self::save(env, id, escrow);
        Disputed { id, silence }.publish(env);
    }

    /// Checks-effects-interactions: terminal status is written
    /// before the token transfer.
    fn settle_full(env: &Env, id: u64, escrow: &mut Escrow, status: Status, to: Address) {
        escrow.status = status;
        Self::save(env, id, escrow);
        Self::pay(env, &to, escrow.amount);
    }

    fn settle_split(env: &Env, id: u64, escrow: &mut Escrow, worker_bps: u32) {
        let bps = worker_bps as i128;
        // Split the multiplication so a huge amount cannot overflow.
        let worker_amt = escrow.amount / 10_000 * bps + escrow.amount % 10_000 * bps / 10_000;
        let client_amt = escrow.amount - worker_amt;
        escrow.status = if worker_bps == 10_000 {
            Status::Released
        } else if worker_bps == 0 {
            Status::Refunded
        } else {
            Status::Split
        };
        Self::save(env, id, escrow);
        if worker_amt > 0 {
            Self::pay(env, &escrow.worker.clone(), worker_amt);
        }
        if client_amt > 0 {
            Self::pay(env, &escrow.client.clone(), client_amt);
        }
    }

    fn pay(env: &Env, to: &Address, amount: i128) {
        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        token::Client::new(env, &token_addr).transfer(
            &env.current_contract_address(),
            to,
            &amount,
        );
    }

    fn verify_pq(
        env: &Env,
        id: u64,
        escrow: &Escrow,
        context: &[u8],
        pq_public_key: &BytesN<1952>,
        pq_signature: &BytesN<3309>,
    ) -> Result<(), Error> {
        let bound = escrow.pq_key_hash.clone().ok_or(Error::PqNotBound)?;
        let key_hash: BytesN<32> = env
            .crypto()
            .sha256(&Bytes::from_slice(env, &pq_public_key.to_array()))
            .into();
        if key_hash != bound {
            return Err(Error::PqKeyMismatch);
        }
        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        let message = Self::pq_message(
            env, context, id, &escrow.client, &escrow.worker, &escrow.arbiter, &token_addr,
            escrow.amount, escrow.deadline, escrow.review_secs, &escrow.terms_hash,
            escrow.delivery_hash.as_ref(), &bound, 0,
        );
        // Traps on a bad signature, so no funds move.
        env.crypto().ml_dsa_65_verify(
            pq_public_key,
            &message,
            pq_signature,
            &Bytes::from_slice(env, context),
        );
        Ok(())
    }

    /// Canonical ML-DSA message, v2. Every field that decides where
    /// money goes is bound, so a public on-chain signature cannot be
    /// replayed onto another network, contract deployment, escrow,
    /// party set, token, or delivery. Addresses are length-prefixed
    /// strkeys. Proof-of-possession uses id 0, a zero delivery hash,
    /// and the client nonce; release/dispute use nonce 0.
    #[allow(clippy::too_many_arguments)]
    fn pq_message(
        env: &Env,
        context: &[u8],
        id: u64,
        client: &Address,
        worker: &Address,
        arbiter: &Address,
        token_addr: &Address,
        amount: i128,
        deadline: u64,
        review_secs: u64,
        terms_hash: &BytesN<32>,
        delivery_hash: Option<&BytesN<32>>,
        pq_key_hash: &BytesN<32>,
        nonce: u64,
    ) -> Bytes {
        let mut message = Bytes::from_slice(env, context);
        message.append(&Bytes::from_slice(env, &env.ledger().network_id().to_array()));
        for addr in [
            env.current_contract_address(),
            client.clone(),
            worker.clone(),
            arbiter.clone(),
            token_addr.clone(),
        ] {
            let s = addr.to_string();
            let len = s.len() as u32;
            message.append(&Bytes::from_slice(env, &len.to_be_bytes()));
            let mut buf = [0u8; 56];
            s.copy_into_slice(&mut buf[..len as usize]);
            message.append(&Bytes::from_slice(env, &buf[..len as usize]));
        }
        message.append(&Bytes::from_slice(env, &id.to_be_bytes()));
        message.append(&Bytes::from_slice(env, &amount.to_be_bytes()));
        message.append(&Bytes::from_slice(env, &deadline.to_be_bytes()));
        message.append(&Bytes::from_slice(env, &review_secs.to_be_bytes()));
        message.append(&Bytes::from_slice(env, &terms_hash.to_array()));
        let zero = [0u8; 32];
        let delivery = delivery_hash.map(|h| h.to_array()).unwrap_or(zero);
        message.append(&Bytes::from_slice(env, &delivery));
        message.append(&Bytes::from_slice(env, &pq_key_hash.to_array()));
        message.append(&Bytes::from_slice(env, &nonce.to_be_bytes()));
        message
    }
}

mod test;
