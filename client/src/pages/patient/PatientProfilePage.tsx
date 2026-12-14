import React, { useState } from 'react';
import { User, ShieldCheck, Lock, AlertCircle, CheckCircle } from 'lucide-react';
import { requestJson } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';

export const PatientProfilePage: React.FC = () => {
  const { user, refreshUser } = useAuth();
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleSave = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setSaving(true);
    setSuccessMsg(null);
    setError(null);
    try {
      await requestJson('/api/auth/me/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: values.get('name'), phone: values.get('phone'), dob: values.get('dob') }),
      });
      await refreshUser();
      setSuccessMsg('Profile information updated successfully.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update your profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
      <div>
        <h1 className="text-3xl font-semibold text-slate-900 tracking-tight">Profile & Security</h1>
        <p className="text-sm text-slate-600">Manage your patient identity, account security, and active telemedicine consent.</p>
      </div>

      {successMsg && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
          <CheckCircle className="w-4 h-4 text-emerald-600" />
          <span>{successMsg}</span>
        </div>
      )}

      {error && (
        <div role="alert" className="flex gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
          <AlertCircle className="h-4 w-4" /> {error}
        </div>
      )}

      {/* Identity Card */}
      <div className="p-6 sm:p-8 rounded-xl bg-white border border-slate-200 shadow-sm space-y-6">
        <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
          <User className="w-5 h-5 text-teal-600" />
          <span>Personal Information</span>
        </h3>

        <form onSubmit={handleSave} className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div className="space-y-1">
            <label htmlFor="patient-name" className="font-semibold text-slate-700 block">Full Name</label>
            <input
              type="text"
              name="name"
              id="patient-name"
              required
              maxLength={120}
              defaultValue={user?.name}
              className="w-full p-2.5 rounded-xl border border-slate-200 text-xs"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="patient-email" className="font-semibold text-slate-700 block">Email Address (Read-only)</label>
            <input
              type="email"
              id="patient-email"
              disabled
              defaultValue={user?.email}
              className="w-full p-2.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-500 text-xs cursor-not-allowed"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="patient-phone" className="font-semibold text-slate-700 block">Phone Number</label>
            <input
              type="tel"
              name="phone"
              id="patient-phone"
              maxLength={32}
              defaultValue={user?.phone ?? ''}
              className="w-full p-2.5 rounded-xl border border-slate-200 text-xs"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="patient-dob" className="font-semibold text-slate-700 block">Date of Birth</label>
            <input
              type="date"
              name="dob"
              id="patient-dob"
              defaultValue={user?.patientProfile?.dob ?? ''}
              className="w-full p-2.5 rounded-xl border border-slate-200 text-xs"
            />
          </div>

          <div className="sm:col-span-2 flex justify-end pt-2">
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-semibold text-xs transition-all shadow-sm"
            >
              {saving ? 'Saving…' : 'Update Profile Details'}
            </button>
          </div>
        </form>
      </div>

      {/* Account Security & Sessions */}
      <div className="p-6 sm:p-8 rounded-xl bg-white border border-slate-200 shadow-sm space-y-6">
        <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
          <Lock className="w-5 h-5 text-teal-600" />
          <span>Security & Sessions</span>
        </h3>

        <div className="space-y-4 text-xs">
          <div className="p-4 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-between">
            <div>
              <span className="font-bold text-slate-800 block">Active Device Session</span>
              <span className="text-slate-500">This browser is signed in.</span>
            </div>
            <span className="text-teal-700 font-bold">This Device</span>
          </div>
        </div>
      </div>

      {/* Consent & Data Policy */}
      <div className="p-6 sm:p-8 rounded-xl bg-white border border-slate-200 shadow-sm space-y-3">
        <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-teal-600" />
          <span>Telemedicine Consent & Data Sovereignty</span>
        </h3>
        <p className="text-xs text-slate-600 leading-relaxed">
          You can view and manage uploaded documents from Medical Records. Shared documents are available to verified doctors involved in your care.
        </p>
      </div>

    </div>
  );
};
