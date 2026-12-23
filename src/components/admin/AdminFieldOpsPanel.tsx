import React, { useMemo, useState } from 'react';
import type { Distributor, FieldAgent, FieldCollection, UserProfile } from '../../types/domain';
import { updateFieldAgentStatus } from '../../services/firestoreService';
import { FieldCollectionsPanel } from '../distributor/FieldCollectionsPanel';

interface Props {
  distributors: Distributor[];
  agents: FieldAgent[];
  collections: FieldCollection[];
  actor: UserProfile;
}

export function AdminFieldOpsPanel({ distributors, agents, collections, actor }: Props) {
  const [distFilter, setDistFilter] = useState('ALL');
  const [subTab, setSubTab] = useState<'collections' | 'agents'>('collections');
  const [notice, setNotice] = useState<string | null>(null);

  const filteredAgents = useMemo(
    () => (distFilter === 'ALL' ? agents : agents.filter((a) => a.distributor_id === distFilter)),
    [agents, distFilter],
  );
  const filteredCollections = useMemo(
    () =>
      distFilter === 'ALL'
        ? collections
        : collections.filter((c) => c.distributor_id === distFilter),
    [collections, distFilter],
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setSubTab('collections')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-lg ${
              subTab === 'collections'
                ? 'bg-navy-900 text-white'
                : 'bg-white border border-slate-200 text-slate-700'
            }`}
          >
            All Field Collections ({filteredCollections.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('agents')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-lg ${
              subTab === 'agents'
                ? 'bg-navy-900 text-white'
                : 'bg-white border border-slate-200 text-slate-700'
            }`}
          >
            All Field Agents ({filteredAgents.length})
          </button>
        </div>

        <select
          value={distFilter}
          onChange={(e) => setDistFilter(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
        >
          <option value="ALL">All Distributors</option>
          {distributors.map((d) => (
            <option key={d.distributor_id} value={d.distributor_id}>
              {d.name}
            </option>
          ))}
        </select>
      </div>

      {notice && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
          {notice}
        </div>
      )}

      {subTab === 'collections' ? (
        <FieldCollectionsPanel collections={filteredCollections} showDistributorColumn />
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">Agent</th>
                  <th className="px-4 py-3">Distributor</th>
                  <th className="px-4 py-3">Mobile</th>
                  <th className="px-4 py-3">Areas</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredAgents.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                      No field agents registered.
                    </td>
                  </tr>
                ) : (
                  filteredAgents.map((a) => (
                    <tr key={a.agent_id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{a.name}</div>
                        <div className="text-[11px] text-slate-500">{a.email}</div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {a.distributor_name || a.distributor_id}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700">{a.mobile}</td>
                      <td className="px-4 py-3 text-slate-600">
                        {a.assigned_areas?.join(', ') || '—'}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded border font-semibold text-[11px] ${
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
                          onClick={async () => {
                            const next = a.status === 'active' ? 'suspended' : 'active';
                            await updateFieldAgentStatus(a.agent_id, next, actor);
                            setNotice(`Agent ${a.name} set to ${next}.`);
                          }}
                          className="px-2.5 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded hover:bg-slate-100"
                        >
                          {a.status === 'active' ? 'Suspend' : 'Restore'}
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
