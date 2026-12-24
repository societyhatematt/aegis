use super::*;
use soroban_sdk::{testutils::{Address as _, Ledger as _}, token, Address, Env};

#[contract]
pub struct MockPool;
#[contractimpl]
impl MockPool {
    pub fn submit_with_allowance(env: Env, _from: Address, _spender: Address, _to: Address, requests: Vec<BlendRequest>) -> u32 {
        // record last request type+amount for assertions via instance storage
        let last = requests.get(requests.len() - 1).unwrap();
        env.storage().instance().set(&Symbol::new(&env, "last_type"), &last.request_type);
        env.storage().instance().set(&Symbol::new(&env, "last_amount"), &last.amount);
        requests.len()
    }
    pub fn last(env: Env) -> (u32, i128) {
        (env.storage().instance().get(&Symbol::new(&env, "last_type")).unwrap_or(0),
         env.storage().instance().get(&Symbol::new(&env, "last_amount")).unwrap_or(0))
    }
}

#[contract]
pub struct MockOracle;
#[contractimpl]
impl MockOracle {
    /// Collateral price (7 decimals). Default $0.42, matching testnet proof.
    pub fn set(env: Env, price: i128) {
        env.storage().instance().set(&Symbol::new(&env, "coll_price"), &price);
    }
    /// Register the debt token and its (distinct) price. Default $1.00.
    pub fn set_debt(env: Env, asset: Address, price: i128) {
        env.storage().instance().set(&Symbol::new(&env, "debt_asset"), &asset);
        env.storage().instance().set(&Symbol::new(&env, "debt_price"), &price);
    }
    pub fn lastprice(env: Env, asset: OracleAsset) -> Option<PriceData> {
        let debt_asset: Option<Address> = env.storage().instance().get(&Symbol::new(&env, "debt_asset"));
        let price = match &asset {
            OracleAsset::Stellar(a) if Some(a.clone()) == debt_asset =>
                env.storage().instance().get(&Symbol::new(&env, "debt_price")).unwrap_or(10_000_000),
            _ => env.storage().instance().get(&Symbol::new(&env, "coll_price")).unwrap_or(4_200_000),
        };
        Some(PriceData { price, timestamp: env.ledger().timestamp() })
    }
}

