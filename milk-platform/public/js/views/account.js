// My account: profile, role permissions, password change, language.
import { h, mount, t, toast, showError, busy, form, callout, pageHead, label, POST, session, setTitle, navigate, getLang } from './common.js';
import { setLang } from '../i18n.js';

export async function render(el) {
  setTitle(t('My account'));
  const u = session.user;
  const f = form([
    { name: 'current_password', label: 'Current password', type: 'password', required: true, autocomplete: 'current-password' },
    { name: 'new_password', label: 'New password', type: 'password', required: true, autocomplete: 'new-password', help: 'At least 10 characters, with letters and numbers.' },
    { name: 'confirm', label: 'Repeat new password', type: 'password', required: true, autocomplete: 'new-password' },
  ], { columns: 1 });
  const btn = h('button', { class: 'btn btn-primary' }, t('Change password'));
  btn.addEventListener('click', () => busy(btn, async () => {
    if (!f.validate()) return;
    const v = f.values();
    if (v.new_password !== v.confirm) { f.setErrors({ confirm: 'Does not match' }); return; }
    try {
      await POST('/api/auth/change-password', { current_password: v.current_password, new_password: v.new_password });
      const wasForced = u.must_change_password;
      u.must_change_password = 0;
      toast('Password changed. Other devices have been signed out.');
      if (wasForced) navigate(''); else render(el);
    } catch (e) { f.setErrors(e.details); showError(e); }
  }));
  const langBtn = (code, name) => h('button', { class: `btn ${getLang() === code ? 'btn-primary' : 'btn-ghost'}`, onclick: async () => {
    setLang(code); u.language = code;
    await POST('/api/auth/language', { language: code }).catch(() => {});
    location.reload();
  } }, name);
  const kv = (k, v) => h('div', null, h('span', null, t(k)), h('b', null, v ?? '—'));
  mount(el,
    pageHead(t('My account'), null),
    u.must_change_password ? callout('Please choose your own password before continuing.', 'warn') : null,
    h('div', { class: 'grid g2', style: { marginTop: '12px' } },
      h('section', { class: 'card' }, h('h2', { style: { marginBottom: '12px' } }, u.full_name),
        h('div', { class: 'kv' }, kv('User code', u.user_code), kv('Username', u.username), kv('Role', u.role_name),
          kv('Scope', Array.isArray(u.locationIds) ? `${u.locationIds.length} location(s)` : 'All locations')),
        h('div', { class: 'divider' }), h('h3', { style: { marginBottom: '8px' } }, t('Language')),
        h('div', { class: 'row' }, langBtn('en', 'English'), langBtn('gu', 'ગુજરાતી')),
        h('div', { class: 'divider' }), h('h3', { style: { marginBottom: '8px' } }, t('What your role can do')),
        h('div', { class: 'chips' }, u.permissions.map((p) => h('span', { class: 'badge plain' }, label(p.replace('.', ' · ')))))),
      h('section', { class: 'card' }, h('h2', { style: { marginBottom: '12px' } }, t('Change password')), f.el, h('div', { class: 'row', style: { marginTop: '14px' } }, btn))));
}
