import React, { useMemo, useState } from 'react';
import { MapPin, UserPlus } from 'lucide-react';
import type { FieldAgent, FieldCollection, UserProfile } from '../../types/domain';
import { createFieldAgentOnBackend } from '../../services/apiClient';
import { updateFieldAgentStatus } from '../../services/firestoreService';

interface Props {
  agents: FieldAgent[];
  collections: FieldCollection[];
  actor: UserProfile;
}

export function FieldAgentsPanel({ agents, collections, actor }: Props) {
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [areas, setAreas] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const statsByAgent = useMemo(() => {
    const map = new Map<string, { verified: number; pending: number; count: number }>();
    for (const c of collections) {
      const s = map.get(c.agent_id) || { verified: 0, pending: 0, count: 0 };
      s.count++;
      if (c.status === 'VERIFIED') s.verified += Number(c.amount) || 0;
      if (c.status === 'PENDING_RECONCILIATION') s.pending += Number(c.amount) || 0;
      map.set(c.agent_id, s);
    }
    return map;
  }, [collections]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setCreating(true);
    try {
      await createFieldAgentOnBackend({
        name: name.trim(),
        mobile: mobile.trim(),
        email: email.trim().toLowerCase(),
        assigned_areas: areas
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      });
      setNotice(
        `Field agent ${name.trim()} added! They can now sign in at /field-agent/login using ${email.trim().toLowerCase()}.`,
      );
      setName('');
      setMobile('');
      setEmail('');
      setAreas('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create field agent.');
    } finally {
      setCreating(false);
    }
  };

  const handleToggle = async (agent: FieldAgent) => {
    setError(null);
    setNotice(null);
    const nextStatus = agent.status === 'active' ? 'suspended' : 'active';
    try {
      await updateFieldAgentStatus(agent.agent_id, nextStatus, actor);
      setNotice(`Updated ${agent.name} to ${nextStatus}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update agent status.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-slate-900">Field Agent Management</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Create and manage collection agents assigned strictly to your distributor account. Agents
          sign in at <span className="font-mono font-semibold text-slate-700">/field-agent/login</span>.
        </p>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
          {notice}
        </div>
      )}

      {/* Create Agent Form */}
      <form
        onSubmit={handleCreate}
        className="bg-white border border-slate-200 rounded-xl p-5 grid sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end"
      >
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Agent Name</label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ravi Kumar"
            required
            className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Mobile Number</label>
          <input
            type="tel"
            value={mobile}
            onChange={(e) => setMobile(e.target.value)}
            placeholder="9876543210"
            required
            className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Login Email</label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="ravi@distributor.com"
            required
            className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            Areas / Territory (comma-separated)
          </label>
          <input
            type="text"
            value={areas}
            onChange={(e) => setAreas(e.target.value)}
            placeholder="Indore East, Vijay Nagar"
            className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
          />
        </div>
        <button
          type="submit"
          disabled={creating}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-navy-900 rounded-lg hover:bg-navy-800 disabled:opacity-50"
        >
          <UserPlus className="w-3.5 h-3.5" />
          {creating ? 'Adding...' : 'Add Field Agent'}
        </button>
      </form>

      {/* Agents Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Agent</th>
                <th className="px-4 py-3">Mobile</th>
                <th className="px-4 py-3">Assigned Areas</th>
                <th className="px-4 py-3 text-right">Verified Collections</th>
                <th className="px-4 py-3 text-right">Pending</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {agents.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                    No field agents created yet.
                  </td>
                </tr>
              ) : (
                agents.map((a) => {
                  const s = statsByAgent.get(a.agent_id) || { verified: 0, pending: 0, count: 0 };
                  return (
                    <tr key={a.agent_id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{a.name}</div>
                        <div className="text-[11px] text-slate-500">{a.email}</div>
                      </td>
                      <td className="px-4 py-3 text-slate-700 font-mono">{a.mobile}</td>
                      <td className="px-4 py-3 text-slate-600">
                        {a.assigned_areas?.length ? (
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="w-3 h-3 text-slate-400" />
                            {a.assigned_areas.join(', ')}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold text-emerald-700 tabular-nums">
                        ₹{s.verified.toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold text-amber-700 tabular-nums">
                        ₹{s.pending.toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md border font-semibold text-[11px] ${
                            a.status === 'active'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : 'bg-red-50 text-red-800 border-red-200'
                          }`}
                        >
                          {a.status}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => handleToggle(a)}
                          className="px-2.5 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded-md hover:bg-slate-100"
                        >
                          {a.status === 'active' ? 'Deactivate' : 'Activate'}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
