// SUPERTV Admin Panel
const $ = (id) => document.getElementById(id);
const qs = (s, ctx=document) => ctx.querySelector(s);
const qsa = (s, ctx=document) => [...ctx.querySelectorAll(s)];

function escapeHTML(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

function toast(text, type='') {
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3000);
}

function fmtMs(ms) {
  if (ms <= 0) return 'Expirado';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}
function fmtDate(iso) { try { return new Date(iso).toLocaleString('es-ES'); } catch { return iso; } }

let me = null;
let allCodes = [];
let allChannels = [];
let allFolders = [];
let allMovies = [];
let allPackages = [];
let pollTimer = null;
let moviePollTimer = null;

// ---------- AUTH ----------
async function checkAuth() {
  const r = await fetch('/api/admin/me');
  if (r.ok) {
    me = (await r.json()).admin;
    showDashboard();
  } else {
    showLogin();
  }
}

function showLogin() {
  $('admin-login').style.display = '';
  $('admin-dash').style.display = 'none';
}

async function showDashboard() {
  $('admin-login').style.display = 'none';
  $('admin-dash').style.display = '';
  $('who-user').textContent = me.username;
  $('who-role').textContent = me.role === 'super' ? 'Super Admin' : 'Sub-Admin';
  // Hide super-only items for sub
  qsa('.super-only').forEach(el => el.style.display = me.role === 'super' ? '' : 'none');
  // Apply granular permissions: hide tabs the user can't access
  const perms = me.permissions || {};
  ['codes','channels','folders','movies','subadmins','checker'].forEach(p => {
    const allowed = !!perms[p];
    qsa('.perm-' + p).forEach(el => el.style.display = allowed ? '' : 'none');
  });
  // If the active tab got hidden, jump to dashboard
  const activeBtn = qs('.nav-tab.active');
  if (activeBtn && activeBtn.style.display === 'none') {
    qsa('.nav-tab').forEach(b => b.classList.remove('active'));
    qsa('.tab-content').forEach(c => c.classList.remove('activo'));
    qs('[data-tab="dashboard"]').classList.add('active');
    $('tab-dashboard').classList.add('activo');
  }
  await loadAll();
}

$('admin-login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = $('adm-user').value.trim();
  const password = $('adm-pass').value;
  $('adm-msg').innerHTML = '';
  const r = await fetch('/api/admin/login', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ username, password }) });
  const data = await r.json();
  if (!r.ok) { $('adm-msg').innerHTML = `<div class="error-msg">${data.error}</div>`; return; }
  await checkAuth();
});

$('adm-logout').addEventListener('click', async () => {
  await fetch('/api/admin/logout', { method: 'POST' });
  me = null; showLogin();
});

// ---------- TABS ----------
qsa('.nav-tab').forEach(btn => {
  btn.addEventListener('click', () => {
    qsa('.nav-tab').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    qsa('.tab-content').forEach(c => c.classList.remove('activo'));
    const tab = $('tab-' + btn.dataset.tab);
    if (tab) tab.classList.add('activo');
  });
});

// ---------- DATA LOAD ----------
async function loadAll() {
  const perms = me.permissions || {};
  const tasks = [loadStats(), loadPackages()];
  if (perms.codes)    tasks.push(loadCodes());
  if (perms.channels) tasks.push(loadChannels());
  if (perms.folders)  tasks.push(loadFolders());
  if (perms.movies)   tasks.push(loadMovies());
  if (perms.subadmins) tasks.push(loadSubAdmins());
  await Promise.all(tasks);
}

async function loadStats() {
  const r = await fetch('/api/admin/stats');
  if (!r.ok) return;
  const s = await r.json();
  $('stat-total').textContent = s.total;
  $('stat-active').textContent = s.active;
  $('stat-expired').textContent = s.expired;
  $('stat-channels').textContent = s.channels;
  $('stat-folders').textContent = s.folders;
  $('stat-movies').textContent = s.movies ?? 0;
  $('stat-credits').textContent = me.role === 'super' ? '∞' : (me.credits ?? 0);
}

async function loadCodes() {
  const r = await fetch('/api/admin/codes');
  if (!r.ok) return;
  allCodes = (await r.json()).codes || [];
  renderCodes();
}