fn setup() -> (Env, Address, AegisVaultClient<'static>, Address, Address) { setup_auth(true) }

fn setup_auth(mock_auths: bool) -> (Env, Address, AegisVaultClient<'static>, Address, Address) {
    let env = Env::default();
    if mock_auths { env.mock_all_auths(); }
    env.ledger().set_timestamp(1_800_000_000);
    let owner = Address::generate(&env);
    let pool = env.register(MockPool, ());
    let oracle = env.register(MockOracle, ());
    let coll_admin = Address::generate(&env);
    let debt_admin = Address::generate(&env);
    let coll = env.register_stellar_asset_contract_v2(coll_admin).address();
    let debt = env.register_stellar_asset_contract_v2(debt_admin).address();
    // cap 100 USDC (7 dec), trigger 1.20, target 1.38, cooldown 60s
    let vault_id = env.register(AegisVault, (owner.clone(), pool, oracle.clone(), coll.clone(), debt.clone(), 1_000_000_000i128, 12_000i128, 13_800i128, 60u64));
    MockOracleClient::new(&env, &oracle).set_debt(&debt, &10_000_000);
    let client = AegisVaultClient::new(&env, &vault_id);
    (env, owner, client, coll, debt)
}

#[test]
fn healthy_rescue_refused_and_crash_rescue_capped() {
    // Distinct oracle prices: collateral $0.42, debt $1.00.
    // Position: 1200 coll, 270 debt => HF = 1200*0.42*0.9/270 = 1.68 healthy.
    // Opening more debt to 1000 => HF 0.45, rescue capped at 100.
    let (env, owner, client, coll, debt) = setup();
    token::StellarAssetClient::new(&env, &coll).mint(&owner, &12_000_000_000);
    token::StellarAssetClient::new(&env, &debt).mint(&owner, &1_000_000_000);
    client.open(&12_000_000_000, &2_700_000_000);
    client.fund_reserve(&1_000_000_000);
    assert_eq!(client.health_factor_bps(), 16_800, "HF 1.68 at distinct prices");
    assert!(client.try_rescue().is_err(), "healthy rescue must refuse");
    client.open(&0, &7_300_000_000); // debt now 1000, HF 0.45
    assert!(client.health_factor_bps() < 12_000);
    let repaid = client.rescue();
    assert_eq!(repaid, 1_000_000_000, "repay capped at cap=100");
    let s = client.state();
    assert_eq!(s.spent, 1_000_000_000);
    assert_eq!(s.reserve, 0);
    assert_eq!(s.rescues, 1);
    // cooldown / cap exhausted: second rescue refuses
    assert!(client.try_rescue().is_err());
}


#[test]
fn reserve_withdrawal_and_policy_guards() {
    let (env, owner, client, _coll, debt) = setup();
    token::StellarAssetClient::new(&env, &debt).mint(&owner, &1_000_000_000);
    client.fund_reserve(&1_000_000_000); // 100
    client.withdraw_reserve(&400_000_000); // owner withdraws 40
    assert_eq!(client.state().reserve, 600_000_000);
    assert!(client.try_withdraw_reserve(&600_000_001).is_err(), "over-withdraw must refuse");
    // valid policy change
    client.set_policy(&1_500_000_000, &12_500, &14_000, &30);
    let s = client.state();
    assert_eq!((s.cap, s.trigger_bps, s.target_bps, s.cooldown_secs), (1_500_000_000, 12_500, 14_000, 30));
    // bad policies refuse: target <= trigger, trigger <= 1.00, negative cap
    assert!(client.try_set_policy(&1_500_000_000, &14_000, &14_000, &30).is_err());
    assert!(client.try_set_policy(&1_500_000_000, &10_000, &14_000, &30).is_err());
    assert!(client.try_set_policy(&-1, &12_500, &14_000, &30).is_err());
}

#[test]
fn cooldown_blocks_second_rescue_until_it_expires() {
    let (env, owner, client, coll, debt) = setup();
    token::StellarAssetClient::new(&env, &coll).mint(&owner, &12_000_000_000);
    token::StellarAssetClient::new(&env, &debt).mint(&owner, &40_000_000_000);
    client.set_policy(&10_000_000_000, &12_000, &13_800, &60); // cap 1000
    client.open(&12_000_000_000, &4_000_000_000); // 1200 coll ($0.42), 400 debt, HF 1.13
    client.fund_reserve(&10_000_000_000);
    let repaid = client.rescue(); // toward HF 1.38, under cap
    assert!(repaid > 500_000_000 && repaid < 1_000_000_000, "repay toward HF 1.38");
    client.open(&0, &1_000_000_000); // debt back up, HF below trigger again
    assert!(client.health_factor_bps() < 12_000);
    assert!(client.try_rescue().is_err(), "cooldown must block immediate second rescue");
    env.ledger().set_timestamp(env.ledger().timestamp() + 61);
    assert!(client.try_rescue().is_ok(), "rescue allowed after cooldown");
    assert_eq!(client.state().rescues, 2);
}

#[test]
fn owner_only_paths_require_auth() {
    // No mocked auths: every owner-only entrypoint must refuse.
    let (_env, _owner, client, _coll, _debt) = setup_auth(false);
    assert!(client.try_withdraw_reserve(&1).is_err());
    assert!(client.try_set_policy(&1_000_000_000, &12_000, &13_800, &60).is_err());
    assert!(client.try_fund_reserve(&1).is_err());
    assert!(client.try_open(&1, &1).is_err());
    assert!(client.try_repay_debt(&1).is_err());
    assert!(client.try_withdraw_collateral(&1).is_err());
    assert!(client.try_close_position().is_err());
}

#[test]
fn amount_guards_refuse_non_positive() {
    let (env, owner, client, coll, debt) = setup();
    token::StellarAssetClient::new(&env, &coll).mint(&owner, &40_000_000_000);
    token::StellarAssetClient::new(&env, &debt).mint(&owner, &40_000_000_000);
    assert!(client.try_open(&0, &0).is_err());
    assert!(client.try_open(&-1, &0).is_err());
    assert!(client.try_open(&0, &-1).is_err());
    assert!(client.try_fund_reserve(&0).is_err());
    assert!(client.try_fund_reserve(&-100).is_err());
    assert!(client.try_withdraw_reserve(&0).is_err());
    assert!(client.try_repay_debt(&0).is_err());
    assert!(client.try_withdraw_collateral(&0).is_err());
    assert!(client.try_set_policy(&0, &12_000, &13_800, &60).is_err());
    client.open(&12_000_000_000, &2_700_000_000);
    assert!(client.try_withdraw_collateral(&12_000_000_001).is_err(), "over-withdraw collateral refuses");
}

#[test]
fn owner_exit_repay_withdraw_and_close() {
    let (env, owner, client, coll, debt) = setup();
    token::StellarAssetClient::new(&env, &coll).mint(&owner, &20_000_000_000);
    token::StellarAssetClient::new(&env, &debt).mint(&owner, &20_000_000_000);
    client.open(&12_000_000_000, &2_700_000_000); // HF 1.68
    client.fund_reserve(&1_000_000_000);
    // owner repays 70 from own funds: debt 270 -> 200, reserve untouched
    assert_eq!(client.repay_debt(&700_000_000), 700_000_000);
    let s = client.state();
    assert_eq!((s.debt, s.reserve), (2_000_000_000, 1_000_000_000));
    // withdraw 200 XLM: HF = 1000*0.42*0.9/200 = 1.89, still above trigger
    client.withdraw_collateral(&2_000_000_000);
    assert_eq!(client.state().collateral_qty, 10_000_000_000);
    // withdrawing down to/below trigger refuses: 600 left => HF 1.13
    assert!(client.try_withdraw_collateral(&4_000_000_000).is_err(), "unsafe withdraw must refuse");
    // close: repay remaining 200, withdraw all collateral, reserve returned
    client.close_position();
    let s = client.state();
    assert_eq!((s.collateral_qty, s.debt, s.reserve), (0, 0, 0));
    assert!(client.try_close_position().is_err(), "second close has no position");
}

#[test]
fn distinct_oracle_prices_drive_hf() {
    let (env, owner, client, coll, debt) = setup();
    token::StellarAssetClient::new(&env, &coll).mint(&owner, &20_000_000_000);
    token::StellarAssetClient::new(&env, &debt).mint(&owner, &20_000_000_000);
    client.open(&12_000_000_000, &2_700_000_000);
    assert_eq!(client.health_factor_bps(), 16_800); // $0.42 coll / $1.00 debt
    // crash collateral only to $0.28: HF = 1200*0.28*0.9/270 = 1.12
    // oracle address is in state; re-register price through a fresh client
    let oracle = client.state().oracle;
    MockOracleClient::new(&env, &oracle).set(&2_800_000);
    assert_eq!(client.health_factor_bps(), 11_200);
    // debt token reprice to $2.00 halves HF again: distinct prices matter
    MockOracleClient::new(&env, &oracle).set_debt(&debt, &20_000_000);
    assert_eq!(client.health_factor_bps(), 5_600);
}
