import React, { useEffect, useState, useCallback } from 'react';
import { AppLayout } from '@/components/layouts/AppLayout';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import {
  ShieldCheck, RefreshCw, Search, Code2, Clock, User, TrendingUp, TrendingDown,
  KeyRound, Lock, Send, CheckCircle2, Copy, Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  getAllStrategiesAdmin,
  getCopyPools,
  updateCopyPool,
  callCopyTradeFunction,
} from '@/services/api';
import { useAuth } from '@/contexts/AuthContext';
import { isAdminAccount } from '@/lib/admin';
import type { Strategy, CopyPool, PoolId } from '@/types/types';
import { cn } from '@/lib/utils';
import { useNavigate } from 'react-router-dom';

type AdminStrategy = Strategy & { profile_email: string | null; profile_username: string | null };

interface PoolDraft {
  master_api_key: string;
  master_api_secret: string;
  trading_mode: 'futures' | 'spot';
  use_testnet: boolean;
  position_size_pct: string;
  leverage: string;
  stop_loss_pct: string;
  take_profit_pct: string;
  symbol: string;
}

export default function AdminPage() {
  const { profile, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const isAdmin = isAdminAccount(profile);

  const [strategies, setStrategies] = useState<AdminStrategy[]>([]);
  const [pools, setPools] = useState<CopyPool[]>([]);
  const [drafts, setDrafts] = useState<Record<string, PoolDraft>>({});
  const [savingPoolId, setSavingPoolId] = useState<string | null>(null);
  const [testingPoolId, setTestingPoolId] = useState<string | null>(null);
  const [syncingPoolId, setSyncingPoolId] = useState<string | null>(null);
  const [execPoolId, setExecPoolId] = useState<string | null>(null);
  const [masterBalances, setMasterBalances] = useState<Record<string, number | null>>({});

  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);

  // Guard: redirect non-admins (only visible on admin account)
  useEffect(() => {
    if (!authLoading && !isAdmin) {
      navigate('/');
    }
  }, [isAdmin, authLoading, navigate]);

  const load = useCallback(async () => {
    setLoading(true);
    const [data, poolRes] = await Promise.all([getAllStrategiesAdmin(), getCopyPools()]);
    setStrategies(data);
    setPools(poolRes.pools);

    const nextDrafts: Record<string, PoolDraft> = {};
    for (const p of poolRes.pools) {
      nextDrafts[p.id] = {
        master_api_key: p.master_api_key ?? '',
        master_api_secret: p.master_api_secret ?? '',
        trading_mode: p.trading_mode ?? 'futures',
        use_testnet: Boolean(p.use_testnet),
        position_size_pct: String(p.position_size_pct ?? 10),
        leverage: String(p.leverage ?? 5),
        stop_loss_pct: String(p.stop_loss_pct ?? 1.5),
        take_profit_pct: String(p.take_profit_pct ?? 3.0),
        symbol: 'BTCUSDT',
      };
    }
    setDrafts(nextDrafts);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (isAdmin) load();
  }, [isAdmin, load]);

  const updateDraft = (poolId: string, patch: Partial<PoolDraft>) => {
    setDrafts((prev) => ({
      ...prev,
      [poolId]: { ...prev[poolId], ...patch },
    }));
  };

  const handleSavePoolMaster = async (pool: CopyPool) => {
    const d = drafts[pool.id];
    if (!d) return;
    setSavingPoolId(pool.id);
    const { error } = await updateCopyPool(pool.id, {
      master_api_key: d.master_api_key.trim() || null,
      master_api_secret: d.master_api_secret.trim() || null,
      trading_mode: d.trading_mode,
      use_testnet: d.use_testnet,
      position_size_pct: Number(d.position_size_pct) || 10,
      leverage: Number(d.leverage) || 5,
      stop_loss_pct: Number(d.stop_loss_pct) || 1.5,
      take_profit_pct: Number(d.take_profit_pct) || 3.0,
    });
    setSavingPoolId(null);
    if (error) {
      toast.error(`Failed to save ${pool.name}: ${error}`);
      return;
    }
    toast.success(`${pool.name} Master API saved! Trades here copy ONLY to ${pool.name}.`);
    await load();
  };

  const handleTestMasterApi = async (pool: CopyPool) => {
    const d = drafts[pool.id];
    if (!d?.master_api_key.trim() || !d?.master_api_secret.trim()) {
      toast.error(`Enter Master API Key & Secret for ${pool.name}`);
      return;
    }
    setTestingPoolId(pool.id);
    const res = await callCopyTradeFunction({
      action: 'verify-subscriber',
      apiKey: d.master_api_key.trim(),
      apiSecret: d.master_api_secret.trim(),
      tradingMode: d.trading_mode,
      useTestnet: d.use_testnet,
    });
    setTestingPoolId(null);
    if (res.error) {
      toast.error(`${pool.name} Master API error: ${res.error}`);
      return;
    }
    const bal = Number(res.data?.balance ?? 0);
    setMasterBalances((prev) => ({ ...prev, [pool.id]: bal }));
    toast.success(`${pool.name} Master Connected! USDT Balance: $${bal.toFixed(2)}`);
  };

  const handleSyncMasterPositions = async (pool: CopyPool) => {
    setSyncingPoolId(pool.id);
    const res = await callCopyTradeFunction({
      action: 'sync-master-pool',
      poolId: pool.id as PoolId,
    });
    setSyncingPoolId(null);
    if (res.error) {
      toast.error(`${pool.name} Sync failed: ${res.error}`);
      return;
    }
    toast.success(
      `${pool.name}: ${res.data?.openMasterPositions ?? 0} master positions mirrored (${res.data?.mirroredOrders ?? 0} orders)`,
    );
  };

  const handleExecuteMasterTrade = async (pool: CopyPool, side: 'BUY' | 'SELL') => {
    const d = drafts[pool.id];
    const sym = (d?.symbol ?? 'BTCUSDT').trim().toUpperCase();
    if (!sym) {
      toast.error('Enter a symbol (e.g. BTCUSDT)');
      return;
    }
    setExecPoolId(pool.id);
    const res = await callCopyTradeFunction({
      action: 'execute-pool-trade',
      poolId: pool.id as PoolId,
      symbol: sym,
      side,
    });
    setExecPoolId(null);
    if (res.error) {
      toast.error(`${pool.name} trade failed: ${res.error}`);
      return;
    }
    toast.success(
      `${pool.name} ${side} ${sym} executed (${res.data?.succeeded ?? 0} followers copied, ${res.data?.failed ?? 0} failed)`,
    );
  };

  const handleRefresh = async () => {
    await load();
    toast.success('Admin panel refreshed', { icon: '🔄', duration: 2000 });
  };

  const filtered = strategies.filter(s => {
    const q = search.toLowerCase();
    return (
      s.name.toLowerCase().includes(q) ||
      (s.profile_email ?? '').toLowerCase().includes(q) ||
      (s.profile_username ?? '').toLowerCase().includes(q) ||
      (s.symbol ?? '').toLowerCase().includes(q)
    );
  });

  const stats = {
    total: strategies.length,
    active: strategies.filter(s => s.status === 'active').length,
    users: new Set(strategies.map(s => s.user_id)).size,
    withAI: strategies.filter(s => s.strategy_params != null).length,
  };

  const fmtDate = (ts: string | null) => {
    if (!ts) return '—';
    return new Date(ts).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  };

  if (authLoading || !isAdmin) {
    return (
      <AppLayout>
        <div className="p-4 md:p-6 space-y-4">
          {[...Array(3)].map((_, i) => <Skeleton key={i} className="h-16 w-full bg-muted" />)}
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout>
      <div className="p-4 md:p-6 space-y-5">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-primary" />
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold text-foreground text-balance">Admin Panel</h1>
                <Badge variant="outline" className="text-[10px] border-warning/40 text-warning">
                  <Lock className="mr-1 h-3 w-3" /> Private Admin Only
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                Configure separate Master API Keys for $1,000, $5,000 & $10,000 pools (strictly isolated)
              </p>
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={handleRefresh} className="h-9 gap-2 border-border shrink-0">
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>

        <Tabs defaultValue="master-pools" className="space-y-4">
          <TabsList>
            <TabsTrigger value="master-pools">Master Pool APIs ($1K / $5K / $10K)</TabsTrigger>
            <TabsTrigger value="strategies">User Strategies ({strategies.length})</TabsTrigger>
          </TabsList>

          <TabsContent value="master-pools" className="space-y-4">
            <div className="grid gap-4 lg:grid-cols-3">
              {pools.map((pool) => {
                const d = drafts[pool.id];
                const bal = masterBalances[pool.id];
                if (!d) return null;

                return (
                  <Card key={pool.id} className="border-border bg-card flex flex-col justify-between">
                    <CardHeader className="pb-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <CardTitle className="text-base font-bold text-foreground flex items-center gap-1.5">
                            <KeyRound className="h-4 w-4 text-warning" />
                            {pool.name}
                          </CardTitle>
                          <CardDescription className="text-xs mt-1">
                            इस Master API Key का ट्रेड केवल <strong>${Number(pool.capital_usd).toLocaleString()}</strong> पूल में ही लगेगा।
                          </CardDescription>
                        </div>
                        <Badge
                          variant="outline"
                          className={cn(
                            'text-[10px] shrink-0',
                            pool.master_api_key ? 'border-success/50 text-success' : 'border-muted-foreground/30 text-muted-foreground',
                          )}
                        >
                          {pool.master_api_key ? 'CONFIGURED' : 'NOT SET'}
                        </Badge>
                      </div>
                    </CardHeader>

                    <CardContent className="space-y-3">
                      <div className="space-y-1.5">
                        <Label className="text-xs">Master Binance API Key</Label>
                        <Input
                          value={d.master_api_key}
                          onChange={(e) => updateDraft(pool.id, { master_api_key: e.target.value })}
                          placeholder={`Enter ${pool.name} Master API Key`}
                          className="h-8 text-xs font-mono"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label className="text-xs">Master Binance API Secret</Label>
                        <Input
                          type="password"
                          value={d.master_api_secret}
                          onChange={(e) => updateDraft(pool.id, { master_api_secret: e.target.value })}
                          placeholder={`Enter ${pool.name} Master API Secret`}
                          className="h-8 text-xs font-mono"
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <Label className="text-[11px]">Mode</Label>
                          <Select
                            value={d.trading_mode}
                            onValueChange={(v) => updateDraft(pool.id, { trading_mode: v as 'futures' | 'spot' })}
                          >
                            <SelectTrigger className="h-8 text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="futures">Futures</SelectItem>
                              <SelectItem value="spot">Spot</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="flex items-center justify-between rounded border border-border px-2.5 pt-3 pb-1.5">
                          <Label className="text-[11px]">Testnet</Label>
                          <Switch
                            checked={d.use_testnet}
                            onCheckedChange={(checked) => updateDraft(pool.id, { use_testnet: checked })}
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-4 gap-2">
                        <div className="space-y-1">
                          <Label className="text-[10px]">Size %</Label>
                          <Input
                            type="number"
                            value={d.position_size_pct}
                            onChange={(e) => updateDraft(pool.id, { position_size_pct: e.target.value })}
                            className="h-8 text-xs"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-[10px]">Lev</Label>
                          <Input
                            type="number"
                            value={d.leverage}
                            onChange={(e) => updateDraft(pool.id, { leverage: e.target.value })}
                            className="h-8 text-xs"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-[10px]">SL %</Label>
                          <Input
                            type="number"
                            step="0.1"
                            value={d.stop_loss_pct}
                            onChange={(e) => updateDraft(pool.id, { stop_loss_pct: e.target.value })}
                            className="h-8 text-xs"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-[10px]">TP %</Label>
                          <Input
                            type="number"
                            step="0.1"
                            value={d.take_profit_pct}
                            onChange={(e) => updateDraft(pool.id, { take_profit_pct: e.target.value })}
                            className="h-8 text-xs"
                          />
                        </div>
                      </div>

                      {bal !== undefined && bal !== null && (
                        <div className="rounded border border-success/40 bg-success/10 px-2.5 py-1.5 text-xs text-success flex items-center justify-between">
                          <span className="flex items-center gap-1">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Master Balance
                          </span>
                          <span className="font-bold data-mono">${bal.toFixed(2)}</span>
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8 text-xs"
                          disabled={testingPoolId === pool.id}
                          onClick={() => handleTestMasterApi(pool)}
                        >
                          {testingPoolId === pool.id ? 'Testing...' : 'Test Master API'}
                        </Button>
                        <Button
                          size="sm"
                          className="h-8 text-xs"
                          disabled={savingPoolId === pool.id}
                          onClick={() => handleSavePoolMaster(pool)}
                        >
                          {savingPoolId === pool.id ? 'Saving...' : 'Save Master API'}
                        </Button>
                      </div>

                      {/* Isolated Trade Execution / Mirroring for THIS Pool */}
                      <div className="border-t border-border pt-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <Input
                            value={d.symbol}
                            onChange={(e) => updateDraft(pool.id, { symbol: e.target.value })}
                            placeholder="BTCUSDT"
                            className="h-8 text-xs font-mono"
                          />
                          <Button
                            size="sm"
                            className="h-8 px-2.5 text-xs bg-success hover:bg-success/90 text-white"
                            disabled={execPoolId === pool.id}
                            onClick={() => handleExecuteMasterTrade(pool, 'BUY')}
                          >
                            <Send className="h-3 w-3 mr-1" /> BUY
                          </Button>
                          <Button
                            size="sm"
                            variant="destructive"
                            className="h-8 px-2.5 text-xs"
                            disabled={execPoolId === pool.id}
                            onClick={() => handleExecuteMasterTrade(pool, 'SELL')}
                          >
                            <Send className="h-3 w-3 mr-1" /> SELL
                          </Button>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          className="w-full h-8 text-xs gap-1.5"
                          disabled={syncingPoolId === pool.id}
                          onClick={() => handleSyncMasterPositions(pool)}
                        >
                          <RefreshCw className={cn('h-3 w-3', syncingPoolId === pool.id && 'animate-spin')} />
                          {syncingPoolId === pool.id ? 'Mirroring...' : `Mirror Live Master Trades (${pool.id})`}
                        </Button>
                      </div>

                      {/* TradingView Alert Setup for THIS Pool */}
                      <div className="border-t border-border pt-3 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-semibold text-primary flex items-center gap-1">
                            <Zap className="h-3 w-3" /> TradingView Alert ({pool.id})
                          </span>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-6 px-2 text-[10px] gap-1"
                            onClick={() => {
                              const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/copy-trade?pool=${pool.id}&token=${pool.master_webhook_token}`;
                              navigator.clipboard.writeText(url);
                              toast.success(`Copied ${pool.name} Webhook URL`);
                            }}
                          >
                            <Copy className="h-3 w-3" /> Copy URL
                          </Button>
                        </div>
                        <div className="rounded border border-border bg-muted/30 p-2 text-[10px] font-mono text-muted-foreground break-all">
                          {`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/copy-trade?pool=${pool.id}&token=${pool.master_webhook_token}`}
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] text-muted-foreground">Alert Message (JSON):</span>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-6 px-2 text-[10px] gap-1"
                            onClick={() => {
                              const msg = JSON.stringify(
                                {
                                  poolId: pool.id,
                                  symbol: '{{ticker}}',
                                  side: '{{strategy.order.action}}',
                                  price: '{{close}}',
                                },
                                null,
                                2,
                              );
                              navigator.clipboard.writeText(msg);
                              toast.success(`Copied ${pool.name} Alert JSON`);
                            }}
                          >
                            <Copy className="h-3 w-3" /> Copy JSON
                          </Button>
                        </div>
                        <pre className="rounded border border-border bg-muted/30 p-2 text-[10px] font-mono text-foreground overflow-x-auto leading-snug">
                          {JSON.stringify(
                            {
                              poolId: pool.id,
                              symbol: '{{ticker}}',
                              side: '{{strategy.order.action}}',
                              price: '{{close}}',
                            },
                            null,
                            2,
                          )}
                        </pre>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          </TabsContent>

          <TabsContent value="strategies" className="space-y-4">
        {/* Stats row */}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[
            { label: 'Total Strategies', value: stats.total, color: 'text-foreground' },
            { label: 'Active', value: stats.active, color: 'text-success' },
            { label: 'Users', value: stats.users, color: 'text-primary' },
            { label: 'AI Analyzed', value: stats.withAI, color: 'text-primary' },
          ].map(s => (
            <Card key={s.label} className="border-border bg-card">
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground">{s.label}</p>
                <p className={cn('text-2xl font-bold font-mono mt-1', s.color)}>{s.value}</p>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Search */}
        <div className="relative max-w-sm">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            placeholder="Search by user, strategy name, symbol..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-8 h-9 bg-input border-border text-sm"
          />
        </div>

        {/* Strategies Table */}
        <Card className="border-border bg-card">
          <CardHeader className="pb-3 pt-4 px-4">
            <CardTitle className="flex items-center gap-2 text-sm font-semibold text-balance">
              <Code2 className="h-4 w-4 text-primary" />
              User Strategies
              <Badge variant="outline" className="ml-auto text-[10px] border-primary/30 text-primary">
                {filtered.length} strategies
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="px-0 pb-0">
            {loading ? (
              <div className="space-y-2 p-4">
                {[...Array(5)].map((_, i) => <Skeleton key={i} className="h-10 w-full bg-muted" />)}
              </div>
            ) : filtered.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-muted-foreground gap-2">
                <Code2 className="h-8 w-8 opacity-30" />
                <p className="text-sm">कोई strategy नहीं मिली</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="border-border">
                      <TableHead className="whitespace-nowrap text-xs">User</TableHead>
                      <TableHead className="whitespace-nowrap text-xs">Strategy Name</TableHead>
                      <TableHead className="whitespace-nowrap text-xs">Symbol / TF</TableHead>
                      <TableHead className="whitespace-nowrap text-xs">Status</TableHead>
                      <TableHead className="whitespace-nowrap text-xs">Last Signal</TableHead>
                      <TableHead className="whitespace-nowrap text-xs">Saved At</TableHead>
                      <TableHead className="whitespace-nowrap text-xs">Code</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filtered.map(s => (
                      <React.Fragment key={s.id}>
                        <TableRow className="border-border hover:bg-muted/30 cursor-pointer" onClick={() => setExpanded(expanded === s.id ? null : s.id)}>
                          {/* User */}
                          <TableCell className="whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[10px] font-bold text-primary">
                                {(s.profile_username ?? s.profile_email ?? 'U')[0].toUpperCase()}
                              </div>
                              <div className="min-w-0">
                                <p className="text-xs font-medium text-foreground truncate max-w-[120px]">
                                  {s.profile_username ?? s.profile_email ?? 'Unknown'}
                                </p>
                                {s.profile_username && (
                                  <p className="text-[10px] text-muted-foreground truncate max-w-[120px]">{s.profile_email}</p>
                                )}
                              </div>
                            </div>
                          </TableCell>
                          {/* Strategy name */}
                          <TableCell className="whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-medium text-foreground">{s.name}</span>
                              {s.strategy_params && (
                                <Badge variant="outline" className="text-[9px] border-primary/30 text-primary py-0">AI</Badge>
                              )}
                            </div>
                            {s.description && (
                              <p className="text-[10px] text-muted-foreground truncate max-w-[160px]">{s.description}</p>
                            )}
                          </TableCell>
                          {/* Symbol / TF */}
                          <TableCell className="whitespace-nowrap">
                            <div className="flex items-center gap-1 flex-wrap">
                              {(s.symbols ?? [s.symbol ?? s.strategy_params?.symbol ?? 'BTCUSDT']).map(sym => (
                                <Badge key={sym} variant="outline" className="text-[9px] border-primary/40 text-primary font-mono py-0">
                                  {sym.replace('USDT','')}
                                </Badge>
                              ))}
                              <Badge variant="outline" className="text-[9px] border-border font-mono py-0">
                                {s.timeframe ?? s.strategy_params?.timeframe ?? '1h'}
                              </Badge>
                            </div>
                          </TableCell>
                          {/* Status */}
                          <TableCell className="whitespace-nowrap">
                            <Badge variant="outline" className={cn('text-[10px]',
                              s.status === 'active' ? 'border-success/40 text-success' : 'border-border text-muted-foreground'
                            )}>
                              {s.status === 'active' ? '● ACTIVE' : '○ INACTIVE'}
                            </Badge>
                          </TableCell>
                          {/* Last signal */}
                          <TableCell className="whitespace-nowrap">
                            {s.last_signal ? (
                              <span className={cn('inline-flex items-center gap-0.5 text-[10px] font-medium',
                                s.last_signal === 'BUY' ? 'text-success' :
                                s.last_signal === 'SELL' ? 'text-destructive' : 'text-muted-foreground'
                              )}>
                                {s.last_signal === 'BUY' && <TrendingUp className="h-3 w-3" />}
                                {s.last_signal === 'SELL' && <TrendingDown className="h-3 w-3" />}
                                {s.last_signal}
                              </span>
                            ) : <span className="text-[10px] text-muted-foreground">—</span>}
                          </TableCell>
                          {/* Saved at */}
                          <TableCell className="whitespace-nowrap">
                            <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                              <Clock className="h-3 w-3 shrink-0" />
                              {fmtDate(s.created_at)}
                            </span>
                          </TableCell>
                          {/* Code toggle */}
                          <TableCell className="whitespace-nowrap">
                            <Button variant="ghost" size="sm" onClick={() => setExpanded(expanded === s.id ? null : s.id)} className="h-6 px-2 text-[10px] text-primary">
                              {expanded === s.id ? 'Hide' : 'View'}
                            </Button>
                          </TableCell>
                        </TableRow>
                        {/* Expanded PineScript code */}
                        {expanded === s.id && (
                          <TableRow className="border-border bg-muted/10">
                            <TableCell colSpan={7} className="p-0">
                              <div className="px-4 py-3 space-y-1.5">
                                <div className="flex items-center gap-1.5">
                                  <User className="h-3 w-3 text-muted-foreground" />
                                  <span className="text-[10px] text-muted-foreground">
                                    {s.profile_email} · Saved: {fmtDate(s.created_at)}
                                    {s.last_executed_at && ` · Last run: ${fmtDate(s.last_executed_at)}`}
                                  </span>
                                </div>
                                {s.ai_interpretation && (
                                  <div className="rounded border border-primary/20 bg-primary/5 px-3 py-2 text-[11px] text-muted-foreground leading-relaxed">
                                    <strong className="text-primary">AI Analysis: </strong>
                                    {s.ai_interpretation.slice(0, 300)}{s.ai_interpretation.length > 300 ? '...' : ''}
                                  </div>
                                )}
                                <pre className="rounded border border-border bg-muted/30 p-3 text-[10px] font-mono text-foreground overflow-x-auto max-h-48 whitespace-pre-wrap break-words leading-relaxed">
                                  {s.pinescript_code}
                                </pre>
                              </div>
                            </TableCell>
                          </TableRow>
                        )}
                      </React.Fragment>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
          </TabsContent>
        </Tabs>
      </div>
    </AppLayout>
  );
}