function renderCodes() {
  const filter = ($('filter-codes')?.value || '').toUpperCase();
  const status = $('filter-status')?.value || '';
  const tbody = $('codes-tbody');
  let rows = allCodes.filter(c => {
    if (filter && !(c.code.includes(filter) || (c.client_name||'').toUpperCase().includes(filter))) return false;
    if (status === 'active' && !c.is_active) return false;
    if (status === 'expired' && (c.is_active || c.disabled)) return false;
    if (status === 'disabled' && !c.disabled) return false;
    return true;
  });
  if (!rows.length) { tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:40px;color:var(--texto-2)">No hay códigos</td></tr>'; return; }
  tbody.innerHTML = rows.map(c => {
    let badge;
    if (c.disabled) badge = '<span class="badge badge-disabled">Deshabilitado</span>';
    else if (c.is_active) badge = '<span class="badge badge-activo">Activo</span>';
    else badge = '<span class="badge badge-expirado">Expirado</span>';
    return `<tr>
      <td><span class="codigo-mono">${escapeHTML(c.code)}</span></td>
      <td>${escapeHTML(c.client_name || '—')}</td>
      <td title="${fmtDate(c.created_at)}">${fmtDate(c.expires_at)}</td>
      <td>${fmtMs(c.ms_left)}</td>
      <td>${badge}</td>
      <td>${escapeHTML(c.creator || '-')}</td>
      <td>
        <button class="btn btn-ghost btn-pequeno" onclick="editCode(${c.id})">Editar</button>
        <button class="btn btn-ghost btn-pequeno" onclick="toggleCode(${c.id}, ${c.disabled?0:1})">${c.disabled?'Activar':'Desactivar'}</button>
        <button class="btn btn-peligro btn-pequeno" onclick="deleteCode(${c.id})">Borrar</button>
      </td>
    </tr>`;
  }).join('');
}

['filter-codes','filter-status'].forEach(id => $(id)?.addEventListener('input', renderCodes));

window.editCode = (id) => {
  const c = allCodes.find(x => x.id === id);
  if (!c) return;
  const allowed = me.allowed_units || ['minutes','hours','days','months','years'];
  const labels = { minutes: 'Minutos', hours: 'Horas', days: 'Días', months: 'Meses', years: 'Años' };
  const opts = allowed.map(u => `<option value="${u}" ${u==='days'?'selected':''}>${labels[u]||u}</option>`).join('');
  showModal(`
    <h2>Editar código</h2>
    <div class="codigo-mono" style="font-size:22px;text-align:center;letter-spacing:3px;color:var(--azul);margin-bottom:14px">${escapeHTML(c.code)}</div>
    <label>Nombre del cliente</label>
    <input id="ec-client" value="${escapeHTML(c.client_name||'')}" />
    <div style="height:14px"></div>
    <label>Sumar o restar tiempo</label>
    <div class="form-row">
      <div><input id="ec-val" type="number" value="0" placeholder="Ej: 7 ó -3" /></div>
      <div><select id="ec-unit">${opts}</select></div>
    </div>
    <div style="font-size:12px;color:var(--texto-2);margin-top:6px">Usa números negativos para quitar tiempo. Deja en 0 para no cambiar.</div>
    <div class="modal-actions">
      <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
      <button class="btn" id="ec-save">Guardar</button>
    </div>
  `);
  $('ec-save').onclick = async () => {
    const body = { client_name: $('ec-client').value };
    const v = Number($('ec-val').value);
    if (v) { body.adjustValue = v; body.adjustUnit = $('ec-unit').value; }
    const r = await fetch('/api/admin/codes/' + id, { method: 'PATCH', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
    if (r.ok) { closeModal(); toast('Guardado', 'exito'); loadCodes(); loadStats(); }
    else { toast((await r.json()).error, 'error'); }
  };
};
window.toggleCode = async (id, dis) => {
  const r = await fetch('/api/admin/codes/' + id, { method: 'PATCH', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ disabled: !!dis }) });
  if (r.ok) { toast(dis ? 'Desactivado' : 'Activado', 'exito'); loadCodes(); } else { toast((await r.json()).error, 'error'); }
};
window.deleteCode = async (id) => {
  if (!confirm('¿Borrar este código?')) return;
  const r = await fetch('/api/admin/codes/' + id, { method: 'DELETE' });
  if (r.ok) { toast('Borrado', 'exito'); loadCodes(); loadStats(); } else { toast((await r.json()).error, 'error'); }
};

// ---------- CREATE CODES MODAL ----------
$('btn-new-code').addEventListener('click', () => {
  const allowed = me.allowed_units || ['days'];
  const def = me.default_duration || 30;
  const labels = { minutes: 'Minutos', hours: 'Horas', days: 'Días', months: 'Meses', years: 'Años' };
  const optionsHTML = allowed.map(u =>
    `<option value="${u}" ${u==='days'?'selected':''}>${labels[u] || u}</option>`
  ).join('');
  const activePackages = allPackages.filter(p => p.active);
  const isSub = me.role === 'sub';
  const credits = me.credits ?? 0;
  const pkgSection = activePackages.length ? `
    <div style="height:14px"></div>
    <label>Paquete (opcional — establece duración automáticamente)</label>
    <select id="m-package">
      <option value="">— Sin paquete (usar duración manual) —</option>
      ${activePackages.map(p => `<option value="${p.id}" data-val="${p.duration_value}" data-unit="${p.duration_unit}" data-price="${p.price}">${escapeHTML(p.name)} — ${p.duration_value} ${labels[p.duration_unit]||p.duration_unit} (${p.price} crédito${p.price!==1?'s':''})</option>`).join('')}
    </select>
    <div id="m-pkg-info" style="font-size:12px;color:var(--texto-2);margin-top:6px"></div>
  ` : '';
  const creditsWarning = isSub && credits < 1
    ? `<div class="error-msg" style="margin-bottom:14px">⚠️ Sin créditos disponibles (${credits}). Contacta al super admin para recargar.</div>` : '';
  showModal(`
    <h2>Crear código</h2>
    ${creditsWarning}
    <label>Nombre del cliente</label>
    <input id="m-client" type="text" placeholder="Ej: Juan Pérez" autocomplete="off" />
    <div style="height:12px"></div>
    <label>Código (opcional, déjalo vacío para auto-generar)</label>
    <input id="m-code" type="text" placeholder="Ej: JUAN850" maxlength="24" style="text-transform:uppercase" autocomplete="off" />
    ${pkgSection}
    <div style="height:12px"></div>
    <div id="m-dur-section">
      <label>Duración</label>
      <div class="dur-row">
        <button type="button" class="btn btn-ghost btn-pequeno" id="m-down">−</button>
        <input id="m-value" type="number" min="1" value="${def}" />
        <button type="button" class="btn btn-ghost btn-pequeno" id="m-up">+</button>
        <select id="m-unit" style="flex:1">${optionsHTML}</select>
      </div>
    </div>
    <div class="modal-actions">
      <button class="btn btn-ghost" id="m-cancel">Cancelar</button>
      <button class="btn" id="m-submit"${isSub && credits < 1 ? ' disabled' : ''}>Crear código</button>
    </div>
  `);
  $('m-code').addEventListener('input', e => {
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  });
  $('m-up')?.addEventListener('click', () => { $('m-value').value = Math.max(1, Number($('m-value').value || 0) + 1); });
  $('m-down')?.addEventListener('click', () => { $('m-value').value = Math.max(1, Number($('m-value').value || 0) - 1); });
  $('m-cancel').onclick = closeModal;
  if ($('m-package')) {
    $('m-package').addEventListener('change', () => {
      const sel = $('m-package');
      const opt = sel.options[sel.selectedIndex];
      const durSection = $('m-dur-section');
      if (sel.value) {
        const price = Number(opt.dataset.price);
        $('m-pkg-info').textContent = `Costo: ${price} crédito${price!==1?'s':''} de tu saldo (tienes ${credits})`;
        $('m-pkg-info').style.color = credits >= price ? 'var(--exito)' : 'var(--error)';
        durSection.style.opacity = '0.4';
        durSection.style.pointerEvents = 'none';
        $('m-value').value = opt.dataset.val;
        $('m-unit').value = opt.dataset.unit;
      } else {
        $('m-pkg-info').textContent = '';
        durSection.style.opacity = '';
        durSection.style.pointerEvents = '';
      }
    });
  }
  $('m-submit').onclick = async () => {
    const body = {
      client_name: $('m-client').value.trim(),
      code: $('m-code').value.trim(),
      value: Number($('m-value').value) || def,
      unit: $('m-unit').value,
    };
    if (!body.client_name) { toast('Falta el nombre del cliente', 'error'); return; }
    const r = await fetch('/api/admin/codes', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
    const data = await r.json();
    if (!r.ok) { toast(data.error, 'error'); return; }
    closeModal();
    showCodesCreated(data.codes);
    loadCodes(); loadStats();
  };
  setTimeout(() => $('m-client').focus(), 50);
});

function showCodesCreated(codes) {
  const codesText = codes.map(c => c.code).join('\n');
  const linesHTML = codes.map(c => `<div class="created-line"><strong>${escapeHTML(c.client_name||'')}</strong><span class="codigo-mono" style="color:var(--azul);margin-left:auto">${escapeHTML(c.code)}</span></div>`).join('');
  showModal(`
    <h2>Código creado</h2>
    <div class="created-list">${linesHTML}</div>
    <div class="modal-actions">
      <button class="btn btn-ghost" onclick="navigator.clipboard.writeText('${codesText.replace(/\n/g,'\\n')}').then(() => toast('Copiado','exito'))">📋 Copiar</button>
      <button class="btn" onclick="closeModal()">Listo</button>
    </div>
  `);
}

// ---------- CHANNELS ----------
async function loadChannels() {
  const r = await fetch('/api/admin/channels');
  if (!r.ok) return;
  allChannels = (await r.json()).channels || [];
  renderChannels();
  updateCheckerStats();
}

function renderChannels() {
  const filter = ($('filter-channels')?.value || '').toLowerCase();
  const folderId = $('filter-folder')?.value || '';
  const statusFilter = $('filter-channel-status')?.value || '';
  const tbody = $('channels-tbody');
  let rows = allChannels.filter(c => {
    if (filter && !c.name.toLowerCase().includes(filter) && !(c.url||'').toLowerCase().includes(filter)) return false;
    if (folderId === '_none' && c.folder_id) return false;
    if (folderId && folderId !== '_none' && Number(folderId) !== c.folder_id) return false;
    if (statusFilter && c.status !== statusFilter) return false;
    return true;
  });
  if (!rows.length) { tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:40px;color:var(--texto-2)">No hay canales</td></tr>'; return; }
  tbody.innerHTML = rows.map(c => {
    const folder = allFolders.find(f => f.id === c.folder_id);
    let badge = '<span class="badge badge-unknown">Sin verif.</span>';
    if (c.status === 'ok') badge = '<span class="badge badge-ok">OK</span>';
    else if (c.status === 'bad') badge = `<span class="badge badge-bad" title="${escapeHTML(c.check_reason||'')}">No</span>`;
    const logo = c.logo
      ? `<img src="${escapeHTML(c.logo)}" style="width:32px;height:32px;object-fit:contain;border-radius:4px;background:rgba(0,0,0,0.2)" onerror="this.style.display='none'" />`
      : `<div style="width:32px;height:32px;background:rgba(0,0,0,0.3);border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:14px">📺</div>`;
    return `<tr>
      <td><input type="checkbox" class="ch-check" value="${c.id}" /></td>
      <td style="display:flex;align-items:center;gap:10px">${logo}<span>${escapeHTML(c.name)}</span></td>
      <td>${escapeHTML(folder ? folder.name : (c.category || '—'))}</td>
      <td>${badge}</td>
      <td style="font-size:12px;color:var(--texto-2)">${c.last_check ? fmtDate(c.last_check) : '—'}</td>
      <td style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--texto-2)" title="${escapeHTML(c.url)}">${escapeHTML(c.url)}</td>
      <td>
        <button class="btn btn-ghost btn-pequeno" onclick="editChannel(${c.id})">Editar</button>
        <button class="btn btn-peligro btn-pequeno" onclick="deleteChannel(${c.id})">Borrar</button>
      </td>
    </tr>`;
  }).join('');
}

window.editChannel = (id) => {
  const c = allChannels.find(x => x.id === id);
  if (!c) return;
  const folderOpts = '<option value="">— Sin carpeta —</option>' +
    allFolders.map(f => `<option value="${f.id}" ${f.id===c.folder_id?'selected':''}>${escapeHTML(f.name)}</option>`).join('');
  showModal(`
    <h2>Editar canal</h2>
    <label>Nombre</label>
    <input id="ec-name" value="${escapeHTML(c.name)}" />
    <div style="height:10px"></div>
    <label>URL del stream</label>
    <input id="ec-url" value="${escapeHTML(c.url)}" />
    <div style="height:10px"></div>
    <div class="form-row">
      <div><label>Carpeta</label><select id="ec-folder">${folderOpts}</select></div>
      <div><label>Categoría / etiqueta</label><input id="ec-cat" value="${escapeHTML(c.category||'')}" placeholder="Deportes, Noticias..." /></div>
    </div>
    <div style="height:10px"></div>
    <label>Logo (URL de imagen, opcional)</label>
    <div class="form-row">
      <div style="flex:1"><input id="ec-logo" value="${escapeHTML(c.logo||'')}" placeholder="https://..." /></div>
      <div style="flex:0 0 80px;display:flex;align-items:center;justify-content:center">
        <img id="ec-logo-prev" src="${escapeHTML(c.logo||'')}" style="max-width:60px;max-height:60px;object-fit:contain;background:rgba(0,0,0,0.3);border-radius:6px" onerror="this.style.opacity=0.3;this.src='/assets/logo.png'" />
      </div>
    </div>
    <div class="modal-actions">
      <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
      <button class="btn" id="ec-save">Guardar</button>
    </div>
  `);
  $('ec-logo').addEventListener('input', e => { $('ec-logo-prev').src = e.target.value || '/assets/logo.png'; });
  $('ec-save').onclick = async () => {
    const body = {
      name: $('ec-name').value,
      url: $('ec-url').value,
      logo: $('ec-logo').value,
      folder_id: $('ec-folder').value || null,
      category: $('ec-cat').value
    };
    const r = await fetch('/api/admin/channels/' + id, { method: 'PATCH', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
    if (r.ok) { closeModal(); toast('Guardado', 'exito'); loadChannels(); }
    else { toast((await r.json()).error, 'error'); }
  };
};

['filter-channels','filter-folder','filter-channel-status'].forEach(id => $(id)?.addEventListener('input', renderChannels));

$('select-all').addEventListener('change', (e) => {
  qsa('.ch-check').forEach(cb => cb.checked = e.target.checked);
});

$('btn-bulk-delete').addEventListener('click', async () => {
  const ids = qsa('.ch-check:checked').map(cb => Number(cb.value));
  if (!ids.length) { toast('Selecciona al menos uno', 'error'); return; }
  if (!confirm(`¿Borrar ${ids.length} canal(es)?`)) return;
  const r = await fetch('/api/admin/channels/bulk-delete', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ ids }) });
  if (r.ok) { toast(`${ids.length} borrados`, 'exito'); loadChannels(); loadStats(); }
});

window.deleteChannel = async (id) => {
  if (!confirm('¿Borrar este canal?')) return;
  const r = await fetch('/api/admin/channels/' + id, { method: 'DELETE' });
  if (r.ok) { toast('Borrado', 'exito'); loadChannels(); loadStats(); }
};

$('btn-new-channel').addEventListener('click', () => {
  const folderOpts = '<option value="">— Sin carpeta —</option>' + allFolders.map(f => `<option value="${f.id}">${escapeHTML(f.name)}</option>`).join('');
  showModal(`
    <h2>Nuevo canal</h2>
    <label>Nombre</label><input id="ch-name" />
    <div style="height:10px"></div>
    <label>URL (m3u8 o video)</label><input id="ch-url" placeholder="https://..." />
    <div style="height:10px"></div>
    <label>Logo (URL imagen, opcional)</label><input id="ch-logo" placeholder="https://..." />
    <div style="height:10px"></div>
    <div class="form-row">
      <div><label>Carpeta</label><select id="ch-folder">${folderOpts}</select></div>
      <div><label>Categoría</label><input id="ch-cat" placeholder="Deportes, Noticias..." /></div>
    </div>
    <div class="modal-actions">
      <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
      <button class="btn" id="ch-submit">Crear</button>
    </div>
  `);
  $('ch-submit').onclick = async () => {
    const body = {
      name: $('ch-name').value.trim(), url: $('ch-url').value.trim(),
      logo: $('ch-logo').value.trim(), folder_id: $('ch-folder').value || null,
      category: $('ch-cat').value.trim()
    };
    if (!body.name || !body.url) { toast('Nombre y URL requeridos', 'error'); return; }
    const r = await fetch('/api/admin/channels', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
    if (r.ok) { closeModal(); toast('Creado', 'exito'); loadChannels(); loadStats(); }
    else { toast((await r.json()).error, 'error'); }
  };
});

$('btn-import-channels').addEventListener('click', () => {
  const folderOpts = '<option value="">Auto (por group-title) o sin carpeta</option>' + allFolders.map(f => `<option value="${f.id}">${escapeHTML(f.name)}</option>`).join('');
  showModal(`
    <h2>Importar canales</h2>
    <label>Carpeta de destino</label>
    <select id="imp-folder">${folderOpts}</select>
    <div style="height:14px"></div>
    <div class="file-drop" id="imp-drop">
      <input type="file" id="imp-files" multiple webkitdirectory directory accept=".m3u,.m3u8,.txt" style="display:none" />
      <input type="file" id="imp-files-flat" multiple accept=".m3u,.m3u8,.txt" style="display:none" />
      <div><strong>📁 Sube una carpeta entera</strong> o uno o varios archivos .m3u / .m3u8 / .txt</div>
      <div style="margin-top:10px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
        <button type="button" class="btn btn-ghost btn-pequeno" id="pick-folder">Elegir carpeta</button>
        <button type="button" class="btn btn-ghost btn-pequeno" id="pick-files">Elegir archivos</button>
      </div>
      <div id="imp-files-list" style="margin-top:10px;font-size:12px;max-height:140px;overflow:auto;text-align:left"></div>
    </div>
    <div style="height:14px"></div>
    <label>O pega texto: ya sea M3U, "Nombre,url", o un nombre seguido de varias URLs (la 2ª URL será "Nombre 2")</label>
    <textarea id="imp-text" rows="8" placeholder="ESPN
https://example.com/espn-1.m3u8
https://example.com/espn-2.m3u8
Discovery
https://example.com/discovery.m3u8"></textarea>
    <div class="modal-actions">
      <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
      <button class="btn" id="imp-submit">Importar</button>
    </div>
  `);
  const drop = $('imp-drop');
  const fileInp = $('imp-files');
  const fileInpFlat = $('imp-files-flat');
  let pickedFiles = [];
  function refreshFileList() {
    $('imp-files-list').innerHTML = pickedFiles.map(f => `<div>📄 ${escapeHTML(f.webkitRelativePath || f.name)} (${(f.size/1024).toFixed(1)} KB)</div>`).join('');
  }
  $('pick-folder').onclick = () => fileInp.click();
  $('pick-files').onclick = () => fileInpFlat.click();
  fileInp.addEventListener('change', () => { pickedFiles = [...fileInp.files]; refreshFileList(); });
  fileInpFlat.addEventListener('change', () => { pickedFiles = [...fileInpFlat.files]; refreshFileList(); });
  ['dragover','dragenter'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave','drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', e => {
    e.preventDefault();
    pickedFiles = [...e.dataTransfer.files];
    refreshFileList();
  });
  $('imp-submit').onclick = async () => {
    const fd = new FormData();
    fd.append('folder_id', $('imp-folder').value);
    fd.append('text', $('imp-text').value);
    for (const f of pickedFiles) fd.append('files', f, f.name);
    const r = await fetch('/api/admin/channels/import', { method: 'POST', body: fd });
    const data = await r.json();
    if (!r.ok) { toast(data.error, 'error'); return; }
    closeModal();
    toast(`${data.added} canal(es) importado(s)`, 'exito');
    loadChannels(); loadFolders(); loadStats();
  };
});

// ---------- FOLDERS ----------
async function loadFolders() {
  const r = await fetch('/api/admin/folders');
  if (!r.ok) return;
  allFolders = (await r.json()).folders || [];
  renderFolders();
  // Update folder select in channels filter
  const sel = $('filter-folder');
  if (sel) {
    const cur = sel.value;
    sel.innerHTML = '<option value="">Todas las carpetas</option><option value="_none">(Sin carpeta)</option>' +
      allFolders.map(f => `<option value="${f.id}">${escapeHTML(f.name)}</option>`).join('');
    sel.value = cur;
  }
}
function renderFolders() {
  const tbody = $('folders-tbody');
  if (!allFolders.length) { tbody.innerHTML = '<tr><td colspan="3" style="text-align:center;padding:40px;color:var(--texto-2)">No hay carpetas</td></tr>'; return; }
  tbody.innerHTML = allFolders.map(f => `<tr>
    <td>📁 ${escapeHTML(f.name)}</td>
    <td>${f.channel_count}</td>
    <td><button class="btn btn-peligro btn-pequeno" onclick="deleteFolder(${f.id})">Borrar</button></td>
  </tr>`).join('');
}
window.deleteFolder = async (id) => {
  if (!confirm('¿Borrar esta carpeta? Los canales pasarán a "sin carpeta".')) return;
  const r = await fetch('/api/admin/folders/' + id, { method: 'DELETE' });
  if (r.ok) { toast('Borrada', 'exito'); loadFolders(); loadChannels(); loadStats(); }
};
$('btn-new-folder').addEventListener('click', () => {
  const name = prompt('Nombre de la carpeta:');
  if (!name) return;
  fetch('/api/admin/folders', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ name }) })
    .then(r => r.ok ? (toast('Creada', 'exito'), loadFolders(), loadStats()) : toast('Error', 'error'));
});

