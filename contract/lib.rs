use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked, CloseAccount};
// [v13] MagicBlock VRF (replaces ORAO). The #[vrf] macro builds a scoped randomness request + provides
// invoke_signed_vrf; #[vrf_callback] injects/validates the scoped VRF identity signer on the callback.
use ephemeral_rollups_sdk::anchor::{vrf, vrf_callback};
use ephemeral_rollups_sdk::vrf::instructions::{create_request_scoped_randomness_ix, RequestRandomnessParams};
use ephemeral_rollups_sdk::vrf::rnd::random_u64;
use ephemeral_rollups_sdk::vrf::types::SerializableAccountMeta;

declare_id!("craz6HFVmz7Nuk9nSD6sxH4nbXXKF1bNPjjN3dmG4FJ");

// Constants
const JACKPOT_DELAY: i64 = 300; // 5 minutes after timer expires
const FORCE_CLOSE_DELAY: i64 = 30 * 24 * 60 * 60; // 30 days after timer expires
const MAX_TOKEN_FEES: usize = 20;
// [v11] Grace period after a game's timer expires before ANYONE may sweep abandoned funds
// (an un-withdrawn reserve, or an unclaimed jackpot) into the per-mint escrow. Short is safe —
// sweeping never harms the absent player (their funds move to a claim-forever escrow, not to us).
const UNCLAIMED_GRACE: i64 = 7 * 24 * 60 * 60; // 7 days

// [v13] Mode-3 (Insanity) MagicBlock-VRF fixed-% fallback. When the VRF stalls, pay_salvation_fallback pays a
// FIXED rate instead of the rolled tier. Anti-grind + anti-operator design: (1) a fixed amount has nothing to
// grind; (2) the fallback timer is ARMED at REQUEST time (salvation_fallback_since, set by request_salvation_bounty),
// and the fallback only unlocks SALVADOR_FALLBACK_TIMEOUT later — so the operator can only DELAY the request, never
// force the fallback early (during the armed window a healthy VRF fulfills the callback and the real roll is paid
// instead). A pending-backlog COUNTER (salvation_pending_num) lets claim_jackpot + sweep_unclaimed_jackpot hold the
// pool for EVERY unpaid salvation, not just one; the jackpot's wait is anchored to salvation_last_activity (reset on
// each reserve/request/pay) so a late-forming backlog is still protected, with only a bounded low liveness residual.
// A per-request nonce (salvation_request_nonce, echoed through the VRF callback_args) makes the callback/fallback
// race safe: a late callback whose request was already resolved by the fallback is discarded, never double-paid.
const SALVADOR_FALLBACK_BPS: u16 = 100;      // 1.0% of the unreserved pool (≈ the tier table's ~1.015% EV)
const SALVADOR_FALLBACK_TIMEOUT: i64 = 360;  // 6 min after the request is armed before the fixed fallback unlocks
const SALVATION_JACKPOT_EXTRA: i64 = SALVADOR_FALLBACK_TIMEOUT + 60; // jackpot waits this long (7 min) after the LAST salvation activity while any bounty is pending; > FALLBACK_TIMEOUT so serial clearing keeps it blocked
// [v13] EMERGENCY fallback window. The normal fallback (SALVADOR_FALLBACK_TIMEOUT) is armed INSIDE
// request_salvation_bounty — so if the MagicBlock VRF *program* is ever removed or breaking-changed such that
// that CPI reverts, salvation_fallback_since could NEVER arm and the salvation (+ jackpot) would freeze forever.
// This longer window, anchored to salvation_last_activity (set at maturity by reserve_roi), lets the operator pay
// the fixed fallback + unblock the jackpot with ZERO VRF dependency. 10x the normal timeout — only reachable when
// requests genuinely can't be armed: a temporary oracle outage still ARMS the request (CPI succeeds) + advances
// last_activity, so it stays on the normal 6-min path. Long window + fixed 1% (~EV) => no grief incentive.
const SALVATION_EMERGENCY_TIMEOUT: i64 = 3600; // 1 hour

// [v13] MagicBlock VRF oracle queue (DEFAULT_QUEUE; identical on mainnet + devnet). request_salvation_bounty CPIs
// a scoped randomness request to this queue; the VRF program fulfills by invoking consume_salvation_randomness.
const VRF_ORACLE_QUEUE: Pubkey = pubkey!("Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh");

