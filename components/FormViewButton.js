import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { authFetch } from '../lib/session';

// "Live form view": shows the member's scanned paper form in a popup on the same page.
// Every click asks for a new private link that works for 2 minutes. A photo that is already open stays visible until Close.
export default function FormViewButton({ member, className = 'btn btn-gray btn-sm' }) {
    const [open, setOpen] = useState(false);
    const [url, setUrl] = useState('');
    const [ready, setReady] = useState(false);
    const [err, setErr] = useState('');
    const [big, setBig] = useState(false);
    const call = useRef(0); // an answer that comes after Close (or for another member) is ignored
    const closeBtn = useRef(null);
    const opener = useRef(null);

    const close = () => {
        call.current++;
        setOpen(false);
        setUrl('');
        if (opener.current) opener.current.focus();
    };

    const show = async () => {
        const mine = ++call.current;
        setOpen(true); setUrl(''); setReady(false); setErr(''); setBig(false);
        try {
            const res = await authFetch(`/api/form-link?id=${encodeURIComponent(member.id)}`);
            const data = await res.json();
            if (mine !== call.current) return;
            if (data.success && data.url) setUrl(data.url);
            else setErr(data.message || 'Could not open the form.');
        } catch (e) {
            if (mine === call.current && e.message !== 'Session expired') setErr('Could not open the form. Check your connection.');
        }
    };

    useEffect(() => () => { call.current++; }, []);
    useEffect(() => { call.current++; setOpen(false); setUrl(''); }, [member.id]);
    useEffect(() => {
        if (!open) return undefined;
        const onKey = (e) => e.key === 'Escape' && close();
        document.addEventListener('keydown', onKey);
        if (closeBtn.current) closeBtn.current.focus();
        return () => document.removeEventListener('keydown', onKey);
    }, [open]);

    if (!member.form_url) return <button className={className} disabled>Form not uploaded</button>;

    const name = [member.first_name, member.father_name, member.last_name].filter(Boolean).join(' ');
    return (
        <>
            <button ref={opener} className={className} onClick={show}>Live form view</button>
            {open && createPortal(
                <div role="dialog" aria-modal="true" aria-label="Paper form" onMouseDown={(e) => e.target === e.currentTarget && close()}
                    style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(16,24,40,.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
                    <div style={{ display: 'flex', flexDirection: 'column', width: big ? '100%' : 'min(100%, 1000px)', height: '100%', background: '#fff', borderRadius: 14, overflow: 'hidden' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid #e4e7ec' }}>
                            <b style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#1d2939' }}>{name || 'Paper form'}</b>
                            <button type="button" className="btn btn-gray btn-sm" disabled={!ready} onClick={() => setBig((b) => !b)}>{big ? 'Zoom out' : 'Zoom in'}</button>
                            <button type="button" ref={closeBtn} className="btn btn-red btn-sm" onClick={close}>Close</button>
                        </div>
                        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain', background: '#f2f4f7' }}>
                            {err ? <p style={{ padding: 24, margin: 0, color: '#b42318' }}>{err}</p>
                                : !ready && <p style={{ padding: 24, margin: 0, color: '#475467' }}>Opening form...</p>}
                            {url && !err && (
                                <img src={url} alt="Scanned membership form" referrerPolicy="no-referrer"
                                    onLoad={() => setReady(true)} onError={() => setErr('The form photo could not be loaded. Close and try again.')}
                                    style={{ display: ready ? 'block' : 'none', width: big ? '200%' : '100%', maxWidth: 'none', height: 'auto' }} />
                            )}
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </>
    );
}
