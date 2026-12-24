#![no_std]
//! Aegis Vault — automatic liquidation rescue for Blend borrowers on Stellar.
//!
//! The vault owns the Blend position and a pre-funded rescue reserve.
//! A keeper may call `rescue()` and nothing else that moves funds:
//! the vault checks health factor (Blend pool oracle prices), the borrower's
//! cap, the reserve balance and a cooldown onchain, then repays debt through
//! Blend `submit(Repay)`. There is no keeper path to borrow or withdraw.
use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, panic_with_error, token,
    vec, Address, Env, Symbol, Val, Vec,
};

// Hardcoded for this build: XLM reserve l_factor on the Blend TestnetV2 pool
// is 0.90 (verified live, see TRANSACTIONS.md). A multi-collateral vault must
// read l_factor per reserve from the pool instead of hardcoding it.
const L_FACTOR_BPS: i128 = 9_000;
const BPS: i128 = 10_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    Healthy = 1,
    Cooldown = 2,
    CapExhausted = 3,
    ReserveEmpty = 4,
    NoPosition = 5,
    BadPolicy = 6,
    StalePrice = 7,
    BadAmount = 8,
    UnsafeWithdraw = 9,
}

#[derive(Clone)]
#[contracttype]
pub struct BlendRequest {
    pub request_type: u32, // Blend RequestType: SupplyCollateral=2, WithdrawCollateral=3, Borrow=4, Repay=5
    pub address: Address,
    pub amount: i128,
}

#[contractclient(name = "BlendPoolClient")]
pub trait BlendPool {
    fn submit_with_allowance(env: Env, from: Address, spender: Address, to: Address, requests: Vec<BlendRequest>) -> Val;
}

#[derive(Clone)]
#[contracttype]
pub enum OracleAsset {
    Stellar(Address),
    Other(Symbol),
}

#[derive(Clone)]
#[contracttype]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contractclient(name = "OracleClient")]
pub trait Sep40Oracle {
    fn lastprice(env: Env, asset: OracleAsset) -> Option<PriceData>;
}

#[derive(Clone)]
#[contracttype]
pub struct State {
    pub owner: Address,
    pub pool: Address,
    pub oracle: Address,
    pub collateral_token: Address,
    pub debt_token: Address,
    pub collateral_qty: i128,
    pub debt: i128,
    pub reserve: i128,
    pub cap: i128,
    pub spent: i128,
    pub trigger_bps: i128,
    pub target_bps: i128,
    pub cooldown_secs: u64,
    pub last_rescue_at: u64,
    pub rescues: u32,
}

#[contracttype]
enum Key {
    State,
}

#[contract]
pub struct AegisVault;

#[contractimpl]
impl AegisVault {
    pub fn __constructor(
        env: Env,
        owner: Address,
        pool: Address,
        oracle: Address,
        collateral_token: Address,
        debt_token: Address,
        cap: i128,
        trigger_bps: i128,
        target_bps: i128,
        cooldown_secs: u64,
    ) {
        if cap <= 0 || trigger_bps <= BPS || target_bps <= trigger_bps {
            panic_with_error!(&env, Error::BadPolicy);
        }
        let state = State {
            owner, pool, oracle, collateral_token, debt_token,
            collateral_qty: 0, debt: 0, reserve: 0, cap, spent: 0,
            trigger_bps, target_bps, cooldown_secs, last_rescue_at: 0, rescues: 0,
        };
        env.storage().instance().set(&Key::State, &state);
    }

    fn load(env: &Env) -> State {
        env.storage().instance().get(&Key::State).unwrap()
    }
    fn save(env: &Env, state: &State) {
        env.storage().instance().set(&Key::State, state);
        env.storage().instance().extend_ttl(100_000, 200_000);
    }

    /// Owner opens (or tops up) the Blend position owned by this vault.
    /// Collateral moves owner -> vault -> Blend; borrowed debt token goes to owner.
    pub fn open(env: Env, collateral_amount: i128, borrow_amount: i128) {
        let mut s = Self::load(&env);
        s.owner.require_auth();
        if collateral_amount < 0 || borrow_amount < 0 || (collateral_amount == 0 && borrow_amount == 0) {
            panic_with_error!(&env, Error::BadAmount);
        }
        let vault = env.current_contract_address();
        if collateral_amount > 0 {
            token::Client::new(&env, &s.collateral_token)
                .transfer(&s.owner, &vault, &collateral_amount);
        }
        let mut requests = vec![&env];
        if collateral_amount > 0 {
            requests.push_back(BlendRequest { request_type: 2, address: s.collateral_token.clone(), amount: collateral_amount });
        }
        if borrow_amount > 0 {
            requests.push_back(BlendRequest { request_type: 4, address: s.debt_token.clone(), amount: borrow_amount });
        }
        if collateral_amount > 0 {
            token::Client::new(&env, &s.collateral_token).approve(
                &vault, &s.pool, &collateral_amount, &(env.ledger().sequence() + 1000));
        }
        BlendPoolClient::new(&env, &s.pool).submit_with_allowance(&vault, &vault, &s.owner, &requests);
        s.collateral_qty += collateral_amount;
        s.debt += borrow_amount;
        Self::save(&env, &s);
    }

