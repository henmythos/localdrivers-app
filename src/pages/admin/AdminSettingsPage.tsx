import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Database, Cloud, ShieldCheck, RefreshCw } from 'lucide-react';
import { apiClient } from '../../services/apiClient';

interface HealthSummary {
  status?: string;
  database?: { status?: string; latencyMs?: number; driverCount?: number; urlConfigured?: boolean; tokenConfigured?: boolean };
  storage?: { status?: string };
  environment?: { platform?: string };
}

export const AdminSettingsPage: React.FC = () => {
  const navigate = useNavigate();
  const [health, setHealth] = useState<HealthSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadHealth = async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const res = await apiClient.get<HealthSummary>('/api/health');
      if (res.success && res.data) {
        setHealth(res.data);
      } else {
        setLoadError(res.error || 'Could not retrieve live server health status.');
      }
    } catch {
      setLoadError('Unable to reach server health diagnostics.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadHealth();
  }, []);

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 pb-24 md:pb-12">
      <button
        onClick={() => navigate('/admin/dashboard')}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-slate-900 mb-4 transition-colors"
      >
        <ArrowLeft className="w-4 h-4" />
        Back to Admin Dashboard
      </button>

      {loadError && (
        <div className="mb-4 p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs font-bold text-red-700">
          {loadError}
        </div>
      )}

      <div className="flex items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black text-slate-900">Platform System Status</h1>
          <p className="text-xs text-slate-500 mt-1">Live database, storage, and security health diagnostics</p>
        </div>
        <button
          onClick={loadHealth}
          disabled={isLoading}
          className="px-3.5 py-2 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-brand-600 ${isLoading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      <div className="space-y-4">
        <div className="bg-white rounded-2xl p-5 border border-slate-200">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-3">
              <Database className="w-5 h-5 text-brand-600" />
              <div>
                <h3 className="font-bold text-slate-900 text-sm">Primary Database (Turso / libSQL)</h3>
                <p className="text-xs text-slate-500">Server-side connection &amp; query latency</p>
              </div>
            </div>
            <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${health?.database?.status === 'CONNECTED' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}`}>
              {health?.database?.status || (isLoading ? 'Checking...' : 'Unavailable')}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs pt-2 border-t border-slate-100">
            <div>
              <span className="text-slate-400 block text-[10px] font-bold uppercase">DB Latency</span>
              <span className="font-mono font-bold text-slate-800">{health?.database?.latencyMs != null ? `${health.database.latencyMs} ms` : '—'}</span>
            </div>
            <div>
              <span className="text-slate-400 block text-[10px] font-bold uppercase">Driver Records</span>
              <span className="font-mono font-bold text-slate-800">{health?.database?.driverCount ?? '—'}</span>
            </div>
            <div>
              <span className="text-slate-400 block text-[10px] font-bold uppercase">Credentials</span>
              <span className="font-semibold text-slate-800">{health?.database?.urlConfigured && health?.database?.tokenConfigured ? 'Configured via Env' : 'Local / Check Env'}</span>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-2xl p-5 border border-slate-200">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-3">
              <Cloud className="w-5 h-5 text-brand-600" />
              <div>
                <h3 className="font-bold text-slate-900 text-sm">Document Object Storage</h3>
                <p className="text-xs text-slate-500">Authenticated KYC upload pipeline</p>
              </div>
            </div>
            <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
              {health?.storage?.status || (isLoading ? 'Checking...' : 'Unknown')}
            </span>
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-600 pt-2 border-t border-slate-100">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>Runtime infrastructure endpoints, buckets, and access keys remain server-side only.</span>
          </div>
        </div>
      </div>
    </div>
  );
};