// [v11] pump.fun bonding-curve reader for the permissionless on-chain onboard. Layout (after the
// 8-byte disc): u64 virtual_token_reserves@8, u64 virtual_sol_reserves@16, ... bool complete@48.
// Price = vSol/vTok in lamports-per-base-unit — an ON-CHAIN SOL price source (no oracle needed).
const PUMP_FUN_PROGRAM: Pubkey = pubkey!("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
const ONBOARD_FEE_LAMPORTS: u64 = 10_000_000;         // 0.01 SOL first-time self-serve onboard fee
const ONBOARD_FEE_BPS: u16 = 500;                     // self-serve tier = 5% (curated USDC/GRID/SOL stay 3%, operator-onboarded)
const ONBOARD_MIN_BET_LAMPORTS: u64 = 10_000_000;     // min-bet floor target = 0.01 SOL-worth of the token
const ONBOARD_RANDOM_MIN_LAMPORTS: u64 = 500_000_000; // random-mode min pool = 0.5 SOL-worth of the token
const WSOL_MINT: Pubkey = pubkey!("So11111111111111111111111111111111111111112"); // [v12] wrapped SOL — an explicit SOL quote

// [v10] Random Salvador tier table — maps a uniform random u64 to a bounty rate (bps of
// the unreserved pool). Cumulative weights per 100_000: 50k=0.2%, 30k=0.5%, 15k=1.5%,
// 4.9k=10%, 0.1k=50%. EV ~1.015%/save. Used by pay_bounty in random mode (mode 3).
// [v13] Now used ON-CHAIN (was #[allow(dead_code)] under ORAO, where the roll was computed off-chain): the
// salvation tier is rolled inside the consume_salvation_randomness VRF callback, from the fulfilled randomness.
fn salvador_random_bps(rand: u64) -> u16 {
    match rand % 100_000 {
        0..=49_999 => 20,        // 50%  -> 0.2%
        50_000..=79_999 => 50,   // 30%  -> 0.5%
        80_000..=94_999 => 150,  // 15%  -> 1.5%
        95_000..=99_899 => 1000, // 4.9% -> 10%
        _ => 5000,               // 0.1% -> 50% (jackpot)
    }
}

#[program]
pub mod crazy_game_vanilla {
    use super::*;

    // ============================================================
    // PLATFORM CONFIG
    // ============================================================

    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        default_fee_bps: u16,
    ) -> Result<()> {
        require!(default_fee_bps <= 1000, GameError::InvalidFee);
        let config = &mut ctx.accounts.config;
        config.admin = ctx.accounts.admin.key();
        config.operator = ctx.accounts.admin.key();
        config.default_fee_bps = default_fee_bps;
        config.jackpot_fee_bps = 0;
        config.token_fees = Vec::new();
        config.is_paused = false;
        config.bump = ctx.bumps.config;
        Ok(())
    }

    pub fn update_default_fee(
        ctx: Context<UpdateConfig>,
        default_fee_bps: u16,
    ) -> Result<()> {
        require!(default_fee_bps <= 1000, GameError::InvalidFee);
        ctx.accounts.config.default_fee_bps = default_fee_bps;
        Ok(())
    }

    pub fn set_token_fee(
        ctx: Context<UpdateConfig>,
        mint: Pubkey,
        fee_bps: u16,
    ) -> Result<()> {
        require!(fee_bps <= 1000, GameError::InvalidFee);
        let config = &mut ctx.accounts.config;
        if let Some(entry) = config.token_fees.iter_mut().find(|e| e.mint == mint) {
            entry.fee_bps = fee_bps;
        } else {
            require!(config.token_fees.len() < MAX_TOKEN_FEES, GameError::TooManyTokenFees);
            config.token_fees.push(TokenFee { mint, fee_bps });
        }
        Ok(())
    }

    pub fn remove_token_fee(
        ctx: Context<UpdateConfig>,
        mint: Pubkey,
    ) -> Result<()> {
        ctx.accounts.config.token_fees.retain(|e| e.mint != mint);
        Ok(())
    }

    // [v10] Per-token config (fee + min-bet floor + random-salvador pool gate).
    // Operator-signed so the backend price service can automate it; admin key stays cold.
    pub fn set_token_config(
        ctx: Context<SetTokenConfig>,
        fee_bps: u16,
        min_bet_floor: u64,
        random_min_pool: u64,
    ) -> Result<()> {
        require!(fee_bps <= 1000, GameError::InvalidFee);
        require!(min_bet_floor > 0, GameError::InvalidMinBet);
        let tc = &mut ctx.accounts.token_config;
        tc.mint = ctx.accounts.token_mint.key();
        tc.fee_bps = fee_bps;
        tc.min_bet_floor = min_bet_floor;
        tc.random_min_pool = random_min_pool;
        tc.bump = ctx.bumps.token_config;
        Ok(())
    }

    pub fn set_operator(
        ctx: Context<UpdateConfig>,
        operator: Pubkey,
    ) -> Result<()> {
        ctx.accounts.config.operator = operator;
        Ok(())
    }

    pub fn set_jackpot_fee(
        ctx: Context<UpdateConfig>,
        jackpot_fee_bps: u16,
    ) -> Result<()> {
        require!(jackpot_fee_bps <= 1000, GameError::InvalidFee); // max 10%
        ctx.accounts.config.jackpot_fee_bps = jackpot_fee_bps;
        Ok(())
    }

    pub fn pause_platform(ctx: Context<UpdateConfig>) -> Result<()> {
        ctx.accounts.config.is_paused = true;
        Ok(())
    }

    pub fn unpause_platform(ctx: Context<UpdateConfig>) -> Result<()> {
        ctx.accounts.config.is_paused = false;
        Ok(())
    }

    pub fn close_config(ctx: Context<CloseConfig>) -> Result<()> {
        let config_info = ctx.accounts.config.to_account_info();
        let admin_info = ctx.accounts.admin.to_account_info();
        let data = config_info.try_borrow_data()?;
        let stored_admin = Pubkey::try_from(&data[8..40]).map_err(|_| GameError::Unauthorized)?;
        require!(stored_admin == admin_info.key(), GameError::Unauthorized);
        drop(data);
        let lamports = config_info.lamports();
        **config_info.try_borrow_mut_lamports()? = 0;
        **admin_info.try_borrow_mut_lamports()? += lamports;
        let mut data = config_info.try_borrow_mut_data()?;
        for byte in data.iter_mut() {
            *byte = 0;
        }
        Ok(())
    }

    /// Admin withdraws accumulated platform fees from a per-mint vault
    pub fn withdraw_platform_fees(ctx: Context<WithdrawPlatformFees>, amount: u64) -> Result<()> {
        let config = &ctx.accounts.config;
        let seeds = &[b"config".as_ref(), &[config.bump]];

        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    mint: ctx.accounts.token_mint.to_account_info(),
                    from: ctx.accounts.platform_vault.to_account_info(),
                    to: ctx.accounts.admin_token_account.to_account_info(),
                    authority: config.to_account_info(),
                },
                &[seeds],
            ),
            amount,
            ctx.accounts.token_mint.decimals,
        )?;

        emit!(PlatformFeesWithdrawn {
            mint: ctx.accounts.platform_vault.mint,
            amount,
            admin: ctx.accounts.admin.key(),
        });

        Ok(())
    }

    /// [v11] Operator withdraws accumulated platform fees to its OWN token account, so the
    /// automated Phase-4 sell loop runs unattended (admin key stays cold). Bounded: the destination
    /// is constrained to the operator's ATA, so a compromised operator key can reach only accrued
    /// platform fees — never player funds, which live in game vaults. Admin can rotate the operator
    /// key via set_operator at any time.
    pub fn operator_withdraw_platform_fees(ctx: Context<OperatorWithdrawPlatformFees>, amount: u64) -> Result<()> {
        let config = &ctx.accounts.config;
        let seeds = &[b"config".as_ref(), &[config.bump]];

        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    mint: ctx.accounts.token_mint.to_account_info(),
                    from: ctx.accounts.platform_vault.to_account_info(),
                    to: ctx.accounts.operator_token_account.to_account_info(),
                    authority: config.to_account_info(),
                },
                &[seeds],
            ),
            amount,
            ctx.accounts.token_mint.decimals,
        )?;

        emit!(OperatorFeesWithdrawn {
            mint: ctx.accounts.platform_vault.mint,
            amount,
            operator: ctx.accounts.operator.key(),
        });

        Ok(())
    }

    /// Admin withdraws accumulated jackpot fees from a per-mint burn vault
    /// (for burning CRAZY or swapping other tokens to CRAZY then burning)
    pub fn withdraw_burn_vault(ctx: Context<WithdrawBurnVault>, amount: u64) -> Result<()> {
        let config = &ctx.accounts.config;
        let seeds = &[b"config".as_ref(), &[config.bump]];

        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    mint: ctx.accounts.token_mint.to_account_info(),
                    from: ctx.accounts.burn_vault.to_account_info(),
                    to: ctx.accounts.admin_token_account.to_account_info(),
                    authority: config.to_account_info(),
                },
                &[seeds],
            ),
            amount,
            ctx.accounts.token_mint.decimals,
        )?;

        emit!(BurnVaultWithdrawn {
            mint: ctx.accounts.burn_vault.mint,
            amount,
            admin: ctx.accounts.admin.key(),
        });

        Ok(())
    }

    /// Permissionless: create the per-mint platform fee vault. Must exist before
    /// the first game of a given mint is created. Kept out of initialize_game so
    /// that instruction's account-validation stack stays within the BPF 4KB limit.
    pub fn init_platform_vault(_ctx: Context<InitPlatformVault>) -> Result<()> {
        Ok(())
    }

    // ============================================================
    // ONBOARD TOKEN — [v11] permissionless, user-signed custom-token onboard.
    // Trustless: validates the mint (renounced mint+freeze authority, extension whitelist) and
    // reads the token's pump.fun bonding curve ON-CHAIN (vSol/vTok) to set the SOL-denominated
    // min-bet + random floors — no operator, no oracle. Collects the fixed SOL fee ATOMICALLY in
    // the same user tx (so an abandoned onboard can never be free). Self-serve tier = 5%; USDC/GRID/
    // SOL stay curated at 3% via the operator set_token_config path. The keeper (or a future
    // permissionless reprice) keeps the floor fresh as the curve moves.
    // ============================================================

    pub fn onboard_token(ctx: Context<OnboardToken>) -> Result<()> {
        require!(!ctx.accounts.config.is_paused, GameError::PlatformPaused);

        let mint = &ctx.accounts.token_mint;
        // A live mint authority = inflation; a freeze authority = freeze-the-vault rug. pump.fun
        // mints renounce both — required for self-serve (curated tokens use the operator path).
        require!(mint.mint_authority.is_none(), GameError::MintAuthorityNotRenounced);
        require!(mint.freeze_authority.is_none(), GameError::FreezeAuthorityNotRenounced);

        // Reject risky Token-2022 extensions (same gate as initialize_game).
        {
            use anchor_spl::token_2022::spl_token_2022::extension::{BaseStateWithExtensions, StateWithExtensions, ExtensionType};
            use anchor_spl::token_2022::spl_token_2022::state::Mint as SplMint;
            let mint_ai = mint.to_account_info();
            if mint_ai.owner == &anchor_spl::token_2022::ID {
                let data = mint_ai.try_borrow_data()?;
                let state = StateWithExtensions::<SplMint>::unpack(&data)?;
                for ext in state.get_extension_types()? {
                    require!(
                        matches!(ext, ExtensionType::MetadataPointer | ExtensionType::TokenMetadata),
                        GameError::UnsupportedMintExtension
                    );
                }
            }
        }

        // Validate + read the pump.fun bonding curve (the on-chain SOL price source).
        let bc = &ctx.accounts.bonding_curve;
        let (expected_bc, _) = Pubkey::find_program_address(
            &[b"bonding-curve", mint.key().as_ref()],
            &PUMP_FUN_PROGRAM,
        );
        require!(bc.key() == expected_bc, GameError::InvalidBondingCurve);
        require!(bc.owner == &PUMP_FUN_PROGRAM, GameError::InvalidBondingCurve);
        let (v_tok, v_sol) = {
            let data = bc.try_borrow_data()?;
            require!(data.len() >= 49, GameError::InvalidBondingCurve);
            require!(data[48] == 0, GameError::TokenMigrated); // complete=true => migrated, reserves stale
            // [v12] Only SOL-quoted curves are supported on self-serve onboard. A create_v2 curve carries
            // quoteMint at offset 83 (after creator@49, isMayhemMode@81, isCashbackCoin@82; verified on-chain),
            // and SOL-quote is the default (all-zero) pubkey. A non-SOL quote (e.g. USDC) means the reserves at
            // offset 16 are NOT SOL lamports, so reading them as SOL would write garbage floors — reject cleanly
            // (USDC-quote support ships with the launchpad's price-aware onboarder). Legacy curves (< 115 bytes)
            // predate quoteMint and are always SOL-quoted → allowed.
            if data.len() >= 115 {
                let quote_mint = Pubkey::new_from_array(data[83..115].try_into().unwrap());
                require!(
                    quote_mint == Pubkey::default() || quote_mint == WSOL_MINT,
                    GameError::UnsupportedQuoteMint
                );
            }
            let v_tok = u64::from_le_bytes(data[8..16].try_into().unwrap());
            let v_sol = u64::from_le_bytes(data[16..24].try_into().unwrap());
            (v_tok, v_sol)
        };
        require!(v_tok > 0 && v_sol > 0, GameError::InvalidBondingCurve);

        // SOL-denominated floors -> token base units. floor_base = FLOOR_LAMPORTS * vTok / vSol
        // (vTok base-units / vSol lamports = base-units per lamport). u128 avoids overflow.
        let min_bet_floor = ((ONBOARD_MIN_BET_LAMPORTS as u128 * v_tok as u128) / v_sol as u128) as u64;
        let random_min_pool = ((ONBOARD_RANDOM_MIN_LAMPORTS as u128 * v_tok as u128) / v_sol as u128) as u64;
        require!(min_bet_floor > 0, GameError::InvalidMinBet);

        // Collect the fixed onboard fee (SOL) to the operator treasury, atomically.
        anchor_lang::system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                anchor_lang::system_program::Transfer {
                    from: ctx.accounts.creator.to_account_info(),
                    to: ctx.accounts.fee_destination.to_account_info(),
                },
            ),
            ONBOARD_FEE_LAMPORTS,
        )?;

        // Create the TokenConfig (self-serve tier). `init` fails if already onboarded → no overwrite.
        let tc = &mut ctx.accounts.token_config;
        tc.mint = mint.key();
        tc.fee_bps = ONBOARD_FEE_BPS;
        tc.min_bet_floor = min_bet_floor;
        tc.random_min_pool = random_min_pool;
        tc.bump = ctx.bumps.token_config;

        emit!(TokenOnboarded {
            mint: mint.key(),
            creator: ctx.accounts.creator.key(),
            fee_bps: ONBOARD_FEE_BPS,
            min_bet_floor,
            random_min_pool,
        });

        Ok(())
    }

    // ============================================================
    // GAME
    // ============================================================

    pub fn initialize_game(
        ctx: Context<InitializeGame>,
        name: String,
        initial_deposit: u64,
        min_bet: u64,
        roi_bps: u64,
        timer_duration: i64,
        host_fee_bps: u64,
        timer_mode: u8,
        time_increment: i64,
        salvador_mode: u8,
        salvador_bps: u16,
        salvador_step_bps: u16,
        salvador_cap_bps: u16,
    ) -> Result<()> {
        require!(!ctx.accounts.config.is_paused, GameError::PlatformPaused);
        require!(name.len() >= 3 && name.len() <= 30, GameError::InvalidName);
        require!(initial_deposit > 0, GameError::InvalidDeposit);
        require!(min_bet > 0 && min_bet <= initial_deposit, GameError::InvalidMinBet);
        require!(min_bet >= ctx.accounts.token_config.min_bet_floor, GameError::MinBetBelowFloor);
        // [v13] ROI floors raised. Old universal 10% floor could be -EV for a player who REACHES ROI once fees
        // (up to 10% total = 5% platform + 5% host) are taken: net profit needs (1 - fee)(1 + roi) > 1, i.e.
        // roi > fee/(1-fee) ~= 11.1% at a 10% fee — so a 10% game paid its winners a loss. New: regular 20-100%,
        // Insanity (mode-3) 50-150% (premium tier). 20% clears break-even at the 10% max fee with margin.
        if salvador_mode == 3 {
            require!(roi_bps >= 5000 && roi_bps <= 15000, GameError::InvalidRoi); // Insanity: 50%-150%
        } else {
            require!(roi_bps >= 2000 && roi_bps <= 10000, GameError::InvalidRoi); // 20%-100%
        }
        require!(timer_duration >= 60 && timer_duration <= 86400, GameError::InvalidTimer);
        require!(host_fee_bps >= 100 && host_fee_bps <= 500, GameError::InvalidHostFee);
        require!(timer_mode <= 2, GameError::InvalidTimerMode);

        // Salvador validation — [v11] FIXED (mode 1) can go higher than progressive's base
        // because it never grows: fixed 0.5%–3%. Progressive (mode 2) base stays 0.5%–1% and
        // escalates via step up to cap.
        require!(salvador_mode <= 3, GameError::InvalidSalvadorMode);
        if salvador_mode == 1 {
            require!(salvador_bps >= 50 && salvador_bps <= 300, GameError::InvalidSalvadorBps); // fixed 0.5%–3%
        }
        if salvador_mode == 2 {
            require!(salvador_bps >= 50 && salvador_bps <= 100, GameError::InvalidSalvadorBps); // base 0.5%–1%
            require!(salvador_step_bps >= 10 && salvador_step_bps <= 50, GameError::InvalidSalvadorBps);  // step 0.1%–0.5%
            require!(salvador_cap_bps >= 200 && salvador_cap_bps <= 500, GameError::InvalidSalvadorBps);  // cap 2%–5%
        }

        // [v10] mode 3 = RANDOM salvador (fixed on-chain tier table): requires the token to
        // permit random (random_min_pool > 0) and an initial pool at/above that $-worth
        // threshold, so even the smallest tier covers the VRF fee. bps/step/cap are ignored.
        if salvador_mode == 3 {
            require!(ctx.accounts.token_config.random_min_pool > 0, GameError::RandomNotAllowedForToken);
            require!(initial_deposit >= ctx.accounts.token_config.random_min_pool, GameError::PoolBelowRandomThreshold);
        }

        // [v10] Reject Token-2022 mints carrying extensions that break pool
        // accounting (transfer fee → received < sent) or need extra CPI accounts
        // (transfer hook), plus other risky ones. Classic SPL mints and plain
        // Token-2022 mints (metadata only) pass. Only checked at game creation.
        {
            use anchor_spl::token_2022::spl_token_2022::extension::{BaseStateWithExtensions, StateWithExtensions, ExtensionType};
            use anchor_spl::token_2022::spl_token_2022::state::Mint as SplMint;
            let mint_ai = ctx.accounts.token_mint.to_account_info();
            if mint_ai.owner == &anchor_spl::token_2022::ID {
                let data = mint_ai.try_borrow_data()?;
                let state = StateWithExtensions::<SplMint>::unpack(&data)?;
                for ext in state.get_extension_types()? {
                    require!(
                        matches!(ext, ExtensionType::MetadataPointer | ExtensionType::TokenMetadata),
                        GameError::UnsupportedMintExtension
                    );
                }
            }
        }

        // [FIX] checked_mul prevents panic on extreme inputs
        let farm_check = (initial_deposit / min_bet)
            .checked_mul(roi_bps)
            .ok_or(GameError::FarmingProtection)?;
        // [v13] Anti-farming floor raised + UNIFIED across all modes (user decision 2026-07-17): farm_check =
        // (initial_deposit/min_bet)*roi_bps must be >= 50000 for EVERY game. In /create's terms that's
        // (deposit/min_bet)*roiPct >= 500 (roi_bps = roiPct*100, so 500 in UI units == 50000 here). Was 3000
        // (= 30 in UI units) — a real ~17x tightening: e.g. a ratio-5 game needs ROI >= 100%, and at 20% ROI a
        // game needs deposit >= 25*min_bet. No insanity/non-insanity split, to keep it simple and unambiguous.
        require!(farm_check >= 50000, GameError::FarmingProtection);

        let token_mint = ctx.accounts.token_mint.key();
        let platform_fee_bps = ctx.accounts.token_config.fee_bps as u64;

        let platform_fee = initial_deposit * platform_fee_bps / 10000;
        let net_deposit = initial_deposit - platform_fee;

        // [v10] The token deposit (net to game_vault, fee to platform_vault) is
        // done in fund_game, bundled in the same tx by the frontend. Splitting it
        // out keeps initialize_game's account-validation within the BPF stack limit.
        // platform_fee / net_deposit are still computed here to seed game state.

        let now = Clock::get()?.unix_timestamp;

        let game = &mut ctx.accounts.game;
        game.host = ctx.accounts.host.key();
        game.name = name;
        game.token_mint = token_mint;
        game.initial_deposit = initial_deposit;
        game.pool_amount = net_deposit;
        game.min_bet = min_bet;
        game.roi_bps = roi_bps;
        game.timer_duration = timer_duration;
        game.host_fee_bps = host_fee_bps;
        game.platform_fee_bps = platform_fee_bps;
        game.timer_mode = timer_mode;
        game.time_increment = time_increment;
        game.start_time = now;
        game.timer_end = now + timer_duration;
        game.pool_balance = net_deposit;
        game.reserved_balance = 0;
        game.cumulative_per_bet = 0;
        game.last_bettor = ctx.accounts.host.key();
        game.bet_count = 0;
        game.active_bet_count = 0;
        game.is_active = true;
        game.is_paused = false;
        game.jackpot_claimed = false;
        game.platform_fees_collected = platform_fee;
        game.host_vault = Pubkey::default(); // [v10] real host token account recorded in fund_game
        game.salvador_mode = salvador_mode;
        game.salvador_bps = salvador_bps;
        game.salvador_step_bps = if salvador_mode == 2 { salvador_step_bps } else { 0 };
        game.salvador_cap_bps = if salvador_mode == 2 { salvador_cap_bps } else { 0 };
        game.salvador_count = 0;
        game.funded = false;
        game.bump = ctx.bumps.game;

        let bet = &mut ctx.accounts.initial_bet;
        bet.game = game.key();
        bet.player = ctx.accounts.host.key();
        bet.bet_index = 0;
        bet.bet_seed = 0;
        bet.amount = initial_deposit;
        bet.net_amount = net_deposit;
        bet.roi_target = net_deposit + (net_deposit * roi_bps / 10000);
        bet.accumulated_base = net_deposit;
        bet.cumulative_at_join = 0;
        bet.queued_at = 0;
        bet.is_pending = false;
        bet.reserved = false;
        bet.withdrawn = false;
        bet.bump = ctx.bumps.initial_bet;

        game.bet_count = 1;
        game.active_bet_count = 1;

        emit!(GameCreated {
            game: game.key(),
            host: game.host,
            name: game.name.clone(),
            token_mint: game.token_mint,
            initial_deposit,
            min_bet,
            roi_bps,
            timer_duration,
            host_fee_bps,
            platform_fee_bps,
            timer_mode,
            time_increment,
            salvador_mode,
            salvador_bps,
            salvador_step_bps,
            salvador_cap_bps,
        });

        Ok(())
    }

    // ============================================================
    // FUND GAME — [v10] second half of game creation. Host deposits the
    // initial liquidity (net to game vault) + platform fee. Bundled with
    // initialize_game in ONE tx by the frontend. Split out so initialize_game's
    // account validation stays within the BPF 4KB stack limit.
    // ============================================================

    pub fn fund_game(ctx: Context<FundGame>) -> Result<()> {
        let game = &mut ctx.accounts.game;
        require!(game.host == ctx.accounts.host.key(), GameError::Unauthorized);
        require!(!game.funded, GameError::AlreadyFunded);
        require!(ctx.accounts.token_mint.key() == game.token_mint, GameError::Unauthorized);

        let platform_fee = game.initial_deposit * game.platform_fee_bps / 10000;
        let net_deposit = game.initial_deposit - platform_fee;

        token_interface::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    mint: ctx.accounts.token_mint.to_account_info(),
                    from: ctx.accounts.host_token_account.to_account_info(),
                    to: ctx.accounts.game_vault.to_account_info(),
                    authority: ctx.accounts.host.to_account_info(),
                },
            ),
            net_deposit,
            ctx.accounts.token_mint.decimals,
        )?;

        token_interface::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    mint: ctx.accounts.token_mint.to_account_info(),
                    from: ctx.accounts.host_token_account.to_account_info(),
                    to: ctx.accounts.platform_vault.to_account_info(),
                    authority: ctx.accounts.host.to_account_info(),
                },
            ),
            platform_fee,
            ctx.accounts.token_mint.decimals,
        )?;

        // [v14] host_vault now points at the program-owned host-fee PDA (not the host's ATA). process_bet
        // still transfers the host fee to game.host_vault, so it lands here and is never fold-to-pooled.
        game.host_vault = ctx.accounts.host_fee_vault.key();
        game.funded = true;

        emit!(GameFunded {
            game: game.key(),
            net_deposit,
            platform_fee,
        });

        Ok(())
    }

    // ============================================================
    // PLACE BET — Player queues a bet. Tokens go to per-bet escrow.
    // [v9] Game is read-only here. Lighthouse (Phantom's tx-protection)
    // doesn't trigger on concurrent bets because no shared account is
    // mutated. The only writes are the new Bet and escrow PDAs, which
    // are unique per bet_seed.
    // ============================================================

    pub fn place_bet(ctx: Context<PlaceBet>, amount: u64, _bet_seed: u64) -> Result<()> {
        let game = &ctx.accounts.game;

        require!(!ctx.accounts.config.is_paused, GameError::PlatformPaused);
        require!(!game.is_paused, GameError::GamePaused);
        require!(game.is_active, GameError::GameNotActive);
        require!(game.funded, GameError::GameNotFunded);
        require!(amount >= game.min_bet, GameError::BetTooSmall);

        let now = Clock::get()?.unix_timestamp;
        require!(now < game.timer_end, GameError::TimerExpired);

        token_interface::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    mint: ctx.accounts.token_mint.to_account_info(),
                    from: ctx.accounts.player_token_account.to_account_info(),
                    to: ctx.accounts.escrow.to_account_info(),
                    authority: ctx.accounts.player.to_account_info(),
                },
            ),
            amount,
            ctx.accounts.token_mint.decimals,
        )?;

        let bet = &mut ctx.accounts.bet;
        bet.game = game.key();
        bet.player = ctx.accounts.player.key();
        bet.bet_index = 0;
        bet.bet_seed = _bet_seed;
        bet.amount = amount;
        bet.net_amount = 0;
        bet.roi_target = 0;
        bet.accumulated_base = 0;
        bet.cumulative_at_join = 0;
        bet.queued_at = now;
        bet.is_pending = true;
        bet.reserved = false;
        bet.withdrawn = false;
        bet.bump = ctx.bumps.bet;

        emit!(BetQueued {
            game: game.key(),
            player: ctx.accounts.player.key(),
            bet_seed: _bet_seed,
            amount,
            queued_at: bet.queued_at,
        });

        Ok(())
    }

    // ============================================================
    // PROCESS BET — Operator finalizes a queued bet.
    // [FIX] Checks timer, handles div-by-zero, checks pause.
    // ============================================================

    pub fn process_bet(ctx: Context<ProcessBet>) -> Result<()> {
        let game = &mut ctx.accounts.game;
        let bet = &mut ctx.accounts.bet;

        require!(bet.is_pending, GameError::BetNotPending);
        require!(game.is_active, GameError::GameNotActive);
        require!(!game.is_paused, GameError::GamePaused);
        require!(!ctx.accounts.config.is_paused, GameError::PlatformPaused);

        // [FIX] Reject if timer expired — prevents reviving dead games
        let now = Clock::get()?.unix_timestamp;
        require!(now < game.timer_end, GameError::TimerExpired);

        let amount = bet.amount;
        let platform_fee = amount * game.platform_fee_bps / 10000;
        let host_fee = amount * game.host_fee_bps / 10000;
        let net_amount = amount - platform_fee - host_fee;

        let game_host = game.host;
        let game_name = game.name.clone();
        let game_bump = game.bump;
        let seeds = &[
            b"game".as_ref(),
            game_host.as_ref(),
            game_name.as_bytes(),
            &[game_bump],
        ];

        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    mint: ctx.accounts.token_mint.to_account_info(),
                    from: ctx.accounts.escrow.to_account_info(),
                    to: ctx.accounts.game_vault.to_account_info(),
                    authority: game.to_account_info(),
                },
                &[seeds],
            ),
            net_amount,
            ctx.accounts.token_mint.decimals,
        )?;

        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    mint: ctx.accounts.token_mint.to_account_info(),
                    from: ctx.accounts.escrow.to_account_info(),
                    to: ctx.accounts.platform_vault.to_account_info(),
                    authority: game.to_account_info(),
                },
                &[seeds],
            ),
            platform_fee,
            ctx.accounts.token_mint.decimals,
        )?;

        // Host fee: redirect to game vault if host token account is closed.
        // lamports() == 0 reliably detects closed SPL token accounts because
        // their ATA PDA can't be re-initialized as a non-token account.
        if ctx.accounts.host_vault.to_account_info().lamports() > 0 {
            token_interface::transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.key(),
                    TransferChecked {
                        mint: ctx.accounts.token_mint.to_account_info(),
                        from: ctx.accounts.escrow.to_account_info(),
                        to: ctx.accounts.host_vault.to_account_info(),
                        authority: game.to_account_info(),
                    },
                    &[seeds],
                ),
                host_fee,
                ctx.accounts.token_mint.decimals,
            )?;
        } else {
            token_interface::transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.key(),
                    TransferChecked {
                        mint: ctx.accounts.token_mint.to_account_info(),
                        from: ctx.accounts.escrow.to_account_info(),
                        to: ctx.accounts.game_vault.to_account_info(),
                        authority: game.to_account_info(),
                    },
                    &[seeds],
                ),
                host_fee,
                ctx.accounts.token_mint.decimals,
            )?;
            game.pool_balance += host_fee;
        }

        token_interface::close_account(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                CloseAccount {
                    account: ctx.accounts.escrow.to_account_info(),
                    destination: ctx.accounts.bettor.to_account_info(),
                    authority: game.to_account_info(),
                },
                &[seeds],
            ),
        )?;

        // [FIX] Handle active_bet_count == 0: new bet absorbs full value
        if game.active_bet_count > 0 {
            game.cumulative_per_bet = game.cumulative_per_bet + net_amount / game.active_bet_count;
        } else {
            game.cumulative_per_bet = game.cumulative_per_bet + net_amount;
        }
        game.active_bet_count += 1;
        game.pool_balance += net_amount;
        game.platform_fees_collected += platform_fee;

        match game.timer_mode {
            0 => game.timer_end = now + game.timer_duration,
            1 => game.timer_end = game.timer_end + game.time_increment,
            _ => game.timer_end = now + game.timer_duration,
        }

        game.last_bettor = bet.player;
        let bet_index = game.bet_count;
        game.bet_count += 1;

        bet.bet_index = bet_index;
        bet.net_amount = net_amount;
        bet.roi_target = net_amount + (net_amount * game.roi_bps / 10000);
        bet.cumulative_at_join = game.cumulative_per_bet;
        bet.is_pending = false;

        emit!(BetPlaced {
            game: game.key(),
            player: bet.player,
            bet_index,
            bet_seed: bet.bet_seed,
            amount,
            net_amount,
            timer_end: game.timer_end,
        });

        Ok(())
    }

    // ============================================================
    // CANCEL PENDING BET
    // [v9] Game account no longer required to exist. Player passes
    // (host, name, bump) as args; we verify they derive to bet.game
    // and sign-as-game-PDA using those seeds. Lets a player recover
    // an orphaned escrow even after close_game has destroyed Game.
    // ============================================================

    pub fn cancel_pending_bet(
        ctx: Context<CancelPendingBet>,
        game_host: Pubkey,
        game_name: String,
        game_bump: u8,
    ) -> Result<()> {
        let bet = &ctx.accounts.bet;

        // Verify supplied seeds derive to the bet's stored game PDA.
        // Authorizes signing-as-PDA without needing Game to still exist.
        let derived = Pubkey::create_program_address(
            &[b"game", game_host.as_ref(), game_name.as_bytes(), &[game_bump]],
            ctx.program_id,
        ).map_err(|_| GameError::InvalidGameSeeds)?;
        require!(derived == bet.game, GameError::InvalidGameSeeds);

        let seeds = &[
            b"game".as_ref(),
            game_host.as_ref(),
            game_name.as_bytes(),
            &[game_bump],
        ];

        let escrow_balance = ctx.accounts.escrow.amount;
        if escrow_balance > 0 {
            token_interface::transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.key(),
                    TransferChecked {
                        mint: ctx.accounts.token_mint.to_account_info(),
                        from: ctx.accounts.escrow.to_account_info(),
                        to: ctx.accounts.player_token_account.to_account_info(),
                        authority: ctx.accounts.game.to_account_info(),
                    },
                    &[seeds],
                ),
                escrow_balance,
                ctx.accounts.token_mint.decimals,
            )?;
        }

        token_interface::close_account(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                CloseAccount {
                    account: ctx.accounts.escrow.to_account_info(),
                    destination: ctx.accounts.player.to_account_info(),
                    authority: ctx.accounts.game.to_account_info(),
                },
                &[seeds],
            ),
        )?;

        emit!(BetCancelled {
            game: bet.game,
            player: bet.player,
            bet_seed: bet.bet_seed,
            amount: bet.amount,
        });

        Ok(())
    }

    // ============================================================
    // RESERVE ROI / WITHDRAW / JACKPOT
    // ============================================================

    pub fn reserve_roi(ctx: Context<ReserveRoi>) -> Result<()> {
        let game = &mut ctx.accounts.game;
        let bet = &mut ctx.accounts.bet;

        // [v11] Block post-jackpot-claim reserves. is_active flips false only in claim_jackpot,
        // after which pool_balance == reserved_balance — a new reserve here would draw from other
        // reserved players' funds (theft path surfaced by the adversarial review).
        require!(game.is_active, GameError::GameNotActive);
        require!(!bet.is_pending, GameError::BetNotProcessed);
        require!(!bet.reserved, GameError::AlreadyReserved);
        require!(!bet.withdrawn, GameError::AlreadyWithdrawn);

        let accumulated = bet.accumulated_base +
            (game.cumulative_per_bet - bet.cumulative_at_join);

        require!(accumulated >= bet.roi_target, GameError::RoiNotReached);

        bet.reserved = true;
        bet.accumulated_base = accumulated;
        game.reserved_balance += bet.roi_target;
        game.active_bet_count -= 1;

        // [v12] Mode-3 (Insanity): a matured bet means a salvador bounty is now DUE (paid to the triggering bettor
        // via request_salvation_bounty -> the VRF callback). Bump the pending-backlog counter so claim_jackpot won't
        // sweep the pool while ANY bounty is unpaid (even under concurrent maturations). [v13] The fallback timer is
        // deliberately NOT started here — it is armed at REQUEST time (request_salvation_bounty), so the operator can
        // only delay the request, never force the fallback early.
        if game.salvador_mode == 3 {
            game.salvation_pending_num = game.salvation_pending_num.saturating_add(1);
            // record activity so the jackpot guard's window starts/extends from the moment this bounty became
            // owed — a late-forming or late-reserved backlog is protected (its window can't have expired before it existed).
            game.salvation_last_activity = Clock::get()?.unix_timestamp;
        }

        emit!(RoiReserved {
            game: game.key(),
            player: bet.player,
            bet_index: bet.bet_index,
            roi_target: bet.roi_target,
        });

        Ok(())
    }

    pub fn withdraw(ctx: Context<Withdraw>) -> Result<()> {
        let bet = &mut ctx.accounts.bet;
        let game = &mut ctx.accounts.game;
        let game_host = game.host;
        let game_name = game.name.clone();
        let seeds = &[
            b"game".as_ref(),
            game_host.as_ref(),
            game_name.as_bytes(),
            &[game.bump],
        ];

        require!(bet.reserved, GameError::NotReserved);
        require!(!bet.withdrawn, GameError::AlreadyWithdrawn);
        require!(bet.player == ctx.accounts.player.key(), GameError::Unauthorized);

        let withdrawal_amount = bet.roi_target;

        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    mint: ctx.accounts.token_mint.to_account_info(),
                    from: ctx.accounts.game_vault.to_account_info(),
                    to: ctx.accounts.player_token_account.to_account_info(),
                    authority: game.to_account_info(),
                },
                &[seeds],
            ),
            withdrawal_amount,
            ctx.accounts.token_mint.decimals,
        )?;

        bet.withdrawn = true;
        game.reserved_balance -= withdrawal_amount;
        game.pool_balance -= withdrawal_amount;

        emit!(PlayerWithdrew {
            game: game.key(),
            player: ctx.accounts.player.key(),
            bet_index: bet.bet_index,
            amount: withdrawal_amount,
        });

        Ok(())
    }

    pub fn claim_jackpot(ctx: Context<ClaimJackpot>) -> Result<()> {
        let game = &mut ctx.accounts.game;
        let game_host = game.host;
        let game_name = game.name.clone();
        let seeds = &[
            b"game".as_ref(),
            game_host.as_ref(),
            game_name.as_bytes(),
            &[game.bump],
        ];

        require!(game.is_active, GameError::GameNotActive);
        require!(!game.jackpot_claimed, GameError::JackpotAlreadyClaimed);
        require!(ctx.accounts.claimant.key() == game.last_bettor, GameError::NotLastBettor);

        let now = Clock::get()?.unix_timestamp;
        require!(now >= game.timer_end + JACKPOT_DELAY, GameError::JackpotDelayNotMet);

        // [v12] Don't let the jackpot sweep the unreserved pool while ANY mode-3 salvation bounty is still unpaid
        // — each bounty is paid FROM that pool (pool_balance - reserved_balance). The backlog COUNTER covers every
        // concurrently-pending salvation, not just one. The window is anchored to salvation_last_activity — the
        // last time a salvation was reserved / armed / paid — and reset on each of those. So: while the operator
        // is actively clearing (an arm or pay every < SALVATION_JACKPOT_EXTRA, and the arm→fallback gap is only
        // FALLBACK_TIMEOUT < EXTRA) the window keeps resetting and the jackpot stays blocked; a LATE-forming or
        // late-reserved backlog re-arms it (so its window can't have expired before it existed); and once the
        // operator stalls for the full window with a bounty still owed, OR the backlog hits zero, the jackpot
        // proceeds. Operator-down backstop = the 7-day escrow. The residual is a bounded, low liveness delay
        // (someone reserving real owed salvations late), accepted to close the fund-misdirection. Non-mode-3
        // games never bump the counter → strict no-op.
        require!(
            game.salvation_pending_num == 0
                || now >= game.salvation_last_activity + SALVATION_JACKPOT_EXTRA,
            GameError::SalvationPending
        );

        let jackpot = game.pool_balance - game.reserved_balance;
        require!(jackpot > 0, GameError::EmptyJackpot);

        // Jackpot fee: withhold % into burn vault (0 = disabled)
        let fee_bps = ctx.accounts.config.jackpot_fee_bps as u64;
        let jackpot_fee = jackpot * fee_bps / 10000;
        let winner_amount = jackpot - jackpot_fee;

        if jackpot_fee > 0 {
            token_interface::transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.key(),
                    TransferChecked {
                        mint: ctx.accounts.token_mint.to_account_info(),
                        from: ctx.accounts.game_vault.to_account_info(),
                        to: ctx.accounts.burn_vault.to_account_info(),
                        authority: game.to_account_info(),
                    },
                    &[seeds],
                ),
                jackpot_fee,
                ctx.accounts.token_mint.decimals,
            )?;
        }

        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    mint: ctx.accounts.token_mint.to_account_info(),
                    from: ctx.accounts.game_vault.to_account_info(),
                    to: ctx.accounts.claimant_token_account.to_account_info(),
                    authority: game.to_account_info(),
                },
                &[seeds],
            ),
            winner_amount,
            ctx.accounts.token_mint.decimals,
        )?;

        game.jackpot_claimed = true;
        game.is_active = false;
        game.pool_balance -= jackpot;

        emit!(JackpotClaimed {
            game: game.key(),
            claimant: ctx.accounts.claimant.key(),
            amount: winner_amount,
            gross_jackpot: jackpot,
            jackpot_fee,
        });

        Ok(())
    }

    // ============================================================
    // BOUNTY — operator-signed payout to a verified bet's player.
    // Salvador config (mode/bps/step/cap) lives on-chain on Game; the
    // per-call amount is computed off-chain by the indexer and trusted
    // up to the pool's available (non-reserved) balance.
    // [FIX] Recipient must match a verified bet PDA's player.
    // ============================================================

    pub fn pay_bounty(ctx: Context<PayBounty>, amount: u64) -> Result<()> {
        let game = &mut ctx.accounts.game;

        require!(game.is_active, GameError::GameNotActive);
        require!(!ctx.accounts.config.is_paused, GameError::PlatformPaused);
        require!(amount > 0, GameError::InvalidBountyAmount);

        let available = game.pool_balance - game.reserved_balance;
        require!(available >= amount, GameError::InsufficientPoolForBounty);

        // [v10] Validate the bounty against the on-chain Salvador config (the per-call
        // amount was previously trusted from the operator). Mode 1 (fixed) is exact;
        // mode 2 (progressive, per-saviour) escalates from an off-chain count, so we cap
        // it at the most the mechanic can ever pay — cap_bps of the unreserved pool.
        // u128 math avoids overflow on large pools. Mode 0 = Salvador off → no bounty.
        require!(game.salvador_mode != 0, GameError::SalvadorDisabled);
        let unreserved = available as u128;
        if game.salvador_mode == 1 {
            let expected = (unreserved * game.salvador_bps as u128 / 10000) as u64;
            require!(amount == expected, GameError::InvalidBountyAmount);
        } else if game.salvador_mode == 2 {
            let max_amount = (unreserved * game.salvador_cap_bps as u128 / 10000) as u64;
            require!(amount <= max_amount, GameError::BountyExceedsCap);
        } else {
            // [v13] mode-3 (Insanity) no longer resolves through pay_bounty. The tier is rolled ON-CHAIN in
            // the MagicBlock VRF callback (consume_salvation_randomness), requested via request_salvation_bounty;
            // the fixed-% stall path is pay_salvation_fallback. ORAO removed. pay_bounty is now modes 1/2 only.
            return Err(GameError::SalvationUsesVrf.into());
        }

        // [v11] Reserve the bounty onto the recipient's bet instead of transferring it out. The
        // player collects it via claim_bounty (player-signed → clean atomic wrap/unwrap for SOL
        // games; nothing operator-pushed to strand). Funds stay in game_vault; reserved_balance
        // grows so the amount is excluded from the jackpot exactly like an ROI reserve.
        // [v13] mode-3's salvation bookkeeping (salvador_count / salvation_pending_num / fallback timer) moved to
        // consume_salvation_randomness + pay_salvation_fallback; deterministic modes 1/2 never touched it, so this
        // path is unchanged for them.
        let game_key = game.key();
        game.reserved_balance += amount;

        let recipient_bet = &mut ctx.accounts.recipient_bet;
        recipient_bet.bounty_owed = recipient_bet
            .bounty_owed
            .checked_add(amount)
            .ok_or(GameError::InvalidBountyAmount)?;

        emit!(BountyPaid {
            game: game_key,
            recipient: recipient_bet.player,
            bet_index: recipient_bet.bet_index,
            bet_seed: recipient_bet.bet_seed,
            amount,
        });

        Ok(())
    }

    // ============================================================
    // [v13] MODE-3 SALVATION — MAGICBLOCK VRF
    // request_salvation_bounty (operator CPIs a scoped VRF request) -> consume_salvation_randomness (the VRF
    // program invokes this callback with authentic randomness; rolls the tier ON-CHAIN + reserves the bounty),
    // with pay_salvation_fallback as the stall watchdog (fixed % after the timeout). Replaces ORAO. reserve_roi
    // (which bumps salvation_pending_num on maturity) is UNCHANGED.
    // ============================================================

    pub fn request_salvation_bounty(ctx: Context<RequestSalvationBounty>) -> Result<()> {
        require!(ctx.accounts.game.is_active, GameError::GameNotActive);
        require!(!ctx.accounts.config.is_paused, GameError::PlatformPaused);
        require!(ctx.accounts.game.salvador_mode == 3, GameError::SalvadorDisabled);
        // A bounty must actually be owed, and no request may already be in-flight — the callback (or the fallback)
        // zeroes salvation_fallback_since before the operator fires the next one. This serializes salvations so the
        // single fallback timer + nonce always describe exactly one outstanding request.
        require!(ctx.accounts.game.salvation_pending_num > 0, GameError::NoSalvationInFlight);
        require!(ctx.accounts.game.salvation_fallback_since == 0, GameError::SalvationPending);

        let now = Clock::get()?.unix_timestamp;
        let game_key = ctx.accounts.game.key();
        let recipient_key = ctx.accounts.recipient_bet.key();
        let bet_seed = ctx.accounts.recipient_bet.bet_seed;

        let nonce = {
            let game = &mut ctx.accounts.game;
            let n = game.salvation_request_nonce.saturating_add(1);
            game.salvation_request_nonce = n;
            // Commit the recipient: the VRF callback will pay ONLY this bet_seed (misrouting defense).
            game.salvation_recipient_seed = bet_seed;
            // Arm the fallback timer at REQUEST time; a healthy VRF fulfills well within the window and the real
            // roll is paid. last_activity keeps the jackpot guard blocked while this salvation is outstanding.
            game.salvation_fallback_since = now;
            game.salvation_last_activity = now;
            n
        };

        // Per-request caller_seed: uniqueness / domain-separation only (the VRF oracle supplies the entropy).
        // The game pubkey gives cross-game separation; the monotonic nonce (mixed into the trailing bytes) makes
        // every request within a game distinct, so no roll can be replayed. No hash needed for this purpose.
        let mut caller_seed = game_key.to_bytes();
        let nonce_bytes = nonce.to_le_bytes();
        let mut i = 0usize;
        while i < 8 {
            caller_seed[24 + i] ^= nonce_bytes[i];
            i += 1;
        }

        let ix = create_request_scoped_randomness_ix(RequestRandomnessParams {
            payer: ctx.accounts.operator.key(),
            oracle_queue: ctx.accounts.oracle_queue.key(),
            callback_program_id: crate::ID,
            callback_discriminator: crate::instruction::ConsumeSalvationRandomness::DISCRIMINATOR.to_vec(),
            caller_seed,
            // Forwarded to the callback as [vrf_program_identity, game, recipient_bet] (the VRF program prepends
            // the identity). Order MUST match the ConsumeSalvationRandomness account struct field order.
            accounts_metas: Some(vec![
                SerializableAccountMeta { pubkey: game_key, is_signer: false, is_writable: true },
                SerializableAccountMeta { pubkey: recipient_key, is_signer: false, is_writable: true },
            ]),
            // Echo the nonce into the callback data so a superseded late callback (its request already resolved by
            // the fallback) is detected and discarded instead of paying against a newer request.
            callback_args: Some(nonce.to_le_bytes().to_vec()),
            ..Default::default()
        });
        ctx.accounts
            .invoke_signed_vrf(&ctx.accounts.operator.to_account_info(), &ix)?;

        emit!(SalvationRequested {
            game: game_key,
            recipient_bet_seed: bet_seed,
            nonce,
            requested_at: now,
        });
        Ok(())
    }

    // [v13] VRF callback: the MagicBlock VRF program invokes this with authentic randomness (the scoped identity
    // signer, enforced by #[vrf_callback], proves it). Rolls the salvation tier on-chain and reserves the bounty
    // onto recipient_bet. Every stale/superseded/mismatched exit is Ok (never Err) — a callback must not revert and
    // strand the request; it no-ops and the operator's fallback resolves the salvation instead. The roll arithmetic
    // can't overflow (amount = unreserved * bps/10000, bps <= 5000); the only Err path is the bounty_owed
    // checked_add, unreachable in practice (needs bounty_owed ~ u64::MAX) and itself fallback-recoverable.
    pub fn consume_salvation_randomness(
        ctx: Context<ConsumeSalvationRandomness>,
        randomness: [u8; 32],
        request_nonce: u64,
    ) -> Result<()> {
        let recipient_seed = ctx.accounts.recipient_bet.bet_seed;
        let game = &mut ctx.accounts.game;
        // Graceful no-ops (return Ok, never Err):
        //  - !is_active -> game finalized (jackpot claimed); nothing to reserve (removes reliance on the
        //    post-claim unreserved==0 invariant).
        //  - not mode 3 / nothing pending -> nothing to resolve.
        //  - fallback_since == 0 -> already resolved (an earlier callback or the fallback).
        //  - request_nonce != current -> randomness belongs to a SUPERSEDED request; discard.
        //  - recipient mismatch -> the VRF forwarded a bet other than the one committed at request time (a
        //    misbehaving oracle); discard so the operator's fallback pays the correct recipient.
        if !game.is_active
            || game.salvador_mode != 3
            || game.salvation_pending_num == 0
            || game.salvation_fallback_since == 0
            || request_nonce != game.salvation_request_nonce
            || recipient_seed != game.salvation_recipient_seed
        {
            return Ok(());
        }

        let bps = salvador_random_bps(random_u64(&randomness)) as u128;
        let unreserved = (game.pool_balance - game.reserved_balance) as u128;
        let amount = (unreserved * bps / 10000) as u64;

        let game_key = game.key();
        game.reserved_balance += amount;
        game.salvador_count = game.salvador_count.saturating_add(1);
        game.salvation_pending_num = game.salvation_pending_num.saturating_sub(1);
        game.salvation_fallback_since = 0;
        game.salvation_last_activity = Clock::get()?.unix_timestamp;

        let recipient_bet = &mut ctx.accounts.recipient_bet;
        recipient_bet.bounty_owed = recipient_bet
            .bounty_owed
            .checked_add(amount)
            .ok_or(GameError::InvalidBountyAmount)?;

        emit!(SalvationRolled {
            game: game_key,
            recipient: recipient_bet.player,
            bet_index: recipient_bet.bet_index,
            bps: bps as u16,
            amount,
            jackpot: bps == 5000,
        });
        emit!(BountyPaid {
            game: game_key,
            recipient: recipient_bet.player,
            bet_index: recipient_bet.bet_index,
            bet_seed: recipient_bet.bet_seed,
            amount,
        });
        Ok(())
    }

    // [v13] Stall watchdog: if the VRF never fulfilled within SALVADOR_FALLBACK_TIMEOUT of the request, the operator
    // pays the FIXED fallback rate (SALVADOR_FALLBACK_BPS) for the outstanding salvation and zeroes the timer (so a
    // late callback for that nonce is discarded). Anti-early: requires the armed timer AND the elapsed timeout.
    pub fn pay_salvation_fallback(ctx: Context<PaySalvationFallback>) -> Result<()> {
        // [v13] parity with v12: the operator-driven bounty path was pause-gated (pay_bounty checked is_paused).
        // The VRF callback (non-operator) deliberately does NOT gate on pause — reverting there would waste the
        // fulfilled randomness and strand the salvation; reserving a bounty is harmless internal accounting.
        require!(!ctx.accounts.config.is_paused, GameError::PlatformPaused);
        let now = Clock::get()?.unix_timestamp;
        let game = &mut ctx.accounts.game;
        require!(game.is_active, GameError::GameNotActive);
        require!(game.salvador_mode == 3, GameError::SalvadorDisabled);
        require!(game.salvation_pending_num > 0, GameError::NoSalvationInFlight);
        // Two ways to reach the fixed fallback:
        //  (normal)    a request armed the timer and it's been unfulfilled for SALVADOR_FALLBACK_TIMEOUT — the VRF
        //              is up, this one request stalled.
        //  (emergency) the VRF PROGRAM is dead/breaking-changed so request_salvation_bounty's CPI reverts and
        //              salvation_fallback_since can NEVER arm. Anchored to salvation_last_activity (set at maturity
        //              by reserve_roi), the longer SALVATION_EMERGENCY_TIMEOUT still clears the salvation + unblocks
        //              the jackpot with no VRF dependency. A reverted request never advances last_activity, so this
        //              only fires when requests genuinely can't be armed (not on a transient oracle outage).
        let armed_ready = game.salvation_fallback_since != 0
            && now >= game.salvation_fallback_since + SALVADOR_FALLBACK_TIMEOUT;
        let emergency_ready = game.salvation_last_activity != 0
            && now >= game.salvation_last_activity + SALVATION_EMERGENCY_TIMEOUT;
        require!(armed_ready || emergency_ready, GameError::FallbackTimeoutNotMet);
        if !armed_ready {
            msg!(
                "mode-3 EMERGENCY fallback: VRF request unarmable, paying fixed rate {}s after maturity",
                SALVATION_EMERGENCY_TIMEOUT
            );
        }

        let bps = SALVADOR_FALLBACK_BPS as u128;
        let unreserved = (game.pool_balance - game.reserved_balance) as u128;
        let amount = (unreserved * bps / 10000) as u64;

        let game_key = game.key();
        let fallback_count = game.salvador_count; // pre-increment, for the event
        game.reserved_balance += amount;
        game.salvador_count = game.salvador_count.saturating_add(1);
        game.salvation_pending_num = game.salvation_pending_num.saturating_sub(1);
        game.salvation_fallback_since = 0;
        game.salvation_last_activity = now;

        let recipient_bet = &mut ctx.accounts.recipient_bet;
        recipient_bet.bounty_owed = recipient_bet
            .bounty_owed
            .checked_add(amount)
            .ok_or(GameError::InvalidBountyAmount)?;

        emit!(BountyPaid {
            game: game_key,
            recipient: recipient_bet.player,
            bet_index: recipient_bet.bet_index,
            bet_seed: recipient_bet.bet_seed,
            amount,
        });
        emit!(SalvationFallbackUsed {
            game: game_key,
            salvador_count: fallback_count,
            amount,
        });
        Ok(())
    }

    // ============================================================
    // CLAIM BOUNTY — [v11] player collects a salvador bounty that pay_bounty reserved
    // onto their bet. Player-signed, so the frontend can wrap/unwrap atomically for SOL
    // games (nothing operator-pushed left as stranded wSOL).
    // ============================================================

    pub fn claim_bounty(ctx: Context<ClaimBounty>) -> Result<()> {
        let bet = &mut ctx.accounts.bet;
        let game = &mut ctx.accounts.game;

        require!(bet.player == ctx.accounts.player.key(), GameError::Unauthorized);
        let amount = bet.bounty_owed;
        require!(amount > 0, GameError::NoBountyOwed);

        let game_host = game.host;
        let game_name = game.name.clone();
        let seeds = &[
            b"game".as_ref(),
            game_host.as_ref(),
            game_name.as_bytes(),
            &[game.bump],
        ];

        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    mint: ctx.accounts.token_mint.to_account_info(),
                    from: ctx.accounts.game_vault.to_account_info(),
                    to: ctx.accounts.player_token_account.to_account_info(),
                    authority: game.to_account_info(),
                },
                &[seeds],
            ),
            amount,
            ctx.accounts.token_mint.decimals,
        )?;

        bet.bounty_owed = 0;
        game.reserved_balance -= amount;
        game.pool_balance -= amount;

        emit!(BountyClaimed {
            game: game.key(),
            player: bet.player,
            bet_index: bet.bet_index,
            amount,
        });

        Ok(())
    }

    // ============================================================
    // ADMIN — GAME PAUSE
    // ============================================================

    pub fn pause_game(ctx: Context<AdminGameAction>) -> Result<()> {
        ctx.accounts.game.is_paused = true;
        Ok(())
    }

    pub fn unpause_game(ctx: Context<AdminGameAction>) -> Result<()> {
        ctx.accounts.game.is_paused = false;
        Ok(())
    }

    // ============================================================
    // CLEANUP
    // [v9] close_game and admin_force_close_game no longer enforce
    // pending_bet_count == 0. Pending escrows can be recovered by
    // their players via cancel_pending_bet even after Game is closed
    // (cancel signs-as-PDA from supplied seeds, doesn't need Game).
    // ============================================================

    pub fn close_game(ctx: Context<CloseGame>) -> Result<()> {
        let game = &ctx.accounts.game;
        let game_host = game.host;
        let game_name = game.name.clone();
        let seeds = &[
            b"game".as_ref(),
            game_host.as_ref(),
            game_name.as_bytes(),
            &[game.bump],
        ];

        token_interface::close_account(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                CloseAccount {
                    account: ctx.accounts.game_vault.to_account_info(),
                    destination: ctx.accounts.host.to_account_info(),
                    authority: game.to_account_info(),
                },
                &[seeds],
            ),
        )?;

        emit!(GameClosed { game: game.key() });
        Ok(())
    }

    pub fn close_bet(ctx: Context<CloseBet>) -> Result<()> {
        let bet = &ctx.accounts.bet;

        // Closeability. A withdrawn bet is terminal (ROI collected) -> closeable anytime, game state
        // irrelevant. An un-reserved, non-pending bet (a loser, or a still-in-play position) may be
        // closed ONLY once the game is over: its Game PDA has been closed (definitively finished), OR
        // it still exists with is_active == false. During a LIVE game an un-reserved bet is an in-play
        // position whose owner still needs it to reserve/withdraw — closing it then would strand their
        // stake (this restores the v10 !game.is_active guard that #4a must not lose). bounty_owed must
        // be 0 (a bet still owed a salvador bounty would lose it + orphan reserved funds).
        require!(bet.bounty_owed == 0, GameError::BetNotCloseable);

        let game_over = {
            let game_ai = ctx.accounts.game.to_account_info();
            if game_ai.data_is_empty() || game_ai.owner != &crate::ID {
                true // Game PDA closed (or not program-owned) => definitively finished
            } else {
                let data = game_ai.try_borrow_data()?;
                let game = Game::try_deserialize(&mut &data[..])?;
                !game.is_active
            }
        };

        require!(
            bet.withdrawn || (game_over && !bet.reserved && !bet.is_pending),
            GameError::BetNotCloseable
        );

        emit!(BetClosed {
            game: bet.game,
            bet_index: bet.bet_index,
        });
        Ok(())
    }

    /// [FIX] 30-day delay required
    pub fn admin_force_close_game(ctx: Context<AdminForceCloseGame>) -> Result<()> {
        let game = &ctx.accounts.game;

        // [FIX] Enforce 30-day grace period after timer expiry
        let now = Clock::get()?.unix_timestamp;
        require!(now >= game.timer_end + FORCE_CLOSE_DELAY, GameError::ForceCloseDelayNotMet);
        let game_host = game.host;
        let game_name = game.name.clone();
        let seeds = &[
            b"game".as_ref(),
            game_host.as_ref(),
            game_name.as_bytes(),
            &[game.bump],
        ];

        let vault_balance = ctx.accounts.game_vault.amount;
        if vault_balance > 0 {
            token_interface::transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.key(),
                    TransferChecked {
                        mint: ctx.accounts.token_mint.to_account_info(),
                        from: ctx.accounts.game_vault.to_account_info(),
                        to: ctx.accounts.platform_vault.to_account_info(),
                        authority: game.to_account_info(),
                    },
                    &[seeds],
                ),
                vault_balance,
                ctx.accounts.token_mint.decimals,
            )?;
        }

        token_interface::close_account(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                CloseAccount {
                    account: ctx.accounts.game_vault.to_account_info(),
                    destination: ctx.accounts.host.to_account_info(),
                    authority: game.to_account_info(),
                },
                &[seeds],
            ),
        )?;

        emit!(GameClosed { game: game.key() });
        Ok(())
    }

    // ============================================================
    // UNCLAIMED-FUNDS ESCROW — [v11]
    // Abandoned funds (a reserved bet never withdrawn, or a jackpot never claimed) would stall the
    // game open forever (pool_balance never hits 0 / is_active never flips). Instead of the old
    // admin_force_close_game confiscation, ANYONE may — after a grace period — sweep the stranded
    // amount into a per-mint escrow vault and credit a per-player claim-ticket. The absent player
    // claims it from escrow ANY TIME, forever. Non-custodial: funds only move between program PDAs,
    // and only bet.player / last_bettor can ever claim.
    // ============================================================

    /// Permissionless: create the per-mint escrow vault that holds swept unclaimed funds.
    pub fn init_escrow_vault(_ctx: Context<InitEscrowVault>) -> Result<()> {
        Ok(())
    }

    /// Sweep a reserved-but-never-withdrawn bet's owed funds (ROI + any owed bounty) into escrow so
    /// the game can finalize. Callable by anyone after the grace period; credits the bet's player.
    pub fn sweep_unclaimed_bet(ctx: Context<SweepUnclaimedBet>) -> Result<()> {
        let ticket_bump = ctx.bumps.claim_ticket;
        let game = &mut ctx.accounts.game;
        let bet = &mut ctx.accounts.bet;

        let now = Clock::get()?.unix_timestamp;
        require!(now >= game.timer_end + UNCLAIMED_GRACE, GameError::GracePeriodNotMet);
        require!(!bet.is_pending, GameError::BetNotProcessed);

        let roi_part = if bet.reserved && !bet.withdrawn { bet.roi_target } else { 0 };
        let owed = roi_part + bet.bounty_owed;
        require!(owed > 0, GameError::NothingToSweep);

        let game_host = game.host;
        let game_name = game.name.clone();
        let seeds = &[
            b"game".as_ref(),
            game_host.as_ref(),
            game_name.as_bytes(),
            &[game.bump],
        ];

        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    mint: ctx.accounts.token_mint.to_account_info(),
                    from: ctx.accounts.game_vault.to_account_info(),
                    to: ctx.accounts.escrow_vault.to_account_info(),
                    authority: game.to_account_info(),
                },
                &[seeds],
            ),
            owed,
            ctx.accounts.token_mint.decimals,
        )?;

        let game_key = game.key();
        let token_mint = game.token_mint;
        if roi_part > 0 {
            bet.withdrawn = true;
        }
        bet.bounty_owed = 0;
        let player = bet.player;
        game.reserved_balance -= owed;
        game.pool_balance -= owed;

        let ticket = &mut ctx.accounts.claim_ticket;
        ticket.mint = token_mint;
        ticket.player = player;
        ticket.amount = ticket.amount.checked_add(owed).ok_or(GameError::NothingToSweep)?;
        ticket.bump = ticket_bump;

        emit!(UnclaimedSwept { game: game_key, player, mint: token_mint, amount: owed, kind: 0 });
        Ok(())
    }

    /// Sweep an unclaimed jackpot (last bettor never claimed) into escrow, finalizing the game.
    /// Callable by anyone after the jackpot delay + grace; credits the last bettor.
    pub fn sweep_unclaimed_jackpot(ctx: Context<SweepUnclaimedJackpot>) -> Result<()> {
        let ticket_bump = ctx.bumps.claim_ticket;
        let game = &mut ctx.accounts.game;

        require!(game.is_active, GameError::GameNotActive);
        require!(!game.jackpot_claimed, GameError::JackpotAlreadyClaimed);
        let now = Clock::get()?.unix_timestamp;
        require!(now >= game.timer_end + JACKPOT_DELAY + UNCLAIMED_GRACE, GameError::GracePeriodNotMet);
        // [v12] Same salvation guard as claim_jackpot — this permissionless twin sweeps the identical unreserved
        // pool, so it must not sweep out from under a still-owed mode-3 bounty either. For any realistic backlog
        // the pending window is far shorter than the 7-day grace above, so this is a no-op there; it only bites a
        // pathological (thousands-deep) backlog whose window would exceed 7 days.
        require!(
            game.salvation_pending_num == 0
                || now >= game.salvation_last_activity + SALVATION_JACKPOT_EXTRA,
            GameError::SalvationPending
        );

        let jackpot = game.pool_balance - game.reserved_balance;
        require!(jackpot > 0, GameError::EmptyJackpot);

        let game_host = game.host;
        let game_name = game.name.clone();
        let seeds = &[
            b"game".as_ref(),
            game_host.as_ref(),
            game_name.as_bytes(),
            &[game.bump],
        ];

        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    mint: ctx.accounts.token_mint.to_account_info(),
                    from: ctx.accounts.game_vault.to_account_info(),
                    to: ctx.accounts.escrow_vault.to_account_info(),
                    authority: game.to_account_info(),
                },
                &[seeds],
            ),
            jackpot,
            ctx.accounts.token_mint.decimals,
        )?;

        let game_key = game.key();
        let token_mint = game.token_mint;
        let last_bettor = game.last_bettor;
        game.jackpot_claimed = true;
        game.is_active = false;
        game.pool_balance -= jackpot;

        let ticket = &mut ctx.accounts.claim_ticket;
        ticket.mint = token_mint;
        ticket.player = last_bettor;
        ticket.amount = ticket.amount.checked_add(jackpot).ok_or(GameError::EmptyJackpot)?;
        ticket.bump = ticket_bump;

        emit!(UnclaimedSwept { game: game_key, player: last_bettor, mint: token_mint, amount: jackpot, kind: 1 });
        Ok(())
    }

    /// The absent player claims their escrowed unclaimed funds to their ATA — any time, forever.
    pub fn claim_unclaimed(ctx: Context<ClaimUnclaimed>) -> Result<()> {
        let amount = ctx.accounts.claim_ticket.amount;
        require!(amount > 0, GameError::NothingToClaim);

        let config = &ctx.accounts.config;
        let seeds = &[b"config".as_ref(), &[config.bump]];

        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    mint: ctx.accounts.token_mint.to_account_info(),
                    from: ctx.accounts.escrow_vault.to_account_info(),
                    to: ctx.accounts.player_token_account.to_account_info(),
                    authority: config.to_account_info(),
                },
                &[seeds],
            ),
            amount,
            ctx.accounts.token_mint.decimals,
        )?;

        emit!(UnclaimedClaimed { player: ctx.accounts.player.key(), mint: ctx.accounts.token_mint.key(), amount });
        Ok(())
    }
}

