#![no_std]
//! OrbitEscrow: milestone escrow for freelancers and agents on Stellar.
//! No admin. Funds move only by the rules recorded at create time.
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN, Env,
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
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Status {
    Funded,
    Delivered,
    Released,
    Refunded,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Escrow {
    pub client: Address,
    pub worker: Address,
    pub amount: i128,
    pub deadline: u64,
    pub review_secs: u64,
    pub terms_hash: BytesN<32>,
    pub delivery_hash: Option<BytesN<32>>,
    pub delivered_at: u64,
    pub status: Status,
}

#[contractevent]
pub struct Created { #[topic] pub id: u64, pub amount: i128 }
#[contractevent]
pub struct Delivered { #[topic] pub id: u64 }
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

const TTL_THRESHOLD: u32 = 100_000;
const TTL_EXTEND: u32 = 200_000;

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
        amount: i128,
        deadline: u64,
        review_secs: u64,
        terms_hash: BytesN<32>,
    ) -> Result<u64, Error> {
        client.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if deadline <= env.ledger().timestamp() {
            return Err(Error::InvalidDeadline);
        }
        if review_secs == 0 || review_secs > 30 * 24 * 3600 {
            return Err(Error::InvalidReview);
        }
        if client == worker {
            return Err(Error::SameParty);
        }
        if terms_hash == BytesN::from_array(&env, &[0u8; 32]) {
            return Err(Error::ZeroHash);
        }
        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        let token = token::Client::new(&env, &token_addr);
        let contract_addr = env.current_contract_address();
        let before = token.balance(&contract_addr);
        token.transfer(&client, &contract_addr, &amount);
        if token.balance(&contract_addr) - before != amount {
            return Err(Error::TransferMismatch);
        }
        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap();
        env.storage().instance().set(&DataKey::NextId, &(id + 1));
        let escrow = Escrow {
            client,
            worker,
            amount,
            deadline,
            review_secs,
            terms_hash,
            delivery_hash: None,
            delivered_at: 0,
            status: Status::Funded,
        };
        Self::save(&env, id, &escrow);
        Created { id, amount }.publish(&env);
        Ok(id)
    }

    pub fn deliver(env: Env, id: u64, delivery_hash: BytesN<32>) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        escrow.worker.require_auth();
        if escrow.status != Status::Funded {
            return Err(Error::WrongStatus);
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

    pub fn release(env: Env, id: u64) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        escrow.client.require_auth();
        if escrow.status != Status::Delivered {
            return Err(Error::WrongStatus);
        }
        Self::pay_out(&env, &escrow, escrow.worker.clone());
        escrow.status = Status::Released;
        Self::save(&env, id, &escrow);
        Released { id }.publish(&env);
        Ok(())
    }

    /// Anyone may release after the review window, so a vanished
    /// client cannot lock a delivered escrow forever.
    pub fn auto_release(env: Env, id: u64) -> Result<(), Error> {
        let mut escrow = Self::load(&env, id)?;
        if escrow.status != Status::Delivered {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() <= escrow.delivered_at + escrow.review_secs {
            return Err(Error::TooEarly);
        }
        Self::pay_out(&env, &escrow, escrow.worker.clone());
        escrow.status = Status::Released;
        Self::save(&env, id, &escrow);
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
        Self::pay_out(&env, &escrow, escrow.client.clone());
        escrow.status = Status::Refunded;
        Self::save(&env, id, &escrow);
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

    fn pay_out(env: &Env, escrow: &Escrow, to: Address) {
        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        token::Client::new(env, &token_addr).transfer(
            &env.current_contract_address(),
            &to,
            &escrow.amount,
        );
    }
}

mod test;
