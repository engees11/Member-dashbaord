import { useState } from 'react';
import { authFetch } from '../lib/session';

// "Live form view": opens the member's scanned paper form in a new tab, through a private 2-minute link
export default function FormViewButton({ member, className = 'btn btn-gray btn-sm' }) {
    const [busy, setBusy] = useState(false);

    if (!member.form_url) return <button className={className} disabled>Form not uploaded</button>;

    const open = async () => {
        // the tab is opened right on the click, otherwise the browser blocks it as a popup
        const tab = window.open('', '_blank');
        if (tab) tab.opener = null;
        setBusy(true);
        try {
            const res = await authFetch(`/api/form-link?id=${encodeURIComponent(member.id)}`);
            const data = await res.json();
            if (!data.success || !data.url) throw new Error(data.message || 'Could not open the form.');
            if (tab) tab.location.replace(data.url);
            else alert('Please allow popups for this site, then click again.');
        } catch (e) {
            if (tab) tab.close();
            if (e.message !== 'Session expired') alert(e.message || 'Could not open the form.');
        }
        setBusy(false);
    };

    return <button className={className} disabled={busy} onClick={open}>{busy ? 'Opening...' : 'Live form view'}</button>;
}
