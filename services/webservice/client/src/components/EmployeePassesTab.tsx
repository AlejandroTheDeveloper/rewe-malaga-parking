import { useMemo, useState } from 'react';
import { ArrowLeftRight, Search } from 'lucide-react';
import type { EmployeePass } from '../types/parking';
import { formatDateTime } from '../utils/format';

interface EmployeePassesTabProps {
  passes: EmployeePass[];
  busyPassId: string | null;
  onTogglePresence: (id: string) => Promise<void>;
}

export function EmployeePassesTab({
  passes,
  busyPassId,
  onTogglePresence,
}: EmployeePassesTabProps) {
  const [query, setQuery] = useState('');
  const [filterPresence, setFilterPresence] = useState<'all' | 'Presente' | 'Indefinido'>('all');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return passes.filter((pass) => {
      if (filterPresence !== 'all' && pass.estadoPresencia !== filterPresence) {
        return false;
      }
      if (!q) return true;
      return (
        pass.nombre.toLowerCase().includes(q) ||
        pass.tipoDePase.toLowerCase().includes(q) ||
        (pass.numeroPlaza && pass.numeroPlaza.toLowerCase().includes(q)) ||
        pass.matriculas.some((m) => m.toLowerCase().includes(q))
      );
    });
  }, [passes, query, filterPresence]);

  const presentCount = passes.filter((p) => p.estadoPresencia === 'Presente').length;

  return (
    <div className="space-y-4">
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-col gap-4 border-b border-slate-100 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Employee Passes (Pases)
            </h2>
            <p className="text-xs text-slate-500">
              {passes.length} active passes ·{' '}
              <span className="font-semibold text-emerald-700">{presentCount} Presente</span> ·{' '}
              {passes.length - presentCount} Indefinido
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search name, plate, spot…"
                className="w-full rounded-xl border border-slate-300 bg-white py-1.5 pl-9 pr-3 text-sm text-rewe-midnight placeholder:text-slate-400 focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20 sm:w-64"
              />
            </div>

            <div className="inline-flex rounded-full border border-slate-200 bg-rewe-surface p-0.5 text-xs font-semibold">
              {(['all', 'Presente', 'Indefinido'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  onClick={() => setFilterPresence(option)}
                  className={`rounded-full px-3 py-1 transition ${
                    filterPresence === option
                      ? 'bg-rewe-navy text-white shadow-sm'
                      : 'text-slate-600 hover:text-rewe-navy'
                  }`}
                >
                  {option === 'all' ? 'All' : option}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-6 py-3">Nombre</th>
                <th className="px-6 py-3">Tipo de Pase</th>
                <th className="px-6 py-3">Estado Presencia</th>
                <th className="px-6 py-3">Último Movimiento</th>
                <th className="px-6 py-3">Matrícula(s)</th>
                <th className="px-6 py-3 text-right">Simulator</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-10 text-center text-sm text-slate-500">
                    No employee passes match &ldquo;{query}&rdquo;.
                  </td>
                </tr>
              ) : (
                filtered.map((pass) => {
                  const isPresent = pass.estadoPresencia === 'Presente';
                  return (
                    <tr key={pass.id} className="hover:bg-slate-50/70">
                      <td className="px-6 py-3.5">
                        <div className="font-medium text-slate-900">{pass.nombre}</div>
                        <div className="text-xs text-slate-400">
                          {pass.numeroPlaza ? `Spot ${pass.numeroPlaza}` : 'Unassigned spot'}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-6 py-3.5 text-xs text-slate-600">
                        <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 font-medium text-slate-700">
                          {pass.tipoDePase}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-6 py-3.5">
                        {isPresent ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                            Presente
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                            <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
                            Indefinido
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-6 py-3.5 tabular-nums text-xs text-slate-600">
                        {formatDateTime(pass.ultimoMovimiento)}
                      </td>
                      <td className="px-6 py-3.5">
                        <div className="flex flex-wrap gap-1.5">
                          {pass.matriculas.map((plate) => (
                            <span key={plate} className="plate-chip px-2 py-0.5">
                              {plate}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-6 py-3.5 text-right">
                        <button
                          type="button"
                          disabled={busyPassId === pass.id}
                          onClick={() => onTogglePresence(pass.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                        >
                          <ArrowLeftRight className="h-3.5 w-3.5" />
                          {isPresent ? 'Set Out' : 'Set In'}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