// ============================================================
// ACCOUNTS
// ============================================================

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(init, payer = admin, space = PlatformConfig::SIZE, seeds = [b"config"], bump)]
    pub config: Account<'info, PlatformConfig>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Account<'info, PlatformConfig>,
    pub admin: Signer<'info>,
}

#[derive(Accounts)]
pub struct SetTokenConfig<'info> {
    #[account(init_if_needed, payer = operator, space = TokenConfig::SIZE, seeds = [b"token_config", token_mint.key().as_ref()], bump)]
    pub token_config: Box<Account<'info, TokenConfig>>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(seeds = [b"config"], bump = config.bump, constraint = operator.key() == config.operator @ GameError::Unauthorized)]
    pub config: Box<Account<'info, PlatformConfig>>,
    #[account(mut)]
    pub operator: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CloseConfig<'info> {
    /// CHECK: manually verified admin and handled close
    #[account(mut, seeds = [b"config"], bump)]
    pub config: UncheckedAccount<'info>,
    #[account(mut)]
    pub admin: Signer<'info>,
}

#[derive(Accounts)]
pub struct WithdrawPlatformFees<'info> {
    #[account(seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Account<'info, PlatformConfig>,
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [b"platform_vault", platform_vault.mint.as_ref()],
        bump
    )]
    pub platform_vault: InterfaceAccount<'info, TokenAccount>,
    #[account(
        mut,
        constraint = admin_token_account.owner == admin.key(),
        constraint = admin_token_account.mint == platform_vault.mint
    )]
    pub admin_token_account: InterfaceAccount<'info, TokenAccount>,
    #[account(constraint = token_mint.key() == platform_vault.mint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
}

