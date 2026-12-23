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
    pub fn set(env: Env, price: i128) {
        env.storage().instance().set(&Symbol::new(&env, "price"), &price);
    }
    pub fn lastprice(env: Env, asset: OracleAsset) -> Option<PriceData> {
        // collateral (first registered token) price settable; debt = $1.00
        let p: i128 = env.storage().instance().get(&Symbol::new(&env, "price")).unwrap_or(4_200_000);
        let price = match asset { OracleAsset::Stellar(_) => p, _ => 10_000_000 };
        // hack: debt token address stored separately
        Some(PriceData { price, timestamp: env.ledger().timestamp() })
    }
}

// Simpler oracle: price keyed by asset address string length is fragile, so the
// vault test sets collateral price and debt price via two symbols is overkill.
// Instead MockOracle returns collateral price for every asset and the test
// uses debt price == collateral price by construction below (see setup).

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
    let client = AegisVaultClient::new(&env, &vault_id);
    (env, owner, client, coll, debt)
}

#[test]
fn healthy_rescue_refused_and_crash_rescue_capped() {
    // NOTE: mock oracle returns same price for both assets, so HF here is
    // qty*l_factor/debt independent of price. Position: 1200 coll, 270 debt
    // => HF = 1200*0.9/270 = 4.00 healthy. Opening more debt via a second
    // open() to 1000 debt => HF 1.08, rescue must repay toward 1.38 but
    // capped at 100.
    let (env, owner, client, coll, debt) = setup();
    token::StellarAssetClient::new(&env, &coll).mint(&owner, &12_000_000_000);
    token::StellarAssetClient::new(&env, &debt).mint(&owner, &1_000_000_000);
    client.open(&12_000_000_000, &2_700_000_000);
    client.fund_reserve(&1_000_000_000);
    assert!(client.health_factor_bps() > 12_000);
    assert!(client.try_rescue().is_err(), "healthy rescue must refuse");
    client.open(&0, &7_300_000_000); // debt now 1000, HF 1.08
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
    token::StellarAssetClient::new(&env, &debt).mint(&owner, &3_000_000_000);
    client.set_policy(&3_000_000_000, &12_000, &13_800, &60); // cap 300
    client.open(&12_000_000_000, &10_000_000_000); // 1200 coll, 1000 debt, HF 1.08
    client.fund_reserve(&3_000_000_000);
    let repaid = client.rescue(); // toward HF 1.38, under cap
    assert!(repaid > 2_000_000_000 && repaid < 3_000_000_000);
    client.open(&0, &3_000_000_000); // debt back up, HF below trigger again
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
}
