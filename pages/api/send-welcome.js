import { supabase } from '../../lib/supabase';
import { requireUser, isAdmin } from '../../lib/auth';
import { logActivity, memberLabel } from '../../lib/activity';
import { normalizeIndianPhone } from '../../lib/phone';
import { welcomeCheck, welcomeName, welcomeValues } from '../../lib/welcome';
import { getWelcomeSettings } from '../../lib/welcomeSettings';
import { sendWelcomeTemplate, welcomeConfigured, welcomeOrder } from '../../lib/welcomeSend';

const ATTEMPT_MINUTES = 3; // a "sending" mark older than this is a send that died, it can be tried again

// POST { id, resend? }            -> sends the welcome message to that member (after all the checks) and remembers it
// POST { test: true }  (admin)   -> sends a TEST message to the number of whoever is logged in: every slot of the template gets
//                                    TEST-1, TEST-2, ... so you can see which slot is which. No member is touched.
export default async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed' });
    const user = await requireUser(req);
    if (!user) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const { id, resend, test } = req.body || {};

    if (!welcomeConfigured()) return res.status(500).json({ success: false, code: 'not_configured', message: 'The welcome message is not set up on the server yet (WELCOME_TEMPLATE_NAME in Vercel).' });

    // ---- test message
    if (test) {
        if (!isAdmin(user)) return res.status(403).json({ success: false, message: 'Only the admin can send a test' });
        const mine = normalizeIndianPhone(user.phone || (user.main ? process.env.ADMIN_PHONE : ''));
        if (!mine) return res.status(400).json({ success: false, message: 'Your own mobile number is not saved, so the test has nowhere to go.' });
        const values = welcomeOrder().map((_, i) => `TEST-${i + 1}`);
        const r = await sendWelcomeTemplate({ phone: mine, name: user.name, values });
        if (!r.ok) return res.status(502).json({ success: false, message: r.error });
        return res.json({ success: true, tested: true, to: mine, values });
    }

    // ---- a member
    if (id === undefined || id === null || id === '') return res.status(400).json({ success: false, message: 'id is required' });
    const { data: member } = await supabase.from('members').select('*').eq('id', id).maybeSingle();
    const cfg = await getWelcomeSettings();
    const check = welcomeCheck(member, cfg);
    // a re-send is allowed for a member who already got it, every other rule still stands
    const blocked = !check.ok && !(check.code === 'sent' && resend === true);
    if (blocked) return res.status(check.code === 'member' ? 404 : 400).json({ success: false, code: check.code, message: check.reason });

    // another person is sending it right now
    const nowMs = Date.now();
    if (member.welcome_status === 'sending' && member.welcome_attempt_at && nowMs - new Date(member.welcome_attempt_at).getTime() < ATTEMPT_MINUTES * 60 * 1000) {
        return res.status(409).json({ success: false, code: 'busy', message: 'The welcome message is being sent right now.' });
    }

    // take the member for ourselves (only one request can win this)
    const nowIso = new Date(nowMs).toISOString();
    let claim = supabase.from('members').update({ welcome_status: 'sending', welcome_attempt_at: nowIso }).eq('id', member.id);
    claim = member.welcome_status == null ? claim.is('welcome_status', null) : claim.eq('welcome_status', member.welcome_status);
    if (resend !== true) claim = claim.is('welcome_sent_at', null);
    const { data: won, error: claimError } = await claim.select('id');
    if (claimError) return res.status(500).json({ success: false, message: claimError.message });
    if (!won || !won.length) return res.status(409).json({ success: false, code: 'busy', message: 'The welcome message was just sent or is being sent by someone else.' });

    const phone = normalizeIndianPhone(member.whatsapp_number);
    const values = welcomeValues(process.env.WELCOME_VALUE_ORDER, { session: cfg.session, name: welcomeName(member), number: String(member.membership_no).trim() });
    const sent = await sendWelcomeTemplate({ phone, name: welcomeName(member), values });

    if (!sent.ok) {
        await supabase.from('members').update({ welcome_status: member.welcome_status === 'sent' ? 'sent' : 'failed', welcome_error: sent.error }).eq('id', member.id);
        await logActivity(user, 'welcome_failed', { memberId: member.id, memberLabel: memberLabel(member), note: sent.error });
        return res.status(502).json({ success: false, code: 'send_failed', message: sent.error });
    }
    await supabase.from('members').update({ welcome_status: 'sent', welcome_sent_at: nowIso, welcome_sent_by: user.name || null, welcome_error: null }).eq('id', member.id);
    await logActivity(user, 'welcome_sent', { memberId: member.id, memberLabel: memberLabel(member), note: resend === true ? 'sent again' : null });
    return res.json({ success: true, sentAt: nowIso, sentBy: user.name || null });
}
