import React, { useEffect, useState, useCallback, useRef } from 'react';
import { AppLayout } from '@/components/layouts/AppLayout';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel,
  AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { TrendingUp, TrendingDown, RefreshCw, ScanLine, Zap, Radio, Pause, Play, CheckCircle2, Bot, Atom, SlidersHorizontal, Filter, Save, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { supabase } from '@/db/supabase';
import type { MarketScan, Signal } from '@/types/types';
import { toast } from 'sonner';
import { getSignals, fetchBinancePositions, callBinanceTrade } from '@/services/api';

const AUTO_REFRESH_SECS = 30;

function formatPrice(price: number): string {
  if (price >= 1000) return price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (price >= 1) return price.toFixed(4);
  if (price >= 0.0001) return price.toFixed(6);
  return price.toExponential(4);
}

function formatVolume(v: number) {
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  return `$${(v / 1e3).toFixed(0)}K`;
}

function TredzoScoreBar({ score, mandatoryOk }: { score: number; mandatoryOk: boolean }) {
  const color = score >= 80 && mandatoryOk
    ? 'bg-success'
    : score >= 60
    ? 'bg-warning'
    : 'bg-muted-foreground/30';

  return (
    <div className="flex items-center gap-1.5">
      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
        <div className={cn('h-full rounded-full transition-all duration-500', color)} style={{ width: `${Math.min(score, 100)}%` }} />
      </div>
      <span className={cn('w-8 text-right text-[10px] font-mono font-semibold',
        score >= 80 && mandatoryOk ? 'text-success' : score >= 60 ? 'text-warning' : 'text-muted-foreground'
      )}>{score}</span>
    </div>
  );
}

type ExtendedScan = MarketScan & {
  tredzo_score?: number;
  tredzo_reason?: string;
  mandatory_ok?: boolean;
};

function ScanRow({ scan, onSignal }: { scan: ExtendedScan; onSignal: (scan: ExtendedScan) => void }) {
  const isGainer  = scan.scan_type === 'gainer';
  const isBuy     = scan.signal_direction === 'buy';
  const isSell    = scan.signal_direction === 'sell';
  const score     = scan.tredzo_score ?? 0;
  const mandatory = scan.mandatory_ok ?? false;
  const hasSignal = (isBuy || isSell) && mandatory;

  return (
    <tr className={cn(
      'border-b border-border/40 transition-colors hover:bg-muted/20',
      hasSignal && isBuy  && 'bg-success/5',
      hasSignal && isSell && 'bg-destructive/5',
    )}>
      {/* Symbol */}
      <td className="whitespace-nowrap px-3 py-2.5">
        <div className="flex items-center gap-2">
          <div className={cn('h-6 w-6 shrink-0 flex items-center justify-center rounded text-[10px]',
            isGainer ? 'bg-success/10 text-success' : 'bg-destructive/10 text-destructive'
          )}>
            {isGainer ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
          </div>
          <span className="text-sm font-medium text-foreground font-mono">{scan.symbol.replace('USDT', '')}</span>
          <span className="text-[10px] text-muted-foreground">USDT</span>
        </div>
      </td>

      {/* Price */}
      <td className="whitespace-nowrap px-3 py-2.5 text-right text-sm text-foreground font-mono">
        ${formatPrice(Number(scan.price))}
      </td>

      {/* 24h Change */}
      <td className="whitespace-nowrap px-3 py-2.5 text-right">
        <span className={cn('text-sm font-semibold font-mono',
          scan.change_pct_24h >= 0 ? 'text-success' : 'text-destructive'
        )}>
          {scan.change_pct_24h >= 0 ? '+' : ''}{scan.change_pct_24h.toFixed(2)}%
        </span>
      </td>

      {/* Volume */}
      <td className="whitespace-nowrap px-3 py-2.5 text-right text-xs text-muted-foreground font-mono">
        {formatVolume(scan.volume_24h)}
      </td>

      {/* Tredzo Score */}
      <td className="whitespace-nowrap px-3 py-2.5">
        <TredzoScoreBar score={score} mandatoryOk={mandatory} />
      </td>

      {/* Mandatory Filters */}
      <td className="whitespace-nowrap px-3 py-2.5">
        {mandatory ? (
          <div className="flex items-center gap-1 text-[10px] text-success">
            <CheckCircle2 className="h-3 w-3" />
            <span>Zone + Sweep + Reject</span>
          </div>
        ) : (
          <span className="text-[10px] text-muted-foreground/60 italic truncate max-w-[120px] inline-block">
            {scan.tredzo_reason ?? 'No setup'}
          </span>
        )}
      </td>

      {/* Signal */}
      <td className="whitespace-nowrap px-3 py-2.5">
        {hasSignal ? (
          <Badge
            variant="outline"
            className={cn('text-[10px] cursor-pointer gap-1', isBuy ? 'signal-buy' : 'signal-sell')}
            onClick={() => onSignal(scan)}
          >
            <Zap className="h-2.5 w-2.5" />
            {isBuy ? '🟢 TREDZO BUY' : '🔴 TREDZO SELL'}
          </Badge>
        ) : (
          <span className="text-[10px] text-muted-foreground/40">—</span>
        )}
      </td>
    </tr>
  );
}

export default function MarketScanPage() {
  const [timeframe, setTimeframe] = useState(() => localStorage.getItem('marketScan_timeframe') || '1h');
  const [gainers, setGainers] = useState<ExtendedScan[]>([]);
  const [losers, setLosers]   = useState<ExtendedScan[]>([]);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [activeTab, setActiveTab] = useState<'gainers' | 'losers'>('gainers');
  const [isLive, setIsLive]     = useState(false);
  const [lastScanned, setLastScanned] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [autoTrade, setAutoTrade]     = useState(() => {
    const stored = localStorage.getItem('marketScan_autoTrade');
    // If not set, default to true
    return stored === null ? true : stored === 'true';
  });
  const [enableTredzoSMC, setEnableTredzoSMC] = useState(() => {
    const stored = localStorage.getItem('marketScan_enableTredzoSMC');
    return stored === null ? true : stored === 'true';
  });
  const [enableGravityHybrid, setEnableGravityHybrid] = useState(() => {
    const stored = localStorage.getItem('marketScan_enableGravityHybrid');
    return stored === null ? true : stored === 'true';
  });
  const [enableNKB, setEnableNKB] = useState(() => {
    const stored = localStorage.getItem('marketScan_enableNKB');
    return stored === null ? true : stored === 'true';
  });
  const [gravityThreshold, setGravityThreshold] = useState(() => Number(localStorage.getItem('marketScan_gravityThreshold')) || 0.5);
  const [easyWickReject, setEasyWickReject] = useState(() => {
    const stored = localStorage.getItem('marketScan_easyWickReject');
    return stored === null ? false : stored === 'true';
  });
  const [optionalSweep, setOptionalSweep] = useState(() => {
    const stored = localStorage.getItem('marketScan_optionalSweep');
    return stored === null ? false : stored === 'true';
  });
  const [tradeAmountUsdt, setTradeAmountUsdt] = useState(() => Number(localStorage.getItem('marketScan_tradeAmount')) || 20);
  const [tpRoiPct, setTpRoiPct] = useState(() => Number(localStorage.getItem('marketScan_tpRoiPct')) || 50);
  const [slRoiPct, setSlRoiPct] = useState(() => Number(localStorage.getItem('marketScan_slRoiPct')) || 50);

  // Strategy-specific states
  const [tredzoTimeframe, setTredzoTimeframe] = useState(() => localStorage.getItem('marketScan_tredzoTimeframe') || '1h');
  const [tredzoTp, setTredzoTp] = useState(() => Number(localStorage.getItem('marketScan_tredzoTp')) || 1.5);
  const [tredzoSl, setTredzoSl] = useState(() => Number(localStorage.getItem('marketScan_tredzoSl')) || 1.5);

  const [gravityTimeframe, setGravityTimeframe] = useState(() => localStorage.getItem('marketScan_gravityTimeframe') || '15m');
  const [gravityTp, setGravityTp] = useState(() => Number(localStorage.getItem('marketScan_gravityTp')) || 1.5);
  const [gravitySl, setGravitySl] = useState(() => Number(localStorage.getItem('marketScan_gravitySl')) || 1.5);

  const [nkbTimeframe, setNkbTimeframe] = useState(() => localStorage.getItem('marketScan_nkbTimeframe') || '1h');
  const [nkbTp, setNkbTp] = useState(() => Number(localStorage.getItem('marketScan_nkbTp')) || 1.5);
  const [nkbSl, setNkbSl] = useState(() => Number(localStorage.getItem('marketScan_nkbSl')) || 1.5);

  const tradeAmountUsdtRef = useRef(tradeAmountUsdt);
  useEffect(() => { tradeAmountUsdtRef.current = tradeAmountUsdt; }, [tradeAmountUsdt]);
  const tpRoiPctRef = useRef(tpRoiPct);
  useEffect(() => { tpRoiPctRef.current = tpRoiPct; }, [tpRoiPct]);
  const slRoiPctRef = useRef(slRoiPct);
  useEffect(() => { slRoiPctRef.current = slRoiPct; }, [slRoiPct]);
  
  const enableTredzoSMCRef = useRef(enableTredzoSMC);
  useEffect(() => { enableTredzoSMCRef.current = enableTredzoSMC; }, [enableTredzoSMC]);
  
  const enableGravityHybridRef = useRef(enableGravityHybrid);
  useEffect(() => { enableGravityHybridRef.current = enableGravityHybrid; }, [enableGravityHybrid]);
  
  const enableNKBRef = useRef(enableNKB);
  useEffect(() => { enableNKBRef.current = enableNKB; }, [enableNKB]);
  
  const gravityThresholdRef = useRef(gravityThreshold);
  useEffect(() => { gravityThresholdRef.current = gravityThreshold; }, [gravityThreshold]);
  
  const easyWickRejectRef = useRef(easyWickReject);
  useEffect(() => { easyWickRejectRef.current = easyWickReject; }, [easyWickReject]);

  const optionalSweepRef = useRef(optionalSweep);
  useEffect(() => { optionalSweepRef.current = optionalSweep; }, [optionalSweep]);

  const [savingSettings, setSavingSettings] = useState(false);
  const [showConfig, setShowConfig] = useState(true);

  useEffect(() => {
    const loadDbSettings = async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (user) {
          const { data } = await supabase
            .from('user_settings')
            .select('*')
            .eq('user_id', user.id)
            .maybeSingle();
          if (data) {
            if (data.take_profit_pct) setTpRoiPct(Number(data.take_profit_pct));
            if (data.stop_loss_pct) setSlRoiPct(Number(data.stop_loss_pct));
            if (data.enable_tredzo_smc !== undefined) setEnableTredzoSMC(data.enable_tredzo_smc);
            if (data.enable_gravity_hybrid !== undefined) setEnableGravityHybrid(data.enable_gravity_hybrid);
            if (data.enable_nkb !== undefined) setEnableNKB(data.enable_nkb);
            if (data.easy_wick_reject !== undefined) setEasyWickReject(data.easy_wick_reject);
            if (data.optional_sweep !== undefined) setOptionalSweep(data.optional_sweep);

            // Load strategy-specific parameters
            if (data.tredzo_timeframe) setTredzoTimeframe(data.tredzo_timeframe);
            if (data.tredzo_tp) setTredzoTp(Number(data.tredzo_tp));
            if (data.tredzo_sl) setTredzoSl(Number(data.tredzo_sl));

            if (data.gravity_timeframe) setGravityTimeframe(data.gravity_timeframe);
            if (data.gravity_tp) setGravityTp(Number(data.gravity_tp));
            if (data.gravity_sl) setGravitySl(Number(data.gravity_sl));

            if (data.nkb_timeframe) setNkbTimeframe(data.nkb_timeframe);
            if (data.nkb_tp) setNkbTp(Number(data.nkb_tp));
            if (data.nkb_sl) setNkbSl(Number(data.nkb_sl));
          }
        }
      } catch (e) {
        console.error('Failed to load database settings:', e);
      }
    };
    loadDbSettings();
  }, []);

  const saveTpSlToDb = async () => {
    if (tpRoiPct <= 0 || slRoiPct <= 0) {
      toast.error('TP and SL percentages must be greater than 0');
      return;
    }
    setSavingSettings(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('User not authenticated');
      
      const { data: existing } = await supabase
        .from('user_settings')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();

      if (existing) {
        const { error } = await supabase
          .from('user_settings')
          .update({ take_profit_pct: tpRoiPct, stop_loss_pct: slRoiPct })
          .eq('user_id', user.id);
        if (error) throw error;
      } else {
        const { error } = await supabase
          .from('user_settings')
          .insert({ user_id: user.id, take_profit_pct: tpRoiPct, stop_loss_pct: slRoiPct });
        if (error) throw error;
      }
      toast.success('TP/SL settings saved to account!', { icon: '💾' });
    } catch (e) {
      toast.error(`Failed to save settings: ${(e as Error).message}`);
    } finally {
      setSavingSettings(false);
    }
  };

  const updateSettingInDb = async (column: string, value: boolean) => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      
      await supabase
        .from('user_settings')
        .update({ [column]: value })
        .eq('user_id', user.id);
    } catch (e) {
      console.error(`Failed to update setting in database (${column}):`, e);
    }
  };

  const saveStrategyParamsToDb = async (strategy: 'tredzo' | 'gravity' | 'nkb', timeframe: string, tp: number, sl: number) => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      const updateObj: Record<string, any> = {};
      if (strategy === 'tredzo') {
        updateObj.tredzo_timeframe = timeframe;
        updateObj.tredzo_tp = tp;
        updateObj.tredzo_sl = sl;
      } else if (strategy === 'gravity') {
        updateObj.gravity_timeframe = timeframe;
        updateObj.gravity_tp = tp;
        updateObj.gravity_sl = sl;
      } else if (strategy === 'nkb') {
        updateObj.nkb_timeframe = timeframe;
        updateObj.nkb_tp = tp;
        updateObj.nkb_sl = sl;
      }

      const { error } = await supabase
        .from('user_settings')
        .update(updateObj)
        .eq('user_id', user.id);

      if (error) throw error;
      toast.success(`${strategy.toUpperCase()} strategy settings saved!`, { icon: '💾' });
    } catch (e: any) {
      toast.error(`Failed to save strategy settings: ${e.message}`);
    }
  };

  const [closingSymbols, setClosingSymbols] = useState<Record<string, boolean>>({});

  const handleClosePosition = async (symbol: string, amt: number) => {
    if (amt === 0) return;
    const side = amt > 0 ? 'SELL' : 'BUY';
    const absQty = Math.abs(amt);
    
    setClosingSymbols(prev => ({ ...prev, [symbol]: true }));
    try {
      const { error } = await callBinanceTrade({
        action: 'create-order',
        symbol,
        side,
        type: 'MARKET',
        quantity: absQty,
        tradingMode: 'futures',
        reduceOnly: true
      });
      if (error) {
        toast.error(`Failed to close position: ${error}`);
      } else {
        toast.success(`Closed position for ${symbol}!`, { icon: '🚀' });
        
        try {
          const { data: openTrades } = await supabase
            .from('trades')
            .select('id')
            .eq('symbol', symbol)
            .eq('status', 'open');
          
          if (openTrades && openTrades.length > 0) {
            for (const t of openTrades) {
              await supabase
                .from('trades')
                .update({ status: 'closed', closed_at: new Date().toISOString() })
                .eq('id', t.id);
            }
          }
        } catch (dbErr) {
          console.error("Failed to update database trade log:", dbErr);
        }

        setTimeout(() => {
          fetchLivePositions();
        }, 1200);
      }
    } catch (e) {
      toast.error(`Error: ${(e as Error).message}`);
    } finally {
      setClosingSymbols(prev => ({ ...prev, [symbol]: false }));
    }
  };

  const [showAutoTradeConfirm, setShowAutoTradeConfirm] = useState(false);
  const [countdown, setCountdown] = useState(AUTO_REFRESH_SECS);
  const [recentSignals, setRecentSignals] = useState<Signal[]>([]);
  const [livePositions, setLivePositions] = useState<any[]>([]);
  
  // Fetch historical signals
  const fetchRecentSignals = useCallback(async () => {
    // get top 30 recent signals
    const sigs = await getSignals(30);
    
    // Get timestamp for exactly midnight (start of today)
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayTimestamp = startOfToday.getTime();

    // filter to show only Tredzo Scanner signals from today
    const scannerSigs = sigs.filter(s => {
      if (!s.reason?.includes('Tredzo Scanner')) return false;
      if (new Date(s.created_at).getTime() < todayTimestamp) return false;
      return true;
    });
    setRecentSignals(scannerSigs);
  }, []);

  const fetchLivePositions = useCallback(async () => {
    try {
      const positions = await fetchBinancePositions();
      setLivePositions(positions);
    } catch (e) {
      console.error('Failed to fetch live positions:', e);
    }
  }, []);

  useEffect(() => {
    fetchRecentSignals();
    fetchLivePositions();
  }, [fetchRecentSignals, fetchLivePositions]);

  useEffect(() => {
    localStorage.setItem('marketScan_timeframe', timeframe);
    localStorage.setItem('marketScan_autoTrade', String(autoTrade));
    localStorage.setItem('marketScan_enableTredzoSMC', String(enableTredzoSMC));
    localStorage.setItem('marketScan_enableGravityHybrid', String(enableGravityHybrid));
    localStorage.setItem('marketScan_enableNKB', String(enableNKB));
    localStorage.setItem('marketScan_gravityThreshold', String(gravityThreshold));
    localStorage.setItem('marketScan_easyWickReject', String(easyWickReject));
    localStorage.setItem('marketScan_optionalSweep', String(optionalSweep));
    localStorage.setItem('marketScan_tradeAmount', String(tradeAmountUsdt));
    localStorage.setItem('marketScan_tpRoiPct', String(tpRoiPct));
    localStorage.setItem('marketScan_slRoiPct', String(slRoiPct));
    
    // Save strategy configurations to local storage
    localStorage.setItem('marketScan_tredzoTimeframe', tredzoTimeframe);
    localStorage.setItem('marketScan_tredzoTp', String(tredzoTp));
    localStorage.setItem('marketScan_tredzoSl', String(tredzoSl));

    localStorage.setItem('marketScan_gravityTimeframe', gravityTimeframe);
    localStorage.setItem('marketScan_gravityTp', String(gravityTp));
    localStorage.setItem('marketScan_gravitySl', String(gravitySl));

    localStorage.setItem('marketScan_nkbTimeframe', nkbTimeframe);
    localStorage.setItem('marketScan_nkbTp', String(nkbTp));
    localStorage.setItem('marketScan_nkbSl', String(nkbSl));
  }, [
    timeframe, autoTrade, enableTredzoSMC, enableGravityHybrid, enableNKB, 
    gravityThreshold, easyWickReject, optionalSweep, tradeAmountUsdt, tpRoiPct, slRoiPct,
    tredzoTimeframe, tredzoTp, tredzoSl,
    gravityTimeframe, gravityTp, gravitySl,
    nkbTimeframe, nkbTp, nkbSl
  ]);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const timeframeRef = useRef(timeframe);
  useEffect(() => { timeframeRef.current = timeframe; }, [timeframe]);

  const resetCountdown = useCallback(() => {
    setCountdown(AUTO_REFRESH_SECS);
    if (countdownRef.current) clearInterval(countdownRef.current);
    countdownRef.current = setInterval(() => {
      setCountdown(prev => prev <= 1 ? AUTO_REFRESH_SECS : prev - 1);
    }, 1000);
  }, []);

  useEffect(() => () => { if (countdownRef.current) clearInterval(countdownRef.current); }, []);

  const runScan = useCallback(async (tf: string, silent = false) => {
    setScanning(true);
    if (!silent) toast.info('🤖 Tredzo SMC Engine scanning Binance markets...', { icon: '⚡' });

    const { data, error } = await supabase.functions.invoke('market-scanner', {
      body: { 
        timeframe: tf, 
        auto_trade: autoTrade, 
        trade_amount_usdt: tradeAmountUsdtRef.current,
        strategies: { 
          tredzoSMC: enableTredzoSMCRef.current,
          gravityHybrid: enableGravityHybridRef.current,
          nkb: enableNKBRef.current
        },
        gravity_threshold: gravityThresholdRef.current,
        easy_wick_reject: easyWickRejectRef.current,
        optional_sweep: optionalSweepRef.current,
        tp_roi_pct: tpRoiPctRef.current,
        sl_roi_pct: slRoiPctRef.current
      },
      method: 'POST',
    });

    if (error || data?.error) {
      const msg = data?.error || error?.message || 'Scan failed';
      if (!silent) toast.error(`Scan failed: ${msg}`);
    } else {
      if (data?.gainers) setGainers(data.gainers as ExtendedScan[]);
      if (data?.losers)  setLosers(data.losers as ExtendedScan[]);
      setIsLive(data?.source?.includes('binance_live') ?? false);
      setLastScanned(new Date().toLocaleTimeString());
      const sigCount = data?.totalSignals ?? 0;
      const tradeCount = data?.tradesPlaced ?? 0;
      if (!silent) {
        if (tradeCount > 0) {
          toast.success(`🤖 ${tradeCount} Auto-Trade${tradeCount > 1 ? 's' : ''} placed!`, { duration: 6000 });
        } else if (sigCount > 0 && !autoTrade) {
          toast.success(`🎯 ${sigCount} Tredzo signal${sigCount > 1 ? 's' : ''} detected!`, { duration: 5000 });
        } else if (sigCount > 0 && autoTrade) {
          toast.warning(`⚠️ ${sigCount} Signal detected, but no trades placed.`, { duration: 5000 });
        } else {
          toast.info('No Tredzo signals yet — market not ready', { duration: 3000 });
        }
      }

      // Always show individual trade result messages (success or failure), even during background refresh
      if (autoTrade && data?.tradeResults) {
        (data.tradeResults as Array<{symbol: string; success: boolean; msg: string}>).forEach(r => {
          if (r.success) {
            toast.success(`✅ ${r.msg}`, { duration: 5000 });
          } else {
            toast.error(`❌ Auto-Trade Failed (${r.symbol}): ${r.msg}`, { duration: 7000 });
          }
        });
      }
    }
    setScanning(false);
    setLoading(false);
    
    // update historical signals list after scan
    fetchRecentSignals();
    fetchLivePositions();
  }, [autoTrade, fetchRecentSignals, fetchLivePositions]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setLoading(true);
    runScan(timeframe, true).then(() => { if (autoRefresh) resetCountdown(); });
  }, [runScan, timeframe]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!autoRefresh) {
      if (countdownRef.current) clearInterval(countdownRef.current);
      setCountdown(AUTO_REFRESH_SECS);
      return;
    }
    resetCountdown();
    const interval = setInterval(() => {
      runScan(timeframeRef.current, true).then(() => resetCountdown());
    }, AUTO_REFRESH_SECS * 1000);
    return () => clearInterval(interval);
  }, [autoRefresh, resetCountdown, runScan]);

  const handleScan = () => {
    runScan(timeframe, false).then(() => { if (autoRefresh) resetCountdown(); });
  };

  const handleSignal = (scan: ExtendedScan) => {
    toast.success(
      `Tredzo Signal: ${scan.signal_direction?.toUpperCase()} ${scan.symbol} @ $${formatPrice(scan.price)}\nScore: ${scan.tredzo_score}/100 · ${scan.tredzo_reason}`,
      { icon: scan.signal_direction === 'buy' ? '🟢' : '🔴', duration: 7000 }
    );
  };

  const displayData = activeTab === 'gainers' ? gainers : losers;

  // Count real Tredzo signals
  const tredzoSignals = [...gainers, ...losers].filter(s => s.signal_direction && s.mandatory_ok);
  const buySignals    = tredzoSignals.filter(s => s.signal_direction === 'buy');
  const sellSignals   = tredzoSignals.filter(s => s.signal_direction === 'sell');

  return (
    <AppLayout>
      <div className="p-4 md:p-6 space-y-4">

        {/* Header */}
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-bold text-foreground text-balance">Market Scanner</h1>
              {isLive && (
                <Badge variant="outline" className="gap-1 border-success/40 text-success text-[10px]">
                  <Radio className="h-2.5 w-2.5" /> LIVE
                </Badge>
              )}
              <div 
                className={cn(
                  'flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition-colors cursor-pointer',
                  enableTredzoSMC 
                    ? 'border-primary/40 text-primary bg-primary/5' 
                    : 'border-border text-muted-foreground bg-muted/20 hover:border-primary/30'
                )}
                onClick={() => {
                  const val = !enableTredzoSMC;
                  setEnableTredzoSMC(val);
                  updateSettingInDb('enable_tredzo_smc', val);
                }}
              >
                <Zap className={cn("h-2.5 w-2.5", enableTredzoSMC ? "text-primary" : "text-muted-foreground")} /> 
                Tredzo SMC
                <Switch 
                  checked={enableTredzoSMC} 
                  onCheckedChange={(val) => {
                    setEnableTredzoSMC(val);
                    updateSettingInDb('enable_tredzo_smc', val);
                  }}
                  className="scale-[0.55] origin-right ml-1 data-[state=unchecked]:bg-muted-foreground/30"
                />
              </div>
              {/* Tredzo SMC is forced to strict mode (mandatory sweep, 1.4x rejection wick) */}
              <div 
                className={cn(
                  'flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition-colors cursor-pointer',
                  enableGravityHybrid 
                    ? 'border-purple-500/40 text-purple-500 bg-purple-500/5' 
                    : 'border-border text-muted-foreground bg-muted/20 hover:border-purple-500/30'
                )}
                onClick={() => {
                  const val = !enableGravityHybrid;
                  setEnableGravityHybrid(val);
                  updateSettingInDb('enable_gravity_hybrid', val);
                }}
              >
                <Atom className={cn("h-2.5 w-2.5", enableGravityHybrid ? "text-purple-500" : "text-muted-foreground")} /> 
                Gravity Hybrid
                <Switch 
                  checked={enableGravityHybrid} 
                  onCheckedChange={(val) => {
                    setEnableGravityHybrid(val);
                    updateSettingInDb('enable_gravity_hybrid', val);
                  }}
                  className="scale-[0.55] origin-right ml-1 data-[state=unchecked]:bg-muted-foreground/30"
                />
              </div>
              {enableGravityHybrid && (
                <div className="flex items-center gap-1 rounded border border-purple-500/30 bg-purple-500/5 px-2 py-0.5">
                  <span className="text-[9px] text-purple-400 whitespace-nowrap">Threshold</span>
                  <input
                    type="number"
                    value={gravityThreshold}
                    onChange={(e) => setGravityThreshold(Math.max(0.1, Math.min(2, Number(e.target.value))))} 
                    className="w-12 bg-transparent border-none text-[11px] font-mono text-purple-300 text-center outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                    step="0.1"
                    min="0.1"
                    max="2"
                  />
                </div>
              )}
              <div 
                className={cn(
                  'flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition-colors cursor-pointer',
                  enableNKB 
                    ? 'border-cyan-500/40 text-cyan-400 bg-cyan-500/5' 
                    : 'border-border text-muted-foreground bg-muted/20 hover:border-cyan-500/30'
                )}
                onClick={() => {
                  const val = !enableNKB;
                  setEnableNKB(val);
                  updateSettingInDb('enable_nkb', val);
                }}
              >
                <SlidersHorizontal className={cn("h-2.5 w-2.5", enableNKB ? "text-cyan-400" : "text-muted-foreground")} /> 
                Neural Kernel Bands
                <Switch 
                  checked={enableNKB} 
                  onCheckedChange={(val) => {
                    setEnableNKB(val);
                    updateSettingInDb('enable_nkb', val);
                  }}
                  className="scale-[0.55] origin-right ml-1 data-[state=unchecked]:bg-muted-foreground/30"
                />
              </div>
            </div>
            <p className="text-sm text-muted-foreground">
              30s auto-scan · Top Gainers & Losers · SMC Reversal Signals
              {lastScanned && <span className="ml-2 text-muted-foreground/60">· Updated {lastScanned}</span>}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Auto-refresh toggle */}
            <button
              onClick={() => setAutoRefresh(v => !v)}
              className={cn(
                'flex items-center gap-1.5 rounded border px-2.5 h-9 text-xs font-medium transition-colors shrink-0',
                autoRefresh
                  ? 'border-success/40 bg-success/10 text-success hover:bg-success/20'
                  : 'border-border bg-muted/30 text-muted-foreground hover:text-foreground'
              )}
            >
              {autoRefresh ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              {autoRefresh ? <span className="font-mono">{countdown}s</span> : <span>Auto</span>}
            </button>

            {/* Auto-Trade toggle */}
            <div
              className={cn(
                'flex items-center gap-2 rounded border px-2.5 h-9 text-xs font-medium transition-colors cursor-pointer shrink-0',
                autoTrade
                  ? 'border-primary/50 bg-primary/10 text-primary'
                  : 'border-border bg-muted/30 text-muted-foreground hover:text-foreground hover:border-primary/30'
              )}
              onClick={() => autoTrade ? setAutoTrade(false) : setShowAutoTradeConfirm(true)}
            >
              <Bot className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Auto-Trade</span>
              <Switch
                checked={autoTrade}
                onCheckedChange={() => autoTrade ? setAutoTrade(false) : setShowAutoTradeConfirm(true)}
                className="scale-75"
              />
            </div>
            
            {/* TP/SL Config */}
            {autoTrade && (
              <div className="flex items-center gap-1 rounded border border-border bg-muted/20 px-2 h-9">
                <span className="text-[10px] text-muted-foreground">TP</span>
                <input
                  type="number"
                  value={tpRoiPct}
                  onChange={(e) => setTpRoiPct(e.target.value ? Number(e.target.value) : 0.1)} 
                  className="w-10 bg-transparent border-none text-[11px] font-mono text-success text-center outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  step="0.1"
                  min="0.1"
                />
                <span className="text-[10px] text-muted-foreground mr-1">%</span>
                <span className="text-[10px] text-muted-foreground border-l border-border/50 pl-1">SL</span>
                <input
                  type="number"
                  value={slRoiPct}
                  onChange={(e) => setSlRoiPct(e.target.value ? Number(e.target.value) : 0.1)} 
                  className="w-10 bg-transparent border-none text-[11px] font-mono text-destructive text-center outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  step="0.1"
                  min="0.1"
                />
                <span className="text-[10px] text-muted-foreground mr-1.5">%</span>
                <Button 
                  size="icon" 
                  variant="ghost" 
                  className="h-6 w-6 text-muted-foreground hover:text-primary rounded border border-border/50 shrink-0" 
                  onClick={saveTpSlToDb}
                  disabled={savingSettings}
                  title="Save TP/SL settings to database"
                >
                  {savingSettings ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                </Button>
              </div>
            )}

            <Select value={timeframe} onValueChange={setTimeframe}>
              <SelectTrigger className="h-9 w-24 border-border bg-input text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {['1m', '5m', '15m', '1h', '4h', '1d'].map(tf => (
                  <SelectItem key={tf} value={tf}>{tf}</SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button size="sm" onClick={handleScan} disabled={scanning} className="h-9 gap-2">
              {scanning ? (
                <><RefreshCw className="h-3.5 w-3.5 animate-spin" />Scanning...</>
              ) : (
                <><ScanLine className="h-3.5 w-3.5" />Scan Now</>
              )}
            </Button>
          </div>
        </div>

        {/* Scan Progress */}
        {scanning && (
          <div className="overflow-hidden rounded border border-primary/30 bg-primary/5">
            <div className="h-0.5 bg-primary" style={{ animation: 'progress 1.5s ease-in-out infinite' }} />
            <div className="flex items-center gap-2 px-4 py-2">
              <Zap className="h-3.5 w-3.5 text-primary scan-pulse" />
              <span className="text-xs text-primary">
                Tredzo SMC Engine — Fetching klines, scoring ADX · Zones · Sweeps · Rejection Candles...
              </span>
            </div>
          </div>
        )}

        {/* Strategy-Specific Configurations Card */}
        <Card className="border-border bg-card/60 backdrop-blur-sm shadow-md">
          <CardHeader className="py-3 px-4 flex flex-row items-center justify-between cursor-pointer select-none" onClick={() => setShowConfig(!showConfig)}>
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4 text-primary" />
              <CardTitle className="text-sm font-semibold">Strategy Parameters & Timeframes</CardTitle>
            </div>
            <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground hover:text-foreground">
              {showConfig ? 'Hide Settings' : 'Show Settings'}
            </Button>
          </CardHeader>
          {showConfig && (
            <CardContent className="p-4 pt-0 border-t border-border/40">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
                
                {/* Tredzo SMC Column */}
                <div className={cn("p-3 rounded border transition-colors", enableTredzoSMC ? "border-primary/20 bg-primary/5" : "border-border/30 bg-muted/10 opacity-60")}>
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-1.5">
                      <Zap className="h-3.5 w-3.5 text-primary" />
                      <span className="text-xs font-bold text-foreground">Tredzo SMC Reversal</span>
                    </div>
                    <Badge variant={enableTredzoSMC ? "default" : "outline"} className="text-[9px] px-1 py-0.25">
                      {enableTredzoSMC ? "Active" : "Inactive"}
                    </Badge>
                  </div>
                  <div className="space-y-3">
                    <div>
                      <Label className="text-[10px] text-muted-foreground block mb-1">Timeframe</Label>
                      <Select value={tredzoTimeframe} onValueChange={(val) => { setTredzoTimeframe(val); saveStrategyParamsToDb('tredzo', val, tredzoTp, tredzoSl); }}>
                        <SelectTrigger className="h-8 text-xs bg-background/50">
                          <SelectValue placeholder="Select" />
                        </SelectTrigger>
                        <SelectContent>
                          {['1m', '5m', '15m', '1h', '4h', '1d'].map(tf => (
                            <SelectItem key={tf} value={tf}>{tf}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <Label className="text-[10px] text-muted-foreground block mb-1">TP %</Label>
                        <Input 
                          type="number" 
                          step="0.1" 
                          min="0.1"
                          value={tredzoTp} 
                          onChange={(e) => setTredzoTp(Number(e.target.value))} 
                          className="h-8 text-xs font-mono bg-background/50 border-border text-success" 
                        />
                      </div>
                      <div>
                        <Label className="text-[10px] text-muted-foreground block mb-1">SL %</Label>
                        <Input 
                          type="number" 
                          step="0.1" 
                          min="0.1"
                          value={tredzoSl} 
                          onChange={(e) => setTredzoSl(Number(e.target.value))} 
                          className="h-8 text-xs font-mono bg-background/50 border-border text-destructive" 
                        />
                      </div>
                    </div>
                    <Button 
                      size="sm" 
                      onClick={() => saveStrategyParamsToDb('tredzo', tredzoTimeframe, tredzoTp, tredzoSl)}
                      className="w-full h-8 text-xs bg-primary/20 hover:bg-primary/30 text-primary border border-primary/30"
                    >
                      Save Tredzo Settings
                    </Button>
                  </div>
                </div>

                {/* Gravity Hybrid Column */}
                <div className={cn("p-3 rounded border transition-colors", enableGravityHybrid ? "border-purple-500/20 bg-purple-500/5" : "border-border/30 bg-muted/10 opacity-60")}>
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-1.5">
                      <Atom className="h-3.5 w-3.5 text-purple-400" />
                      <span className="text-xs font-bold text-foreground">Gravity Hybrid Rejection</span>
                    </div>
                    <Badge variant={enableGravityHybrid ? "secondary" : "outline"} className="text-[9px] px-1 py-0.25 bg-purple-500/20 text-purple-300">
                      {enableGravityHybrid ? "Active" : "Inactive"}
                    </Badge>
                  </div>
                  <div className="space-y-3">
                    <div>
                      <Label className="text-[10px] text-muted-foreground block mb-1">Timeframe</Label>
                      <Select value={gravityTimeframe} onValueChange={(val) => { setGravityTimeframe(val); saveStrategyParamsToDb('gravity', val, gravityTp, gravitySl); }}>
                        <SelectTrigger className="h-8 text-xs bg-background/50">
                          <SelectValue placeholder="Select" />
                        </SelectTrigger>
                        <SelectContent>
                          {['1m', '5m', '15m', '1h', '4h', '1d'].map(tf => (
                            <SelectItem key={tf} value={tf}>{tf}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <Label className="text-[10px] text-muted-foreground block mb-1">TP %</Label>
                        <Input 
                          type="number" 
                          step="0.1" 
                          min="0.1"
                          value={gravityTp} 
                          onChange={(e) => setGravityTp(Number(e.target.value))} 
                          className="h-8 text-xs font-mono bg-background/50 border-border text-success" 
                        />
                      </div>
                      <div>
                        <Label className="text-[10px] text-muted-foreground block mb-1">SL %</Label>
                        <Input 
                          type="number" 
                          step="0.1" 
                          min="0.1"
                          value={gravitySl} 
                          onChange={(e) => setGravitySl(Number(e.target.value))} 
                          className="h-8 text-xs font-mono bg-background/50 border-border text-destructive" 
                        />
                      </div>
                    </div>
                    <Button 
                      size="sm" 
                      onClick={() => saveStrategyParamsToDb('gravity', gravityTimeframe, gravityTp, gravitySl)}
                      className="w-full h-8 text-xs bg-purple-500/20 hover:bg-purple-500/30 text-purple-300 border border-purple-500/30"
                    >
                      Save Gravity Settings
                    </Button>
                  </div>
                </div>

                {/* Neural Kernel Bands Column */}
                <div className={cn("p-3 rounded border transition-colors", enableNKB ? "border-cyan-500/20 bg-cyan-500/5" : "border-border/30 bg-muted/10 opacity-60")}>
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-1.5">
                      <SlidersHorizontal className="h-3.5 w-3.5 text-cyan-400" />
                      <span className="text-xs font-bold text-foreground">Neural Kernel Bands</span>
                    </div>
                    <Badge variant={enableNKB ? "outline" : "outline"} className={cn("text-[9px] px-1 py-0.25 border-cyan-500/40", enableNKB ? "bg-cyan-500/25 text-cyan-200" : "")}>
                      {enableNKB ? "Active" : "Inactive"}
                    </Badge>
                  </div>
                  <div className="space-y-3">
                    <div>
                      <Label className="text-[10px] text-muted-foreground block mb-1">Timeframe</Label>
                      <Select value={nkbTimeframe} onValueChange={(val) => { setNkbTimeframe(val); saveStrategyParamsToDb('nkb', val, nkbTp, nkbSl); }}>
                        <SelectTrigger className="h-8 text-xs bg-background/50">
                          <SelectValue placeholder="Select" />
                        </SelectTrigger>
                        <SelectContent>
                          {['1m', '5m', '15m', '1h', '4h', '1d'].map(tf => (
                            <SelectItem key={tf} value={tf}>{tf}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <Label className="text-[10px] text-muted-foreground block mb-1">TP %</Label>
                        <Input 
                          type="number" 
                          step="0.1" 
                          min="0.1"
                          value={nkbTp} 
                          onChange={(e) => setNkbTp(Number(e.target.value))} 
                          className="h-8 text-xs font-mono bg-background/50 border-border text-success" 
                        />
                      </div>
                      <div>
                        <Label className="text-[10px] text-muted-foreground block mb-1">SL %</Label>
                        <Input 
                          type="number" 
                          step="0.1" 
                          min="0.1"
                          value={nkbSl} 
                          onChange={(e) => setNkbSl(Number(e.target.value))} 
                          className="h-8 text-xs font-mono bg-background/50 border-border text-destructive" 
                        />
                      </div>
                    </div>
                    <Button 
                      size="sm" 
                      onClick={() => saveStrategyParamsToDb('nkb', nkbTimeframe, nkbTp, nkbSl)}
                      className="w-full h-8 text-xs bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-300 border border-cyan-500/30"
                    >
                      Save NKB Settings
                    </Button>
                  </div>
                </div>

              </div>
            </CardContent>
          )}
        </Card>

        {/* Summary Cards */}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[
            { label: 'Top Gainers', value: gainers.length, color: 'text-success', bg: 'bg-success/10' },
            { label: 'Tredzo SELL', value: sellSignals.length, color: 'text-destructive', bg: 'bg-destructive/10' },
            { label: 'Top Losers',  value: losers.length, color: 'text-destructive', bg: 'bg-destructive/10' },
            { label: 'Tredzo BUY',  value: buySignals.length, color: 'text-success', bg: 'bg-success/10' },
          ].map(s => (
            <Card key={s.label} className="border-border bg-card h-full">
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground">{s.label}</p>
                <p className={cn('mt-1 text-2xl font-bold font-mono', s.color)}>
                  {loading ? <Skeleton className="h-8 w-10 bg-muted inline-block" /> : s.value}
                </p>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Active Signals Banner */}
        {tredzoSignals.length > 0 && !loading && (
          <div className="rounded border border-primary/40 bg-primary/5 px-4 py-3">
            <div className="flex items-center gap-2 mb-2">
              <Zap className="h-4 w-4 text-primary" />
              <span className="text-sm font-semibold text-primary">
                {tredzoSignals.length} Active Tredzo Signal{tredzoSignals.length > 1 ? 's' : ''} Detected!
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {tredzoSignals.map(s => (
                <div
                  key={s.id}
                  className={cn(
                    'flex items-center gap-1.5 rounded px-2 py-1 text-xs cursor-pointer transition-colors',
                    s.signal_direction === 'buy'
                      ? 'bg-success/15 text-success border border-success/30 hover:bg-success/25'
                      : 'bg-destructive/15 text-destructive border border-destructive/30 hover:bg-destructive/25'
                  )}
                  onClick={() => handleSignal(s)}
                >
                  <span className="font-mono font-semibold">{s.symbol.replace('USDT', '')}</span>
                  <span className="font-mono">{s.signal_direction?.toUpperCase()}</span>
                  <span className="opacity-70">·</span>
                  <span>{s.tredzo_score}/100</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Tab Switch */}
        <div className="flex gap-1 rounded border border-border bg-muted/30 p-0.5 w-fit">
          {(['gainers', 'losers'] as const).map(tab => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={cn(
                'flex items-center gap-1.5 rounded px-4 py-1.5 text-sm font-medium capitalize transition-colors duration-150',
                activeTab === tab
                  ? tab === 'gainers' ? 'bg-destructive text-white' : 'bg-success text-white'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {tab === 'gainers' ? <TrendingUp className="h-3.5 w-3.5" /> : <TrendingDown className="h-3.5 w-3.5" />}
              {tab === 'gainers' ? 'Top Gainers (SELL)' : 'Top Losers (BUY)'}
            </button>
          ))}
        </div>

        {/* Table */}
        <Card className="border-border bg-card">
          <CardHeader className="pb-2 pt-4 px-4">
            <CardTitle className="text-sm font-semibold text-balance flex items-center gap-2">
              {activeTab === 'gainers'
                ? '🔴 Top Gainers — Tredzo SELL Reversal Scan'
                : '🟢 Top Losers — Tredzo BUY Reversal Scan'}
              <span className="text-[10px] font-normal text-muted-foreground">
                (Score ≥ 80 + Zone + Sweep + Rejection required)
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="px-0 pb-2">
            <div className="w-full overflow-x-auto">
              <table className="w-full min-w-max">
                <thead>
                  <tr className="border-b border-border bg-muted/20">
                    {['Symbol', 'Price', '24h Change', 'Volume', 'Tredzo Score', 'SMC Filter Status', 'Signal'].map(h => (
                      <th key={h} className="whitespace-nowrap px-3 py-2 text-left text-[11px] font-medium text-muted-foreground">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    [...Array(10)].map((_, i) => (
                      <tr key={i} className="border-b border-border/40">
                        {[...Array(7)].map((_, j) => (
                          <td key={j} className="px-3 py-2.5">
                            <Skeleton className="h-4 w-full bg-muted" />
                          </td>
                        ))}
                      </tr>
                    ))
                  ) : displayData.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-10 text-center text-sm text-muted-foreground">
                        No data — click <strong>Scan Now</strong> to run Tredzo SMC analysis
                      </td>
                    </tr>
                  ) : (
                    displayData.map(scan => (
                      <ScanRow key={scan.id} scan={scan} onSignal={handleSignal} />
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        {/* Recent Signals History */}
        <Card className="border-border bg-card mt-6">
          <CardHeader className="pb-2 pt-4 px-4">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Zap className="h-4 w-4 text-primary" />
              Recent Signals History (Last 24h)
              <span className="text-[10px] font-normal text-muted-foreground">
                (Signals that were generated recently and saved)
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="px-0 pb-2">
            <div className="w-full overflow-x-auto">
              <table className="w-full min-w-max">
                <thead>
                  <tr className="border-b border-border bg-muted/20">
                    <th className="whitespace-nowrap px-3 py-2 text-left text-[11px] font-medium text-muted-foreground">Time</th>
                    <th className="whitespace-nowrap px-3 py-2 text-left text-[11px] font-medium text-muted-foreground">Symbol</th>
                    <th className="whitespace-nowrap px-3 py-2 text-left text-[11px] font-medium text-muted-foreground">Direction</th>
                    <th className="whitespace-nowrap px-3 py-2 text-left text-[11px] font-medium text-muted-foreground">Strategy</th>
                    <th className="whitespace-nowrap px-3 py-2 text-left text-[11px] font-medium text-muted-foreground">Price</th>
                    <th className="whitespace-nowrap px-3 py-2 text-left text-[11px] font-medium text-muted-foreground">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {recentSignals.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-6 text-center text-sm text-muted-foreground">
                        No recent signals recorded.
                      </td>
                    </tr>
                  ) : (
                    recentSignals.map(sig => (
                      <tr key={sig.id} className="border-b border-border/40 hover:bg-muted/10 transition-colors">
                        <td className="px-3 py-2.5 text-xs text-muted-foreground">
                          {new Date(sig.created_at).toLocaleString()}
                        </td>
                        <td className="px-3 py-2.5 text-sm font-medium font-mono text-foreground">
                          {sig.symbol}
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge variant="outline" className={cn('text-[10px]', sig.direction === 'buy' ? 'signal-buy' : 'signal-sell')}>
                            {sig.direction?.toUpperCase()}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5 text-[10px] text-muted-foreground/80 truncate max-w-[120px]">
                          {sig.reason?.includes('Gravity') ? 'Gravity Hybrid' : (sig.reason?.includes('Tredzo SMC') ? 'Tredzo SMC' : 'Tredzo Scanner')}
                        </td>
                        <td className="px-3 py-2.5 text-sm font-mono text-foreground">
                          ${formatPrice(Number(sig.entry_price))}
                        </td>
                        <td className="px-3 py-2.5 text-xs text-muted-foreground">
                          {sig.status === 'executed' ? (
                            <span className="text-success font-semibold flex items-center gap-1">
                              <CheckCircle2 className="h-3 w-3" /> Auto-Traded
                            </span>
                          ) : (
                            <span>{sig.status}</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Live Binance Positions */}
      <div className="max-w-6xl mx-auto w-full mb-8 space-y-4">
        <Card className="border-border bg-card shadow-lg">
          <CardHeader className="border-b border-border/40 pb-4">
            <CardTitle className="text-lg font-bold flex items-center gap-2">
              <Zap className="h-5 w-5 text-warning" />
              Live Binance Positions (PnL)
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-border/50 bg-muted/20 text-xs text-muted-foreground">
                    <th className="px-4 py-3 font-semibold">Symbol</th>
                    <th className="px-4 py-3 font-semibold">Size (Coins)</th>
                    <th className="px-4 py-3 font-semibold">Entry Price</th>
                    <th className="px-4 py-3 font-semibold">Mark Price</th>
                    <th className="px-4 py-3 font-semibold text-right">Unrealized PnL (USDT)</th>
                    <th className="px-4 py-3 font-semibold text-center">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {livePositions.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="text-center py-6 text-sm text-muted-foreground">
                        No active trades currently open on Binance.
                      </td>
                    </tr>
                  ) : (
                    livePositions.map((pos, idx) => {
                      const pnl = parseFloat(pos.unRealizedProfit);
                      const isProfit = pnl > 0;
                      const amt = parseFloat(pos.positionAmt);
                      const symbol = pos.symbol;
                      const isClosing = closingSymbols[symbol] === true;
                      return (
                        <tr key={idx} className="border-b border-border/40 hover:bg-muted/10 transition-colors">
                          <td className="px-4 py-3 text-sm font-bold font-mono text-foreground">
                            {pos.symbol}
                          </td>
                          <td className="px-4 py-3 text-sm text-muted-foreground font-mono">
                            {pos.positionAmt}
                          </td>
                          <td className="px-4 py-3 text-sm font-mono">
                            ${formatPrice(parseFloat(pos.entryPrice))}
                          </td>
                          <td className="px-4 py-3 text-sm font-mono">
                            ${formatPrice(parseFloat(pos.markPrice))}
                          </td>
                          <td className={cn("px-4 py-3 text-right font-mono font-bold", isProfit ? "text-success" : "text-destructive")}>
                            {isProfit ? '+' : ''}{pnl.toFixed(4)} USDT
                          </td>
                          <td className="px-4 py-3 text-center">
                            <Button
                              variant="destructive"
                              size="sm"
                              className="h-7 text-[10px] px-2.5 gap-1"
                              onClick={() => handleClosePosition(symbol, amt)}
                              disabled={isClosing}
                            >
                              {isClosing ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Close'}
                            </Button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Auto-Trade Confirmation Dialog */}
      <AlertDialog open={showAutoTradeConfirm} onOpenChange={setShowAutoTradeConfirm}>
        <AlertDialogContent className="border-border bg-card max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-warning">
              <Bot className="h-5 w-5" />
              Enable Auto-Trade?
            </AlertDialogTitle>
            <AlertDialogDescription className="space-y-2 text-left">
              <p className="text-sm text-foreground font-medium">
                Tredzo SMC Engine will automatically place real trades on your Binance account every 30 seconds when a valid signal is detected.
              </p>
              <ul className="text-xs text-muted-foreground space-y-1 mt-2 list-disc list-inside">
                <li>Requires Binance API keys in Settings</li>
                <li>Only trades when Score ≥ 80 + Zone + Sweep + Rejection</li>
                <li>Dynamic SL at Zone ± 0.5 ATR, TP1 at 1R, TP2 at 2R</li>
                <li>Won't duplicate — 1 open trade per coin at a time</li>
              </ul>
              
              <div className="pt-4 pb-2">
                <Label className="text-sm font-semibold text-foreground mb-2 block">Trade Amount (USDT)</Label>
                <div className="flex items-center gap-2">
                  <Input 
                    type="number" 
                    value={tradeAmountUsdt} 
                    onChange={(e) => setTradeAmountUsdt(Number(e.target.value))}
                    className="w-32 bg-input border-border font-mono text-lg"
                    min="1"
                    step="1"
                  />
                  <span className="text-sm text-muted-foreground">USDT per trade</span>
                </div>
              </div>

              <p className="text-xs text-warning mt-2 font-medium">
                ⚠️ Real money will be used. Bot will use {tradeAmountUsdt} USDT per signal.
              </p>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="border-border">Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-primary text-primary-foreground gap-2"
              onClick={() => { setAutoTrade(true); setShowAutoTradeConfirm(false); toast.success('🤖 Auto-Trade enabled! Bot will trade on next signal.', { duration: 5000 }); }}
            >
              <Bot className="h-4 w-4" />
              Enable Auto-Trade
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppLayout>
  );
}
