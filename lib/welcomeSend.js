import { parseOrder } from './welcome';

// Sends the welcome template through 11za (the same way the login OTP is sent).
// Needs on the server: WHATSAPP_TOKEN, ORIGIN_WEBSITE (already there for the OTP), WELCOME_TEMPLATE_NAME, and optionally
// WELCOME_TEMPLATE_LANGUAGE (default en) and WELCOME_VALUE_ORDER (default session,name,session,number).
export const welcomeConfigured = () => !!(process.env.WELCOME_TEMPLATE_NAME && process.env.WHATSAPP_TOKEN);
export const welcomeOrder = () => parseOrder(process.env.WELCOME_VALUE_ORDER);

export async function sendWelcomeTemplate({ phone, name, values }) {
    if (!welcomeConfigured()) return { ok: false, error: 'The welcome message is not set up on the server (WELCOME_TEMPLATE_NAME is missing).' };
    try {
        const res = await fetch('https://api.11za.in/apis/template/sendTemplate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                authToken: process.env.WHATSAPP_TOKEN,
                name: name || 'Member',
                sendto: phone,
                originWebsite: process.env.ORIGIN_WEBSITE,
                templateName: process.env.WELCOME_TEMPLATE_NAME,
                language: process.env.WELCOME_TEMPLATE_LANGUAGE || 'en',
                data: values,
            }),
        });
        let body = null;
        try { body = await res.json(); } catch { /* not json */ }
        const failed = !res.ok || (body && (body.success === false || /fail|error/i.test(String(body.status || ''))));
        if (failed) {
            console.error('11za welcome send failed:', res.status, JSON.stringify(body));
            // show what 11za really answered, so the reason can be read on the screen (and in the member's welcome error)
            const said = body ? (body.message || body.msg || body.error || body.errorMessage || JSON.stringify(body)) : `HTTP ${res.status}`;
            const text = typeof said === 'string' ? said : JSON.stringify(said);
            return { ok: false, error: `WhatsApp did not accept the message. 11za said: ${text}`.slice(0, 300) };
        }
        return { ok: true };
    } catch (e) {
        console.error('11za welcome send error:', e.message);
        return { ok: false, error: 'Could not reach the WhatsApp service' };
    }
}