// [v11] Operator-scoped fee withdrawal. Same shape as WithdrawPlatformFees but gated to
// config.operator and hard-constrained to send to the operator's OWN ATA (bounded blast radius).
#[derive(Accounts)]
pub struct OperatorWithdrawPlatformFees<'info> {
    #[account(seeds = [b"config"], bump = config.bump, constraint = operator.key() == config.operator @ GameError::Unauthorized)]
    pub config: Account<'info, PlatformConfig>,
    pub operator: Signer<'info>,
    #[account(
        mut,
        seeds = [b"platform_vault", platform_vault.mint.as_ref()],
        bump
    )]
    pub platform_vault: InterfaceAccount<'info, TokenAccount>,
    #[account(
        mut,
        constraint = operator_token_account.owner == operator.key(),
        constraint = operator_token_account.mint == platform_vault.mint
    )]
    pub operator_token_account: InterfaceAccount<'info, TokenAccount>,
    #[account(constraint = token_mint.key() == platform_vault.mint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct WithdrawBurnVault<'info> {
    #[account(seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Account<'info, PlatformConfig>,
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [b"burn_vault", burn_vault.mint.as_ref()],
        bump
    )]
    pub burn_vault: InterfaceAccount<'info, TokenAccount>,
    #[account(
        mut,
        constraint = admin_token_account.owner == admin.key(),
        constraint = admin_token_account.mint == burn_vault.mint
    )]
    pub admin_token_account: InterfaceAccount<'info, TokenAccount>,
    #[account(constraint = token_mint.key() == burn_vault.mint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct InitPlatformVault<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init_if_needed, payer = payer,
        token::mint = token_mint,
        token::authority = config,
        token::token_program = token_program,
        seeds = [b"platform_vault", token_mint.key().as_ref()],
        bump
    )]
    pub platform_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, PlatformConfig>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

