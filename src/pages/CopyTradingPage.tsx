import React, { useEffect, useState, useCallback } from 'react';
import { AppLayout } from '@/components/layouts/AppLayout';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Users,
  ShieldCheck,
  Copy,
  CheckCircle2,
  XCircle,
  KeyRound,
  RefreshCw,
  ArrowUpRight,
  ArrowDownRight,
  Lock,
  Trash2,
  Send,
  AlertTriangle,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { isAdminAccount } from '@/lib/admin';
import {
  getCopyPools,
  updateCopyPool,
  getMyCopySubscriptions,
  upsertCopySubscription,
  toggleCopySubscription,
  deleteCopySubscription,
  getCopiedTrades,
  callCopyTradeFunction,
} from '@/services/api';
import type { CopyPool, CopySubscription, CopiedTrade, PoolId } from '@/types/types';
import { cn } from '@/lib/utils';

export default function CopyTradingPage() {
  const { profile } = useAuth();
  const isAdmin = isAdminAccount(profile);

  const [loading, setLoading] = useState(true);
  const [needsMigration, setNeedsMigration] = useState(false);
  const [pools, setPools] = useState<CopyPool[]>([]);
  const [subscriptions, setSubscriptions] = useState<CopySubscription[]>([]);
  const [copiedTrades, setCopiedTrades] = useState<CopiedTrade[]>([]);
  const [selectedLogPool, setSelectedLogPool] = useState<PoolId | 'all'>('all');

  // Join / API key modal state
  const [joinPool, setJoinPool] = useState<CopyPool | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [tradingMode, setTradingMode] = useState<'futures' | 'spot'>('futures');
  const [useTestnet, setUseTestnet] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifiedBalance, setVerifiedBalance] = useState<number | null>(null);
  const [savingSub, setSavingSub] = useState(false);

  // Admin Master Pool Config modal state
  const [masterPool, setMasterPool] = useState<CopyPool | null>(null);
  const [masterKey, setMasterKey] = useState('');
  const [masterSecret, setMasterSecret] = useState('');
  const [masterPosPct, setMasterPosPct] = useState('10');
  const [masterLeverage, setMasterLeverage] = useState('5');
  const [masterSl, setMasterSl] = useState('1.5');
  const [masterTp, setMasterTp] = useState('3.0');
  const [savingMaster, setSavingMaster] = useState(false);

  // Admin Master Trade execution tester
  const [execPoolId, setExecPoolId] = useState<PoolId>('pool_1000');
  const [execSymbol, setExecSymbol] = useState('BTCUSDT');
  const [executingTrade, setExecutingTrade] = useState(false);

  const loadAll = useCallback(async () => {
    const [poolRes, subs, trades] = await Promise.all([
      getCopyPools(),
      getMyCopySubscriptions(),
      getCopiedTrades(selectedLogPool === 'all' ? undefined : selectedLogPool),
    ]);
    setPools(poolRes.pools);
    setNeedsMigration(poolRes.needsMigration);
    setSubscriptions(subs);
    setCopiedTrades(trades);
  }, [selectedLogPool]);

  useEffect(() => {
    loadAll().finally(() => setLoading(false));
  }, [loadAll]);

  const openJoinModal = (pool: CopyPool) => {
    const existing = subscriptions.find((s) => s.pool_id === pool.id);
    setJoinPool(pool);
    setApiKey(existing?.binance_api_key ?? '');
    setApiSecret(existing?.binance_api_secret ?? '');
    setTradingMode(existing?.trading_mode ?? pool.trading_mode ?? 'futures');
    setUseTestnet(existing?.use_testnet ?? pool.use_testnet ?? false);
    setVerifiedBalance(existing?.verified_balance ?? null);
  };

  const handleVerifyKey = async () => {
    if (!apiKey.trim() || !apiSecret.trim()) {
      toast.error('Please enter both Binance API Key and Secret');
      return;
    }
    setVerifying(true);
    const res = await callCopyTradeFunction({
      action: 'verify-subscriber',
      apiKey: apiKey.trim(),
      apiSecret: apiSecret.trim(),
      tradingMode,
      useTestnet,
    });
    setVerifying(false);

    if (res.error) {
      toast.error(`Verification failed: ${res.error}`);
      return;
    }
    const bal = Number(res.data?.balance ?? 0);
    setVerifiedBalance(bal);
    toast.success(`Verified! Available USDT Balance: $${bal.toFixed(2)}`);
  };

  const handleSaveSubscription = async () => {
    if (!joinPool) return;
    if (!apiKey.trim() || !apiSecret.trim()) {
      toast.error('API Key and Secret are required');
      return;
    }

    // Enforce 1 API Key = 1 Pool on the client before DB constraint check
    const conflictPool = subscriptions.find(
      (s) => s.binance_api_key === apiKey.trim() && s.pool_id !== joinPool.id,
    );
    if (conflictPool) {
      toast.error(`This API key is already bound to ${conflictPool.pool_id}. Use a separate API key per pool to prevent trade mixing.`);
      return;
    }

    setSavingSub(true);
    const { error } = await upsertCopySubscription({
      pool_id: joinPool.id,
      binance_api_key: apiKey.trim(),
      binance_api_secret: apiSecret.trim(),
      trading_mode: tradingMode,
      use_testnet: useTestnet,
      verified_balance: verifiedBalance,
      is_active: true,
    });
    setSavingSub(false);

    if (error) {
      toast.error(error);
      return;
    }
    toast.success(`Joined ${joinPool.name} — trades will now copy ONLY from this pool's Master.`);
    setJoinPool(null);
    await loadAll();
  };

  const handleToggleSub = async (sub: CopySubscription, checked: boolean) => {
    const { error } = await toggleCopySubscription(sub.id, checked);
    if (error) {
      toast.error(error);
      return;
    }
    toast.success(checked ? 'Copy trading resumed for this pool' : 'Copy trading paused for this pool');
    await loadAll();
  };

  const handleLeavePool = async (sub: CopySubscription) => {
    const { error } = await deleteCopySubscription(sub.id);
    if (error) {
      toast.error(error);
      return;
    }
    toast.success('Removed subscription from pool');
    await loadAll();
  };

  const openMasterModal = (pool: CopyPool) => {
    setMasterPool(pool);
    setMasterKey(pool.master_api_key ?? '');
    setMasterSecret(pool.master_api_secret ?? '');
    setMasterPosPct(String(pool.position_size_pct));
    setMasterLeverage(String(pool.leverage));
    setMasterSl(String(pool.stop_loss_pct));
    setMasterTp(String(pool.take_profit_pct));
  };

  const handleSaveMaster = async () => {
    if (!masterPool) return;
    setSavingMaster(true);
    const { error } = await updateCopyPool(masterPool.id, {
      master_api_key: masterKey.trim() || null,
      master_api_secret: masterSecret.trim() || null,
      position_size_pct: Number(masterPosPct) || 10,
      leverage: Number(masterLeverage) || 5,
      stop_loss_pct: Number(masterSl) || 1.5,
      take_profit_pct: Number(masterTp) || 3.0,
    });
    setSavingMaster(false);
    if (error) {
      toast.error(error);
      return;
    }
    toast.success(`${masterPool.name} Master settings updated`);
    setMasterPool(null);
    await loadAll();
  };

  const handleExecutePoolTrade = async (side: 'BUY' | 'SELL') => {
    if (!execSymbol.trim()) {
      toast.error('Enter a trading symbol (e.g. BTCUSDT)');
      return;
    }
    setExecutingTrade(true);
    const res = await callCopyTradeFunction({
      action: 'execute-pool-trade',
      poolId: execPoolId,
      symbol: execSymbol.trim().toUpperCase(),
      side,
    });
    setExecutingTrade(false);

    if (res.error) {
      toast.error(`Pool trade failed: ${res.error}`);
      return;
    }
    const succeeded = Number(res.data?.succeeded ?? 0);
    const failed = Number(res.data?.failed ?? 0);
    toast.success(`Executed ${side} ${execSymbol.toUpperCase()} strictly for ${execPoolId} (${succeeded} copied, ${failed} failed)`);
    await loadAll();
  };

  const copyWebhookUrl = (pool: CopyPool) => {
    const base = import.meta.env.VITE_SUPABASE_URL;
    const url = `${base}/functions/v1/copy-trade?pool=${pool.id}&token=${pool.master_webhook_token}`;
    navigator.clipboard.writeText(url);
    toast.success(`Copied dedicated webhook URL for ${pool.name}`);
  };

  return (
    <AppLayout>
      <div className="p-4 md:p-6 space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-bold text-foreground">Copy Trading Pools</h1>
              <Badge variant="outline" className="border-primary/40 text-primary text-[10px]">
                <Lock className="mr-1 h-3 w-3" /> Strict 1-to-1 Isolation
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              Each pool has its own dedicated Master account — $1,000, $5,000, and $10,000 trades never mix.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => loadAll()}
            disabled={loading}
            className="gap-2 border-border"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            Refresh
          </Button>
        </div>

        {needsMigration && (
          <Card className="border-warning/40 bg-warning/5">
            <CardContent className="flex items-start gap-3 p-4">
              <AlertTriangle className="h-5 w-5 shrink-0 text-warning mt-0.5" />
              <div className="text-xs text-muted-foreground space-y-1">
                <p className="font-semibold text-foreground">Database migration required to persist subscriptions</p>
                <p>
                  Run <code className="rounded bg-muted px-1 py-0.5">supabase/migrations/20261230000001_add_copy_trading_pools.sql</code> and deploy the <code className="rounded bg-muted px-1 py-0.5">copy-trade</code> Edge Function to activate live copying.
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Binance API & IP Setup Guide Card */}
        <Card className="border-primary/20 bg-card">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-primary" />
              Binance API Key & IP Address कैसे सेट करें? (Step-by-Step Guide)
            </CardTitle>
            <CardDescription className="text-xs">
              किसी भी पूल में जुड़ने से पहले अपने Binance अकाउंट में यह 5 स्टेप्स फॉलो करें:
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-5 text-xs">
            <div className="rounded border border-border bg-muted/20 p-3 space-y-1">
              <p className="font-semibold text-primary">1. API Key बनाएं</p>
              <p className="text-muted-foreground">
                Binance ऐप/वेबसाइट में <strong>Profile → API Management → Create API</strong> पर जाएं और <strong>System Generated</strong> चुनें।
              </p>
            </div>
            <div className="rounded border border-border bg-muted/20 p-3 space-y-1">
              <p className="font-semibold text-primary">2. Permissions सेट करें</p>
              <p className="text-muted-foreground">
                <strong>Enable Reading</strong> और <strong>Enable Futures</strong> को <strong>ON</strong> करें। <strong>Enable Withdrawals</strong> को हमेशा <strong>OFF</strong> रखें।
              </p>
            </div>
            <div className="rounded border border-border bg-muted/20 p-3 space-y-1">
              <p className="font-semibold text-primary">3. IP Address डालें</p>
              <p className="text-muted-foreground">
                <strong>IP access restrictions</strong> में अपना सर्वर/प्रॉक्सी IP (Whitelist) डालें। *(यदि IP नहीं है तो <strong>Unrestricted</strong> चुनें — ध्यान रहे बिना IP के Key 90 दिन में एक्सपायर होती है)*।
              </p>
            </div>
            <div className="rounded border border-border bg-muted/20 p-3 space-y-1">
              <p className="font-semibold text-primary">4. Balance & Mode</p>
              <p className="text-muted-foreground">
                <strong>Futures Wallet</strong> में चुने हुए पूल के बराबर USDT ($1,000 / $5,000 / $10,000) रखें और Position Mode को <strong>One-Way Mode</strong> पर सेट करें।
              </p>
            </div>
            <div className="rounded border border-border bg-muted/20 p-3 space-y-1">
              <p className="font-semibold text-primary">5. Verify & Activate</p>
              <p className="text-muted-foreground">
                नीचे पूल के <strong>Join</strong> बटन पर क्लिक कर API Key व Secret डालें, <strong>Verify Balance</strong> दबाएं और एक्टिवेट करें।
              </p>
            </div>
          </CardContent>
        </Card>

        {/* 3 Isolated Pool Cards */}
        <div className="grid gap-4 md:grid-cols-3">
          {pools.map((pool) => {
            const sub = subscriptions.find((s) => s.pool_id === pool.id);
            const marginPerTrade = (Number(pool.capital_usd) * Number(pool.position_size_pct)) / 100;

            return (
              <Card
                key={pool.id}
                className={cn(
                  'border-border bg-card flex flex-col justify-between transition-colors',
                  sub?.is_active && 'border-primary/50',
                )}
              >
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <CardTitle className="text-base font-bold text-foreground">{pool.name}</CardTitle>
                      <CardDescription className="text-xs mt-1">{pool.description}</CardDescription>
                    </div>
                    <Badge
                      variant="outline"
                      className={cn(
                        'shrink-0 text-[10px]',
                        sub?.is_active
                          ? 'border-success/50 text-success'
                          : 'border-muted-foreground/30 text-muted-foreground',
                      )}
                    >
                      {sub ? (sub.is_active ? 'SUBSCRIBED' : 'PAUSED') : 'OPEN'}
                    </Badge>
                  </div>
                </CardHeader>

                <CardContent className="space-y-4">
                  {/* Pool Specs */}
                  <div className="rounded border border-border bg-muted/20 p-3 space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Pool Capital</span>
                      <span className="font-bold data-mono text-foreground">${Number(pool.capital_usd).toLocaleString()}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Order Size ({pool.position_size_pct}%)</span>
                      <span className="font-semibold data-mono text-primary">${marginPerTrade.toFixed(0)} / trade</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Leverage / Mode</span>
                      <span className="data-mono text-foreground">{pool.leverage}x · {pool.trading_mode.toUpperCase()}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">TP / SL</span>
                      <span className="data-mono text-foreground">+{pool.take_profit_pct}% / -{pool.stop_loss_pct}%</span>
                    </div>
                  </div>

                  {/* Subscriber Status */}
                  {sub ? (
                    <div className="rounded border border-primary/20 bg-primary/5 p-3 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-foreground flex items-center gap-1.5">
                          <KeyRound className="h-3.5 w-3.5 text-primary" />
                          API Connected
                        </span>
                        <Switch
                          checked={sub.is_active}
                          onCheckedChange={(checked) => handleToggleSub(sub, checked)}
                        />
                      </div>
                      {sub.verified_balance !== null && (
                        <p className="text-[11px] text-muted-foreground">
                          Verified USDT: <span className="font-semibold data-mono text-foreground">${Number(sub.verified_balance).toFixed(2)}</span>
                        </p>
                      )}
                      {sub.last_error && (
                        <p className="text-[11px] text-destructive truncate" title={sub.last_error}>
                          Last error: {sub.last_error}
                        </p>
                      )}
                      <div className="flex gap-2 pt-1">
                        <Button
                          variant="outline"
                          size="sm"
                          className="flex-1 text-xs h-8"
                          onClick={() => openJoinModal(pool)}
                        >
                          Update API
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2 text-destructive hover:text-destructive"
                          onClick={() => handleLeavePool(sub)}
                          title="Leave pool"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button
                      className="w-full gap-2"
                      onClick={() => openJoinModal(pool)}
                    >
                      <Users className="h-4 w-4" />
                      Join {pool.name}
                    </Button>
                  )}

                  {/* Admin Controls per pool */}
                  {isAdmin && (
                    <div className="border-t border-border pt-3 flex gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        className="flex-1 text-xs h-8 gap-1.5"
                        onClick={() => openMasterModal(pool)}
                      >
                        <ShieldCheck className="h-3.5 w-3.5 text-warning" />
                        Master Config
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="text-xs h-8 gap-1.5"
                        onClick={() => copyWebhookUrl(pool)}
                        title="Copy Pool-Specific Webhook URL"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        Webhook
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>

        {/* Tabs: Copied Trades History + Admin Master Trade Trigger */}
        <Tabs defaultValue="history" className="space-y-4">
          <TabsList>
            <TabsTrigger value="history">Copied Trades Log</TabsTrigger>
            {isAdmin && <TabsTrigger value="master-exec">Master Pool Execution</TabsTrigger>}
          </TabsList>

          <TabsContent value="history">
            <Card className="border-border bg-card">
              <CardHeader className="pb-3 flex flex-row items-center justify-between gap-4">
                <div>
                  <CardTitle className="text-sm font-semibold">Pool-Isolated Execution History</CardTitle>
                  <CardDescription className="text-xs">
                    Every copied order is tagged to its exact pool — zero cross-pool spillover.
                  </CardDescription>
                </div>
                <Select
                  value={selectedLogPool}
                  onValueChange={(v) => setSelectedLogPool(v as PoolId | 'all')}
                >
                  <SelectTrigger className="w-44 h-8 text-xs">
                    <SelectValue placeholder="Filter by pool" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Pools</SelectItem>
                    <SelectItem value="pool_1000">Pool 1 ($1,000)</SelectItem>
                    <SelectItem value="pool_5000">Pool 2 ($5,000)</SelectItem>
                    <SelectItem value="pool_10000">Pool 3 ($10,000)</SelectItem>
                  </SelectContent>
                </Select>
              </CardHeader>
              <CardContent>
                {copiedTrades.length === 0 ? (
                  <div className="py-10 text-center text-sm text-muted-foreground">
                    No copied trades recorded yet for this filter.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-border text-left text-muted-foreground">
                          <th className="py-2 pr-3">Pool</th>
                          <th className="py-2 pr-3">Symbol</th>
                          <th className="py-2 pr-3">Side</th>
                          <th className="py-2 pr-3">Qty</th>
                          <th className="py-2 pr-3">Price</th>
                          <th className="py-2 pr-3">Status</th>
                          <th className="py-2">Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {copiedTrades.map((t) => (
                          <tr key={t.id} className="border-b border-border/50 last:border-0">
                            <td className="py-2.5 pr-3 font-medium">
                              <Badge variant="outline" className="text-[10px]">{t.pool_id}</Badge>
                            </td>
                            <td className="py-2.5 pr-3 font-semibold text-foreground">{t.symbol}</td>
                            <td className="py-2.5 pr-3">
                              <span className={cn('inline-flex items-center gap-0.5 font-semibold', t.side === 'BUY' ? 'text-success' : 'text-destructive')}>
                                {t.side === 'BUY' ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                                {t.side}
                              </span>
                            </td>
                            <td className="py-2.5 pr-3 data-mono">{Number(t.quantity).toFixed(4)}</td>
                            <td className="py-2.5 pr-3 data-mono">${Number(t.price).toFixed(4)}</td>
                            <td className="py-2.5 pr-3">
                              {t.status === 'success' ? (
                                <span className="inline-flex items-center gap-1 text-success">
                                  <CheckCircle2 className="h-3.5 w-3.5" /> Copied
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-destructive" title={t.error_message ?? ''}>
                                  <XCircle className="h-3.5 w-3.5" /> Failed
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 text-muted-foreground">
                              {new Date(t.created_at).toLocaleString()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {isAdmin && (
            <TabsContent value="master-exec">
              <Card className="border-border bg-card">
                <CardHeader>
                  <CardTitle className="text-sm font-semibold">Fire Isolated Master Trade</CardTitle>
                  <CardDescription className="text-xs">
                    Select a specific pool to execute a Master trade — ONLY subscribers of that pool will copy it.
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-4 md:grid-cols-4 items-end">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Target Pool</Label>
                    <Select value={execPoolId} onValueChange={(v) => setExecPoolId(v as PoolId)}>
                      <SelectTrigger className="h-9 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="pool_1000">Pool 1 ($1,000)</SelectItem>
                        <SelectItem value="pool_5000">Pool 2 ($5,000)</SelectItem>
                        <SelectItem value="pool_10000">Pool 3 ($10,000)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Symbol</Label>
                    <Input
                      value={execSymbol}
                      onChange={(e) => setExecSymbol(e.target.value)}
                      placeholder="BTCUSDT"
                      className="h-9 text-xs"
                    />
                  </div>
                  <Button
                    className="h-9 bg-success hover:bg-success/90 text-white gap-1.5"
                    disabled={executingTrade}
                    onClick={() => handleExecutePoolTrade('BUY')}
                  >
                    <Send className="h-3.5 w-3.5" />
                    Copy BUY ({execPoolId})
                  </Button>
                  <Button
                    variant="destructive"
                    className="h-9 gap-1.5"
                    disabled={executingTrade}
                    onClick={() => handleExecutePoolTrade('SELL')}
                  >
                    <Send className="h-3.5 w-3.5" />
                    Copy SELL ({execPoolId})
                  </Button>
                </CardContent>
              </Card>
            </TabsContent>
          )}
        </Tabs>

        {/* Join / Subscribe Pool Modal */}
        <Dialog open={Boolean(joinPool)} onOpenChange={(open) => !open && setJoinPool(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Join {joinPool?.name}</DialogTitle>
              <DialogDescription className="text-xs">
                Connect your Binance API key (Enable Reading + Futures ON, Withdrawals OFF). This API key will copy trades ONLY from {joinPool?.name}&apos;s Master account.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3 py-2">
              <div className="rounded border border-border bg-muted/20 p-2.5 text-[11px] text-muted-foreground space-y-1">
                <p className="font-semibold text-foreground">Quick Setup Checklist (Binance):</p>
                <p>1. <strong>API Management → Create API</strong> (System Generated)</p>
                <p>2. Permissions: <strong>Reading ON</strong>, <strong>Futures ON</strong>, <strong>Withdrawals OFF</strong></p>
                <p>3. <strong>IP Restriction:</strong> Trusted IP डालें (या टेस्टिंग के लिए Unrestricted)</p>
                <p>4. Futures Wallet में कम से कम <strong>${joinPool?.capital_usd.toLocaleString()} USDT</strong> और <strong>One-Way Mode</strong> रखें</p>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Binance API Key</Label>
                <Input
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="Enter your Binance API Key"
                  className="text-xs font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Binance API Secret</Label>
                <Input
                  type="password"
                  value={apiSecret}
                  onChange={(e) => setApiSecret(e.target.value)}
                  placeholder="Enter your Binance API Secret"
                  className="text-xs font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs">Trading Mode</Label>
                  <Select value={tradingMode} onValueChange={(v) => setTradingMode(v as 'futures' | 'spot')}>
                    <SelectTrigger className="h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="futures">Futures</SelectItem>
                      <SelectItem value="spot">Spot</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-center justify-between rounded border border-border px-3 pt-4 pb-2">
                  <Label className="text-xs">Use Testnet</Label>
                  <Switch checked={useTestnet} onCheckedChange={setUseTestnet} />
                </div>
              </div>

              {verifiedBalance !== null && (
                <div className="rounded border border-success/40 bg-success/10 px-3 py-2 text-xs text-success flex items-center justify-between">
                  <span>Verified USDT Balance</span>
                  <span className="font-bold data-mono">${verifiedBalance.toFixed(2)}</span>
                </div>
              )}
            </div>

            <DialogFooter className="gap-2 sm:gap-0">
              <Button variant="outline" size="sm" onClick={handleVerifyKey} disabled={verifying}>
                {verifying ? 'Verifying...' : 'Verify Balance'}
              </Button>
              <Button size="sm" onClick={handleSaveSubscription} disabled={savingSub}>
                {savingSub ? 'Saving...' : 'Save & Activate'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Admin Master Config Modal */}
        <Dialog open={Boolean(masterPool)} onOpenChange={(open) => !open && setMasterPool(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Master Account Config — {masterPool?.name}</DialogTitle>
              <DialogDescription className="text-xs">
                Dedicated Master Binance API credentials for {masterPool?.name}. Trades here only mirror to this pool.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3 py-2">
              <div className="space-y-1.5">
                <Label className="text-xs">Master Binance API Key</Label>
                <Input
                  value={masterKey}
                  onChange={(e) => setMasterKey(e.target.value)}
                  placeholder="Master API Key"
                  className="text-xs font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Master Binance API Secret</Label>
                <Input
                  type="password"
                  value={masterSecret}
                  onChange={(e) => setMasterSecret(e.target.value)}
                  placeholder="Master API Secret"
                  className="text-xs font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs">Position Size (%)</Label>
                  <Input type="number" value={masterPosPct} onChange={(e) => setMasterPosPct(e.target.value)} className="h-9 text-xs" />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">Leverage</Label>
                  <Input type="number" value={masterLeverage} onChange={(e) => setMasterLeverage(e.target.value)} className="h-9 text-xs" />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">Stop Loss (%)</Label>
                  <Input type="number" step="0.1" value={masterSl} onChange={(e) => setMasterSl(e.target.value)} className="h-9 text-xs" />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">Take Profit (%)</Label>
                  <Input type="number" step="0.1" value={masterTp} onChange={(e) => setMasterTp(e.target.value)} className="h-9 text-xs" />
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => setMasterPool(null)}>Cancel</Button>
              <Button size="sm" onClick={handleSaveMaster} disabled={savingMaster}>
                {savingMaster ? 'Saving...' : 'Save Master Settings'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </AppLayout>
  );
}