    /// Owner pre-funds the capped rescue reserve (debt token).
    pub fn fund_reserve(env: Env, amount: i128) {
        let mut s = Self::load(&env);
        s.owner.require_auth();
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        token::Client::new(&env, &s.debt_token)
            .transfer(&s.owner, &env.current_contract_address(), &amount);
        s.reserve += amount;
        Self::save(&env, &s);
    }

    /// Owner-only reserve withdrawal. Keepers have no withdrawal path.
    pub fn withdraw_reserve(env: Env, amount: i128) {
        let mut s = Self::load(&env);
        s.owner.require_auth();
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        if amount > s.reserve {
            panic_with_error!(&env, Error::ReserveEmpty);
        }
        token::Client::new(&env, &s.debt_token)
            .transfer(&env.current_contract_address(), &s.owner, &amount);
        s.reserve -= amount;
        Self::save(&env, &s);
    }

    /// Owner repays debt from their own funds (does not touch the reserve).
    /// Amount is capped at tracked debt; Blend interest drift means a small
    /// residual liability can remain until reconciliation (see README).
    pub fn repay_debt(env: Env, amount: i128) -> i128 {
        let mut s = Self::load(&env);
        s.owner.require_auth();
        if amount <= 0 || s.debt <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        let amount = amount.min(s.debt);
        let vault = env.current_contract_address();
        token::Client::new(&env, &s.debt_token).transfer(&s.owner, &vault, &amount);
        token::Client::new(&env, &s.debt_token).approve(
            &vault, &s.pool, &amount, &(env.ledger().sequence() + 1000));
        let requests = vec![&env, BlendRequest {
            request_type: 5, // Repay
            address: s.debt_token.clone(),
            amount,
        }];
        BlendPoolClient::new(&env, &s.pool).submit_with_allowance(&vault, &vault, &vault, &requests);
        s.debt -= amount;
        Self::save(&env, &s);
        amount
    }

    /// Owner withdraws collateral back to their own account. Refused if the
    /// withdrawal would push HF to/below the trigger while debt remains, so
    /// the exit path cannot be used to walk into liquidation.
    pub fn withdraw_collateral(env: Env, amount: i128) {
        let mut s = Self::load(&env);
        s.owner.require_auth();
        if amount <= 0 || amount > s.collateral_qty {
            panic_with_error!(&env, Error::BadAmount);
        }
        if s.debt > 0 {
            let coll_price = Self::price(&env, &s, &s.collateral_token);
            let debt_price = Self::price(&env, &s, &s.debt_token);
            let adj = (s.collateral_qty - amount) * coll_price * L_FACTOR_BPS / BPS;
            let hf_after = adj * BPS / (s.debt * debt_price);
            if hf_after <= s.trigger_bps {
                panic_with_error!(&env, Error::UnsafeWithdraw);
            }
        }
        let vault = env.current_contract_address();
        let requests = vec![&env, BlendRequest {
            request_type: 3, // WithdrawCollateral
            address: s.collateral_token.clone(),
            amount,
        }];
        BlendPoolClient::new(&env, &s.pool).submit_with_allowance(&vault, &vault, &s.owner, &requests);
        s.collateral_qty -= amount;
        Self::save(&env, &s);
    }

    /// Owner closes the position in one Blend submit: repay all tracked debt
    /// from owner funds, withdraw all collateral to the owner, and return any
    /// remaining reserve. Interest drift can leave a dust liability on Blend;
    /// see README honest limits.
    pub fn close_position(env: Env) {
        let mut s = Self::load(&env);
        s.owner.require_auth();
        if s.collateral_qty <= 0 && s.debt <= 0 && s.reserve <= 0 {
            panic_with_error!(&env, Error::NoPosition);
        }
        let vault = env.current_contract_address();
        let mut requests = vec![&env];
        if s.debt > 0 {
            token::Client::new(&env, &s.debt_token).transfer(&s.owner, &vault, &s.debt);
            token::Client::new(&env, &s.debt_token).approve(
                &vault, &s.pool, &s.debt, &(env.ledger().sequence() + 1000));
            requests.push_back(BlendRequest {
                request_type: 5, // Repay
                address: s.debt_token.clone(),
                amount: s.debt,
            });
        }
        if s.collateral_qty > 0 {
            requests.push_back(BlendRequest {
                request_type: 3, // WithdrawCollateral
                address: s.collateral_token.clone(),
                amount: s.collateral_qty,
            });
        }
        if !requests.is_empty() {
            BlendPoolClient::new(&env, &s.pool).submit_with_allowance(&vault, &vault, &s.owner, &requests);
        }
        if s.reserve > 0 {
            token::Client::new(&env, &s.debt_token).transfer(&vault, &s.owner, &s.reserve);
        }
        s.collateral_qty = 0;
        s.debt = 0;
        s.reserve = 0;
        Self::save(&env, &s);
        env.events().publish((Symbol::new(&env, "close"),), ());
    }