// [v11] Permissionless, user-signed custom-token onboard. `init` on token_config prevents
// re-onboard/overwrite. bonding_curve is validated in-handler (pump-owned + derives from the mint).
#[derive(Accounts)]
pub struct OnboardToken<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: validated in-handler — owner == pump.fun program AND key == the bonding-curve PDA for token_mint.
    pub bonding_curve: UncheckedAccount<'info>,
    #[account(init, payer = creator, space = TokenConfig::SIZE, seeds = [b"token_config", token_mint.key().as_ref()], bump)]
    pub token_config: Box<Account<'info, TokenConfig>>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, PlatformConfig>>,
    /// CHECK: fee sink, constrained to the configured operator treasury.
    #[account(mut, constraint = fee_destination.key() == config.operator @ GameError::Unauthorized)]
    pub fee_destination: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(name: String)]
pub struct InitializeGame<'info> {
    #[account(init, payer = host, space = Game::SIZE, seeds = [b"game", host.key().as_ref(), name.as_bytes()], bump)]
    pub game: Box<Account<'info, Game>>,
    #[account(init, payer = host, space = Bet::SIZE, seeds = [b"bet", game.key().as_ref(), &0u64.to_le_bytes()], bump)]
    pub initial_bet: Box<Account<'info, Bet>>,
    #[account(mut)]
    pub host: Signer<'info>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, PlatformConfig>>,
    #[account(seeds = [b"token_config", token_mint.key().as_ref()], bump = token_config.bump)]
    pub token_config: Box<Account<'info, TokenConfig>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct FundGame<'info> {
    #[account(mut, seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump)]
    pub game: Box<Account<'info, Game>>,
    #[account(mut)]
    pub host: Signer<'info>,
    #[account(constraint = token_mint.key() == game.token_mint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, constraint = host_token_account.owner == host.key(), constraint = host_token_account.mint == game.token_mint)]
    pub host_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(init, payer = host, token::mint = token_mint, token::authority = game, token::token_program = token_program, seeds = [b"vault", game.key().as_ref()], bump)]
    pub game_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    // [v14] Dedicated host-fee vault at a program PDA, with the HOST as token authority (NOT the game PDA).
    // process_bet routes the host fee here (game.host_vault points at this PDA, not the host's canonical ATA),
    // so bet-flow wSOL wrap/unwrap can't close it and fold fees to the pool. The host collects with a plain
    // host-signed token transfer/close (Phantom-clean, no custom instruction needed). Host authority — not the
    // game PDA — means the fee is NEVER stranded when the game account is later closed (close_game is
    // permissionless): the host can always move it, independent of the game's lifecycle. Reclaims rent on close.
    #[account(init, payer = host, token::mint = token_mint, token::authority = host, token::token_program = token_program, seeds = [b"host_fee", game.key().as_ref()], bump)]
    pub host_fee_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, seeds = [b"platform_vault", token_mint.key().as_ref()], bump)]
    pub platform_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, PlatformConfig>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

