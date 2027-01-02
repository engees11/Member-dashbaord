// Compresses the scanned paper forms and uploads them to the PRIVATE bucket "member-forms".
//
//   Dry run (default, uploads nothing):   node scripts/formview/upload-forms.mjs --scans "D:/TYP DATA" --map "<mapping>.xlsx"
//   Upload (after the OK):                the same command + --upload --confirm <pages shown by the dry run>
//
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY as environment variables (the dry run also works without them, but then
// it cannot compare with the dashboard). Keys are never printed. The members table is only READ here: the links are filled by the
// separate SQL files this script writes, so each step can be checked first.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { createClient } from '@supabase/supabase-js';
import { readSheet } from './read-xlsx.mjs';

const BUCKET = 'member-forms';
const { values: a } = parseArgs({ options: {
    scans: { type: 'string' }, map: { type: 'string' }, out: { type: 'string', default: 'formview-work' },
    upload: { type: 'boolean', default: false }, confirm: { type: 'string' }, sample: { type: 'string', default: '24' },
} });
if (!a.scans || !a.map) { console.error('Use: --scans "<folder>" --map "<mapping.xlsx>"'); process.exit(1); }

// short wait before leaving, so open connections close cleanly on Windows
const stop = async (msg) => { console.error(msg); await new Promise((r) => setTimeout(r, 300)); process.exit(1); };
const first = (s) => String(s || '').trim().split(/\s+/)[0].toUpperCase().replace(/[^A-Z]/g, '');
const compress = (file) => sharp(file).rotate().flatten({ background: '#fff' }).resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 78, mozjpeg: true }).toBuffer();
const sha = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');
async function pool(items, n, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

// ---- 1. the scans on disk: "B05/Scan_20261213 (33)" -> file(s)
const disk = new Map();
(function walk(dir, batch) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        const b = batch || ((/^(?:batch|b)\s*(\d+)$/i.exec(e.name) || [])[1] || '').padStart(2, '0');
        if (e.isDirectory()) walk(full, b === '00' ? null : b);
        else if (batch && /\.(png|jpe?g|webp)$/i.test(e.name)) {
            const id = `B${batch}/${e.name.replace(/\.[^.]+$/, '')}`;
            disk.set(id, [...(disk.get(id) || []), full]);
        }
    }
})(a.scans, null);

// ---- 2. which pages are safe to link
const report = [];
const note = (r, result, reason, file = '') => report.push({ result, reason, scan_id: r['Scan ID'], mobile: r['WhatsApp Number'], member_name: r['Member name'], sheet_status: r.Status, matched_on: r['Matched on'], storage_path: file });
const rows = readSheet(a.map, 'All scans');
const forms = rows.filter((r) => r['Page type'] === 'Membership form');

// every form page that points to a mobile, safe or not: used to spot a mobile that collects too many pages
const perMobile = new Map();
for (const r of forms) if (r['WhatsApp Number']) perMobile.set(r['WhatsApp Number'], [...(perMobile.get(r['WhatsApp Number']) || []), r]);

const safe = new Map();
for (const r of forms) {
    const mobile = r['WhatsApp Number'];
    const on = r['Matched on'].split(' + ').map((s) => s.trim());
    const files = disk.get(r['Scan ID']) || [];
    let why = '';
    if (!mobile) why = 'No member found for this form';
    else if (!/^91[6-9]\d{9}$/.test(mobile)) why = 'Mobile number is not valid';
    else if (new Set(perMobile.get(mobile).map((x) => first(x['Member name']))).size > 1) why = 'One mobile, two or more people';
    else if (perMobile.get(mobile).length > 2) why = 'More than 2 form pages on one mobile';
    else if (r.Status !== 'Auto-link') why = `Sheet says "${r.Status}": needs review first`;
    else if (!on.includes('name')) why = 'First name was not confirmed on the form (could be a brother)';
    else if (!on.some((x) => x.startsWith('mobile'))) why = 'Mobile was not confirmed on the form';
    else if (!files.length) why = 'Scan file not found in the folder';
    else if (files.length > 1 && new Set(files.map(sha)).size > 1) why = 'Two different files with the same scan name';
    if (why) note(r, 'skipped', why);
    else safe.set(mobile, [...(safe.get(mobile) || []), { r, file: files[0] }]);
}