    pub fn set_policy(env: Env, cap: i128, trigger_bps: i128, target_bps: i128, cooldown_secs: u64) {
        let mut s = Self::load(&env);
        s.owner.require_auth();
        if cap <= 0 || cap < s.spent || trigger_bps <= BPS || target_bps <= trigger_bps {
            panic_with_error!(&env, Error::BadPolicy);
        }
        s.cap = cap;
        s.trigger_bps = trigger_bps;
        s.target_bps = target_bps;
        s.cooldown_secs = cooldown_secs;
        Self::save(&env, &s);
    }

    fn price(env: &Env, s: &State, asset: &Address) -> i128 {
        let oracle = OracleClient::new(env, &s.oracle);
        let data = oracle
            .lastprice(&OracleAsset::Stellar(asset.clone()))
            .unwrap_or_else(|| panic_with_error!(env, Error::StalePrice));
        // Blend testnet oracle is a mock that may lag; reject only very stale (>7d).
        // Production must use a tighter bound + deviation cross-check (see README).
        if env.ledger().timestamp() > data.timestamp + 7 * 24 * 3600 {
            panic_with_error!(env, Error::StalePrice);
        }
        data.price
    }

    /// Health factor in bps: 10_000 = 1.00 (liquidatable), 12_000 = 1.20 trigger.
    pub fn health_factor_bps(env: Env) -> i128 {
        let s = Self::load(&env);
        Self::hf(&env, &s)
    }

    fn hf(env: &Env, s: &State) -> i128 {
        if s.debt <= 0 {
            return i128::MAX / 2;
        }
        let coll_price = Self::price(env, s, &s.collateral_token);
        let debt_price = Self::price(env, s, &s.debt_token);
        // adj_collateral_value = qty * price * l_factor ; debt_value = debt * price
        // both tokens/oracle 7 decimals, so decimals cancel.
        let adj = s.collateral_qty * coll_price * L_FACTOR_BPS / BPS;
        let debt_value = s.debt * debt_price;
        adj * BPS / debt_value
    }

    /// Permissionless keeper entrypoint. Repays only when HF <= trigger,
    /// never more than cap - spent, never more than the reserve.
    /// Returns the repaid amount (debt-token stroops).
    pub fn rescue(env: Env) -> i128 {
        let mut s = Self::load(&env);
        if s.debt <= 0 || s.collateral_qty <= 0 {
            panic_with_error!(&env, Error::NoPosition);
        }
        let hf = Self::hf(&env, &s);
        if hf > s.trigger_bps {
            panic_with_error!(&env, Error::Healthy);
        }
        let now = env.ledger().timestamp();
        if s.last_rescue_at > 0 && now < s.last_rescue_at + s.cooldown_secs {
            panic_with_error!(&env, Error::Cooldown);
        }
        let cap_left = s.cap - s.spent;
        if cap_left <= 0 {
            panic_with_error!(&env, Error::CapExhausted);
        }
        if s.reserve <= 0 {
            panic_with_error!(&env, Error::ReserveEmpty);
        }
        // debt needed to reach target HF
        let coll_price = Self::price(&env, &s, &s.collateral_token);
        let debt_price = Self::price(&env, &s, &s.debt_token);
        let adj = s.collateral_qty * coll_price * L_FACTOR_BPS / BPS;
        let target_debt_value = adj * BPS / s.target_bps;
        let target_debt = target_debt_value / debt_price;
        let needed = s.debt - target_debt;
        let amount = needed.min(cap_left).min(s.reserve);
        if amount <= 0 {
            panic_with_error!(&env, Error::Healthy);
        }
        let vault = env.current_contract_address();
        let requests = vec![&env, BlendRequest {
            request_type: 5, // Repay
            address: s.debt_token.clone(),
            amount,
        }];
        token::Client::new(&env, &s.debt_token).approve(
            &vault, &s.pool, &amount, &(env.ledger().sequence() + 1000));
        BlendPoolClient::new(&env, &s.pool).submit_with_allowance(&vault, &vault, &vault, &requests);
        s.debt -= amount;
        s.reserve -= amount;
        s.spent += amount;
        s.last_rescue_at = now;
        s.rescues += 1;
        Self::save(&env, &s);
        env.events().publish((Symbol::new(&env, "rescue"),), (amount, hf));
        amount
    }

    pub fn state(env: Env) -> State {
        Self::load(&env)
    }
}

#[cfg(test)]
mod test;
