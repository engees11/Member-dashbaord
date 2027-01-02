import fs from 'node:fs';
import zlib from 'node:zlib';

// Minimal .xlsx reader (no extra package). Returns one sheet as an array of objects, keyed by the header row.
function unzip(file) {
    const b = fs.readFileSync(file);
    let end = b.length - 22;
    while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end--;
    if (end < 0) throw new Error('Not an xlsx file: ' + file);
    const out = {};
    let p = b.readUInt32LE(end + 16);
    for (let i = b.readUInt16LE(end + 10); i > 0; i--) {
        const method = b.readUInt16LE(p + 10), size = b.readUInt32LE(p + 20);
        const nl = b.readUInt16LE(p + 28), xl = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32), at = b.readUInt32LE(p + 42);
        const name = b.toString('utf8', p + 46, p + 46 + nl);
        const from = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28);
        out[name] = () => { const d = b.subarray(from, from + size); return (method === 8 ? zlib.inflateRawSync(d) : d).toString('utf8'); };
        p += 46 + nl + xl + cl;
    }
    return out;
}
const un = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&');
const texts = (x) => [...x.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => un(m[1])).join('');

export function readSheet(file, sheetName) {
    const z = unzip(file);
    const tag = [...z['xl/workbook.xml']().matchAll(/<sheet\s[^>]*>/g)].map((m) => m[0]).find((t) => un(/name="([^"]*)"/.exec(t)[1]) === sheetName);
    if (!tag) throw new Error(`Sheet "${sheetName}" not found`);
    const rid = /r:id="([^"]*)"/.exec(tag)[1];
    const rel = [...z['xl/_rels/workbook.xml.rels']().matchAll(/<Relationship\s[^>]*>/g)].map((m) => m[0]).find((t) => t.includes(`Id="${rid}"`));
    const target = /Target="([^"]*)"/.exec(rel)[1];
    const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
    const shared = z['xl/sharedStrings.xml'] ? [...z['xl/sharedStrings.xml']().matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1])) : [];
    const rows = [];
    for (const r of z[path]().matchAll(/<row\s[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
        const row = {};
        for (const c of (r[1] || '').matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
            const col = /r="([A-Z]+)/.exec(c[1])[1], type = (/t="([^"]*)"/.exec(c[1]) || [])[1], body = c[2] || '';
            const v = (/<v>([\s\S]*?)<\/v>/.exec(body) || [])[1];
            row[col] = (type === 's' ? shared[+v] || '' : type === 'inlineStr' ? texts(body) : un(v || '')).trim();
        }
        rows.push(row);
    }
    const head = rows.shift();
    return rows.map((r) => Object.fromEntries(Object.entries(head).filter(([, h]) => h).map(([c, h]) => [h, r[c] || ''])));
}
