import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { getUser, clearSession } from '../../lib/session';
import StatusTimeline from '../../components/StatusTimeline';
import MemberForm from '../../components/MemberForm';
import { fmtDate } from '../../lib/format';
import Avatar from '../../components/Avatar';
import { welcomeCheck, welcomeName } from '../../lib/welcome';
import { fmtAadhaar } from '../../lib/validators';
import PhotoViewer from '../../components/PhotoViewer';
import FormViewButton from '../../components/FormViewButton';
import { sortMembers, applyAddedFilter, isUnseen, matchesSearch, paginate, PAGE_SIZES } from '../../lib/memberFilters';
import { isRetired, isRetiredMember, ageOn, refFromIso } from '../../lib/retired';

const LABELS = { pending: 'Pending', approved: 'Approved', rejected: 'Rejected', expired: 'Expired', new: 'New', need_review: 'Need Review', retired: 'Retired (45+)' };
const inStatus = (m, status, ref) => status === 'all' || (status === 'retired' ? isRetiredMember(m, ref) : m.status === status);
const fullName = (m) => [m.first_name, m.father_name, m.last_name].filter(Boolean).join(' ');
const rowType = (m) => m.form_type || 'not_submitted';
// An Aadhaar-only member has a short card. But as soon as such a member has any personal detail (a name, a birth date, hobbies, a photo of the
// business...), the whole details part is shown too, so nothing that was saved stays hidden.
const DETAIL_KEYS = ['first_name', 'father_name', 'last_name', 'birth_date', 'native_place', 'address', 'area', 'blood_group', 'qualification', 'hobbies', 'marriage_date', 'business_name', 'business_description'];
const hasDetails = (m) => rowType(m) !== 'aadhaar_update' || DETAIL_KEYS.some((k) => m[k]);
// the element that really scrolls (the page area, or the whole window)
const scrollParent = (el) => {
    let p = el && el.parentElement;
    while (p) {
        const s = window.getComputedStyle(p);
        if (/(auto|scroll)/.test(s.overflowY) && p.scrollHeight > p.clientHeight) return p;
        p = p.parentElement;
    }
    return document.scrollingElement || document.documentElement;
};

