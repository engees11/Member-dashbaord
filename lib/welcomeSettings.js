import { supabase } from './supabase';

// the saved welcome settings: the session text (2026-27) and the date after which added members get the welcome message
export async function getWelcomeSettings() {
    const { data, error } = await supabase.from('app_settings').select('key, value').in('key', ['welcome_session', 'welcome_from']);
    if (error) return { session: process.env.WELCOME_SESSION || '2026-27', from: null, missingTable: true };
    const v = (k) => ((data || []).find((r) => r.key === k) || {}).value || null;
    const from = v('welcome_from');
    return { session: v('welcome_session') || process.env.WELCOME_SESSION || '2026-27', from: /^\d{4}-\d{2}-\d{2}$/.test(from || '') ? from : null, missingTable: false };
}