// ---- 3. compare with the dashboard (read only)
let db = null;
if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const members = new Map();
    for (let from = 0; ; from += 1000) {
        const { data, error } = await db.from('members').select('id, whatsapp_number, first_name, deleted_at, form_url').order('id').range(from, from + 999);
        if (error) await stop(`Could not read members (${error.code || 'error'}). Was FV-1-add-column.sql run?`);
        data.forEach((m) => { if (!m.deleted_at) members.set(m.whatsapp_number, m); });
        if (data.length < 1000) break;
    }
    console.log(`Active members in the dashboard: ${members.size}`);
    for (const [mobile, list] of safe) {
        const m = members.get(mobile);
        const why = !m ? 'Member is not in the dashboard'
            : first(m.first_name) !== first(list[0].r['Member name']) ? 'First name in the dashboard is different'
                : m.form_url ? 'Member already has a form link' : '';
        if (why) { list.forEach((p) => note(p.r, 'conflict', why)); safe.delete(mobile); }
    }
} else if (a.upload) { console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not set.'); process.exit(1); }

const pages = [...safe].flatMap(([mobile, list]) => list.map((p, i) => ({ ...p, mobile, dest: `forms/${mobile}${list.length > 1 ? `_${i + 1}` : ''}.jpg` })));

// ---- 4. counts
const count = (list, f) => Object.entries(list.reduce((o, x) => ({ ...o, [f(x)]: (o[f(x)] || 0) + 1 }), {})).sort((x, y) => y[1] - x[1]);
console.log(`\nAll scan pages in the sheet : ${rows.length}`);
console.log(`Membership form pages       : ${forms.length}`);
console.log(`READY TO UPLOAD             : ${pages.length} pages for ${safe.size} members`);
console.log(`Held back                   : ${report.length} pages`);
count(report, (x) => x.reason).forEach(([k, n]) => console.log(`   ${String(n).padStart(5)}  ${k}`));
if (db) {
    const { data } = await db.storage.getBucket(BUCKET);
    console.log(`Bucket "${BUCKET}"       : ${!data ? 'NOT FOUND' : data.public ? 'PUBLIC - make it private!' : 'found, private (OK)'}`);
}
if (!db) console.log('NOTE: keys not set, so names were NOT compared with the live dashboard yet.');

fs.mkdirSync(a.out, { recursive: true });
const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const writeReport = (name, list) => {
    const keys = ['result', 'reason', 'scan_id', 'mobile', 'member_name', 'sheet_status', 'matched_on', 'storage_path'];
    fs.writeFileSync(path.join(a.out, name), '\uFEFF' + [keys.join(','), ...list.map((r) => keys.map((k) => q(r[k])).join(','))].join('\r\n'));
};
const ready = (p, result, reason = '') => ({ result, reason, scan_id: p.r['Scan ID'], mobile: p.mobile, member_name: p.r['Member name'], sheet_status: p.r.Status, matched_on: p.r['Matched on'], storage_path: p.dest });

if (!a.upload) {
    writeReport('dry-run-report.csv', [...pages.map((p) => ready(p, 'ready')), ...report]);
    const step = Math.max(1, Math.floor(pages.length / Number(a.sample)));
    const sample = pages.filter((_, i) => i % step === 0).slice(0, Number(a.sample));
    let bytes = 0;
    const look = path.join(a.out, 'sample-forms'); // 3 examples to look at on this computer: are they easy to read?
    fs.mkdirSync(look, { recursive: true });
    await pool(sample, 4, async (p, i) => {
        const jpg = await compress(p.file);
        bytes += jpg.length;
        if (i < 3) fs.writeFileSync(path.join(look, `sample-${i + 1}.jpg`), jpg);
    });
    if (sample.length) console.log(`\nSize: about ${Math.round(bytes / sample.length / 1024)} KB a page (${sample.length} tried), about ${Math.round(bytes / sample.length * pages.length / 1048576)} MB in total`);
    console.log(`\nDRY RUN: nothing was uploaded. Report: ${path.join(a.out, 'dry-run-report.csv')}`);
    process.exit(0);
}

// ---- 5. upload
if (Number(a.confirm) !== pages.length) await stop(`\nStopped: add --confirm ${pages.length} only if this is the count that was approved.`);
const { data: bucket, error: bErr } = await db.storage.getBucket(BUCKET);
if (bErr || !bucket) await stop(`\nStopped: bucket "${BUCKET}" was not found.`);
if (bucket.public) await stop(`\nStopped: bucket "${BUCKET}" is PUBLIC. Make it private first.`);

const done = [];
await pool(pages, 4, async (p, i) => {
    let msg = '';
    for (let t = 0; t < 3; t++) {
        try {
            const { error } = await db.storage.from(BUCKET).upload(p.dest, await compress(p.file), { contentType: 'image/jpeg', upsert: false });
            // already there = uploaded by an earlier run that was stopped. Nothing is ever overwritten.
            msg = !error || String(error.statusCode) === '409' || /already exists/i.test(error.message) ? '' : error.message;
        } catch (e) { msg = e.message; }
        if (!msg) break;
        await new Promise((r) => setTimeout(r, 1000 * (t + 1)));
    }
    if (msg) report.push(ready(p, 'failed', msg)); else done.push(p);
    if ((i + 1) % 100 === 0) console.log(`  ${i + 1} / ${pages.length}`);
});
writeReport('upload-report.csv', [...done.map((p) => ready(p, 'uploaded')), ...report]);

// ---- 6. the SQL for the links, one file per step. Only members whose every page was uploaded.
const ok = new Set(done.map((p) => p.dest));
const links = [...safe].map(([mobile, list]) => ({ mobile, name: first(list[0].r['Member name']), all: pages.filter((p) => p.mobile === mobile) })).filter((l) => l.all.every((p) => ok.has(p.dest)));
const day = new Date().toLocaleDateString('en-CA').replace(/-/g, '');
const vals = links.map((l) => `('${l.mobile}','${l.name}','${l.all[0].dest}')`).join(',\n');
const match = `m.whatsapp_number = v.mobile and m.deleted_at is null and upper(regexp_replace(split_part(trim(m.first_name), ' ', 1), '[^A-Za-z]', '', 'g')) = v.fname`;
const sql = {
    '1-backup': `-- Backup of the links as they are now\ncreate table members_formurl_backup_${day} as select id, form_url from members;\nalter table members_formurl_backup_${day} enable row level security;\n`,
    '2-preview': `-- Only looks. will_fill must be ${links.length}\nselect count(*) as will_fill from members m join (values\n${vals}\n) v(mobile, fname, path) on ${match}\nwhere m.form_url is null;\n`,
    '3-update': `-- Fills only EMPTY form_url. Expected: ${links.length} rows\nupdate members m set form_url = v.path from (values\n${vals}\n) v(mobile, fname, path)\nwhere ${match} and m.form_url is null;\n`,
    '4-check': `-- Only looks. form_link_bhara must be ${links.length} (if it was 0 before)\nselect count(*) as members_total, count(form_url) as form_link_bhara from members where deleted_at is null;\n`,
    '5-undo': `-- ONLY if something is wrong: empties just the links filled by step 3\nupdate members m set form_url = null from (values\n${vals}\n) v(mobile, fname, path)\nwhere m.whatsapp_number = v.mobile and m.form_url = v.path;\n`,
};
for (const [k, text] of Object.entries(sql)) fs.writeFileSync(path.join(a.out, `LINKS-${k}.sql`), text);
console.log(`\nUploaded ${done.length} of ${pages.length}. Failed: ${pages.length - done.length}. SQL files for ${links.length} members are in ${a.out}`);
if (done.length < pages.length) { console.log('Run the same command again to retry the failed ones.'); process.exitCode = 1; }
