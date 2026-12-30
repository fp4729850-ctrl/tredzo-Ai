-- Copy Trading Pools with Strict 1-to-1 Master Isolation
CREATE TABLE IF NOT EXISTS public.copy_pools (
  id text PRIMARY KEY, -- 'pool_1000', 'pool_5000', 'pool_10000'
  name text NOT NULL,
  description text,
  capital_usd numeric NOT NULL,
  position_size_pct numeric NOT NULL DEFAULT 10.0,
  leverage integer NOT NULL DEFAULT 5,
  stop_loss_pct numeric NOT NULL DEFAULT 1.5,
  take_profit_pct numeric NOT NULL DEFAULT 3.0,
  max_open_trades integer NOT NULL DEFAULT 5,
  trading_mode text NOT NULL DEFAULT 'futures',
  use_testnet boolean NOT NULL DEFAULT false,
  master_webhook_token uuid NOT NULL DEFAULT gen_random_uuid(),
  master_api_key text,
  master_api_secret text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  updated_at timestamptz NOT NULL DEFAULT NOW()
);

-- Seed the 3 isolated pools
INSERT INTO public.copy_pools (id, name, description, capital_usd, position_size_pct, leverage, stop_loss_pct, take_profit_pct, max_open_trades)
VALUES
  ('pool_1000',  'Pool 1 — $1,000',  'Dedicated Master-1 account. Trades copy ONLY to $1,000 pool subscribers.',  1000,  10.0, 5, 1.5, 3.0, 5),
  ('pool_5000',  'Pool 2 — $5,000',  'Dedicated Master-2 account. Trades copy ONLY to $5,000 pool subscribers.',  5000,  10.0, 5, 1.5, 3.0, 5),
  ('pool_10000', 'Pool 3 — $10,000', 'Dedicated Master-3 account. Trades copy ONLY to $10,000 pool subscribers.', 10000, 10.0, 5, 1.5, 3.0, 5)
ON CONFLICT (id) DO NOTHING;

-- Follower / Subscriber API bindings (enforces 1 Binance API key -> 1 Pool only)
CREATE TABLE IF NOT EXISTS public.copy_subscriptions (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE CASCADE,
  pool_id text NOT NULL REFERENCES public.copy_pools(id) ON DELETE CASCADE,
  binance_api_key text NOT NULL,
  binance_api_secret text NOT NULL,
  trading_mode text NOT NULL DEFAULT 'futures',
  use_testnet boolean NOT NULL DEFAULT false,
  verified_balance numeric,
  is_active boolean NOT NULL DEFAULT true,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  updated_at timestamptz NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, pool_id),
  UNIQUE(binance_api_key)
);

-- Execution log per pool (isolated by pool_id)
CREATE TABLE IF NOT EXISTS public.copied_trades (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  pool_id text NOT NULL REFERENCES public.copy_pools(id) ON DELETE CASCADE,
  subscriber_id uuid REFERENCES public.copy_subscriptions(id) ON DELETE SET NULL,
  user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  master_order_id text,
  follower_order_id text,
  symbol text NOT NULL,
  side text NOT NULL, -- 'BUY' | 'SELL'
  quantity numeric NOT NULL DEFAULT 0,
  price numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'success', -- 'success' | 'failed'
  error_message text,
  created_at timestamptz NOT NULL DEFAULT NOW()
);

-- Enable RLS
ALTER TABLE public.copy_pools ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.copy_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.copied_trades ENABLE ROW LEVEL SECURITY;

-- copy_pools: authenticated users can read pools; admins can update
DROP POLICY IF EXISTS "copy_pools_read_all" ON public.copy_pools;
CREATE POLICY "copy_pools_read_all" ON public.copy_pools
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "copy_pools_admin_update" ON public.copy_pools;
CREATE POLICY "copy_pools_admin_update" ON public.copy_pools
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND (role = 'admin' OR lower(email) = 'hemingpatel355@gmail.com')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND (role = 'admin' OR lower(email) = 'hemingpatel355@gmail.com')
    )
  );

-- copy_subscriptions: users manage their own; admins can read all
DROP POLICY IF EXISTS "copy_subs_own_all" ON public.copy_subscriptions;
CREATE POLICY "copy_subs_own_all" ON public.copy_subscriptions
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "copy_subs_admin_read" ON public.copy_subscriptions;
CREATE POLICY "copy_subs_admin_read" ON public.copy_subscriptions
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin'));

-- copied_trades: users read their own; admins read all
DROP POLICY IF EXISTS "copied_trades_own_read" ON public.copied_trades;
CREATE POLICY "copied_trades_own_read" ON public.copied_trades
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS "copied_trades_admin_read" ON public.copied_trades;
CREATE POLICY "copied_trades_admin_read" ON public.copied_trades
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin'));
