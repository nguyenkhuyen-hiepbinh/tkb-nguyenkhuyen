/* ── Constants ── */
const DAYS  = ['Hai','Ba','Tư','Năm','Sáu','Bảy'];
const TIETS = [1,2,3,4,5,6,7,8,9,10];
const HOC_KY_OPTIONS = ['Học kỳ 1','Học kỳ 2','Hè'];

let ctxId    = null;   // current context (namhoc_hocky) id
let ctxNamHoc = '';
let ctxHocKy  = '';
let allContexts = [];
let currentSchedule = {};
let currentClasses  = [];
let currentVersion  = null;

function el(html){ const d=document.createElement('div'); d.innerHTML=html.trim(); return d.firstChild; }
function esc(s){ return (s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
function foldVN(s){ return (s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d'); }
function buoiOf(t){ return t<=5?'Sáng':'Chiều'; }

/* ── API helpers ── */
async function api(url, opts={}){
  const r = await fetch(url, {headers:{'Content-Type':'application/json'}, ...opts});
  if(!r.ok){ const e=await r.json().catch(()=>({error:r.statusText})); throw new Error(e.error||r.statusText); }
  return r.json();
}
async function apiGet(url){ return api(url); }
async function apiPost(url, data){ return api(url,{method:'POST',body:JSON.stringify(data)}); }
async function apiPut(url, data){ return api(url,{method:'PUT',body:JSON.stringify(data)}); }
async function apiDel(url){ return api(url,{method:'DELETE'}); }

/* ── Context selector ── */
async function loadContexts(){
  allContexts = await apiGet('/api/contexts');
  renderContextSelector();
}
function renderContextSelector(){
  const namHocs = [...new Set(allContexts.map(c=>c.nam_hoc))].sort();
  const selNH = document.getElementById('selNamHoc');
  const selHK = document.getElementById('selHocKy');
  selNH.innerHTML = namHocs.map(y=>`<option value="${y}" ${y===ctxNamHoc?'selected':''}>Năm học ${y}</option>`).join('');
  const hkForCurrent = HOC_KY_OPTIONS;
  selHK.innerHTML = hkForCurrent.map(k=>`<option value="${k}" ${k===ctxHocKy?'selected':''}>${k}</option>`).join('');
  refreshEffDate();
}
async function switchContext(namHoc, hocKy){
  ctxNamHoc = namHoc; ctxHocKy = hocKy;
  let ctx = allContexts.find(c=>c.nam_hoc===namHoc && c.hoc_ky===hocKy);
  if(!ctx){
    ctx = await apiPost('/api/contexts',{nam_hoc:namHoc, hoc_ky:hocKy});
    allContexts.push(ctx);
  }
  ctxId = ctx.id;
  await refreshCurrentTKB();
  renderContextSelector();
  const active = document.querySelector('.nav-item.active');
  renderPage(active?active.dataset.page:'overview');
}
async function refreshCurrentTKB(){
  if(!ctxId) return;
  const d = await apiGet(`/api/tkb/${ctxId}/current`);
  currentVersion  = d.version;
  currentSchedule = d.schedule;
  currentClasses  = d.classes;
  refreshEffDate();
  updateBadges();
}
function refreshEffDate(){
  const pill = document.getElementById('effDatePill');
  if(!pill) return;
  if(!currentVersion){
    pill.innerHTML = `Chưa có dữ liệu cho <b>${ctxNamHoc} · ${ctxHocKy}</b>`;
  } else {
    const d = currentVersion.ngay_ap_dung;
    const fmt = d ? d.split('-').reverse().join('/') : 'chưa rõ';
    pill.innerHTML = `Áp dụng từ: <b>${fmt}</b>`;
  }
}
function updateTopMeta(){
  document.getElementById('topMeta').textContent =
    `${ctxNamHoc} · ${ctxHocKy} · ${currentClasses.length} lớp`;
}

/* ── Nav ── */
const PAGES = [
  {id:'overview',  label:'Tổng quan'},
  {id:'roster',    label:'DS Giáo viên'},
  {id:'update',    label:'Cập nhật TKB mới'},
  {id:'tracuu',    label:'Tra cứu TKB'},
  {id:'thongke',   label:'Thống kê'},
  {id:'trunglich', label:'Báo cáo trùng lịch', badge:true},
];
function buildNav(){
  const nav = document.getElementById('navList');
  nav.innerHTML = '';
  PAGES.forEach((p,i)=>{
    const item = el(`<div class="nav-item" data-page="${p.id}">
      <span class="num">${String(i).padStart(2,'0')}</span>
      <span>${p.label}</span>
      ${p.badge?'<span class="nav-badge" id="badge-trunglich"></span>':''}
    </div>`);
    item.addEventListener('click',()=>{ document.getElementById('sidebar').classList.remove('open'); goTo(p.id); });
    nav.appendChild(item);
  });
}
async function updateBadges(){
  if(!ctxId) return;
  try {
    const conflicts = await apiGet(`/api/trunglich/${ctxId}`);
    const b = document.getElementById('badge-trunglich');
    if(b){ if(conflicts.length){ b.textContent=conflicts.length; b.classList.add('show'); } else b.classList.remove('show'); }
  } catch(e){}
}
function goTo(pageId){
  document.querySelectorAll('.nav-item').forEach(n=>n.classList.toggle('active',n.dataset.page===pageId));
  const p = PAGES.find(x=>x.id===pageId);
  document.getElementById('pageTitle').textContent = p?.label||pageId;
  renderPage(pageId);
  updateTopMeta();
}
function renderPage(id){
  const c = document.getElementById('content');
  c.innerHTML = '';
  try { c.appendChild(RENDER[id]()); } catch(e){ c.innerHTML=`<div class="card"><div class="empty-state" style="color:var(--conflict);">Lỗi: ${esc(e.message)}</div></div>`; console.error(e); }
}

/* ── Week grid ── */
function renderWeekGrid(byDay, cellFn){
  let h = `<div class="table-wrap"><table class="grid-table"><thead><tr><th>Buổi / Tiết</th>`;
  DAYS.forEach(d=>h+=`<th class="daycol">Thứ ${d}</th>`);
  h += '</tr></thead><tbody>';
  TIETS.forEach(tiet=>{
    const buoi = tiet<=5?'Sáng':'Chiều';
    const border = (tiet===1||tiet===6)?'border-top:2px solid var(--navy-2);':'';
    h += `<tr style="${border}"><th style="text-align:center;background:var(--parchment-2);color:var(--ink);white-space:nowrap;">${buoi} – Tiết ${tiet}</th>`;
    DAYS.forEach(d=>{ const entry=(byDay[d]||{})[tiet]; const{text,cls}=cellFn(entry,d,tiet); h+=`<td class="${cls||''}" style="${border}">${text}</td>`; });
    h += '</tr>';
  });
  return h + '</tbody></table></div>';
}

/* ── Tabbed page wrapper ── */
function renderTabbedPage(tabs, activeRef){
  const wrap = el('<div></div>');
  const bar = el('<div class="subtabs"></div>');
  tabs.forEach(t=>{ const btn=el(`<button type="button" class="subtab-btn">${t.label}</button>`); btn.addEventListener('click',()=>{ activeRef.current=t.id; redraw(); }); btn.dataset.id=t.id; bar.appendChild(btn); });
  wrap.appendChild(bar);
  const slot = el('<div></div>');
  wrap.appendChild(slot);
  function redraw(){
    bar.querySelectorAll('.subtab-btn').forEach(b=>b.classList.toggle('active',b.dataset.id===activeRef.current));
    slot.innerHTML='';
    const tab = tabs.find(t=>t.id===activeRef.current)||tabs[0];
    const result = tab.render();
    if(result instanceof Promise){ slot.innerHTML='<div class="loading">Đang tải...</div>'; result.then(node=>{ slot.innerHTML=''; slot.appendChild(node); }); }
    else if(result) slot.appendChild(result);
  }
  redraw();
  return wrap;
}

/* ── CSV export ── */
function exportTableCSV(tableId, filename){
  const tbl = document.getElementById(tableId);
  if(!tbl) return;
  const rows = [...tbl.querySelectorAll('tr')];
  const csv = '\ufeff' + rows.map(r=>[...r.children].map(c=>{ let t=c.textContent.replace(/\s+/g,' ').trim(); if(t.includes(','))t=`"${t}"`; return t; }).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  a.download = filename; a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),2000);
}

/* ─────────────────────────────────────────────
   PAGES
───────────────────────────────────────────── */

/* Overview */
function renderOverview(){
  const wrap = el('<div></div>');
  wrap.appendChild(el(`<p class="lede">Hệ thống thời khóa biểu <b>${ctxNamHoc} · ${ctxHocKy}</b>. Dữ liệu lưu trực tiếp trên server — mọi người xem cùng một bản, luôn cập nhật.</p>`));
  const stats = el('<div class="stat-row"></div>');
  const ngay = currentVersion?.ngay_ap_dung?.split('-').reverse().join('/') || '—';
  [[ngay,'Áp dụng từ'],[currentClasses.length,'Lớp']].forEach(([big,lbl])=>
    stats.appendChild(el(`<div class="stat"><div class="big">${big}</div><div class="lbl">${lbl}</div></div>`)));
  wrap.appendChild(stats);
  // async stats
  if(ctxId){
    Promise.all([apiGet(`/api/thongke/gv/${ctxId}`), apiGet(`/api/trunglich/${ctxId}`)]).then(([gvs, conflicts])=>{
      const total = gvs.reduce((s,g)=>s+g.total,0);
      const extraStats = [
        [gvs.length,'Giáo viên'],
        [total,'Tổng tiết/tuần'],
        [conflicts.length,'Trùng lịch'],
      ];
      extraStats.forEach(([big,lbl])=>
        stats.appendChild(el(`<div class="stat"><div class="big">${big}</div><div class="lbl">${lbl}</div></div>`)));
    }).catch(()=>{});
  }
  wrap.appendChild(el(`<div class="card">
    <h2>Hướng dẫn nhanh</h2>
    <ul style="font-size:13.5px;line-height:1.8;padding-left:20px;">
      <li><b>DS Giáo viên</b> — thêm/sửa/xóa GV, tải từ file "Tiết dạy giáo viên".</li>
      <li><b>Cập nhật TKB mới</b> — tải file Excel TKB lên, xem trước ô thay đổi (tô cam), xác nhận để lưu. Lịch sử các bản cũ được giữ lại.</li>
      <li><b>Tra cứu TKB</b> — xem TKB cả tuần theo Lớp hoặc Giáo viên (gõ tên để tìm nhanh).</li>
      <li><b>Thống kê</b> — số tiết/GV, số tiết theo môn/lớp, số GV theo Tổ chuyên môn/Khối.</li>
      <li><b>Báo cáo trùng lịch</b> — phát hiện GV bị xếp 2 lớp cùng một tiết.</li>
    </ul>
  </div>`));
  return wrap;
}

/* DS Giáo viên */
function renderRoster(){
  const wrap = el('<div></div>');
  wrap.appendChild(el(`<p class="lede">Danh sách giáo viên — tên viết tắt phải khớp với ký hiệu GV trong file TKB. Cột "Lớp dạy" tự tính từ TKB hiện hành.</p>`));
  const card = el(`<div class="card">
    <div class="btnrow" style="margin-top:0;">
      <button type="button" id="btnAddGV" class="gold">+ Thêm giáo viên</button>
      <label class="secondary" style="display:inline-flex;align-items:center;gap:8px;border:1px solid var(--rule);padding:9px 16px;border-radius:7px;cursor:pointer;">
        ⬆ Cập nhật DS từ file
        <input type="file" id="fileRosterUpload" accept=".xls,.xlsx" style="display:none;">
      </label>
      <label style="display:flex;align-items:center;gap:6px;font-size:13px;color:var(--ink-dim);cursor:pointer;text-transform:none;letter-spacing:0;">
        <input type="checkbox" id="chkReplace" checked> Thay thế toàn bộ danh sách cũ
      </label>
      <button type="button" id="btnExportRoster" class="secondary">⬇ CSV</button>
    </div>
    <div id="rosterStatus" style="margin-top:8px;font-size:13px;"></div>
    <div class="table-wrap" style="margin-top:12px;"><table id="rosterTable"><thead><tr>
      <th>TT</th><th>Tên viết tắt</th><th>Họ và tên</th><th>Tổ chuyên môn</th><th>Lớp đang dạy</th><th style="width:110px;"></th>
    </tr></thead><tbody id="rosterBody"><tr><td colspan="6" class="empty-state">Đang tải...</td></tr></tbody></table></div>
    <footer class="note">Bấm "Sửa" để chỉnh, "Lưu" để xác nhận, "Hủy" để bỏ qua.</footer>
  </div>`);
  wrap.appendChild(card);

  // Modal for add/edit
  const modal = el(`<div class="modal-overlay" id="gvModal">
    <div class="modal">
      <h2 id="modalTitle">Thêm giáo viên</h2>
      <input type="hidden" id="modalGvId">
      <div class="field"><label>Tên viết tắt</label><input type="text" id="maMa" placeholder="M.Hà, X.Loan..."></div>
      <div class="field"><label>Họ và tên</label><input type="text" id="maHoTen" placeholder="Lê Thị Mỹ Hà"></div>
      <div class="field"><label>Tổ chuyên môn</label><input type="text" id="maMon" placeholder="Anh, Toán, Văn..."></div>
      <div class="modal-btns">
        <button type="button" class="ghost" id="btnModalCancel">Hủy</button>
        <button type="button" class="gold" id="btnModalSave">Lưu</button>
      </div>
    </div>
  </div>`);
  document.body.appendChild(modal);
  modal.querySelector('#btnModalCancel').addEventListener('click',()=>modal.classList.remove('open'));

  let editingId = null;
  let gvlop = {};
  let gvList = [];

  async function loadRoster(){
    if(!ctxId) return;
    gvList = await apiGet(`/api/giaovien/${ctxId}`);
    // Build gv->lop map from current schedule
    gvlop = {};
    Object.entries(currentSchedule).forEach(([lop, entries])=>{
      entries.forEach(e=>{ const ma=(e.gv||'').split('(')[0].trim(); if(ma){ if(!gvlop[ma])gvlop[ma]=[]; gvlop[ma].push(lop); } });
    });
    const tbody = document.getElementById('rosterBody');
    if(!tbody) return;
    tbody.innerHTML = '';
    gvList.forEach((g,i)=>{
      const lop = [...new Set(gvlop[g.ma]||[])].sort().join(', ') || (currentClasses.length?'—':'(chưa có TKB)');
      const tr = el(`<tr data-id="${g.id}">
        <td class="num">${i+1}</td>
        <td>${esc(g.ma)}</td><td>${esc(g.ho+' '+g.ten)}</td><td>${esc(g.mon)}</td>
        <td style="font-size:12px;color:var(--ink-dim);">${esc(lop)}</td>
        <td style="white-space:nowrap;">
          <button type="button" class="ghost btnEdit" style="padding:4px 9px;font-size:12px;">Sửa</button>
          <button type="button" class="ghost btnDel" style="padding:4px 9px;font-size:12px;">Xóa</button>
        </td>
      </tr>`);
      tr.querySelector('.btnEdit').addEventListener('click',()=>openModal(g));
      tr.querySelector('.btnDel').addEventListener('click',async ()=>{
        if(!confirm('Xóa giáo viên này?')) return;
        await apiDel(`/api/giaovien/item/${g.id}`);
        await loadRoster();
      });
      tbody.appendChild(tr);
    });
    if(!gvList.length) tbody.innerHTML='<tr><td colspan="6" class="empty-state">Chưa có giáo viên nào — bấm "+ Thêm giáo viên" hoặc "Cập nhật DS từ file".</td></tr>';
  }

  function openModal(g=null){
    editingId = g?.id || null;
    modal.querySelector('#modalTitle').textContent = g ? 'Sửa giáo viên' : 'Thêm giáo viên';
    modal.querySelector('#maMa').value = g?.ma || '';
    modal.querySelector('#maHoTen').value = g ? `${g.ho||''} ${g.ten||''}`.trim() : '';
    modal.querySelector('#maMon').value = g?.mon || '';
    modal.classList.add('open');
    modal.querySelector('#maMa').focus();
  }

  modal.querySelector('#btnModalSave').addEventListener('click', async ()=>{
    const ma = modal.querySelector('#maMa').value.trim();
    const hoTen = modal.querySelector('#maHoTen').value.trim();
    const mon = modal.querySelector('#maMon').value.trim();
    const parts = hoTen.split(/\s+/).filter(Boolean);
    const ten = parts.pop()||''; const ho = parts.join(' ');
    if(editingId){
      await apiPut(`/api/giaovien/item/${editingId}`,{ma,ho,ten,mon});
    } else {
      await apiPost(`/api/giaovien/${ctxId}`,{ma,ho,ten,mon});
    }
    modal.classList.remove('open');
    await loadRoster();
  });
  card.querySelector('#btnAddGV').addEventListener('click',()=>openModal());
  card.querySelector('#btnExportRoster').addEventListener('click',()=>exportTableCSV('rosterTable','ds_giaovien.csv'));

  card.querySelector('#fileRosterUpload').addEventListener('change', async(e)=>{
    const file = e.target.files[0]; if(!file) return;
    const status = card.querySelector('#rosterStatus');
    status.innerHTML = 'Đang đọc file...';
    const fd = new FormData(); fd.append('file',file);
    fd.append('replace', card.querySelector('#chkReplace').checked?'true':'false');
    const r = await fetch(`/api/giaovien/${ctxId}/import`,{method:'POST',body:fd});
    const d = await r.json();
    if(d.error){ status.innerHTML=`<span class="tag err">${esc(d.error)}</span>`; return; }
    status.innerHTML=`<span class="tag ok">Đã đọc ${d.parsed} dòng — thêm mới ${d.added}, cập nhật ${d.updated} GV.</span>`;
    if(d.sample) status.innerHTML+=` <span style="color:var(--ink-dim);">Kiểm tra: ${esc(d.sample.ma)} / ${esc(d.sample.ho)} / ${esc(d.sample.ten)} / ${esc(d.sample.mon)}</span>`;
    await loadRoster();
  });

  loadRoster();
  return wrap;
}

/* Cập nhật TKB mới */
let pendingSchedule = null;
function renderUpdate(){
  const wrap = el('<div></div>');
  wrap.appendChild(el(`<p class="lede">Tải lên file Excel TKB (sheet <code>k12</code> và/hoặc <code>k10-k11</code>). Hệ thống so sánh với bản hiện hành, tô cam ô thay đổi, lưu vào lịch sử.</p>`));

  const card = el(`<div class="card">
    <h2>1. Tải lên file TKB mới</h2>
    <div class="row">
      <div><label>Chọn file .xlsx</label>
        <label class="gold" style="display:inline-flex;align-items:center;gap:8px;padding:9px 16px;border-radius:7px;cursor:pointer;">
          ⬆ Chọn file .xlsx
          <input type="file" id="fileUpload" accept=".xlsx,.xls" style="display:none;">
        </label>
      </div>
      <div><label>Ngày áp dụng</label><input type="date" id="inpDate"></div>
      <button type="button" id="btnExportCurrent" class="secondary">⬇ Xuất TKB hiện hành (.xlsx)</button>
    </div>
    <div id="uploadStatus" style="margin-top:10px;font-size:13px;"></div>
  </div>`);
  wrap.appendChild(card);
  card.querySelector('#inpDate').value = new Date().toISOString().slice(0,10);

  const previewCard = el(`<div class="card" id="previewCard" style="display:none;">
    <h2>2. Xem trước thay đổi</h2>
    <div class="stat-row" id="previewStats"></div>
    <div class="table-wrap" id="previewGrid" style="max-height:500px;"></div>
    <div class="btnrow">
      <button type="button" id="btnConfirm" class="gold">✓ Lưu làm bản hiện hành</button>
      <button type="button" id="btnDiscard" class="ghost">Hủy</button>
    </div>
  </div>`);
  wrap.appendChild(previewCard);

  card.querySelector('#fileUpload').addEventListener('change', async(e)=>{
    const file = e.target.files[0]; if(!file) return;
    const status = card.querySelector('#uploadStatus');
    status.innerHTML = 'Đang đọc file...';
    const fd = new FormData(); fd.append('file',file);
    const r = await fetch(`/api/tkb/${ctxId}/upload`,{method:'POST',body:fd});
    const d = await r.json();
    if(d.error){ status.innerHTML=`<span class="tag err">${esc(d.error)}</span>`; return; }
    status.innerHTML=`<span class="tag ok">Đã đọc ${d.classes.length} lớp từ file.</span>`;
    if(d.removed_t7?.length) status.innerHTML+=` <span style="color:var(--conflict);">Đã xóa ${d.removed_t7.length} tiết chiều T7 khối 10/11.</span>`;
    pendingSchedule = d.schedule;
    card.querySelector('#inpDate').value = d.guess_date;

    // Show diff table
    let h = `<table><thead><tr><th>Lớp</th><th>Thứ</th><th>Buổi</th><th>Tiết</th><th>Môn cũ</th><th>GV cũ</th><th>Môn mới</th><th>GV mới</th></tr></thead><tbody>`;
    d.diff.forEach(x=>{ h+=`<tr><td>${esc(x.lop)}</td><td>${esc(x.thu)}</td><td>${buoiOf(x.tiet)}</td><td class="center">${x.tiet}</td><td class="changed">${esc(x.mon_cu)||'—'}</td><td class="changed">${esc(x.gv_cu)||'—'}</td><td class="changed">${esc(x.mon_moi)||'—'}</td><td class="changed">${esc(x.gv_moi)||'—'}</td></tr>`; });
    h += '</tbody></table>';
    previewCard.querySelector('#previewStats').innerHTML=`<div class="stat"><div class="big">${d.classes.length}</div><div class="lbl">Lớp</div></div><div class="stat"><div class="big">${d.num_diff}</div><div class="lbl">Ô thay đổi</div></div>`;
    previewCard.querySelector('#previewGrid').innerHTML = d.diff.length ? h : '<div class="empty-state">Không có thay đổi nào so với bản hiện hành.</div>';
    previewCard.style.display='block';
  });

  previewCard.querySelector('#btnConfirm').addEventListener('click', async()=>{
    if(!pendingSchedule) return;
    const ngay = card.querySelector('#inpDate').value || new Date().toISOString().slice(0,10);
    await apiPost(`/api/tkb/${ctxId}/confirm`,{schedule:pendingSchedule, ngay_ap_dung:ngay});
    await refreshCurrentTKB();
    pendingSchedule=null; previewCard.style.display='none';
    card.querySelector('#uploadStatus').innerHTML='<span class="tag ok">Đã lưu TKB mới thành công.</span>';
    renderHistorySection(wrap);
  });
  previewCard.querySelector('#btnDiscard').addEventListener('click',()=>{ pendingSchedule=null; previewCard.style.display='none'; });

  if(currentVersion){
    card.querySelector('#btnExportCurrent').addEventListener('click',()=>{ window.open(`/api/tkb/version/${currentVersion.id}/export`); });
  }

  wrap.appendChild(el(`<div class="card">
    <h2>So với bản trước đó</h2>
    <p class="hint">Bản hiện hành áp dụng từ <b>${currentVersion?.ngay_ap_dung?.split('-').reverse().join('/')||'chưa rõ'}</b>.</p>
  </div>`));

  renderHistorySection(wrap);
  return wrap;
}

function renderHistorySection(wrap){
  let histCard = wrap.querySelector('#histCard');
  if(!histCard){ histCard=el('<div class="card" id="histCard"></div>'); wrap.appendChild(histCard); }
  histCard.innerHTML='<h2>Lịch sử TKB</h2><div class="loading">Đang tải...</div>';
  apiGet(`/api/tkb/${ctxId}/history`).then(versions=>{
    if(!versions.length){ histCard.innerHTML='<h2>Lịch sử TKB</h2><div class="empty-state">Chưa có bản nào được lưu.</div>'; return; }
    let h=`<h2>Lịch sử TKB</h2><div class="table-wrap"><table><thead><tr><th>Ngày áp dụng</th><th>Số lớp</th><th>Lưu lúc</th><th>Hiện tại</th><th></th></tr></thead><tbody>`;
    versions.forEach(v=>{ h+=`<tr>
      <td>${v.ngay_ap_dung?.split('-').reverse().join('/')||'—'}</td>
      <td class="num">${v.num_lop}</td>
      <td style="font-size:11.5px;">${v.created_at}</td>
      <td class="center">${v.is_current?'✓':''}</td>
      <td style="white-space:nowrap;">
        <button type="button" class="ghost btnRestore" data-id="${v.id}" style="font-size:12px;padding:4px 9px;"${v.is_current?' disabled':''}>Khôi phục</button>
        <a href="/api/tkb/version/${v.id}/export" style="font-size:12px;text-decoration:none;"><button type="button" class="ghost" style="font-size:12px;padding:4px 9px;">⬇ xlsx</button></a>
      </td>
    </tr>`; });
    h+='</tbody></table></div>';
    histCard.innerHTML=h;
    histCard.querySelectorAll('.btnRestore').forEach(btn=>btn.addEventListener('click',async()=>{
      if(!confirm('Khôi phục bản TKB này làm bản hiện tại?')) return;
      await apiPost(`/api/tkb/version/${btn.dataset.id}/restore`,{});
      await refreshCurrentTKB(); renderHistorySection(wrap);
    }));
  });
}

/* Tra cứu TKB */
let tracuuTab = {current:'lop'};
function renderTraCuu(){
  return renderTabbedPage([
    {id:'lop', label:'Theo Lớp', render: renderTracuuLop},
    {id:'gv',  label:'Theo Giáo viên', render: renderTracuuGV},
  ], tracuuTab);
}

async function renderTracuuLop(){
  if(!currentClasses.length) return el('<div class="card"><div class="empty-state">Chưa có TKB. Vào "Cập nhật TKB mới" để tải lên.</div></div>');
  const wrap = el('<div></div>');
  const card = el(`<div class="card">
    <div class="row">
      <div><label>Chọn lớp</label>
        <select id="selLop">${currentClasses.map(c=>`<option value="${c}">${c}</option>`).join('')}</select>
      </div>
      <button type="button" id="btnExportLop" class="secondary">⬇ CSV</button>
    </div>
    <div id="lopGrid" style="margin-top:16px;"></div>
  </div>`);
  wrap.appendChild(card);
  async function draw(){
    const lop = card.querySelector('#selLop').value;
    const d = await apiGet(`/api/tracuu/lop/${ctxId}/${encodeURIComponent(lop)}`);
    const byDay = {};
    d.entries.forEach(e=>{ if(!byDay[e.thu])byDay[e.thu]={}; byDay[e.thu][e.tiet]=e; });
    const grid = renderWeekGrid(byDay, (e)=> e&&(e.mon||e.gv) ? {text:`${esc(e.mon)}<br><span style="font-size:11px;color:var(--ink-dim);">${esc(e.gv)}</span>`} : {text:'—',cls:'empty'});
    const gridEl = el(`<div>${grid}</div>`); gridEl.querySelector('table').id='lopTable';
    card.querySelector('#lopGrid').innerHTML=''; card.querySelector('#lopGrid').appendChild(gridEl);
  }
  card.querySelector('#selLop').addEventListener('change', draw);
  card.querySelector('#btnExportLop').addEventListener('click',()=>exportTableCSV('lopTable',`tkb_lop_${card.querySelector('#selLop').value}.csv`));
  await draw();
  return wrap;
}

async function renderTracuuGV(){
  const wrap = el('<div></div>');
  const card = el(`<div class="card">
    <div class="row">
      <div style="min-width:320px;"><label>Tìm giáo viên</label>
        <div class="combo">
          <input type="text" id="searchGV" autocomplete="off" placeholder="Gõ tên hoặc mã viết tắt..." style="width:100%;">
          <div class="combo-dropdown" id="gvDropdown"></div>
        </div>
      </div>
      <button type="button" id="btnExportGV" class="secondary">⬇ CSV</button>
    </div>
    <div class="table-wrap" id="gvInfo" style="margin-top:16px;max-width:520px;"></div>
    <div id="gvGrid"></div>
  </div>`);
  wrap.appendChild(card);

  let selectedMa = null;
  const searchInput = card.querySelector('#searchGV');
  const dropdown   = card.querySelector('#gvDropdown');

  async function renderDropdown(q){
    const results = await apiGet(`/api/tracuu/search_gv/${ctxId}?q=${encodeURIComponent(q)}`);
    if(!results.length){ dropdown.innerHTML='<div class="combo-empty">Không tìm thấy.</div>'; }
    else{ dropdown.innerHTML = results.map(g=>`<div class="combo-item" data-ma="${esc(g.ma)}">${esc(g.ho+' '+g.ten)} <span class="sub">— ${esc(g.ma)}${g.mon?' · '+esc(g.mon):''}</span></div>`).join(''); }
    dropdown.classList.add('open');
  }
  searchInput.addEventListener('focus',()=> renderDropdown(searchInput.value));
  searchInput.addEventListener('input',()=> renderDropdown(searchInput.value));
  dropdown.addEventListener('mousedown', async(ev)=>{
    const item = ev.target.closest('.combo-item');
    if(!item) return;
    selectedMa = item.dataset.ma;
    searchInput.value = item.textContent.trim();
    dropdown.classList.remove('open');
    await drawGV();
  });

  async function drawGV(){
    if(!selectedMa) return;
    const d = await apiGet(`/api/tracuu/gv/${ctxId}/${encodeURIComponent(selectedMa)}`);
    const info = d.info;
    card.querySelector('#gvInfo').innerHTML = `<table class="kv-table"><tbody>
      <tr><th style="width:200px;">Họ và tên</th><td>${esc(info?info.ho+' '+info.ten:selectedMa)}</td></tr>
      <tr><th>Tên viết tắt</th><td>${esc(selectedMa)}</td></tr>
      <tr><th>Tổ chuyên môn</th><td>${esc(info?.mon||'—')}</td></tr>
      <tr><th>Tổng tiết / tuần</th><td style="font-weight:700;">${d.total}</td></tr>
    </tbody></table>`;
    const byDay = {};
    d.entries.forEach(e=>{ if(!byDay[e.thu])byDay[e.thu]={}; byDay[e.thu][e.tiet]=e; });
    const grid = renderWeekGrid(byDay, (e)=> e ? {text:`${esc(e.lop)}<br><span style="font-size:11px;color:var(--ink-dim);">${esc(e.mon)}</span>`} : {text:'—',cls:'empty'});
    const gridEl = el(`<div>${grid}</div>`); gridEl.querySelector('table').id='gvTable';
    card.querySelector('#gvGrid').innerHTML=''; card.querySelector('#gvGrid').appendChild(gridEl);
  }
  card.querySelector('#btnExportGV').addEventListener('click',()=>exportTableCSV('gvTable',`tkb_gv_${selectedMa||'gv'}.csv`));

  // Load first GV by default
  const first = await apiGet(`/api/tracuu/search_gv/${ctxId}?q=`);
  if(first.length){ selectedMa=first[0].ma; searchInput.value=`${first[0].ho} ${first[0].ten} — ${first[0].ma}`.trim(); await drawGV(); }
  return wrap;
}

/* Thống kê */
let thongkeTab = {current:'gv'};
function renderThongKe(){
  return renderTabbedPage([
    {id:'gv',      label:'Theo Giáo viên',           render: renderTKGV},
    {id:'lop',     label:'Theo Lớp',                 render: renderTKLop},
    {id:'monkhoi', label:'Theo Tổ chuyên môn / Khối',render: renderTKMonKhoi},
  ], thongkeTab);
}

async function renderTKGV(){
  const wrap = el('<div></div>');
  wrap.appendChild(el('<p class="lede">Tổng số tiết dạy mỗi tuần của từng giáo viên. Bấm tiêu đề cột để sắp xếp.</p>'));
  let data = await apiGet(`/api/thongke/gv/${ctxId}`);
  let sortKey='total', sortDir=-1;
  const card = el('<div class="card"><div class="row" style="justify-content:space-between;"><div></div><button type="button" id="btnExTKGV" class="secondary">⬇ CSV</button></div><div id="tkgvWrap"></div></div>');
  wrap.appendChild(card);
  function drawTKGV(){
    const sorted=[...data].sort((a,b)=>sortDir*((a[sortKey]>b[sortKey])?1:(a[sortKey]<b[sortKey]?-1:0)));
    let h=`<div class="table-wrap"><table id="tkGvTable"><thead><tr><th data-k="idx">TT</th><th data-k="ma">Tên viết tắt</th><th data-k="ho">Họ và tên</th><th data-k="mon">Tổ chuyên môn</th><th data-k="total" class="center">Tổng tiết/tuần</th></tr></thead><tbody>`;
    sorted.forEach((g,i)=>{ h+=`<tr><td class="num">${i+1}</td><td>${esc(g.ma)}</td><td>${esc(g.ho+' '+g.ten)}</td><td>${esc(g.mon)}</td><td class="num">${g.total}</td></tr>`; });
    const sum=data.reduce((s,g)=>s+g.total,0);
    h+=`<tr style="font-weight:700;"><td></td><td></td><td>TỔNG CỘNG</td><td></td><td class="num">${sum}</td></tr></tbody></table></div>`;
    card.querySelector('#tkgvWrap').innerHTML=h;
    card.querySelectorAll('th[data-k]').forEach(th=>{ th.style.cursor='pointer'; th.addEventListener('click',()=>{ if(sortKey===th.dataset.k)sortDir=-sortDir; else{sortKey=th.dataset.k;sortDir=-1;} drawTKGV(); }); });
  }
  drawTKGV();
  card.querySelector('#btnExTKGV').addEventListener('click',()=>exportTableCSV('tkGvTable','thongke_gv.csv'));
  return wrap;
}

async function renderTKLop(){
  const wrap = el('<div></div>');
  const d = await apiGet(`/api/thongke/lop/${ctxId}`);
  if(!d.rows.length) return el('<div class="card"><div class="empty-state">Chưa có dữ liệu.</div></div>');
  let h=`<div class="card"><div class="row" style="justify-content:space-between;"><div></div><button type="button" id="btnExTKLop" class="secondary">⬇ CSV</button></div><div class="table-wrap"><table id="tkLopTable"><thead><tr><th>Lớp</th>`;
  d.subjects.forEach(s=>h+=`<th class="center">${esc(s)}</th>`);
  h+=`<th class="center">Tổng tiết</th><th class="center">Số môn</th></tr></thead><tbody>`;
  d.rows.forEach(r=>{ h+=`<tr><td>${esc(r.lop)}</td>`;
    d.subjects.forEach(s=>h+=`<td class="num">${r.by_subject[s]||0}</td>`);
    h+=`<td class="num" style="font-weight:700;">${r.total}</td><td class="num">${r.num_subj}</td></tr>`; });
  const totals=d.subjects.map(s=>d.rows.reduce((acc,r)=>acc+(r.by_subject[s]||0),0));
  h+=`<tr style="font-weight:700;"><td>TỔNG CỘNG</td>${totals.map(t=>`<td class="num">${t}</td>`).join('')}<td class="num">${totals.reduce((a,b)=>a+b,0)}</td><td></td></tr>`;
  h+='</tbody></table></div></div>';
  wrap.appendChild(el(h));
  wrap.querySelector('#btnExTKLop').addEventListener('click',()=>exportTableCSV('tkLopTable','thongke_lop.csv'));
  return wrap;
}

async function renderTKMonKhoi(){
  const wrap = el('<div></div>');
  const d = await apiGet(`/api/thongke/monkhoi/${ctxId}`);
  // Bảng 1: Số lượng GV theo Tổ
  let sh=`<div class="card"><h2>Số lượng GV theo Tổ chuyên môn</h2><div class="row" style="justify-content:space-between;"><div></div><button type="button" id="btnExSubj" class="secondary">⬇ CSV</button></div><div class="table-wrap"><table id="subjTable"><thead><tr><th>Tổ chuyên môn</th><th class="center">Số GV</th><th>Danh sách</th></tr></thead><tbody>`;
  d.subjects.forEach(mon=>{ const info=d.data[mon]; sh+=`<tr><td style="font-weight:700;">${esc(mon)}</td><td class="num">${info.total}</td><td style="font-size:12.5px;">${info.all.map(esc).join(', ')}</td></tr>`; });
  sh+='</tbody></table></div></div>';
  wrap.appendChild(el(sh));
  wrap.querySelector('#btnExSubj').addEventListener('click',()=>exportTableCSV('subjTable','so_luong_gv_theo_to.csv'));

  if(!d.khois.length){ return wrap; }

  // Bảng 2: Phân theo khối
  let mh=`<div class="card"><h2>Phân theo Tổ chuyên môn và Khối</h2><div class="table-wrap"><table><thead><tr><th>Tổ chuyên môn</th>`;
  d.khois.forEach(k=>mh+=`<th class="center">Khối ${k}</th>`);
  mh+=`<th class="center">Tổng GV</th></tr></thead><tbody>`;
  d.subjects.forEach(mon=>{ const info=d.data[mon]; mh+=`<tr><td style="font-weight:700;vertical-align:top;">${esc(mon)}</td>`;
    d.khois.forEach(k=>{ const gvs=info.by_khoi[k]||[]; mh+=`<td style="vertical-align:top;font-size:12px;"><b>${gvs.length}</b>${gvs.length?'<br>'+gvs.map(esc).join(', '):''}</td>`; });
    mh+=`<td class="num" style="vertical-align:top;font-weight:700;">${info.total}</td></tr>`; });
  mh+='</tbody></table></div></div>';
  wrap.appendChild(el(mh));
  return wrap;
}

/* Trùng lịch */
async function renderTrungLich(){
  const wrap = el('<div></div>');
  wrap.appendChild(el('<p class="lede">Chỉ tính là trùng khi trong CÙNG một tiết (cùng Thứ, cùng số Tiết), một GV xuất hiện ở 2 lớp trở lên.</p>'));
  const conflicts = await apiGet(`/api/trunglich/${ctxId}`);
  if(!conflicts.length){
    wrap.appendChild(el('<div class="card"><div class="empty-state">✓ Không phát hiện trùng lịch nào.</div></div>'));
    return wrap;
  }
  let h=`<div class="card"><div class="row" style="justify-content:space-between;"><div></div><button type="button" id="btnExTrung" class="secondary">⬇ CSV</button></div><div class="table-wrap"><table id="trungTable"><thead><tr><th>TT</th><th>Tên viết tắt</th><th>Họ và tên</th><th>Thứ</th><th>Buổi</th><th>Tiết</th><th>Các lớp bị trùng</th></tr></thead><tbody>`;
  conflicts.forEach((c,i)=>{ h+=`<tr><td class="num">${i+1}</td><td>${esc(c.gv)}</td><td>${esc(c.ho_ten||'—')}</td><td>Thứ ${esc(c.thu)}</td><td>${buoiOf(c.tiet)}</td><td class="conflict center">${c.tiet}</td><td>${c.lop_list.map(esc).join(', ')}</td></tr>`; });
  h+='</tbody></table></div><footer class="note">Kiểm tra lại phân công cho các giáo viên trên.</footer></div>';
  wrap.appendChild(el(h));
  wrap.querySelector('#btnExTrung').addEventListener('click',()=>exportTableCSV('trungTable','trunglich.csv'));
  return wrap;
}

/* Render map */
const RENDER = {
  overview:  ()=> renderOverview(),
  roster:    ()=> renderRoster(),
  update:    ()=> renderUpdate(),
  tracuu:    ()=> renderTraCuu(),
  thongke:   ()=> renderThongKe(),
  trunglich: ()=> renderTrungLich(),
};

/* ── Init ────────────────────────────────────────────── */
async function init(){
  buildNav();
  document.getElementById('menuBtn').addEventListener('click',()=>document.getElementById('sidebar').classList.toggle('open'));
  document.addEventListener('click',(e)=>{
    document.querySelectorAll('.combo-dropdown.open').forEach(dd=>{ if(!dd.closest('.combo')?.contains(e.target)) dd.classList.remove('open'); });
  });

  await loadContexts();
  // Pick first available context
  if(allContexts.length){
    const first = allContexts.find(c=>c.nam_hoc==='2025-2026'&&c.hoc_ky==='Hè') || allContexts[0];
    ctxNamHoc = first.nam_hoc; ctxHocKy = first.hoc_ky; ctxId = first.id;
  }

  document.getElementById('selNamHoc').addEventListener('change', async(e)=>{
    const hk = document.getElementById('selHocKy').value;
    await switchContext(e.target.value, hk);
  });
  document.getElementById('selHocKy').addEventListener('change', async(e)=>{
    const nh = document.getElementById('selNamHoc').value;
    await switchContext(nh, e.target.value);
  });
  document.getElementById('btnAddNamHoc').addEventListener('click', async()=>{
    const nam = prompt('Nhập năm học mới (ví dụ: 2027-2028):','');
    if(!nam || !/^\d{4}-\d{4}$/.test(nam.trim())){ alert('Định dạng không đúng (VD: 2027-2028).'); return; }
    for(const hk of HOC_KY_OPTIONS){ await apiPost('/api/contexts',{nam_hoc:nam.trim(),hoc_ky:hk}); }
    await loadContexts();
    await switchContext(nam.trim(), ctxHocKy||HOC_KY_OPTIONS[0]);
  });

  await refreshCurrentTKB();
  renderContextSelector();
  goTo('overview');
}

init();
