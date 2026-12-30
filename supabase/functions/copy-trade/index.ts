import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.21.0";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const RECV_WINDOW = '5000';

function getServiceClient() {
  return createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );
}

function resolveBase(testnet: boolean, tradingMode: string) {
  if (tradingMode === 'futures') {
    return {
      base: testnet ? 'https://testnet.binancefuture.com' : 'https://fapi.binance.com',
      prefix: '/fapi/v1',
    };
  }
  return {
    base: testnet ? 'https://testnet.binance.vision' : 'https://api.binance.com',
    prefix: '/api/v3',
  };
}

async function hmacSha256(secret: string, msg: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(msg));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function signedRequest(
  method: 'GET' | 'POST',
  base: string,
  path: string,
  apiKey: string,
  secret: string,
  params: Record<string, string> = {},
) {
  const ts = Date.now().toString();
  const all = { ...params, recvWindow: RECV_WINDOW, timestamp: ts };
  const qs = new URLSearchParams(all).toString();
  const sig = await hmacSha256(secret, qs);
  const res = await fetch(`${base}${path}?${qs}&signature=${sig}`, {
    method,
    headers: { 'X-MBX-APIKEY': apiKey, 'Content-Type': 'application/json' },
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(text); } catch { /* raw text */ }
  if (!res.ok) {
    throw new Error((json?.msg as string) || text || `HTTP ${res.status}`);
  }
  return json;
}

async function roundToStepSize(base: string, prefix: string, sym: string, rawQty: number): Promise<number> {
  try {
    const infoRes = await fetch(`${base}${prefix}/exchangeInfo?symbol=${sym}`);
    const infoData = await infoRes.json();
    const symbolData = infoData?.symbols?.find((s: { symbol: string }) => s.symbol === sym);
    const lotFilter = (symbolData?.filters ?? []).find((f: { filterType: string }) => f.filterType === 'LOT_SIZE');
    const stepSize: string = lotFilter?.stepSize ?? '1';
    const decimals = stepSize.includes('.') ? stepSize.split('.')[1].replace(/0+$/, '').length : 0;
    const factor = Math.pow(10, decimals);
    return Math.floor(rawQty * factor) / factor;
  } catch {
    return rawQty;
  }
}

async function fetchMarkPrice(base: string, prefix: string, sym: string): Promise<number> {
  const path = prefix.startsWith('/fapi') ? `${prefix}/ticker/price?symbol=${sym}` : `${prefix}/ticker/price?symbol=${sym}`;
  const res = await fetch(`${base}${path}`);
  const data = await res.json();
  const p = parseFloat(data?.price ?? '0');
  if (!p || p <= 0) throw new Error(`Unable to fetch price for ${sym}`);
  return p;
}

async function fetchUsdtBalance(base: string, tradingMode: string, apiKey: string, apiSecret: string): Promise<number> {
  if (tradingMode === 'futures') {
    const balances = await signedRequest('GET', base, '/fapi/v2/balance', apiKey, apiSecret);
    if (Array.isArray(balances)) {
      const usdt = balances.find((b: { asset: string }) => b.asset === 'USDT');
      return parseFloat(usdt?.balance ?? usdt?.availableBalance ?? '0');
    }
    return 0;
  }
  const account = await signedRequest('GET', base, '/api/v3/account', apiKey, apiSecret);
  const balances = (account?.balances as Array<{ asset: string; free: string }>) ?? [];
  const usdt = balances.find((b) => b.asset === 'USDT');
  return parseFloat(usdt?.free ?? '0');
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405, headers: corsHeaders });
  }

  try {
    const url = new URL(req.url);
    const webhookPoolId = url.searchParams.get('pool');
    const webhookToken = url.searchParams.get('token');
    const body = await req.json();
    const sb = getServiceClient();

    // 1. Verify follower Binance API key & balance against selected pool
    if (body.action === 'verify-subscriber') {
      const { apiKey, apiSecret, tradingMode = 'futures', useTestnet = false } = body;
      if (!apiKey || !apiSecret) {
        return new Response(JSON.stringify({ error: 'API key and secret are required' }), {
          status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { base } = resolveBase(Boolean(useTestnet), tradingMode);
      const balance = await fetchUsdtBalance(base, tradingMode, apiKey, apiSecret);
      return new Response(JSON.stringify({ success: true, balance }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // 2. Sync & mirror live open positions from a pool's dedicated Master API key -> ONLY that pool's subscribers
    if (body.action === 'sync-master-pool') {
      const targetPoolId = String(body.poolId ?? '');
      if (!targetPoolId) {
        return new Response(JSON.stringify({ error: 'Missing poolId' }), {
          status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { data: pool, error: poolErr } = await sb
        .from('copy_pools')
        .select('*')
        .eq('id', targetPoolId)
        .maybeSingle();

      if (poolErr || !pool) {
        return new Response(JSON.stringify({ error: `Pool ${targetPoolId} not found` }), {
          status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      if (!pool.master_api_key || !pool.master_api_secret) {
        return new Response(JSON.stringify({ error: `Master API Key not configured for ${pool.name}` }), {
          status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const { base: masterBase } = resolveBase(pool.use_testnet, pool.trading_mode);
      const positions = await signedRequest('GET', masterBase, '/fapi/v2/positionRisk', pool.master_api_key, pool.master_api_secret);
      const openPositions = Array.isArray(positions)
        ? positions.filter((p: { positionAmt?: string }) => parseFloat(p.positionAmt ?? '0') !== 0)
        : [];

      const { data: subscribers } = await sb
        .from('copy_subscriptions')
        .select('*')
        .eq('pool_id', targetPoolId)
        .eq('is_active', true);

      const activeSubs = Array.isArray(subscribers) ? subscribers : [];
      const orderNotionalUsdt = Number(pool.capital_usd) * (Number(pool.position_size_pct) / 100);
      let mirroredCount = 0;

      for (const pos of openPositions) {
        const sym = String(pos.symbol ?? '').toUpperCase();
        const amt = parseFloat(pos.positionAmt ?? '0');
        const side = amt > 0 ? 'BUY' : 'SELL';
        const refPrice = parseFloat(pos.markPrice ?? pos.entryPrice ?? '0');
        if (!sym || !refPrice) continue;

        const results = await Promise.allSettled(
          activeSubs.map(async (sub) => {
            const { base: subBase, prefix: subPrefix } = resolveBase(sub.use_testnet, sub.trading_mode);
            const qty = await roundToStepSize(subBase, subPrefix, sym, orderNotionalUsdt / refPrice);
            if (qty <= 0) throw new Error('Calculated quantity rounded to 0');

            const orderRes = await signedRequest(
              'POST',
              subBase,
              `${subPrefix}/order`,
              sub.binance_api_key,
              sub.binance_api_secret,
              { symbol: sym, side, type: 'MARKET', quantity: String(qty) },
            );

            await sb.from('copied_trades').insert({
              pool_id: targetPoolId,
              subscriber_id: sub.id,
              user_id: sub.user_id,
              master_order_id: `sync_${sym}_${side}`,
              follower_order_id: String(orderRes?.orderId ?? ''),
              symbol: sym,
              side,
              quantity: qty,
              price: refPrice,
              status: 'success',
            });
          }),
        );
        mirroredCount += results.filter((r) => r.status === 'fulfilled').length;
      }

      return new Response(
        JSON.stringify({
          success: true,
          poolId: targetPoolId,
          openMasterPositions: openPositions.length,
          totalSubscribers: activeSubs.length,
          mirroredOrders: mirroredCount,
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    // 3. Execute isolated pool trade (Master -> ONLY that pool's subscribers)
    const poolId: string | undefined = webhookPoolId || body.poolId;
    if (!poolId) {
      return new Response(JSON.stringify({ error: 'Missing poolId' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { data: pool, error: poolErr } = await sb
      .from('copy_pools')
      .select('*')
      .eq('id', poolId)
      .maybeSingle();

    if (poolErr || !pool) {
      return new Response(JSON.stringify({ error: `Pool ${poolId} not found` }), {
        status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // If triggered via webhook, verify that pool's dedicated master_webhook_token
    if (webhookToken && pool.master_webhook_token !== webhookToken) {
      return new Response(JSON.stringify({ error: 'Invalid pool webhook token' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (!pool.is_active) {
      return new Response(JSON.stringify({ error: `Pool ${pool.name} is currently paused` }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const symbol = String(body.symbol ?? '').toUpperCase().trim();
    const side = String(body.side ?? body.action ?? '').toUpperCase().trim();
    if (!symbol || (side !== 'BUY' && side !== 'SELL')) {
      return new Response(JSON.stringify({ error: 'Valid symbol and side (BUY/SELL) are required' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Execute Master order first if pool has master API keys configured
    let masterOrderId: string | null = null;
    const { base: masterBase, prefix: masterPrefix } = resolveBase(pool.use_testnet, pool.trading_mode);
    const refPrice = body.price ? parseFloat(String(body.price)) : await fetchMarkPrice(masterBase, masterPrefix, symbol);
    const orderNotionalUsdt = Number(pool.capital_usd) * (Number(pool.position_size_pct) / 100);

    if (pool.master_api_key && pool.master_api_secret) {
      const masterQty = await roundToStepSize(masterBase, masterPrefix, symbol, orderNotionalUsdt / refPrice);
      if (masterQty > 0) {
        const masterOrder = await signedRequest(
          'POST',
          masterBase,
          `${masterPrefix}/order`,
          pool.master_api_key,
          pool.master_api_secret,
          { symbol, side, type: 'MARKET', quantity: String(masterQty) },
        );
        masterOrderId = String(masterOrder?.orderId ?? '');
      }
    }

    // STRICT POOL ISOLATION: Fetch ONLY active subscribers belonging to THIS pool_id
    const { data: subscribers, error: subErr } = await sb
      .from('copy_subscriptions')
      .select('*')
      .eq('pool_id', poolId)
      .eq('is_active', true);

    if (subErr) throw new Error(subErr.message);

    const activeSubs = Array.isArray(subscribers) ? subscribers : [];
    const results = await Promise.allSettled(
      activeSubs.map(async (sub) => {
        const { base: subBase, prefix: subPrefix } = resolveBase(sub.use_testnet, sub.trading_mode);
        const qty = await roundToStepSize(subBase, subPrefix, symbol, orderNotionalUsdt / refPrice);
        if (qty <= 0) throw new Error('Calculated quantity rounded to 0');

        const orderRes = await signedRequest(
          'POST',
          subBase,
          `${subPrefix}/order`,
          sub.binance_api_key,
          sub.binance_api_secret,
          { symbol, side, type: 'MARKET', quantity: String(qty) },
        );

        await sb.from('copied_trades').insert({
          pool_id: poolId,
          subscriber_id: sub.id,
          user_id: sub.user_id,
          master_order_id: masterOrderId,
          follower_order_id: String(orderRes?.orderId ?? ''),
          symbol,
          side,
          quantity: qty,
          price: refPrice,
          status: 'success',
        });

        await sb
          .from('copy_subscriptions')
          .update({ last_error: null, updated_at: new Date().toISOString() })
          .eq('id', sub.id);

        return { subscriberId: sub.id, status: 'success', orderId: orderRes?.orderId };
      }),
    );

    // Record failures cleanly without blocking other subscribers
    for (let i = 0; i < results.length; i++) {
      const res = results[i];
      if (res.status === 'rejected') {
        const sub = activeSubs[i];
        const errMsg = res.reason instanceof Error ? res.reason.message : String(res.reason);
        await sb.from('copied_trades').insert({
          pool_id: poolId,
          subscriber_id: sub.id,
          user_id: sub.user_id,
          master_order_id: masterOrderId,
          symbol,
          side,
          quantity: 0,
          price: refPrice,
          status: 'failed',
          error_message: errMsg,
        });
        await sb
          .from('copy_subscriptions')
          .update({ last_error: errMsg, updated_at: new Date().toISOString() })
          .eq('id', sub.id);
      }
    }

    const succeeded = results.filter((r) => r.status === 'fulfilled').length;
    const failed = results.filter((r) => r.status === 'rejected').length;

    return new Response(
      JSON.stringify({
        success: true,
        poolId,
        masterOrderId,
        totalSubscribers: activeSubs.length,
        succeeded,
        failed,
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return new Response(JSON.stringify({ error: message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
