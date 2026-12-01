// The welcome message: who gets it, how the name is written, and which value goes into which slot of the 11za template.
// Used by the server (to decide before sending) and by the pages (to show the button only when it can work).
import { normalizeIndianPhone } from './phone';
import { fmtDate } from './format';

export const DEFAULT_ORDER = 'session,name,session,number'; // the 4 slots of the template, in the order of its message
const TOKENS = ['session', 'name', 'number'];

// PRAKHAR -> Prakhar
export const titleCase = (s) => String(s || '').trim().toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

// "Prakhar ji Talesara" (first name + ji + surname, as in the message that was sent before)
export function welcomeName(m) {
    const first = titleCase(m && m.first_name);
    const last = titleCase(m && m.last_name);
    if (!first) return '';
    return last ? `${first} ji ${last}` : `${first} ji`;
}

// "session,name,session,number" -> ['session','name','session','number']. Anything wrong falls back to the default.
export function parseOrder(str) {
    const t = String(str || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    return t.length >= 1 && t.every((x) => TOKENS.includes(x)) ? t : DEFAULT_ORDER.split(',');
}
export function welcomeValues(order, { session, name, number }) {
    const pool = { session, name, number };
    return parseOrder(order).map((k) => String(pool[k]));
}

// 2026-27: two years in a row
export function sessionProblem(s) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(s || '').trim());
    if (!m) return 'Session must look like 2026-27';
    return (Number(m[1]) + 1) % 100 === Number(m[2]) ? '' : 'Session must be two years in a row, like 2026-27';
}

// Can this member be sent the welcome message right now? { ok, code, reason }
// cfg = { session, from }: "from" is the date after which added members get it (the old members never do)
export function welcomeCheck(member, cfg) {
    const no = (code, reason) => ({ ok: false, code, reason });
    if (!member) return no('member', 'Member not found');
    if (!('welcome_sent_at' in member)) return no('sql', 'One database step is pending: run supabase/welcome-message.sql in Supabase.');
    if (!cfg || !cfg.from) return no('settings', 'Set the welcome start date in Settings first.');
    if (!cfg.session || sessionProblem(cfg.session)) return no('settings', 'Set the session (like 2026-27) in Settings first.');
    if (member.deleted_at) return no('deleted', 'This member is deleted.');
    if (member.welcome_status === 'sent' && member.welcome_sent_at) return { ok: false, code: 'sent', reason: `Welcome message was already sent on ${fmtDate(member.welcome_sent_at)}.` };
    if (member.status !== 'approved') return no('status', 'Approve the member first.');
    if (!welcomeName(member)) return no('name', 'The first name is missing.');
    if (!/^\d{1,6}$/.test(String(member.membership_no || '').trim())) return no('number', 'Add the membership number first.');
    if (!normalizeIndianPhone(member.whatsapp_number)) return no('mobile', 'The mobile number is not valid.');
    const added = String(member.created_at || '').slice(0, 10);
    if (!added || added < cfg.from) return no('old', `This member was added before ${fmtDate(cfg.from)}, so no welcome message is sent.`);
    return { ok: true, code: 'ok', reason: '' };
}
