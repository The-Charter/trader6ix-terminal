-- Circle user-controlled wallets for social-login (Gmail) users.
--
-- The server creates the Circle user (Circle's userId = our users.id) and the
-- wallet on the user's behalf, so the wallet is ours to vouch for in ownership
-- checks even though Privy does not list it. Circle's testnet and mainnet are
-- separate environments: the blockchain is stored with the wallet so a testnet
-- wallet is never treated as the user's wallet on mainnet.

alter table users add column if not exists circle_wallet_id text;
alter table users add column if not exists circle_wallet_address text;
alter table users add column if not exists circle_wallet_blockchain text;