// [v9] game is read-only. No shared writes in place_bet → Lighthouse
// (Phantom's tx-protection) can't trip on concurrent bets.
#[derive(Accounts)]
#[instruction(amount: u64, bet_seed: u64)]
pub struct PlaceBet<'info> {
    #[account(seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump)]
    pub game: Box<Account<'info, Game>>,
    #[account(init, payer = player, space = Bet::SIZE, seeds = [b"bet", game.key().as_ref(), &bet_seed.to_le_bytes()], bump)]
    pub bet: Box<Account<'info, Bet>>,
    #[account(init, payer = player, token::mint = token_mint, token::authority = game, token::token_program = token_program, seeds = [b"escrow", game.key().as_ref(), &bet_seed.to_le_bytes()], bump)]
    pub escrow: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(constraint = token_mint.key() == game.token_mint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, constraint = player_token_account.owner == player.key(), constraint = player_token_account.mint == game.token_mint)]
    pub player_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, PlatformConfig>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct ProcessBet<'info> {
    #[account(mut, seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump)]
    pub game: Box<Account<'info, Game>>,
    #[account(mut, seeds = [b"bet", game.key().as_ref(), &bet.bet_seed.to_le_bytes()], bump = bet.bump, constraint = bet.game == game.key() @ GameError::Unauthorized, constraint = bet.is_pending @ GameError::BetNotPending)]
    pub bet: Box<Account<'info, Bet>>,
    #[account(mut, seeds = [b"escrow", game.key().as_ref(), &bet.bet_seed.to_le_bytes()], bump, constraint = escrow.mint == game.token_mint)]
    pub escrow: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, seeds = [b"vault", game.key().as_ref()], bump)]
    pub game_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, seeds = [b"platform_vault", game.token_mint.as_ref()], bump)]
    pub platform_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, constraint = host_vault.key() == game.host_vault @ GameError::InvalidHostVault)]
    /// CHECK: validated against stored host_vault, may be closed
    pub host_vault: UncheckedAccount<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, PlatformConfig>>,
    #[account(constraint = operator.key() == config.operator @ GameError::Unauthorized)]
    pub operator: Signer<'info>,
    /// CHECK: receives escrow rent refund, must be the original bettor
    #[account(mut, constraint = bettor.key() == bet.player @ GameError::Unauthorized)]
    pub bettor: AccountInfo<'info>,
    #[account(constraint = token_mint.key() == game.token_mint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
}

// [v9] CancelPendingBet works without Game existing. Caller passes
// (game_host, game_name, game_bump) as instruction args; the handler
// verifies they derive to bet.game and signs-as-PDA from those seeds.
#[derive(Accounts)]
pub struct CancelPendingBet<'info> {
    /// CHECK: not deserialized as Game; verified manually by recomputing
    /// the PDA from the supplied seeds and comparing to bet.game.
    /// May be a live Game account or any pubkey (including a closed account)
    /// — we only use it as the CPI authority handle.
    pub game: UncheckedAccount<'info>,
    #[account(
        mut, close = player,
        seeds = [b"bet", bet.game.as_ref(), &bet.bet_seed.to_le_bytes()],
        bump = bet.bump,
        constraint = bet.is_pending @ GameError::BetNotPending,
        constraint = bet.player == player.key() @ GameError::Unauthorized
    )]
    pub bet: Account<'info, Bet>,
    #[account(
        mut,
        seeds = [b"escrow", bet.game.as_ref(), &bet.bet_seed.to_le_bytes()],
        bump
    )]
    pub escrow: InterfaceAccount<'info, TokenAccount>,
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(
        mut,
        constraint = player_token_account.owner == player.key(),
        constraint = player_token_account.mint == escrow.mint
    )]
    pub player_token_account: InterfaceAccount<'info, TokenAccount>,
    #[account(constraint = token_mint.key() == escrow.mint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct ReserveRoi<'info> {
    #[account(mut, seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump)]
    pub game: Account<'info, Game>,
    #[account(mut, seeds = [b"bet", game.key().as_ref(), &bet.bet_seed.to_le_bytes()], bump = bet.bump)]
    pub bet: Account<'info, Bet>,
    pub caller: Signer<'info>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut, seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump)]
    pub game: Account<'info, Game>,
    #[account(mut, seeds = [b"bet", game.key().as_ref(), &bet.bet_seed.to_le_bytes()], bump = bet.bump)]
    pub bet: Account<'info, Bet>,
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(mut, constraint = player_token_account.owner == player.key(), constraint = player_token_account.mint == game.token_mint)]
    pub player_token_account: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [b"vault", game.key().as_ref()], bump)]
    pub game_vault: InterfaceAccount<'info, TokenAccount>,
    #[account(constraint = token_mint.key() == game.token_mint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct ClaimJackpot<'info> {
    #[account(mut, seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump)]
    pub game: Box<Account<'info, Game>>,
    #[account(mut)]
    pub claimant: Signer<'info>,
    #[account(mut, constraint = claimant_token_account.owner == claimant.key(), constraint = claimant_token_account.mint == game.token_mint)]
    pub claimant_token_account: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, seeds = [b"vault", game.key().as_ref()], bump)]
    pub game_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, PlatformConfig>>,
    #[account(
        init_if_needed, payer = claimant,
        token::mint = token_mint,
        token::authority = config,
        token::token_program = token_program,
        seeds = [b"burn_vault", token_mint.key().as_ref()],
        bump
    )]
    pub burn_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(constraint = token_mint.key() == game.token_mint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

// [FIX] PayBounty requires a bet PDA proving recipient is a legitimate player.
// [v11] Now RESERVES the bounty onto recipient_bet (mut) instead of transferring — so no token
// accounts are needed here; the player collects it later via claim_bounty.
#[derive(Accounts)]
pub struct PayBounty<'info> {
    #[account(mut, seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump)]
    pub game: Account<'info, Game>,
    #[account(mut, seeds = [b"bet", game.key().as_ref(), &recipient_bet.bet_seed.to_le_bytes()], bump = recipient_bet.bump, constraint = recipient_bet.game == game.key() @ GameError::Unauthorized, constraint = !recipient_bet.is_pending @ GameError::BetNotProcessed)]
    pub recipient_bet: Account<'info, Bet>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, PlatformConfig>,
    #[account(constraint = operator.key() == config.operator @ GameError::Unauthorized)]
    pub operator: Signer<'info>,
    // [v13] the ORAO `randomness` account is removed — mode-3 no longer resolves through pay_bounty; the VRF path
    // (request_salvation_bounty / consume_salvation_randomness) carries the randomness. Modes 1/2 always passed None.
}