// ---------- SUBADMINS ----------
const PERM_LIST = [
  { key: 'codes',    label: 'Crear/gestionar códigos' },
  { key: 'channels', label: 'Gestionar canales (M3U)' },
  { key: 'folders',  label: 'Gestionar carpetas' },
  { key: 'movies',   label: 'Gestionar películas' },
  { key: 'checker',  label: 'Verificador de enlaces' },
  { key: 'all_codes', label: 'Ver TODOS los códigos (no solo los propios)' },
];
const UNIT_LIST = [
  { key: 'minutes', label: 'Minutos' },
  { key: 'hours',   label: 'Horas' },
  { key: 'days',    label: 'Días' },
  { key: 'months',  label: 'Meses' },
  { key: 'years',   label: 'Años' },
];

async function loadSubAdmins() {
  const r = await fetch('/api/admin/subadmins');
  if (!r.ok) return;
  const subs = (await r.json()).subadmins || [];
  window._allSubs = subs;
  const tbody = $('subs-tbody');
  if (!subs.length) { tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:40px;color:var(--texto-2)">No hay sub-admins</td></tr>'; return; }
  tbody.innerHTML = subs.map(s => {
    const enabled = PERM_LIST.filter(p => s.permissions && s.permissions[p.key]).map(p => p.label.split(' ')[0]).join(', ');
    return `<tr>
      <td><strong>${escapeHTML(s.username)}</strong></td>
      <td><strong style="font-size:16px">${s.credits}</strong> <span style="font-size:11px;color:var(--texto-2)">créditos</span></td>
      <td style="font-size:12px">${(s.allowed_units||[]).join(', ')}</td>
      <td style="font-size:12px;max-width:240px">${escapeHTML(enabled || 'ninguno')}</td>
      <td style="font-size:12px">${fmtDate(s.created_at)}</td>
      <td>
        <button class="btn btn-ghost btn-pequeno" onclick="adjustSubCreditsModal(${s.id})">💰 Créditos</button>
        <button class="btn btn-ghost btn-pequeno" onclick="editSub(${s.id})">Editar</button>
        <button class="btn btn-peligro btn-pequeno" onclick="deleteSub(${s.id})">Borrar</button>
      </td>
    </tr>`;
  }).join('');
}

window.adjustSubCreditsModal = (id) => {
  const sub = (window._allSubs || []).find(s => s.id === id);
  if (!sub) return;
  showModal(`
    <h2>Ajustar créditos — ${escapeHTML(sub.username)}</h2>
    <p style="color:var(--texto-2);margin-bottom:16px;font-size:13px">Créditos actuales: <strong style="color:var(--texto)">${sub.credits}</strong></p>
    <label>Cantidad (usa + para sumar, − para restar, o un número fijo para establecer)</label>
    <div class="form-row" style="margin-bottom:0">
      <div style="flex:0 0 auto;display:flex;gap:6px;flex-wrap:wrap">
        <button type="button" class="btn btn-ghost btn-pequeno" onclick="setCreditInput('+10')">+10</button>
        <button type="button" class="btn btn-ghost btn-pequeno" onclick="setCreditInput('+25')">+25</button>
        <button type="button" class="btn btn-ghost btn-pequeno" onclick="setCreditInput('+50')">+50</button>
        <button type="button" class="btn btn-ghost btn-pequeno" onclick="setCreditInput('-10')">−10</button>
        <button type="button" class="btn btn-ghost btn-pequeno" onclick="setCreditInput('-25')">−25</button>
      </div>
    </div>
    <div style="height:10px"></div>
    <input id="credit-input" type="text" value="+10" placeholder="Ej: +20, -5, o 100" />
    <div style="height:6px"></div>
    <div id="credit-preview" style="font-size:12px;color:var(--texto-2)"></div>
    <div class="modal-actions">
      <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
      <button class="btn" id="credit-save">Aplicar</button>
    </div>
  `);
  window.setCreditInput = (v) => { $('credit-input').value = v; updateCreditPreview(); };
  function updateCreditPreview() {
    const v = $('credit-input').value.trim();
    if (v.match(/^[+-]\d+$/)) {
      const delta = Number(v);
      const newTotal = Math.max(0, sub.credits + delta);
      $('credit-preview').textContent = `Resultado: ${sub.credits} ${delta >= 0 ? '+' : ''}${delta} = ${newTotal} créditos`;
    } else if (v.match(/^\d+$/)) {
      $('credit-preview').textContent = `Resultado: ${v} créditos (valor fijo)`;
    } else {
      $('credit-preview').textContent = '';
    }
  }
  $('credit-input').addEventListener('input', updateCreditPreview);
  updateCreditPreview();
  $('credit-save').onclick = async () => {
    const v = $('credit-input').value.trim();
    let body;
    if (v.match(/^[+-]\d+$/)) body = { credits: v };
    else if (v.match(/^\d+$/)) body = { credits: Number(v) };
    else { toast('Formato inválido. Usa +10, -5 o 100', 'error'); return; }
    const r = await fetch('/api/admin/subadmins/' + id, { method: 'PATCH', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
    if (r.ok) { closeModal(); toast('Créditos actualizados', 'exito'); loadSubAdmins(); }
    else { toast((await r.json()).error, 'error'); }
  };
};
window.deleteSub = async (id) => {
  if (!confirm('¿Borrar este sub-admin?')) return;
  const r = await fetch('/api/admin/subadmins/' + id, { method: 'DELETE' });
  if (r.ok) { toast('Borrado', 'exito'); loadSubAdmins(); }
};

function subModalHTML(title, sub) {
  const units = UNIT_LIST.map(u => {
    const checked = sub ? (sub.allowed_units||[]).includes(u.key) : (u.key==='days');
    return `<label><input type="checkbox" class="unit-cb" value="${u.key}" ${checked?'checked':''}/> ${u.label}</label>`;
  }).join('');
  const perms = PERM_LIST.map(p => {
    const checked = sub ? !!(sub.permissions && sub.permissions[p.key]) : (p.key === 'codes');
    return `<label><input type="checkbox" class="perm-cb" value="${p.key}" ${checked?'checked':''}/> ${p.label}</label>`;
  }).join('');
  const userField = sub
    ? `<div style="font-size:18px;margin-bottom:14px"><strong>${escapeHTML(sub.username)}</strong></div>`
    : `<label>Usuario</label><input id="sub-user" /><div style="height:10px"></div>
       <label>Clave</label><input id="sub-pass-new" type="password" /><div style="height:10px"></div>`;
  return `
    <h2>${title}</h2>
    ${userField}
    <div class="form-row">
      <div><label>Créditos${sub?' (suma o resta con +/-)':' iniciales'}</label><input id="sub-cred" type="number" value="${sub ? sub.credits : 0}" /></div>
      <div><label>Duración por defecto</label><input id="sub-def" type="number" min="1" value="${sub ? sub.default_duration : 30}" /></div>
    </div>
    <div style="height:14px"></div>
    <label>Unidades de tiempo que puede usar</label>
    <div class="checkbox-group">${units}</div>
    <div style="height:14px"></div>
    <label>Permisos / pestañas que puede usar</label>
    <div class="checkbox-group">${perms}</div>
    ${sub ? '<div style="height:14px"></div><label>Cambiar clave (opcional)</label><input id="sub-pass" type="password" placeholder="Dejar vacío para no cambiar" />' : ''}
    <div class="modal-actions">
      <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
      <button class="btn" id="sub-save">${sub ? 'Guardar' : 'Crear'}</button>
    </div>
  `;
}

window.editSub = (id) => {
  const sub = (window._allSubs || []).find(s => s.id === id);
  if (!sub) return;
  showModal(subModalHTML('Editar sub-administrador', sub));
  $('sub-save').onclick = async () => {
    const allowed_units = qsa('.unit-cb:checked').map(c => c.value);
    const permissions = {};
    PERM_LIST.forEach(p => { permissions[p.key] = false; });
    qsa('.perm-cb:checked').forEach(c => { permissions[c.value] = true; });
    const body = {
      allowed_units,
      permissions,
      default_duration: Number($('sub-def').value) || 30,
      credits: Number($('sub-cred').value),
    };
    const password = $('sub-pass').value;
    if (password) body.password = password;
    const r = await fetch('/api/admin/subadmins/' + id, { method: 'PATCH', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
    if (r.ok) { closeModal(); toast('Guardado', 'exito'); loadSubAdmins(); }
    else { toast((await r.json()).error, 'error'); }
  };
};

$('btn-new-sub').addEventListener('click', () => {
  showModal(subModalHTML('Nuevo sub-administrador', null));
  $('sub-save').onclick = async () => {
    const permissions = {};
    PERM_LIST.forEach(p => { permissions[p.key] = false; });
    qsa('.perm-cb:checked').forEach(c => { permissions[c.value] = true; });
    const body = {
      username: $('sub-user').value.trim(),
      password: $('sub-pass-new').value,
      credits: Number($('sub-cred').value) || 0,
      default_duration: Number($('sub-def').value) || 30,
      allowed_units: qsa('.unit-cb:checked').map(c => c.value),
      permissions,
    };
    if (!body.username || !body.password) { toast('Usuario y clave requeridos', 'error'); return; }
    const r = await fetch('/api/admin/subadmins', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
    if (r.ok) { closeModal(); toast('Creado', 'exito'); loadSubAdmins(); }
    else { toast((await r.json()).error, 'error'); }
  };
});

// ---------- CHECKER ----------
function updateCheckerStats() {
  const ok = allChannels.filter(c => c.status === 'ok').length;
  const badChannels = allChannels.filter(c => c.status === 'bad');
  const unk = allChannels.filter(c => c.status === 'unknown' || !c.status).length;
  if ($('ok-count')) $('ok-count').textContent = ok;
  if ($('bad-count')) $('bad-count').textContent = badChannels.length;
  if ($('unknown-count')) $('unknown-count').textContent = unk;
  renderBadChannelsList(badChannels);
}

function renderBadChannelsList(badChannels) {
  const sec = $('bad-channels-section');
  const tbody = $('bad-channels-tbody');
  if (!sec || !tbody) return;
  if (!badChannels.length) { sec.style.display = 'none'; return; }
  sec.style.display = '';
  tbody.innerHTML = badChannels.map(c => {
    const folder = allFolders.find(f => f.id === c.folder_id);
    return `<tr>
      <td>${escapeHTML(c.name)}</td>
      <td>${escapeHTML(folder ? folder.name : (c.category || '—'))}</td>
      <td style="color:var(--error);font-size:12px">${escapeHTML(c.check_reason || '—')}</td>
      <td style="font-size:11px;color:var(--texto-2);max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeHTML(c.url)}">${escapeHTML(c.url)}</td>
      <td>
        <button class="btn btn-peligro btn-pequeno" onclick="deleteChannel(${c.id})">Borrar</button>
      </td>
    </tr>`;
  }).join('');
}

$('btn-check-all').addEventListener('click', async () => {
  const r = await fetch('/api/admin/channels/check', { method: 'POST', headers: {'Content-Type':'application/json'}, body: '{}' });
  const data = await r.json();
  if (!r.ok) { toast(data.error, 'error'); return; }
  toast(`Verificando ${data.total} canales...`, 'exito');
  pollChecker();
});

async function pollChecker() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    const r = await fetch('/api/admin/channels/check/progress');
    if (!r.ok) return;
    const p = await r.json();
    const pct = p.total ? Math.floor((p.done / p.total) * 100) : 0;
    $('check-progress').style.width = pct + '%';
    $('check-status').textContent = p.running
      ? `Verificando: ${p.done}/${p.total} — ✅ ${p.ok} | ❌ ${p.fail}`
      : (p.total ? `Listo: ${p.done}/${p.total} — ✅ ${p.ok} | ❌ ${p.fail}` : 'Listo.');
    if (!p.running) {
      clearInterval(pollTimer); pollTimer = null;
      loadChannels();
    }
  }, 1000);
}


// ---------- MOVIES ----------
async function loadMovies() {
  const r = await fetch('/api/admin/movies');
  if (!r.ok) return;
  allMovies = (await r.json()).movies || [];
  renderMovies();
  // refresh categories filter
  const sel = $('filter-movie-cat');
  if (sel) {
    const cur = sel.value;
    const cats = [...new Set(allMovies.map(m => m.category).filter(Boolean))].sort();
    sel.innerHTML = '<option value="">Todas las categorías</option><option value="__none__">(Sin categoría)</option>' +
      cats.map(c => `<option value="${escapeHTML(c)}">${escapeHTML(c)}</option>`).join('');
    sel.value = cur;
  }
}

function renderMovies() {
  const filter = ($('filter-movies')?.value || '').toLowerCase();
  const cat = $('filter-movie-cat')?.value || '';
  const status = $('filter-movie-status')?.value || '';
  const tbody = $('movies-tbody');
  let rows = allMovies.filter(m => {
    if (filter && !m.title.toLowerCase().includes(filter)) return false;
    if (cat === '__none__' && m.category) return false;
    if (cat && cat !== '__none__' && m.category !== cat) return false;
    if (status && m.status !== status) return false;
    return true;
  });
  if (!rows.length) { tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:40px;color:var(--texto-2)">No hay películas</td></tr>'; return; }
  tbody.innerHTML = rows.map(m => {
    let badge = '<span class="badge badge-unknown">Sin verif.</span>';
    if (m.status === 'ok') badge = '<span class="badge badge-ok">OK</span>';
    else if (m.status === 'bad') badge = `<span class="badge badge-bad" title="${escapeHTML(m.check_reason||'')}">No</span>`;
    const poster = m.poster
      ? `<img src="${escapeHTML(m.poster)}" style="width:42px;height:60px;object-fit:cover;border-radius:4px" onerror="this.style.display='none'" />`
      : `<div style="width:42px;height:60px;background:rgba(0,0,0,0.4);border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:18px">🎬</div>`;
    return `<tr>
      <td><input type="checkbox" class="mv-check" value="${m.id}" /></td>
      <td>${poster}</td>
      <td>${escapeHTML(m.title)}</td>
      <td>${escapeHTML(m.category || '—')}</td>
      <td>${m.year || '—'}</td>
      <td>${badge}</td>
      <td style="max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--texto-2)" title="${escapeHTML(m.url)}">${escapeHTML(m.url)}</td>
      <td><button class="btn btn-peligro btn-pequeno" onclick="deleteMovie(${m.id})">Borrar</button></td>
    </tr>`;
  }).join('');
}

['filter-movies','filter-movie-cat','filter-movie-status'].forEach(id => $(id)?.addEventListener('input', renderMovies));

$('select-all-movies').addEventListener('change', (e) => {
  qsa('.mv-check').forEach(cb => cb.checked = e.target.checked);
});

$('btn-bulk-delete-movies').addEventListener('click', async () => {
  const ids = qsa('.mv-check:checked').map(cb => Number(cb.value));
  if (!ids.length) { toast('Selecciona al menos una', 'error'); return; }
  if (!confirm(`¿Borrar ${ids.length} película(s)?`)) return;
  const r = await fetch('/api/admin/movies/bulk-delete', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ ids }) });
  if (r.ok) { toast(`${ids.length} borradas`, 'exito'); loadMovies(); loadStats(); }
});

window.deleteMovie = async (id) => {
  if (!confirm('¿Borrar esta película?')) return;
  const r = await fetch('/api/admin/movies/' + id, { method: 'DELETE' });
  if (r.ok) { toast('Borrada', 'exito'); loadMovies(); loadStats(); }
};

$('btn-new-movie').addEventListener('click', () => {
  showModal(`
    <h2>Nueva película</h2>
    <label>Título</label><input id="mv-title" />
    <div style="height:10px"></div>
    <label>URL del video (m3u8 / mp4 / etc.)</label><input id="mv-url" placeholder="https://..." />
    <div style="height:10px"></div>
    <div class="form-row">
      <div><label>Categoría / Género</label><input id="mv-cat" placeholder="Acción, Comedia..." /></div>
      <div><label>Año</label><input id="mv-year" type="number" min="1900" max="2099" /></div>
    </div>
    <label>Póster (URL imagen, opcional)</label><input id="mv-poster" placeholder="https://..." />
    <div style="height:10px"></div>
    <label>Descripción (opcional)</label>
    <textarea id="mv-desc" rows="3"></textarea>
    <div class="modal-actions">
      <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
      <button class="btn" id="mv-submit">Crear</button>
    </div>
  `);
  $('mv-submit').onclick = async () => {
    const body = {
      title: $('mv-title').value.trim(),
      url: $('mv-url').value.trim(),
      category: $('mv-cat').value.trim(),
      year: $('mv-year').value,
      poster: $('mv-poster').value.trim(),
      description: $('mv-desc').value.trim()
    };
    if (!body.title || !body.url) { toast('Título y URL requeridos', 'error'); return; }
    const r = await fetch('/api/admin/movies', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
    if (r.ok) { closeModal(); toast('Creada', 'exito'); loadMovies(); loadStats(); }
    else { toast((await r.json()).error, 'error'); }
  };
});

$('btn-import-movies').addEventListener('click', () => {
  showModal(`
    <h2>Importar películas</h2>
    <label>Categoría por defecto (opcional, si los items no traen group-title)</label>
    <input id="imv-cat" placeholder="Ej: Acción, Estrenos 2026..." />
    <div style="height:14px"></div>
    <div class="file-drop" id="imv-drop">
      <input type="file" id="imv-files" multiple accept=".m3u,.m3u8,.txt" style="display:none" />
      <div>📁 Click o arrastra archivos .m3u/.m3u8/.txt aquí</div>
      <div id="imv-files-list" style="margin-top:8px;font-size:12px"></div>
    </div>
    <div style="height:14px"></div>
    <label>O pega contenido directamente</label>
    <textarea id="imv-text" rows="8" placeholder="#EXTM3U
#EXTINF:-1 tvg-logo=&quot;poster.jpg&quot; group-title=&quot;Acción&quot;,Mi Película (2024)
https://example.com/movie.mp4

o simplemente:
Película,https://example.com/movie.mp4"></textarea>
    <div class="modal-actions">
      <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
      <button class="btn" id="imv-submit">Importar</button>
    </div>
  `);
  const drop = $('imv-drop');
  const fileInp = $('imv-files');
  drop.addEventListener('click', () => fileInp.click());
  fileInp.addEventListener('change', () => {
    $('imv-files-list').innerHTML = [...fileInp.files].map(f => `<div>📄 ${escapeHTML(f.name)} (${(f.size/1024).toFixed(1)} KB)</div>`).join('');
  });
  ['dragover','dragenter'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave','drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', e => {
    e.preventDefault();
    const dt = new DataTransfer();
    for (const f of e.dataTransfer.files) dt.items.add(f);
    fileInp.files = dt.files;
    fileInp.dispatchEvent(new Event('change'));
  });
  $('imv-submit').onclick = async () => {
    const fd = new FormData();
    fd.append('category', $('imv-cat').value);
    fd.append('text', $('imv-text').value);
    for (const f of fileInp.files) fd.append('files', f);
    const r = await fetch('/api/admin/movies/import', { method: 'POST', body: fd });
    const data = await r.json();
    if (!r.ok) { toast(data.error, 'error'); return; }
    closeModal();
    toast(`${data.added} película(s) importada(s)`, 'exito');
    loadMovies(); loadStats();
  };
});

$('btn-check-movies').addEventListener('click', async () => {
  const r = await fetch('/api/admin/movies/check', { method: 'POST', headers: {'Content-Type':'application/json'}, body: '{}' });
  const data = await r.json();
  if (!r.ok) { toast(data.error, 'error'); return; }
  if (!data.total) { toast('No hay películas para verificar', 'error'); return; }
  toast(`Verificando ${data.total} películas...`, 'exito');
  $('movie-check-card').style.display = '';
  pollMovieChecker();
});

async function pollMovieChecker() {
  if (moviePollTimer) clearInterval(moviePollTimer);
  moviePollTimer = setInterval(async () => {
    const r = await fetch('/api/admin/movies/check/progress');
    if (!r.ok) return;
    const p = await r.json();
    const pct = p.total ? Math.floor((p.done / p.total) * 100) : 0;
    $('movie-check-progress').style.width = pct + '%';
    $('movie-check-status').textContent = p.running
      ? `Verificando: ${p.done}/${p.total} — ✅ ${p.ok} | ❌ ${p.fail}`
      : (p.total ? `Listo: ${p.done}/${p.total} — ✅ ${p.ok} | ❌ ${p.fail}` : 'Listo.');
    if (!p.running) {
      clearInterval(moviePollTimer); moviePollTimer = null;
      loadMovies();
    }
  }, 1000);
}

// ---------- PACKAGES ----------
async function loadPackages() {
  const r = await fetch('/api/admin/packages');
  if (!r.ok) return;
  allPackages = (await r.json()).packages || [];
  renderPackages();
}

const UNIT_LABELS = { minutes: 'Minutos', hours: 'Horas', days: 'Días', months: 'Meses', years: 'Años' };

function renderPackages() {
  const tbody = $('packages-tbody');
  if (!tbody) return;
  if (!allPackages.length) {
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:40px;color:var(--texto-2)">No hay paquetes. Crea uno con el botón de arriba.</td></tr>';
    return;
  }
  tbody.innerHTML = allPackages.map(p => `<tr>
    <td><strong>${escapeHTML(p.name)}</strong></td>
    <td>${p.duration_value} ${UNIT_LABELS[p.duration_unit] || p.duration_unit}</td>
    <td><span style="font-size:18px;font-weight:700;color:var(--azul)">${p.price}</span> crédito(s)</td>
    <td>${p.active ? '<span class="badge badge-activo">Activo</span>' : '<span class="badge badge-disabled">Inactivo</span>'}</td>
    <td>
      <button class="btn btn-ghost btn-pequeno" onclick="editPackage(${p.id})">Editar</button>
      <button class="btn btn-ghost btn-pequeno" onclick="togglePackage(${p.id}, ${p.active})">${p.active ? 'Desactivar' : 'Activar'}</button>
      <button class="btn btn-peligro btn-pequeno" onclick="deletePackage(${p.id})">Borrar</button>
    </td>
  </tr>`).join('');
}

function packageModalHTML(title, pkg) {
  const unitOpts = ['minutes','hours','days','months','years'].map(u =>
    `<option value="${u}" ${pkg?.duration_unit === u ? 'selected' : (u === 'days' && !pkg ? 'selected' : '')}>${UNIT_LABELS[u]}</option>`
  ).join('');
  return `
    <h2>${title}</h2>
    <label>Nombre del paquete</label>
    <input id="pkg-name" value="${escapeHTML(pkg?.name || '')}" placeholder="Ej: Plan Mensual" />
    <div style="height:12px"></div>
    <label>Duración</label>
    <div class="dur-row">
      <button type="button" class="btn btn-ghost btn-pequeno" id="pkg-down">−</button>
      <input id="pkg-val" type="number" min="1" value="${pkg?.duration_value || 30}" style="max-width:90px;text-align:center" />
      <button type="button" class="btn btn-ghost btn-pequeno" id="pkg-up">+</button>
      <select id="pkg-unit" style="flex:1">${unitOpts}</select>
    </div>
    <div style="height:12px"></div>
    <label>Precio en créditos</label>
    <input id="pkg-price" type="number" min="0" value="${pkg?.price ?? 1}" />
    <div style="font-size:11px;color:var(--texto-2);margin-top:6px">Cuántos créditos se descuenta al sub-admin cada vez que usa este paquete para crear un código.</div>
    <div class="modal-actions">
      <button class="btn btn-ghost" onclick="closeModal()">Cancelar</button>
      <button class="btn" id="pkg-save">${pkg ? 'Guardar' : 'Crear'}</button>
    </div>
  `;
}

$('btn-new-package')?.addEventListener('click', () => {
  showModal(packageModalHTML('Nuevo paquete', null));
  $('pkg-up').onclick = () => { $('pkg-val').value = Math.max(1, Number($('pkg-val').value || 0) + 1); };
  $('pkg-down').onclick = () => { $('pkg-val').value = Math.max(1, Number($('pkg-val').value || 0) - 1); };
  $('pkg-save').onclick = async () => {
    const body = {
      name: $('pkg-name').value.trim(),
      duration_value: Number($('pkg-val').value),
      duration_unit: $('pkg-unit').value,
      price: Number($('pkg-price').value) || 0,
      active: 1,
    };
    if (!body.name) { toast('Falta el nombre', 'error'); return; }
    if (!body.duration_value) { toast('Duración inválida', 'error'); return; }
    const r = await fetch('/api/admin/packages', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
    if (r.ok) { closeModal(); toast('Paquete creado', 'exito'); loadPackages(); }
    else { toast((await r.json()).error, 'error'); }
  };
});

window.editPackage = (id) => {
  const pkg = allPackages.find(p => p.id === id);
  if (!pkg) return;
  showModal(packageModalHTML('Editar paquete', pkg));
  $('pkg-up').onclick = () => { $('pkg-val').value = Math.max(1, Number($('pkg-val').value || 0) + 1); };
  $('pkg-down').onclick = () => { $('pkg-val').value = Math.max(1, Number($('pkg-val').value || 0) - 1); };
  $('pkg-save').onclick = async () => {
    const body = {
      name: $('pkg-name').value.trim(),
      duration_value: Number($('pkg-val').value),
      duration_unit: $('pkg-unit').value,
      price: Number($('pkg-price').value) || 0,
    };
    if (!body.name) { toast('Falta el nombre', 'error'); return; }
    const r = await fetch('/api/admin/packages/' + id, { method: 'PATCH', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
    if (r.ok) { closeModal(); toast('Guardado', 'exito'); loadPackages(); }
    else { toast((await r.json()).error, 'error'); }
  };
};

window.togglePackage = async (id, active) => {
  const r = await fetch('/api/admin/packages/' + id, { method: 'PATCH', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ active: active ? 0 : 1 }) });
  if (r.ok) { toast(active ? 'Desactivado' : 'Activado', 'exito'); loadPackages(); }
};

window.deletePackage = async (id) => {
  if (!confirm('¿Borrar este paquete?')) return;
  const r = await fetch('/api/admin/packages/' + id, { method: 'DELETE' });
  if (r.ok) { toast('Borrado', 'exito'); loadPackages(); }
};

// ---------- MODAL ----------
function showModal(html) {
  $('modal-root').innerHTML = `<div class="modal-bg" id="modal-bg"><div class="modal">${html}</div></div>`;
  $('modal-bg').addEventListener('click', (e) => { if (e.target.id === 'modal-bg') closeModal(); });
}
function closeModal() { $('modal-root').innerHTML = ''; }
window.closeModal = closeModal;

// Auto-refresh stats every 30s
setInterval(() => { if (me) loadStats(); }, 30000);

// ---------- INIT ----------
checkAuth();