export default function MembersList() {
    const router = useRouter();
    const status = router.query.status || 'all';

    const [members, setMembers] = useState([]);
    const [tab, setTab] = useState('all'); // all | aadhaar_update | details_update | not_submitted
    const [search, setSearch] = useState('');
    const [selected, setSelected] = useState(null);
    const [meetingIso, setMeetingIso] = useState(null); // annual meeting date (Settings); none = count on today's date
    const ref = meetingIso ? refFromIso(meetingIso) || undefined : undefined;
    const detailRef = useRef(null); // the member card that opens above the list
    const backTo = useRef(null); // where the list was scrolled to before View was pressed
    const [loading, setLoading] = useState(true);
    const [actionMsg, setActionMsg] = useState('');

    const token = () => localStorage.getItem('admin_token');

    const fetchData = async () => {
        setLoading(true);
        try {
            const res = await fetch('/api/members', { headers: { Authorization: `Bearer ${token()}` } });
            if (res.status === 401) { clearSession(); return router.push('/'); }
            const data = await res.json();
            if (data.success) setMembers(data.members);
        } catch {
            setActionMsg('Could not load members. Check your connection.');
        }
        setLoading(false);
    };

    useEffect(() => {
        if (!localStorage.getItem('admin_token')) return router.push('/');
        fetchData();
    }, []);

    const isAdmin = () => (getUser() || { role: 'admin' }).role === 'admin';

    const [sort, setSort] = useState('latest');
    const [added, setAdded] = useState('any');
    // welcome message (WhatsApp): the settings, the question that opens after Approve or on the button, and the answer from the server
    const [welcomeCfg, setWelcomeCfg] = useState(null); // { session, from, templateReady }
    const [welcomeAsk, setWelcomeAsk] = useState(null); // { member, resend, fromApprove }
    const [welcomeBusy, setWelcomeBusy] = useState(false);
    const [welcomeErr, setWelcomeErr] = useState('');
    useEffect(() => {
        (async () => {
            try {
                const r = await fetch('/api/welcome-settings', { headers: { Authorization: `Bearer ${token()}` } });
                const d = await r.json();
                if (d && d.success) setWelcomeCfg(d);
            } catch { /* the welcome part simply stays hidden */ }
        })();
    }, []);
    const welcomeOn = !!(welcomeCfg && welcomeCfg.templateReady);
    const sendWelcome = async () => {
        if (!welcomeAsk || welcomeBusy) return;
        const m = welcomeAsk.member;
        setWelcomeBusy(true);
        setWelcomeErr('');
        try {
            const r = await fetch('/api/send-welcome', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` }, body: JSON.stringify({ id: m.id, resend: welcomeAsk.resend === true }) });
            const d = await r.json();
            if (d.success) {
                const done = { welcome_status: 'sent', welcome_sent_at: d.sentAt, welcome_sent_by: d.sentBy, welcome_error: null };
                setMembers((list) => list.map((x) => (x.id === m.id ? { ...x, ...done } : x)));
                setSelected((cur) => (cur && cur.id === m.id ? { ...cur, ...done } : cur));
                setWelcomeAsk(null);
            } else {
                setWelcomeErr(d.message || 'The welcome message could not be sent.');
                if (d.code === 'send_failed') {
                    setMembers((list) => list.map((x) => (x.id === m.id ? { ...x, welcome_status: x.welcome_status === 'sent' ? 'sent' : 'failed', welcome_error: d.message } : x)));
                    setSelected((cur) => (cur && cur.id === m.id ? { ...cur, welcome_status: cur.welcome_status === 'sent' ? 'sent' : 'failed', welcome_error: d.message } : cur));
                }
            }
        } catch {
            setWelcomeErr('Network error. The welcome message was not sent.');
        }
        setWelcomeBusy(false);
    };
    const [viewPhoto, setViewPhoto] = useState(false); // the big photo of the open member
    useEffect(() => { setViewPhoto(false); }, [selected ? selected.id : null]);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    // a new filter, sort, search or page size starts again from page 1
    useEffect(() => { setPage(1); }, [tab, search, sort, added, status, pageSize]);
    const [formOpen, setFormOpen] = useState(false);
    const [editTarget, setEditTarget] = useState(null);
    const [exportOpen, setExportOpen] = useState(false);
    const [withDeleted, setWithDeleted] = useState(false);
    const [exporting, setExporting] = useState(false);

    // the search box in the top bar keeps its text in the address (?q=...): the list follows it, and a new search closes an open member
    useEffect(() => {
        setSearch(typeof router.query.q === 'string' ? router.query.q : '');
        setSelected(null);
    }, [router.query.q]);

    // the annual meeting date from Settings (Retired is counted on that date)
    useEffect(() => {
        (async () => {
            try {
                const res = await fetch('/api/settings', { headers: { Authorization: `Bearer ${token()}` } });
                const d = await res.json();
                if (d.success) setMeetingIso(d.meetingDate || null);
            } catch { /* keeps counting on today's date */ }
        })();
    }, []);

    // opening a NEW member (View, or a search that finds one) marks it as seen for everybody: NEW goes away and it takes its normal place
    useEffect(() => {
        if (!selected || !isUnseen(selected)) return;
        const id = selected.id;
        const now = new Date().toISOString();
        setMembers((list) => list.map((m) => (m.id === id ? { ...m, seen_at: now } : m)));
        setSelected((s2) => (s2 && s2.id === id ? { ...s2, seen_at: now } : s2));
        fetch('/api/mark-seen', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` }, body: JSON.stringify({ id }) }).catch(() => {});
    }, [selected ? selected.id : null]);

    // View: scroll up to the member card; Back / close: return to the same place in the list
    const openId = selected ? selected.id : null;
    useEffect(() => {
        if (openId) {
            const card = detailRef.current;
            if (!card) return;
            const sp = scrollParent(card);
            backTo.current = { sp, top: sp.scrollTop };
            card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (backTo.current) {
            const { sp, top } = backTo.current;
            backTo.current = null;
            sp.scrollTo({ top, behavior: 'smooth' });
        }
    }, [openId]);

    // one match only: open that member straight away (no need to look for the tab)
    useEffect(() => {
        if (router.query.q === undefined || loading) return;
        const hits = members.filter((m) => inStatus(m, status, ref) && matchesSearch(m, String(router.query.q)));
        if (hits.length === 1) setSelected(hits[0]);
    }, [router.query.q, loading]);

    const doExport = async (format) => {
        setExporting(true);
        setActionMsg('');
        try {
            const res = await fetch(`/api/export-members?format=${format}&deleted=${withDeleted ? 1 : 0}`, {
                headers: { Authorization: `Bearer ${token()}` },
            });
            if (!res.ok) {
                const j = await res.json().catch(() => ({}));
                setActionMsg(j.message || 'Export failed.');
            } else {
                const blob = await res.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `members-${new Date().toISOString().slice(0, 10)}.${format === 'csv' ? 'csv' : 'xlsx'}`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(url);
                setExportOpen(false);
            }
        } catch (e) {
            setActionMsg('Export failed. Check your connection.');
        }
        setExporting(false);
    };

    const updateStatus = async (id, newStatus) => {
        let note = '';
        if (newStatus === 'rejected' || newStatus === 'need_review') {
            const reply = prompt(newStatus === 'rejected' ? 'Reason for rejecting? (optional)' : 'Reason for the review? (optional)', '');
            if (reply === null) return;
            note = reply.trim();
        }
        setActionMsg('');
        try {
            const res = await fetch('/api/update-status', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
                body: JSON.stringify({ id, status: newStatus, note }),
            });
            const data = await res.json();
            if (data.success) {
                const was = selected && selected.id === id ? selected : members.find((x) => x.id === id);
                setSelected((prev) => (prev ? { ...prev, status: newStatus } : prev));
                // right after Approve: if this member can get the welcome message, ask (Send / Not now)
                if (newStatus === 'approved' && was && welcomeOn) {
                    const after = { ...was, status: 'approved' };
                    if (welcomeCheck(after, welcomeCfg).ok) { setWelcomeErr(''); setWelcomeAsk({ member: after, resend: false, fromApprove: true }); }
                }
                await fetchData();
            } else {
                setActionMsg(data.message || 'Could not update status.');
            }
        } catch {
            setActionMsg('Network error while updating status.');
        }
    };

    const deleteMember = async (id) => {
        if (!confirm('This member will move to the Deleted list. You can restore them from there. Delete?')) return;
        setActionMsg('');
        try {
            const res = await fetch('/api/delete-member', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
                body: JSON.stringify({ id }),
            });
            const data = await res.json();
            if (data.success) {
                setSelected(null);
                await fetchData();
            } else {
                setActionMsg(data.message || 'Could not delete member.');
            }
        } catch {
            setActionMsg('Network error while deleting member.');
        }
    };

    const byStatus = members.filter((m) => inStatus(m, status, ref));
    // typing in the search looks in ALL tabs at once, so nobody has to open each tab to find a member
    const searching = search.trim() !== '';
    // chips: besides the 4 old ones, one more (only when the welcome message is set up): "Message sent" = members who were sent the welcome message
    const welcomeTab = tab === 'welcome_sent';
    const wasSent = (m) => m.welcome_status === 'sent' && !!m.welcome_sent_at;
    const inTab = (m) => (welcomeTab ? wasSent(m) : rowType(m) === tab);
    const byTab = searching || tab === 'all' || (welcomeTab && !welcomeOn) ? byStatus : byStatus.filter(inTab);
    const searched = byTab.filter((m) => matchesSearch(m, search));
    const filtered = sortMembers(applyAddedFilter(searched, added), sort);

    const pg = paginate(filtered, page, pageSize);
    const clearSearch = () => {
        const { q, ...rest } = router.query;
        router.replace({ pathname: router.pathname, query: rest }, undefined, { shallow: true });
    };
    const allCount = byStatus.length;
    const welcomeSentCount = welcomeOn ? byStatus.filter(wasSent).length : 0;
    const aadhaarCount = byStatus.filter((m) => rowType(m) === 'aadhaar_update').length;
    const detailsCount = byStatus.filter((m) => rowType(m) === 'details_update').length;
    const notSubmittedCount = byStatus.filter((m) => rowType(m) === 'not_submitted').length;

    return (
        <div className="page">
            <div className="topbar">
                <div>
                    <h1>{status === 'all' ? 'All members' : `${LABELS[status]} members`}</h1>
                    <p>{byStatus.length} total in this status{status === 'retired' && meetingIso ? ` · age counted on ${fmtDate(meetingIso)}` : ''}</p>
                </div>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                    {isAdmin() && (
                        <div style={{ position: 'relative' }}>
                            <button className="btn btn-gray" onClick={() => setExportOpen((o) => !o)}>Export</button>
                            {exportOpen && (
                                <div className="exp-pop">
                                    <b>Export all members</b>
                                    <label><input type="checkbox" checked={withDeleted} onChange={(e) => setWithDeleted(e.target.checked)} />Include deleted members</label>
                                    <div className="row">
                                        <button className="btn btn-blue btn-sm" disabled={exporting} onClick={() => doExport('xlsx')}>{exporting ? 'Preparing...' : 'Excel (.xlsx)'}</button>
                                        <button className="btn btn-gray btn-sm" disabled={exporting} onClick={() => doExport('csv')}>CSV</button>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                    {isAdmin() && <button className="btn btn-blue" onClick={() => { setEditTarget(null); setFormOpen(true); }}>Add Member</button>}
                    <button className="btn btn-gray" onClick={() => router.push('/admin')}>Back to dashboard</button>
                </div>
            </div>

            {actionMsg && <div className="msg msg-err" style={{ marginBottom: 16 }}>{actionMsg}</div>}

            {selected && (
                <div className="table-card detail-view" ref={detailRef} style={{ marginBottom: 24, scrollMarginTop: 90 }}>
                    <div className="table-head">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 16, minWidth: 0 }}>
                            <Avatar member={selected} size={88} onClick={() => setViewPhoto(true)} title="View photo" />
                            <div>
                            <h3>{fullName(selected) || selected.email || 'Member detail'}</h3>
                            <p>Full record and Aadhaar images{ageOn(selected.birth_date, ref) !== null && ` · Age ${ageOn(selected.birth_date, ref)}${meetingIso ? ` on ${fmtDate(meetingIso)}` : ''}${isRetiredMember(selected, ref) ? ' · Retired' : ''}`}</p>
                            </div>
                        </div>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <FormViewButton key={selected.id} member={selected} />
                            <button className="btn btn-gray btn-sm" onClick={() => setSelected(null)}>Back</button>
                        </div>
                    </div>
                    {viewPhoto && selected.photo_url && <PhotoViewer url={selected.photo_url} name={fullName(selected)} onClose={() => setViewPhoto(false)} />}
                    <div className="detail-grid">
                        {hasDetails(selected) && (
                            <>
                                <div className="item"><b>First name</b>{selected.first_name || '-'}</div>
                                <div className="item"><b>Father name</b>{selected.father_name || '-'}</div>
                                <div className="item"><b>Last name</b>{selected.last_name || '-'}</div>
                                <div className="item"><b>Birth date</b>{fmtDate(selected.birth_date)}</div>
                                <div className="item"><b>Native place</b>{selected.native_place || '-'}</div>
                                <div className="item"><b>Address</b>{selected.address || '-'}</div>
                                <div className="item"><b>Area</b>{selected.area || '-'}</div>
                                <div className="item"><b>Blood group</b>{selected.blood_group || '-'}</div>
                                <div className="item"><b>Qualification</b>{selected.qualification || '-'}</div>
                                <div className="item"><b>Hobbies</b>{selected.hobbies || '-'}</div>
                                <div className="item"><b>Marriage date</b>{fmtDate(selected.marriage_date)}</div>
                                <div className="item"><b>Business / Profession</b>{selected.business_name || '-'}</div>
                                <div className="item"><b>Business description</b>{selected.business_description || '-'}</div>
                            </>
                        )}
                        <div className="item"><b>Membership no</b>{selected.membership_no || '-'}</div>
                        <div className="item"><b>Email</b>{selected.email || '-'}</div>
                        <div className="item"><b>WhatsApp number</b>{selected.whatsapp_number || '-'}</div>
                        <div className="item"><b>Aadhaar number</b>{selected.aadhaar_number ? fmtAadhaar(selected.aadhaar_number) : '-'}</div>
                        <div className="item"><b>PAN number</b>{selected.pan_number || '-'}</div>
                        <div className="item"><b>Aadhaar front</b>{selected.aadhaar_front_url ? <a href={selected.aadhaar_front_url} target="_blank" rel="noreferrer">View image</a> : 'Not uploaded'}</div>
                        <div className="item"><b>Aadhaar back</b>{selected.aadhaar_back_url ? <a href={selected.aadhaar_back_url} target="_blank" rel="noreferrer">View image</a> : 'Not uploaded'}</div>
                    </div>
                    <div className="tl-wrap">
                        <b className="tl-heading">Status timeline</b>
                        {welcomeOn && (() => {
                            const w = welcomeCheck(selected, welcomeCfg);
                            const sent = selected.welcome_status === 'sent' && selected.welcome_sent_at;
                            return (
                                <div className="wl-panel">
                                    <div className="wl-title">WELCOME MESSAGE</div>
                                    {sent ? (
                                        <div className="wl-line"><b>Sent</b> on {fmtDate(selected.welcome_sent_at)}{selected.welcome_sent_by ? ` by ${selected.welcome_sent_by}` : ''}
                                            <button type="button" className="btn btn-gray btn-sm" disabled={selected.status !== 'approved'} onClick={() => { setWelcomeErr(''); setWelcomeAsk({ member: selected, resend: true }); }}>Send again</button></div>
                                    ) : (
                                        <div className="wl-line"><b>{selected.welcome_status === 'failed' ? 'Failed' : 'Not sent'}</b>
                                            {w.ok ? <button type="button" className="btn btn-green btn-sm" onClick={() => { setWelcomeErr(''); setWelcomeAsk({ member: selected, resend: false }); }}>{selected.welcome_status === 'failed' ? 'Try again' : 'Send welcome message'}</button> : <span className="wl-why">{w.reason}</span>}</div>
                                    )}
                                    {selected.welcome_status === 'failed' && selected.welcome_error && <div className="wl-why">{selected.welcome_error}</div>}
                                </div>
                            );
                        })()}
                        <StatusTimeline memberId={selected.id} status={selected.status} />
                    </div>
                    <div style={{ padding: '0 26px 24px', display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                        <button className="btn btn-blue" onClick={() => { setEditTarget(selected); setFormOpen(true); }}>Edit details</button>
                        <button className="btn btn-green" disabled={selected.status === 'approved'} onClick={() => updateStatus(selected.id, 'approved')}>Approve</button>
                        <button className="btn btn-red" disabled={selected.status === 'rejected'} onClick={() => updateStatus(selected.id, 'rejected')}>Reject</button>
                        <button className="btn btn-gray" disabled={selected.status === 'expired'} onClick={() => updateStatus(selected.id, 'expired')}>Mark expired</button>
                        <button className="btn btn-gray" disabled={selected.status === 'need_review'} onClick={() => updateStatus(selected.id, 'need_review')}>Need Review</button>
                        {!isRetiredMember(selected, ref) && <button className="btn btn-gray" onClick={() => updateStatus(selected.id, 'retired')}>Retired</button>}
                        {selected.status === 'retired' && <button className="btn btn-gray" onClick={() => updateStatus(selected.id, 'pending')}>Make Pending</button>}
                        {selected.status !== 'pending' && (
                            <button className="btn btn-gray" onClick={() => updateStatus(selected.id, 'pending')}>Mark pending</button>
                        )}
                        {isAdmin() && (
                            <button className="btn btn-red" onClick={() => deleteMember(selected.id)} style={{ marginLeft: 'auto' }}>Delete member</button>
                        )}
                    </div>
                </div>
            )}

            <div className="table-card">
                <div className="table-head" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 14 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            {[['all', `All (${allCount})`], ['aadhaar_update', `Aadhaar Update (${aadhaarCount})`], ['details_update', `Details Update (${detailsCount})`], ['not_submitted', `Not Submitted (${notSubmittedCount})`], ...(welcomeOn ? [['welcome_sent', `Message sent (${welcomeSentCount})`]] : [])].map(([key, label]) => (
                                <button key={key} className={!searching && tab === key ? 'btn btn-blue btn-sm' : 'btn btn-gray btn-sm'} onClick={() => { setTab(key); if (searching) clearSearch(); }}>{label}</button>
                            ))}
                        </div>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                            <select className="filter-sel" aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value)}>
                                <option value="latest">Latest first</option>
                                <option value="oldest">Oldest first</option>
                                <option value="mem_asc">Membership no. (low to high)</option>
                            </select>
                            <select className="filter-sel" aria-label="Added" value={added} onChange={(e) => setAdded(e.target.value)}>
                                <option value="any">Added: any time</option>
                                <option value="today">Added: today</option>
                                <option value="7">Added: last 7 days</option>
                                <option value="30">Added: last 30 days</option>
                            </select>
                        </div>
                    </div>
                    <p className="ml-count" style={{ margin: 0, fontSize: 13, color: '#64748b' }}>
                        {searching ? <>{pg.total} found for “{search.trim()}” in all tabs. <button type="button" className="ml-link" onClick={clearSearch}>Clear search</button></> : `${pg.total} records`}
                    </p>
                </div>

                <div className="table-wrap">
                    <table className="ml-table">
                        <thead>
                            <tr><th>Mem. No.</th><th>Name</th><th>Number</th><th>Native place</th><th>Status</th><th>Actions</th></tr>
                        </thead>
                        <tbody>
                            {loading ? (
                                <tr><td colSpan={6} className="empty">Loading...</td></tr>
                            ) : pg.total === 0 ? (
                                <tr><td colSpan={6} className="empty">{searching ? 'Data not found' : 'No members here.'}</td></tr>
                            ) : (
                                pg.rows.map((m) => (
                                    <tr key={m.id}>
                                        <td><b>{m.membership_no || '-'}</b></td>
                                        <td><div className="ml-name"><Avatar member={m} size={36} /><span>{fullName(m) || m.email || '-'}{isUnseen(m) && <span className="new-tag">NEW</span>}</span></div></td>
                                        <td>{m.whatsapp_number || '-'}</td>
                                        <td>{m.native_place || '-'}</td>
                                        <td><div className="st-cell"><span className={`badge b-${m.status}`} style={m.status === 'retired' ? { background: '#F3E8DC', color: '#7A4B1E' } : undefined}>{LABELS[m.status] || m.status}</span>{m.status !== 'retired' && isRetired(m, ref) && <span className="badge" style={{ background: '#FEE4E2', color: '#B42318' }}>Retired</span>}{welcomeOn && wasSent(m) && <span className="wl-tag" title={`Welcome message sent on ${fmtDate(m.welcome_sent_at)}${m.welcome_sent_by ? ` by ${m.welcome_sent_by}` : ''}`}>✓ Sent</span>}{welcomeOn && !wasSent(m) && m.welcome_status === 'failed' && <span className="wl-tag wl-bad" title={m.welcome_error || 'The welcome message failed'}>! Failed</span>}</div></td>
                                        <td style={{ whiteSpace: 'nowrap' }}><div style={{ display: 'flex', gap: 8, flexWrap: 'nowrap' }}><button className="btn btn-blue btn-sm" onClick={() => setSelected(m)}>View</button>{!isRetiredMember(m, ref) && <button className="btn btn-gray btn-sm" onClick={() => { if (confirm(`Mark ${fullName(m) || 'this member'} as Retired?`)) updateStatus(m.id, 'retired'); }}>Retired</button>}</div></td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>

                <div className="ml-foot">
                    <label className="ml-per">Items per page:
                        <select className="filter-sel" aria-label="Items per page" value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
                            {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
                        </select>
                    </label>
                    <span>{pg.from} – {pg.to} of {pg.total}</span>
                    <span className="ml-arrows">
                        <button type="button" aria-label="First page" disabled={pg.page <= 1} onClick={() => setPage(1)}>«</button>
                        <button type="button" aria-label="Previous page" disabled={pg.page <= 1} onClick={() => setPage(pg.page - 1)}>‹</button>
                        <button type="button" aria-label="Next page" disabled={pg.page >= pg.pages} onClick={() => setPage(pg.page + 1)}>›</button>
                        <button type="button" aria-label="Last page" disabled={pg.page >= pg.pages} onClick={() => setPage(pg.pages)}>»</button>
                    </span>
                </div>
            </div>

            <style jsx global>{`
                .ml-link { border: 0; background: none; color: #2952D1; font: inherit; font-weight: 700; cursor: pointer; padding: 0; }
                .ml-table { min-width: 680px; }
                .ml-name { display: flex; align-items: center; gap: 10px; }
                .st-cell { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
                .wl-tag { display: inline-block; background: #D1FADF; color: #067647; border-radius: 99px; font-size: 12px; font-weight: 700; padding: 4px 9px; white-space: nowrap; line-height: 1.2; }
                .wl-tag.wl-bad { background: #FEE4E2; color: #B42318; }
                .wl-panel { padding: 14px 24px; border-top: 1px solid #EAECF0; }
                .wl-title { font-size: 12px; letter-spacing: .06em; font-weight: 700; color: #667085; margin-bottom: 6px; }
                .wl-line { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 15px; }
                .wl-why { font-size: 13px; color: #667085; }
                .wl-overlay { position: fixed; inset: 0; z-index: 100; background: rgba(16, 24, 40, .6); display: flex; align-items: center; justify-content: center; padding: 16px; }
                .wl-modal { background: #fff; border-radius: 16px; padding: 24px; width: 100%; max-width: 420px; box-shadow: 0 12px 32px rgba(16, 24, 40, .25); }
                .wl-modal h3 { margin: 0 0 10px; font-size: 18px; }
                .wl-who { margin: 0 0 14px; line-height: 1.6; color: #344054; }
                .wl-actions { display: flex; gap: 10px; flex-wrap: wrap; }
                .ml-foot { display: flex; align-items: center; justify-content: flex-end; gap: 24px; padding: 14px 18px; font-size: 13px; color: #475467; flex-wrap: wrap; }
                .ml-per { display: flex; align-items: center; gap: 8px; }
                .ml-arrows { display: flex; gap: 6px; }
                .ml-arrows button { width: 36px; height: 36px; border: 1px solid #E4E7EC; border-radius: 10px; background: #fff; color: #344054; font-size: 18px; line-height: 1; cursor: pointer; }
                .ml-arrows button:disabled { opacity: .4; cursor: default; }
            `}</style>

            {welcomeAsk && (
                <div className="wl-overlay" role="dialog" aria-modal="true" aria-label="Welcome message">
                    <div className="wl-modal">
                        <h3>{welcomeAsk.fromApprove ? 'Approved. Send the welcome message too?' : welcomeAsk.resend ? 'Send the welcome message again?' : 'Send the welcome message?'}</h3>
                        <p className="wl-who"><b>{welcomeName(welcomeAsk.member)}</b><br />Membership no. {welcomeAsk.member.membership_no}<br />WhatsApp {welcomeAsk.member.whatsapp_number}</p>
                        {welcomeErr && <div className="msg msg-err">{welcomeErr}</div>}
                        <div className="wl-actions">
                            <button type="button" className="btn btn-green" disabled={welcomeBusy} onClick={sendWelcome}>{welcomeBusy ? 'Sending...' : 'Send welcome message'}</button>
                            <button type="button" className="btn btn-gray" disabled={welcomeBusy} onClick={() => setWelcomeAsk(null)}>{welcomeAsk.fromApprove ? 'Not now' : 'Cancel'}</button>
                        </div>
                    </div>
                </div>
            )}

            <MemberForm
                open={formOpen}
                member={editTarget}
                onClose={() => setFormOpen(false)}
                onSaved={(m) => { if (editTarget && m) setSelected(m); fetchData(); }}
            />
        </div>
    );
}