// [v13] request_salvation_bounty accounts. #[vrf] injects program_identity + vrf_program + slot_hashes +
// system_program and provides invoke_signed_vrf; the CPI signs the VRF request with THIS program's identity PDA.
#[vrf]
#[derive(Accounts)]
pub struct RequestSalvationBounty<'info> {
    #[account(mut, seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump)]
    pub game: Account<'info, Game>,
    #[account(seeds = [b"bet", game.key().as_ref(), &recipient_bet.bet_seed.to_le_bytes()], bump = recipient_bet.bump, constraint = recipient_bet.game == game.key() @ GameError::Unauthorized, constraint = !recipient_bet.is_pending @ GameError::BetNotProcessed)]
    pub recipient_bet: Account<'info, Bet>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, PlatformConfig>,
    #[account(mut, constraint = operator.key() == config.operator @ GameError::Unauthorized)]
    pub operator: Signer<'info>,
    /// CHECK: MagicBlock VRF oracle queue; validated by address. Written by the VRF program via CPI.
    #[account(mut, address = VRF_ORACLE_QUEUE)]
    pub oracle_queue: UncheckedAccount<'info>,
}

// [v13] consume_salvation_randomness accounts. #[vrf_callback] PREPENDS `vrf_program_identity: Signer`
// (address = scoped_vrf_identity(&crate::ID)) at position 0; the fields below MUST match the request's
// accounts_metas order (game, recipient_bet).
#[vrf_callback]
#[derive(Accounts)]
pub struct ConsumeSalvationRandomness<'info> {
    #[account(mut, seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump)]
    pub game: Account<'info, Game>,
    #[account(mut, seeds = [b"bet", game.key().as_ref(), &recipient_bet.bet_seed.to_le_bytes()], bump = recipient_bet.bump, constraint = recipient_bet.game == game.key() @ GameError::Unauthorized)]
    pub recipient_bet: Account<'info, Bet>,
}

// [v13] pay_salvation_fallback accounts — operator-signed stall watchdog (no VRF accounts).
#[derive(Accounts)]
pub struct PaySalvationFallback<'info> {
    #[account(mut, seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump)]
    pub game: Account<'info, Game>,
    #[account(mut, seeds = [b"bet", game.key().as_ref(), &recipient_bet.bet_seed.to_le_bytes()], bump = recipient_bet.bump, constraint = recipient_bet.game == game.key() @ GameError::Unauthorized)]
    pub recipient_bet: Account<'info, Bet>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, PlatformConfig>,
    #[account(constraint = operator.key() == config.operator @ GameError::Unauthorized)]
    pub operator: Signer<'info>,
}

#[derive(Accounts)]
pub struct ClaimBounty<'info> {
    #[account(mut, seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump)]
    pub game: Account<'info, Game>,
    #[account(mut, seeds = [b"bet", game.key().as_ref(), &bet.bet_seed.to_le_bytes()], bump = bet.bump, constraint = bet.game == game.key() @ GameError::Unauthorized)]
    pub bet: Account<'info, Bet>,
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(mut, constraint = player_token_account.owner == player.key(), constraint = player_token_account.mint == game.token_mint)]
    pub player_token_account: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [b"vault", game.key().as_ref()], bump)]
    pub game_vault: InterfaceAccount<'info, TokenAccount>,
    #[account(constraint = token_mint.key() == game.token_mint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct AdminGameAction<'info> {
    #[account(mut, seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump)]
    pub game: Account<'info, Game>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Account<'info, PlatformConfig>,
    pub admin: Signer<'info>,
}

// [v9] Dropped pending_bet_count == 0 constraint. Pending escrows are
// recoverable post-close by their players via cancel_pending_bet.
#[derive(Accounts)]
pub struct CloseGame<'info> {
    #[account(mut, close = host, seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump, constraint = game.jackpot_claimed @ GameError::JackpotNotClaimed, constraint = game.pool_balance == 0 @ GameError::PoolNotEmpty)]
    pub game: Account<'info, Game>,
    #[account(mut, seeds = [b"vault", game.key().as_ref()], bump)]
    pub game_vault: InterfaceAccount<'info, TokenAccount>,
    /// CHECK: must be game host
    #[account(mut, constraint = host.key() == game.host @ GameError::Unauthorized)]
    pub host: AccountInfo<'info>,
    pub token_program: Interface<'info, TokenInterface>,
}

// [v11] close_bet takes the game as an UncheckedAccount — it may be a LIVE Game PDA or an
// already-CLOSED account. The bet self-derives from its stored bet.game, so rent stays reclaimable
// even after the Game PDA is gone; the HANDLER judges closeability (withdrawn = anytime; un-reserved
// = only once the game is over, i.e. Game PDA closed OR live-with-is_active==false — a live game's
// un-reserved bet is an in-play position and must stay untouchable). Account ORDER matches v10
// (game, bet, recipient, caller) so existing close_bet callers need no change.
#[derive(Accounts)]
pub struct CloseBet<'info> {
    /// CHECK: the bet's game. Validated to equal bet.game. May be a live Game PDA (program-owned) or
    /// a closed account; the handler reads is_active only when it is still a live Game.
    #[account(constraint = game.key() == bet.game @ GameError::Unauthorized)]
    pub game: UncheckedAccount<'info>,
    #[account(mut, close = recipient,
        seeds = [b"bet", bet.game.as_ref(), &bet.bet_seed.to_le_bytes()],
        bump = bet.bump)]
    pub bet: Account<'info, Bet>,
    /// CHECK: rent goes to original bettor
    #[account(mut, constraint = recipient.key() == bet.player @ GameError::Unauthorized)]
    pub recipient: AccountInfo<'info>,
    pub caller: Signer<'info>,
}

// [v9] Dropped pending_bet_count == 0 constraint. Same rationale as CloseGame.
#[derive(Accounts)]
pub struct AdminForceCloseGame<'info> {
    #[account(mut, close = host, seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump)]
    pub game: Account<'info, Game>,
    #[account(mut, seeds = [b"vault", game.key().as_ref()], bump)]
    pub game_vault: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [b"platform_vault", game.token_mint.as_ref()], bump)]
    pub platform_vault: InterfaceAccount<'info, TokenAccount>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Account<'info, PlatformConfig>,
    pub admin: Signer<'info>,
    /// CHECK: must be game host
    #[account(mut, constraint = host.key() == game.host @ GameError::Unauthorized)]
    pub host: AccountInfo<'info>,
    #[account(constraint = token_mint.key() == game.token_mint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
}

// [v11] Per-mint escrow vault that holds swept unclaimed funds (authority = config, like platform_vault).
#[derive(Accounts)]
pub struct InitEscrowVault<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init_if_needed, payer = payer,
        token::mint = token_mint,
        token::authority = config,
        token::token_program = token_program,
        seeds = [b"escrow_vault", token_mint.key().as_ref()],
        bump
    )]
    pub escrow_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, PlatformConfig>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

// [v11] Permissionless sweep of a reserved-but-abandoned bet. escrow_vault must already exist
// (init_escrow_vault). Only the claim_ticket is created here (single init → within the BPF stack).
#[derive(Accounts)]
pub struct SweepUnclaimedBet<'info> {
    // [v12] game+bet BOXED (heap, not stack) — the v11 SweepUnclaimedBet try_accounts frame already sat ~40B
    // over the 4096 SBF stack limit and v12's +16B Game widened it; boxing the two heavy Account<> structs drops
    // the frame well under. IDL-invisible (same accounts, same order) and transparent to the handler.
    #[account(mut, seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump)]
    pub game: Box<Account<'info, Game>>,
    #[account(mut, seeds = [b"bet", game.key().as_ref(), &bet.bet_seed.to_le_bytes()], bump = bet.bump, constraint = bet.game == game.key() @ GameError::Unauthorized)]
    pub bet: Box<Account<'info, Bet>>,
    #[account(mut, seeds = [b"vault", game.key().as_ref()], bump)]
    pub game_vault: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [b"escrow_vault", game.token_mint.as_ref()], bump)]
    pub escrow_vault: InterfaceAccount<'info, TokenAccount>,
    #[account(
        init_if_needed, payer = caller, space = ClaimTicket::SIZE,
        seeds = [b"unclaimed", game.token_mint.as_ref(), bet.player.as_ref()],
        bump
    )]
    pub claim_ticket: Box<Account<'info, ClaimTicket>>,
    #[account(mut)]
    pub caller: Signer<'info>,
    #[account(constraint = token_mint.key() == game.token_mint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

// [v11] Permissionless sweep of an unclaimed jackpot; credits the last bettor.
#[derive(Accounts)]
pub struct SweepUnclaimedJackpot<'info> {
    #[account(mut, seeds = [b"game", game.host.as_ref(), game.name.as_bytes()], bump = game.bump)]
    pub game: Account<'info, Game>,
    #[account(mut, seeds = [b"vault", game.key().as_ref()], bump)]
    pub game_vault: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [b"escrow_vault", game.token_mint.as_ref()], bump)]
    pub escrow_vault: InterfaceAccount<'info, TokenAccount>,
    #[account(
        init_if_needed, payer = caller, space = ClaimTicket::SIZE,
        seeds = [b"unclaimed", game.token_mint.as_ref(), game.last_bettor.as_ref()],
        bump
    )]
    pub claim_ticket: Box<Account<'info, ClaimTicket>>,
    #[account(mut)]
    pub caller: Signer<'info>,
    #[account(constraint = token_mint.key() == game.token_mint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

// [v11] Absent player claims their escrowed funds. Ticket closes on claim (rent → player).
#[derive(Accounts)]
pub struct ClaimUnclaimed<'info> {
    #[account(mut, close = player,
        seeds = [b"unclaimed", token_mint.key().as_ref(), player.key().as_ref()],
        bump = claim_ticket.bump,
        constraint = claim_ticket.player == player.key() @ GameError::Unauthorized)]
    pub claim_ticket: Box<Account<'info, ClaimTicket>>,
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(mut, seeds = [b"escrow_vault", token_mint.key().as_ref()], bump)]
    pub escrow_vault: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, constraint = player_token_account.owner == player.key(), constraint = player_token_account.mint == token_mint.key())]
    pub player_token_account: InterfaceAccount<'info, TokenAccount>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, PlatformConfig>>,
    #[account(constraint = token_mint.key() == claim_ticket.mint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program: Interface<'info, TokenInterface>,
}

// ============================================================
// STATE
// ============================================================

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct TokenFee {
    pub mint: Pubkey,
    pub fee_bps: u16,
}

#[account]
pub struct TokenConfig {
    pub mint: Pubkey,
    pub fee_bps: u16,
    pub min_bet_floor: u64,
    pub random_min_pool: u64,
    pub bump: u8,
}

impl TokenConfig {
    pub const SIZE: usize = 8 + 32 + 2 + 8 + 8 + 1 + 32;
}

#[account]
pub struct PlatformConfig {
    pub admin: Pubkey,
    pub operator: Pubkey,
    pub default_fee_bps: u16,
    pub jackpot_fee_bps: u16,           // % withheld from jackpot (0 = disabled)
    pub token_fees: Vec<TokenFee>,
    pub is_paused: bool,
    pub bump: u8,
}

impl PlatformConfig {
    pub const SIZE: usize = 8 + 32 + 32 + 2 + 2 + (4 + 34 * MAX_TOKEN_FEES) + 1 + 1 + 64;
}

// [v9] pending_bet_count removed. Pending bets enforce nothing on close —
// players recover their escrow via cancel_pending_bet which works
// without the Game account.
#[account]
pub struct Game {
    pub host: Pubkey,                   // 32
    pub name: String,                   // 4 + 30
    pub token_mint: Pubkey,             // 32
    pub initial_deposit: u64,           // 8
    pub pool_amount: u64,               // 8
    pub min_bet: u64,                   // 8
    pub roi_bps: u64,                   // 8
    pub timer_duration: i64,            // 8
    pub host_fee_bps: u64,              // 8
    pub platform_fee_bps: u64,          // 8
    pub timer_mode: u8,                 // 1
    pub time_increment: i64,            // 8
    pub start_time: i64,                // 8
    pub timer_end: i64,                 // 8
    pub pool_balance: u64,              // 8
    pub reserved_balance: u64,          // 8
    pub cumulative_per_bet: u64,        // 8
    pub last_bettor: Pubkey,            // 32
    pub bet_count: u64,                 // 8
    pub is_active: bool,                // 1
    pub is_paused: bool,                // 1
    pub jackpot_claimed: bool,          // 1
    pub platform_fees_collected: u64,   // 8
    pub active_bet_count: u64,          // 8
    pub host_vault: Pubkey,             // 32
    pub salvador_mode: u8,              // 1  (0=off, 1=fixed, 2=progressive)
    pub salvador_bps: u16,              // 2
    pub salvador_step_bps: u16,         // 2
    pub salvador_cap_bps: u16,          // 2
    pub salvador_count: u64,            // 8
    pub funded: bool,                   // 1  [v10] false until fund_game completes the deposit
    pub bump: u8,                       // 1
    pub salvation_pending_num: u64,     // [v12] 8 — mode-3 backlog: count of matured salvations whose bounty is unpaid (0 = none)
    pub salvation_fallback_since: i64,  // [v12] 8 — time the CONTRACT first observed the current salvation's ORAO request unfulfilled (0 = not armed)
    pub salvation_last_activity: i64,   // [v12] 8 — last time a mode-3 salvation was reserved/requested/paid; the jackpot guard's window resets from here (0 = none)
    pub salvation_request_nonce: u64,   // [v13] 8 — bumped per VRF request; consume_salvation_randomness validates it to reject a stale/superseded late callback (no double-pay). From the trailing padding (40 -> 32).
    pub salvation_recipient_seed: u64,  // [v13] 8 — recipient bet_seed committed at request time; the VRF callback pays ONLY this bet (defends against a misbehaving oracle redirecting the bounty to another bet). From padding (32 -> 24).
}

