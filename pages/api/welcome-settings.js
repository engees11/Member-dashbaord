import { supabase } from '../../lib/supabase';
import { requireUser, isAdmin } from '../../lib/auth';
import { getWelcomeSettings } from '../../lib/welcomeSettings';
import { welcomeConfigured, welcomeOrder } from '../../lib/welcomeSend';
import { sessionProblem } from '../../lib/welcome';
import { refFromIso } from '../../lib/retired';

// GET  -> { session, from, templateReady }  (anyone logged in)
// POST { session, from } (admin only) -> saves them. "from" can be empty: then every member can get the welcome message.
export default async function handler(req, res) {
    const user = await requireUser(req);
    if (!user) return res.status(401).json({ success: false, message: 'Unauthorized' });

    if (req.method === 'GET') {
        const cur = await getWelcomeSettings();
        return res.json({ success: true, session: cur.session, from: cur.from, templateReady: welcomeConfigured(), order: welcomeOrder(), needsSetup: cur.missingTable });
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed' });
    if (!isAdmin(user)) return res.status(403).json({ success: false, message: 'Only the admin can change the welcome settings' });

    const body = req.body || {};
    const session = String(body.session || '').trim();
    const from = String(body.from || '').trim();
    const problem = sessionProblem(session);
    if (problem) return res.status(400).json({ success: false, message: problem });
    if (from && (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !refFromIso(from))) return res.status(400).json({ success: false, message: 'Enter a real start date, or leave it empty' });

    const cur = await getWelcomeSettings();
    if (cur.missingTable) return res.status(500).json({ success: false, message: 'Run supabase/app-settings.sql once in Supabase, then try again.' });
    const now = new Date().toISOString();
    const rows = [{ key: 'welcome_session', value: session }, { key: 'welcome_from', value: from }].map((r) => ({ ...r, updated_by: user.name || null, updated_at: now }));
    const { error } = await supabase.from('app_settings').upsert(rows, { onConflict: 'key' });
    if (error) return res.status(500).json({ success: false, message: error.message });
    return res.json({ success: true, saved: true, session, from });
}
