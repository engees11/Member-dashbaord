import { supabase } from '../../lib/supabase';
import { requireUser } from '../../lib/auth';

const BUCKET = 'member-forms'; // PRIVATE bucket: the scans have Aadhaar and address on them
const LINK_SECONDS = 120;
// only the paths made by scripts/formview are ever opened
const PATH_RE = /^forms\/91\d{10}(_\d)?\.jpg$/;

// GET /api/form-link?id=<member id>  -> { success, url }  : a 2-minute link to the member's scanned paper form (login needed)
export default async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET') return res.status(405).json({ success: false, message: 'Method not allowed' });
    if (!(await requireUser(req))) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const id = String(req.query.id || '').trim();
    if (!id) return res.status(400).json({ success: false, message: 'Member id is required' });

    // select('*') so this keeps working before the form_url column exists
    const { data, error } = await supabase.from('members').select('*').eq('id', id).maybeSingle();
    if (error) {
        console.error('[form-link] member lookup failed:', error.code || 'unknown');
        return res.status(500).json({ success: false, message: 'Could not open the form. Please try again.' });
    }
    if (!data || data.deleted_at) return res.status(404).json({ success: false, message: 'Member not found' });
    if (!data.form_url) return res.status(404).json({ success: false, message: 'Form not uploaded for this member' });
    if (!PATH_RE.test(data.form_url)) return res.status(404).json({ success: false, message: 'The saved form path is not valid' });

    const { data: signed, error: signError } = await supabase.storage.from(BUCKET).createSignedUrl(data.form_url, LINK_SECONDS);
    if (signError || !signed) {
        console.error('[form-link] signing failed:', (signError && signError.statusCode) || 'unknown');
        return res.status(500).json({ success: false, message: 'The form file could not be opened' });
    }
    return res.json({ success: true, url: signed.signedUrl });
}