impl Game {
    // [v12] +24 (salvation_pending_num + salvation_fallback_since + salvation_last_activity) taken from the trailing reserved padding (64 -> 40) so SIZE is unchanged.
    // [v13] +8 (salvation_request_nonce) and +8 (salvation_recipient_seed) from the same padding (40 -> 32 -> 24) so SIZE is STILL unchanged — old accounts read the new fields as 0, rollback stays state-safe.
    pub const SIZE: usize = 8 + 32 + (4 + 30) + 32 + 8 + 8 + 8 + 8 + 8 + 8 + 8
        + 1 + 8 + 8 + 8 + 8 + 8 + 8 + 32 + 8 + 1 + 1 + 1 + 8 + 8 + 32
        + 1 + 2 + 2 + 2 + 8 + 1 + 1 + 8 + 8 + 8 + 8 + 8 + 24;
}

#[account]
pub struct Bet {
    pub game: Pubkey,
    pub player: Pubkey,
    pub bet_index: u64,
    pub bet_seed: u64,
    pub amount: u64,
    pub net_amount: u64,
    pub roi_target: u64,
    pub accumulated_base: u64,
    pub cumulative_at_join: u64,
    pub queued_at: i64,             // [FIX] timestamp for FIFO auditability
    pub is_pending: bool,
    pub reserved: bool,
    pub withdrawn: bool,
    pub bump: u8,
    pub bounty_owed: u64,           // [v11] salvador bounty reserved for this bet's player; paid out by claim_bounty. Appended into the reserved padding → non-breaking (old bets read 0).
}

impl Bet {
    // [v11] +8 for bounty_owed taken from the trailing reserved padding (64 -> 56) so SIZE is unchanged.
    pub const SIZE: usize = 8 + 32 + 32 + 8 + 8 + 8 + 8 + 8 + 8 + 8 + 8 + 1 + 1 + 1 + 1 + 8 + 56;
}

// [v11] Per-(mint, player) ticket for swept unclaimed funds. Accumulates across sweeps; the player
// claims the full amount (closing it) via claim_unclaimed. Seeds ["unclaimed", mint, player].
#[account]
pub struct ClaimTicket {
    pub mint: Pubkey,
    pub player: Pubkey,
    pub amount: u64,
    pub bump: u8,
}

impl ClaimTicket {
    pub const SIZE: usize = 8 + 32 + 32 + 8 + 1 + 16;
}

// ============================================================
// EVENTS
// ============================================================

#[event]
pub struct TokenOnboarded {
    pub mint: Pubkey,
    pub creator: Pubkey,
    pub fee_bps: u16,
    pub min_bet_floor: u64,
    pub random_min_pool: u64,
}

#[event]
pub struct GameCreated {
    pub game: Pubkey,
    pub host: Pubkey,
    pub name: String,
    pub token_mint: Pubkey,
    pub initial_deposit: u64,
    pub min_bet: u64,
    pub roi_bps: u64,
    pub timer_duration: i64,
    pub host_fee_bps: u64,
    pub platform_fee_bps: u64,
    pub timer_mode: u8,
    pub time_increment: i64,
    pub salvador_mode: u8,
    pub salvador_bps: u16,
    pub salvador_step_bps: u16,
    pub salvador_cap_bps: u16,
}

#[event]
pub struct GameFunded {
    pub game: Pubkey,
    pub net_deposit: u64,
    pub platform_fee: u64,
}

#[event]
pub struct BetQueued {
    pub game: Pubkey,
    pub player: Pubkey,
    pub bet_seed: u64,
    pub amount: u64,
    pub queued_at: i64,         // [FIX] timestamp for FIFO audit
}

#[event]
pub struct BetPlaced {
    pub game: Pubkey,
    pub player: Pubkey,
    pub bet_index: u64,
    pub bet_seed: u64,
    pub amount: u64,
    pub net_amount: u64,
    pub timer_end: i64,
}

#[event]
pub struct BetCancelled {
    pub game: Pubkey,
    pub player: Pubkey,
    pub bet_seed: u64,
    pub amount: u64,
}

#[event]
pub struct RoiReserved {
    pub game: Pubkey,
    pub player: Pubkey,
    pub bet_index: u64,
    pub roi_target: u64,
}

#[event]
pub struct PlayerWithdrew {
    pub game: Pubkey,
    pub player: Pubkey,
    pub bet_index: u64,
    pub amount: u64,
}

#[event]
pub struct JackpotClaimed {
    pub game: Pubkey,
    pub claimant: Pubkey,
    pub amount: u64,            // winner_amount (what the claimant received)
    pub gross_jackpot: u64,     // total drained from the vault (= amount + jackpot_fee)
    pub jackpot_fee: u64,       // amount routed to burn_vault
}

#[event]
pub struct BountyPaid {
    pub game: Pubkey,
    pub recipient: Pubkey,
    pub bet_index: u64,
    pub bet_seed: u64,
    pub amount: u64,
}

#[event]
pub struct BountyClaimed {
    pub game: Pubkey,
    pub player: Pubkey,
    pub bet_index: u64,
    pub amount: u64,
}

// [v12] Emitted when a mode-3 bounty was paid via the fixed ORAO-stall fallback rather than a fulfilled roll.
#[event]
pub struct SalvationFallbackUsed {
    pub game: Pubkey,
    pub salvador_count: u64,
    pub amount: u64,
}

// [v12] Emitted when pay_bounty first observed a mode-3 salvation's ORAO request unfulfilled and started the
// fixed-fallback timer. NO bounty is paid on this call — the operator retries after SALVADOR_FALLBACK_TIMEOUT,
// and if ORAO fulfills in the meantime the real roll is paid instead.
#[event]
pub struct SalvationFallbackArmed {
    pub game: Pubkey,
    pub salvador_count: u64,
    pub armed_at: i64,
}

// [v13] Emitted when request_salvation_bounty CPIs a MagicBlock VRF request for a mode-3 salvation. No bounty is
// paid yet; the VRF program will invoke consume_salvation_randomness to roll the tier + reserve it. `nonce` ties
// the eventual callback to this request (the callback echoes it back so a superseded late callback is discarded).
#[event]
pub struct SalvationRequested {
    pub game: Pubkey,
    pub recipient_bet_seed: u64,
    pub nonce: u64,
    pub requested_at: i64,
}

// [v13] Emitted by consume_salvation_randomness when the VRF callback rolls the salvation tier ON-CHAIN. The rolled
// bps + amount are now publicly verifiable against the fulfilled randomness (in v12 the roll was computed off-chain).
#[event]
pub struct SalvationRolled {
    pub game: Pubkey,
    pub recipient: Pubkey,
    pub bet_index: u64,
    pub bps: u16,
    pub amount: u64,
    pub jackpot: bool,
}

#[event]
pub struct UnclaimedSwept {
    pub game: Pubkey,
    pub player: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
    pub kind: u8, // 0 = abandoned reserve/bounty, 1 = unclaimed jackpot
}

#[event]
pub struct UnclaimedClaimed {
    pub player: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
}

#[event]
pub struct GameClosed {
    pub game: Pubkey,
}

#[event]
pub struct BetClosed {
    pub game: Pubkey,
    pub bet_index: u64,
}

#[event]
pub struct PlatformFeesWithdrawn {
    pub mint: Pubkey,
    pub amount: u64,
    pub admin: Pubkey,
}

#[event]
pub struct BurnVaultWithdrawn {
    pub mint: Pubkey,
    pub amount: u64,
    pub admin: Pubkey,
}

#[event]
pub struct OperatorFeesWithdrawn {
    pub mint: Pubkey,
    pub amount: u64,
    pub operator: Pubkey,
}

// ============================================================
// ERRORS
// ============================================================

#[error_code]
pub enum GameError {
    #[msg("Invalid game name — must be 3-30 characters")]
    InvalidName,
    #[msg("Invalid initial deposit")]
    InvalidDeposit,
    #[msg("Invalid minimum bet")]
    InvalidMinBet,
    #[msg("Invalid ROI — must be between 10% and 100%")]
    InvalidRoi,
    #[msg("Invalid timer duration")]
    InvalidTimer,
    #[msg("Invalid host fee — must be between 1% and 5%")]
    InvalidHostFee,
    #[msg("Invalid timer mode")]
    InvalidTimerMode,
    #[msg("Game parameters too easy to farm")]
    FarmingProtection,
    #[msg("Game is not active")]
    GameNotActive,
    #[msg("Bet amount is below minimum")]
    BetTooSmall,
    #[msg("Timer has expired")]
    TimerExpired,
    #[msg("ROI target not yet reached")]
    RoiNotReached,
    #[msg("Bet already reserved")]
    AlreadyReserved,
    #[msg("Bet already withdrawn")]
    AlreadyWithdrawn,
    #[msg("Bet is not reserved")]
    NotReserved,
    #[msg("Unauthorized")]
    Unauthorized,
    #[msg("Only the last bettor can claim the jackpot")]
    NotLastBettor,
    #[msg("Jackpot already claimed")]
    JackpotAlreadyClaimed,
    #[msg("Jackpot delay not yet met — wait 5 minutes after timer expires")]
    JackpotDelayNotMet,
    #[msg("Jackpot is empty")]
    EmptyJackpot,
    #[msg("Invalid fee — must be between 0% and 10%")]
    InvalidFee,
    #[msg("Too many token fee overrides")]
    TooManyTokenFees,
    #[msg("Invalid host vault")]
    InvalidHostVault,
    #[msg("Platform is paused")]
    PlatformPaused,
    #[msg("Game is paused")]
    GamePaused,
    #[msg("Jackpot must be claimed before closing game")]
    JackpotNotClaimed,
    #[msg("Pool must be empty before closing game")]
    PoolNotEmpty,
    #[msg("Bet cannot be closed yet")]
    BetNotCloseable,
    #[msg("Invalid bounty amount")]
    InvalidBountyAmount,
    #[msg("Insufficient pool for bounty")]
    InsufficientPoolForBounty,
    #[msg("Bet is still pending — not yet processed")]
    BetNotProcessed,
    #[msg("Bet is not pending")]
    BetNotPending,
    #[msg("Bounty recipient does not match bet player")]
    BountyRecipientMismatch,
    #[msg("Force close not available yet — wait 30 days after game ends")]
    ForceCloseDelayNotMet,
    #[msg("Invalid Salvador mode — must be 0 (off), 1 (fixed), or 2 (progressive)")]
    InvalidSalvadorMode,
    #[msg("Invalid Salvador bounty parameters")]
    InvalidSalvadorBps,
    #[msg("Invalid game seeds — supplied (host, name, bump) do not derive to bet.game")]
    InvalidGameSeeds,
    #[msg("Game is not funded yet")]
    GameNotFunded,
    #[msg("Game is already funded")]
    AlreadyFunded,
    #[msg("Unsupported token mint extension — transfer fee / hook / etc. are not allowed")]
    UnsupportedMintExtension,
    #[msg("Salvador bounty is disabled for this game (mode 0)")]
    SalvadorDisabled,
    #[msg("Bounty exceeds the Salvador cap for the unreserved pool")]
    BountyExceedsCap,
    #[msg("Min bet is below the per-token floor")]
    MinBetBelowFloor,
    #[msg("This token is not enabled for random Salvador")]
    RandomNotAllowedForToken,
    #[msg("Initial pool is below the random-Salvador threshold")]
    PoolBelowRandomThreshold,
    #[msg("Randomness account is invalid — wrong owner or not bound to this salvation")]
    BadRandomnessAccount,
    #[msg("ORAO randomness is not fulfilled yet")]
    RandomnessNotFulfilled,
    #[msg("No bounty owed on this bet")]
    NoBountyOwed,
    #[msg("Grace period not met — cannot sweep unclaimed funds yet")]
    GracePeriodNotMet,
    #[msg("Nothing to sweep on this bet")]
    NothingToSweep,
    #[msg("Nothing to claim")]
    NothingToClaim,
    #[msg("Mint authority not renounced")]
    MintAuthorityNotRenounced,
    #[msg("Freeze authority not renounced")]
    FreezeAuthorityNotRenounced,
    #[msg("Invalid pump.fun bonding curve for this mint")]
    InvalidBondingCurve,
    #[msg("Token has migrated off its bonding curve — onboard via the curated path")]
    TokenMigrated,
    #[msg("A salvation bounty is still pending — the jackpot can't be claimed yet")]
    SalvationPending,
    #[msg("Only SOL-quoted pump.fun tokens are supported on self-serve onboard")]
    UnsupportedQuoteMint,
    #[msg("Mode-3 salvation resolves via the VRF path (request_salvation_bounty), not pay_bounty")]
    SalvationUsesVrf,
    #[msg("No salvation is in-flight / awaiting resolution (nothing pending, or none requested)")]
    NoSalvationInFlight,
    #[msg("The VRF fallback timeout has not elapsed yet")]
    FallbackTimeoutNotMet,
}